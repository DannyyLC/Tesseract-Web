import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpStatus,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { ChatRole, MessengerConfig } from '@tesseract/database';
import { mediaPlaceholder } from '@/automation/media-processing/media-placeholders';
import { ApiResponse, ApiResponseBuilder, UserRole } from '@tesseract/types';
import { Response } from 'express';
import { WINSTON_MODULE_PROVIDER } from 'nest-winston';
import { Logger } from 'winston';
import { WorkflowsService } from '@/automation/workflows/workflows.service';
import { CurrentUser } from '@/identity/auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '@/identity/auth/guards/jwt-auth.guard';
import { RolesGuard } from '@/identity/auth/guards/roles.guard';
import { Roles } from '@/identity/auth/decorators/roles.decorator';
import {
  ConversationsService,
  OutsideWorkflowReason,
} from '@/messaging/conversations/conversations.service';
import { UserPayload } from '@/platform/common/types/jwt-payload.type';
import { messengerExternalId } from '@/platform/common/utils/messenger-external-id';
import { CloudTasksService } from '@/platform/tasks/cloud-tasks.service';
import { WebhookDedupService } from '@/platform/webhooks/webhook-dedup.service';
import { EndUsersService } from '@/identity/end-users/end-users.service';
import {
  CreateConfigDto,
  MessengerInboundEvent,
  MessengerMessagingEvent,
  UpdateAppSecretDto,
  UpdateMessengerConfigDto,
  UpdatePageAccessTokenDto,
} from '../../dto';
import { MessengerWebhookPayload } from '../../dto/messenger-inbound-event.dto';
import { MessengerConfigService } from '../../messenger-config.service';
import {
  MESSENGER_WINDOW_SECONDS,
  MessengerMessageQueueService,
} from '../../messenger-message-queue.service';
import {
  MESSENGER_TASK_PREFIX,
  MESSENGER_WORKER_PATH,
  WEBHOOK_PROVIDER_MESSENGER,
} from '../../messenger-worker.constants';
import { Audit, IS_ACTIVE_TOGGLE } from '@/platform/audit/audit.decorator';

/** Config de una página más el veredicto de firma para el cuerpo de ESTA request. */
interface ResolvedPage {
  config: MessengerConfig | null;
  signatureValid: boolean;
}

@Controller('messenger')
export class MessengerController {
  constructor(
    private readonly messengerConfigService: MessengerConfigService,
    @Inject(WINSTON_MODULE_PROVIDER) private readonly logger: Logger,
    private readonly messengerMessageQueueService: MessengerMessageQueueService,
    private readonly cloudTasks: CloudTasksService,
    private readonly webhookDedup: WebhookDedupService,
    private readonly workflowsService: WorkflowsService,
    private readonly endUsersService: EndUsersService,
    private readonly conversationsService: ConversationsService,
  ) {}

  // ─── Webhook ──────────────────────────────────────────────────────────

  /**
   * Challenge de suscripción del webhook.
   *
   * Meta lo llama al dar de alta el endpoint y al reconfigurarlo. El token vive en
   * `MESSENGER_VERIFY_TOKEN`, no en el código.
   *
   * https://developers.facebook.com/docs/messenger-platform/webhooks#verification-requests
   */
  @SkipThrottle()
  @Get('webhook')
  verifyWebhook(
    @Query('hub.mode') mode: string,
    @Query('hub.verify_token') verifyToken: string,
    @Query('hub.challenge') challenge: string,
    @Res() res: Response,
  ) {
    if (!this.messengerConfigService.verifySubscription(mode, verifyToken)) {
      this.logger.warn('Challenge de Messenger rechazado: modo o token inválidos');
      return res.sendStatus(HttpStatus.FORBIDDEN);
    }

    this.logger.info('Webhook de Messenger verificado');
    return res.status(HttpStatus.OK).send(challenge);
  }

  /**
   * Webhook de mensajes entrantes de Messenger.
   *
   * Sigue el mismo contrato que el de WhatsApp: este handler solo acusa recibo
   * —verifica firma, deduplica, guarda el mensaje en la ventana de agregación y encola
   * una tarea—, todo dentro del ciclo de la request. El trabajo pesado (transcripción,
   * ejecución del workflow, respuesta) vive en `MessengerWorkerController`, porque
   * Cloud Run estrangula la CPU en cuanto la respuesta sale.
   *
   * La diferencia con YCloud es la forma del payload: Meta agrupa varios eventos —de
   * varias páginas incluso— en un solo POST, así que hay que aplanar `entry[].messaging[]`
   * y tratar cada elemento como un mensaje independiente.
   *
   * El ThrottlerGuard global (20 req/60s por IP) no aplica: todas las entregas salen de
   * un puñado de IPs de Meta, así que comparten un solo bucket y una ráfaga normal de
   * mensajes se llevaría 429. Lo que protege este endpoint es la firma HMAC y la
   * deduplicación, no un límite por IP.
   */
  @SkipThrottle()
  @Post('webhook')
  async handleWebhook(
    @Body() body: unknown,
    @Res() res: Response,
    @Headers() headers: Record<string, string | undefined>,
  ) {
    const parsedBody = body as MessengerWebhookPayload;

    // Se firma sobre el body crudo: Meta escapa los caracteres no-ASCII a su manera y
    // `JSON.stringify(body)` no reproduce esos bytes, así que la firma no cuadraría.
    const signatureHeader = headers['x-hub-signature-256'] || '';
    const rawBody = (res.req as unknown as { rawBody?: Buffer }).rawBody;

    if (!rawBody) {
      this.logger.error('Webhook de Messenger sin raw body; no se puede validar la firma');
      await this.messengerConfigService.updateConnectionStatusByPageId(
        parsedBody?.entry?.[0]?.id ?? '',
        'DISCONNECTED',
      );
      await this.messengerConfigService.updateConnectionErrorByPageId(
        parsedBody?.entry?.[0]?.id ?? '',
        'Webhook de Messenger sin raw body; no se puede validar la firma',
      );
      return res.status(HttpStatus.UNAUTHORIZED).send({ received: false });
    }

    if (parsedBody?.object !== 'page') {
      // Instagram y WhatsApp comparten el mecanismo de webhooks de Meta; si la app
      // llega a suscribirse a otro producto, esto evita procesarlo como Messenger.
      this.logger.warn(
        `Webhook de Messenger con object inesperado, el object no es page: ${parsedBody?.object}`,
      );
      await this.messengerConfigService.updateConnectionStatusByPageId(
        parsedBody?.entry?.[0]?.id ?? '',
        'DISCONNECTED',
      );
      await this.messengerConfigService.updateConnectionErrorByPageId(
        parsedBody?.entry?.[0]?.id ?? '',
        `Webhook de Messenger con object inesperado: ${parsedBody?.object}`,
      );
      return res.status(HttpStatus.OK).send({ received: true, ignored: 'unsupported-object' });
    }

    const events = this.flattenEvents(parsedBody);
    if (events.length === 0) {
      // Acuses de entrega y de lectura caen aquí. Son normales.
      return res.status(HttpStatus.OK).send({ received: true, ignored: 'no-messages' });
    }

    // Cada evento se autentica, reclama y encola por separado. Si uno falla por algo
    // transitorio se devuelve 500 y Meta reintenta el POST completo; los que sí se
    // procesaron conservan su claim, así que el reintento solo retoma el pendiente.
    const results: Record<string, unknown>[] = [];
    let authenticated = 0;
    let rejected = 0;

    // Memo por request, NO del controlador: Nest reutiliza la instancia entre
    // peticiones, y un veredicto de firma cacheado ahí valdría para un cuerpo
    // distinto del que lo produjo.
    const pageCache = new Map<string, ResolvedPage>();

    for (const event of events) {
      // El app secret vive en la config de la página, así que hay que resolverla antes
      // de poder validar. Es una LECTURA y nada más: no se toca la base hasta que la
      // firma cuadra, que es justo lo que evitaba el orden anterior.
      const account = await this.resolvePage(event.pageId, rawBody, signatureHeader, pageCache);

      if (!account.config) {
        this.logger.warn(`No Messenger config found for page: ${event.pageId}`);
        results.push({ messageId: event.messageId, ignored: 'unknown-config' });
        continue;
      }

      if (!account.signatureValid) {
        // Se valida por página, no por lote: aceptar el POST entero al primer acierto
        // dejaría que quien conoce el secreto de un tenant colase eventos de otro.
        this.logger.warn(`Firma inválida en webhook de Messenger para la página ${event.pageId}`);
        rejected++;
        await this.messengerConfigService.updateConnectionStatusByPageId(
          event.pageId,
          'DISCONNECTED',
        );
        await this.messengerConfigService.updateConnectionErrorByPageId(
          event.pageId,
          'Firma inválida en webhook de Messenger',
        );
        results.push({ messageId: event.messageId, ignored: 'invalid-signature' });
        continue;
      }

      authenticated++;

      try {
        results.push(await this.scheduleEvent(event, account.config));
      } catch (error) {
        await this.webhookDedup.release(WEBHOOK_PROVIDER_MESSENGER, event.messageId);

        this.logger.error('No se pudo encolar el mensaje de Messenger', {
          messageId: event.messageId,
          pageId: event.pageId,
          senderId: event.senderId,
          error: error instanceof Error ? error.message : String(error),
          stack: error instanceof Error ? error.stack : undefined,
        });

        return res.status(HttpStatus.INTERNAL_SERVER_ERROR).send({ received: false });
      }
    }

    // Si NADA se autenticó y hubo rechazos, el POST entero era ilegítimo o la config
    // tiene el secreto cambiado: 401, como antes. Un lote mixto sí responde 200, con
    // el detalle por evento, porque parte del trabajo sí quedó agendado.
    if (authenticated === 0 && rejected > 0) {
      return res.status(HttpStatus.UNAUTHORIZED).send({ received: false, events: results });
    }

    return res.status(HttpStatus.OK).send({ received: true, events: results });
  }

  /**
   * Resuelve la config de una página y valida la firma del cuerpo con SU app secret.
   *
   * `cache` memoriza el resultado por `pageId` dentro de UNA request: un POST trae
   * varios eventos de la misma página y no hay por qué repetir la consulta ni el
   * descifrado de KMS. El mapa lo crea quien llama, precisamente para que no
   * sobreviva a la request que lo produjo.
   */
  private async resolvePage(
    pageId: string,
    rawBody: Buffer,
    signatureHeader: string,
    cache: Map<string, ResolvedPage>,
  ): Promise<ResolvedPage> {
    const cached = cache.get(pageId);
    if (cached) {
      return cached;
    }

    const config = await this.messengerConfigService.getMessengerConfigByPageId(pageId);
    const signatureValid = config
      ? await this.messengerConfigService.verifySignature(
          rawBody.toString('utf8'),
          signatureHeader,
          config,
        )
      : false;

    const resolved: ResolvedPage = { config, signatureValid };
    cache.set(pageId, resolved);
    return resolved;
  }

  /**
   * Aplana el payload de Meta a la unidad con la que trabaja el resto del canal.
   *
   * Descarta lo que no es un mensaje ni un postback: acuses de entrega y de lectura.
   * Los ecos (`message_echoes`, `is_echo: true`) SÍ se conservan —a diferencia de antes—
   * porque hace falta registrarlos cuando alguien intervino la conversación a mano; el
   * corte contra el bucle no está en descartarlos aquí, sino en que `scheduleEvent` nunca
   * los agenda para ejecutar el workflow.
   */
  private flattenEvents(payload: MessengerWebhookPayload): MessengerInboundEvent[] {
    const events: MessengerInboundEvent[] = [];

    for (const entry of payload.entry ?? []) {
      for (const messaging of entry.messaging ?? []) {
        const isEcho = messaging.message?.is_echo === true;

        const messageId = messaging.message?.mid ?? messaging.postback?.mid;
        // En un mensaje entrante la página es la destinataria (`recipient`); en un echo
        // es quien lo mandó (`sender`), porque el echo refleja algo que la página envió.
        // `entry.id` es el respaldo cuando el lado correspondiente no viene en el payload.
        const pageId = (isEcho ? messaging.sender?.id : messaging.recipient?.id) ?? entry.id;
        const senderId = isEcho ? messaging.recipient?.id : messaging.sender?.id;

        if (!messageId || !senderId || !pageId) continue;
        if (!messaging.message && !messaging.postback) continue;

        events.push({
          pageId,
          senderId,
          messageId,
          timestamp: messaging.timestamp,
          messaging,
          isEcho,
        });
      }
    }

    return events;
  }

  /**
   * Deduplica, valida la config y agenda el procesamiento de un evento.
   *
   * Recibe la config ya resuelta y con la firma comprobada: quien llama tuvo que
   * cargarla para poder validar, y repetir la consulta aquí solo añadiría una lectura
   * y la posibilidad de que las dos difieran.
   *
   * Devuelve el detalle de lo que pasó con ese mensaje. Lanza solo ante fallos
   * transitorios (base de datos, Redis, Cloud Tasks), que son los que sí ameritan que
   * Meta reintente.
   */
  private async scheduleEvent(
    event: MessengerInboundEvent,
    account: MessengerConfig,
  ): Promise<Record<string, unknown>> {
    const { messageId, pageId, senderId, isEcho } = event;

    // Deduplicación: Meta reintenta, y reprocesar dispara el workflow dos veces (y con
    // él, el cobro de créditos al tenant). Va después de la firma: reclamar antes
    // dejaría que un POST sin autenticar quemase el id y silenciase el mensaje bueno.
    const isNew = await this.webhookDedup.claim(
      WEBHOOK_PROVIDER_MESSENGER,
      messageId,
      isEcho ? 'echo' : event.messaging.postback ? 'postback' : 'message',
    );
    if (!isNew) {
      this.logger.warn(`Mensaje de Messenger ${messageId} duplicado, se omite`);
      return { messageId, duplicate: true };
    }

    if (!account.isActive) {
      this.logger.warn(`Received message for inactive Messenger config with page: ${pageId}`);
      return { messageId, ignored: 'inactive-config' };
    }

    if (!account.defaultWorkflowId) {
      this.logger.warn(
        `Received message for Messenger config with no associated workflow: ${account.id}`,
      );
      return { messageId, ignored: 'no-workflow' };
    }

    // Lista negra. Solo aplica a lo que ENTRA: un echo es un mensaje que la página mandó
    // ella misma, y la lista negra nunca fue sobre lo que sale. El bloqueo es de la
    // organización, no del canal: si alguien quedó bloqueado por WhatsApp, tampoco se le
    // contesta por aquí. Cortar en el webhook es lo que hace que un contacto bloqueado no
    // cueste buffer, ni tarea, ni workflow, ni crédito.
    if (!isEcho) {
      const isBlocked = await this.endUsersService.isBlocked(account.organizationId, {
        externalId: messengerExternalId(pageId, senderId),
      });

      if (isBlocked) {
        this.logger.info('Mensaje de contacto bloqueado, se descarta', {
          organizationId: account.organizationId,
          pageId,
          senderId,
          messageId,
        });
        return { messageId, ignored: 'blocked-contact' };
      }
    }

    if (process.env.NODE_ENV !== 'production') {
      this.logger.debug(
        'Webhook de Messenger recibido, payload completo',
        JSON.stringify(event, null, 2),
      );
    }

    // Un workflow borrado no tiene a dónde rutear. No es transitorio: reintentar no lo
    // resucita, así que se corta aquí en vez de devolver 500 y dejar a Meta reintentando
    // contra una config rota. Un fallo de base sí lanza y sí pide reintento.
    const workflowAssociated = await this.workflowsService.getRoutingState(
      account.organizationId,
      account.defaultWorkflowId,
    );
    if (!workflowAssociated) {
      this.logger.warn(
        `Received message for Messenger config with missing workflow: ${account.defaultWorkflowId}`,
      );
      return { messageId, ignored: 'missing-workflow' };
    }

    // Con el flujo apagado nadie más lleva la conversación al día: se registra el mensaje
    // sea cual sea su origen (usuario o página) para que el historial no se quede corto.
    if (!workflowAssociated.isActive) {
      await this.recordMessageOutsideFlow(
        account.id,
        account.defaultWorkflowId,
        pageId,
        senderId,
        event.messaging,
        isEcho,
        'inactive-workflow',
      );
      this.logger.warn(
        `Received message for Messenger config with inactive workflow: ${account.defaultWorkflowId}`,
      );
      return { messageId, ignored: 'inactive-workflow' };
    }

    // Los ecos reflejan mensajes que la página ya mandó fuera de nuestra API (Meta
    // Business Suite, Page Inbox): no hay nada que ejecutar. Con el flujo activo solo
    // hace falta registrarlos si alguien intervino la conversación a mano; si no,
    // `execute()` es quien la lleva al día y sumar el eco aquí la duplicaría.
    if (isEcho) {
      const conversation = await this.conversationsService.findActiveMessengerConversation(
        account.id,
        senderId,
      );
      if (conversation?.isHumanInTheLoop === true) {
        await this.recordMessageOutsideFlow(
          account.id,
          account.defaultWorkflowId,
          pageId,
          senderId,
          event.messaging,
          isEcho,
          'human-in-the-loop',
          conversation,
        );
      }
      return { messageId, echo: true };
    }

    const bufferedAt = Date.now();
    const windowId = this.messengerMessageQueueService.buildWindowId(bufferedAt);

    await this.messengerMessageQueueService.bufferMessage(
      account.organizationId,
      pageId,
      senderId,
      {
        messageId,
        sendTime: new Date(event.timestamp ?? bufferedAt).toISOString(),
        bufferedAt,
        event,
      },
    );

    // El nombre de la tarea es determinista por ventana, así que el segundo y tercer
    // mensaje de la misma ráfaga no agendan nada nuevo: Cloud Tasks rechaza el nombre
    // repetido. Si un mensaje cruza la frontera de tiempo y agenda una tarea extra, el
    // worker la resuelve como ventana vacía o la reagenda; no se pierde nada.
    await this.cloudTasks.enqueue({
      path: MESSENGER_WORKER_PATH,
      delaySeconds: MESSENGER_WINDOW_SECONDS,
      taskId: [
        MESSENGER_TASK_PREFIX,
        CloudTasksService.sanitizeIdPart(account.organizationId),
        CloudTasksService.sanitizeIdPart(pageId),
        CloudTasksService.sanitizeIdPart(senderId),
        windowId,
      ].join('-'),
      payload: {
        organizationId: account.organizationId,
        pageId,
        senderId,
        windowId,
        windowStartedAt: bufferedAt,
      },
    });

    return { messageId, scheduled: true, windowId };
  }

  /**
   * Deja constancia en la conversación de un mensaje que el flujo no va a procesar: ya
   * sea un eco de la página (evento `message_echoes`) o, con el workflow apagado, el
   * mensaje mismo del usuario. El llamador decide cuándo corresponde —workflow inactivo,
   * o eco con la conversación intervenida (`isHumanInTheLoop`)—; este método solo escribe.
   *
   * Análogo a `recordMessageOutsideFlow` de `WhatsappConfigController`.
   */
  private async recordMessageOutsideFlow(
    messengerConfigId: string,
    defaultWorkflowId: string,
    pageId: string,
    senderId: string,
    messaging: MessengerMessagingEvent,
    isEcho: boolean,
    reason: OutsideWorkflowReason,
    knownConversation?: { id: string; organizationId: string; metadata?: unknown } | null,
  ): Promise<void> {
    // Los adjuntos (foto, sticker, ubicación...) quedan como marcador: sin él, un mensaje sin
    // texto no se guardaba y desaparecía del historial. Ver `media-placeholders.ts`.
    const content = [
      ...(messaging.message?.attachments ?? []).map((attachment) =>
        mediaPlaceholder(attachment.type),
      ),
      messaging.message?.text,
    ]
      .filter(Boolean)
      .join('\n');
    if (!content) {
      this.logger.warn(
        `Messenger message without text for config ${messengerConfigId}, it's skipped`,
      );
      return;
    }

    const conversation =
      knownConversation ??
      (await this.conversationsService.findActiveMessengerConversation(
        messengerConfigId,
        senderId,
      )) ??
      (await this.conversationsService.findOrCreateConversationFromMessengerMessage(
        defaultWorkflowId,
        pageId,
        senderId,
      ));

    await this.conversationsService.addMessage(
      conversation.id,
      isEcho ? ChatRole.ASSISTANT : ChatRole.USER,
      content,
      { source: isEcho ? 'messenger_echo' : 'messenger_message' },
    );

    // El mensaje quedó con rol ASSISTANT pero lo mandó un humano, no el workflow: se
    // deja constancia en `metadata` para poder distinguir, en el historial, los turnos
    // que el bot nunca vio de los que sí generó.
    if (isEcho) {
      await this.conversationsService.markMessageOutsideWorkflow(
        conversation.organizationId,
        conversation.id,
        reason,
        conversation.metadata,
      );
    }
  }

  // ─── Config CRUD ──────────────────────────────────────────────────────

  @Post('create-config')
  @Audit('create', 'messenger')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async createConfig(
    @CurrentUser() currUser: UserPayload,
    @Body() body: CreateConfigDto,
    @Res() res: Response,
  ): Promise<Response<ApiResponse<boolean>>> {
    const apiResponse = new ApiResponseBuilder<boolean>();
    const existingConfig = await this.messengerConfigService.getMessengerConfigByPageId(
      body.pageId,
    );
    if (existingConfig) {
      apiResponse
        .setStatusCode(HttpStatus.BAD_REQUEST)
        .setData(false)
        .setMessage('A Messenger config with this page id already exists');
      return res.status(HttpStatus.BAD_REQUEST).json(apiResponse.build());
    }

    // El workflow llega del body: tiene que ser de esta organización.
    const workflow = await this.workflowsService.getRoutingState(
      currUser.organizationId,
      body.workflowId,
    );
    if (!workflow) {
      apiResponse
        .setStatusCode(HttpStatus.BAD_REQUEST)
        .setData(false)
        .setMessage('Workflow not found in this organization');
      return res.status(HttpStatus.BAD_REQUEST).json(apiResponse.build());
    }

    // Las credenciales tienen que ser de esa página (ver assertCredentialsOwnPage). Sin ellas ya
    // no se cae a las de la plataforma: eso dejaba registrar cualquier página suscrita a la app.
    // Va después de resolver el workflow porque esto sale a la red y aquello es una consulta.
    const ownership = await this.checkOwnership(res, {
      pageId: body.pageId,
      pageAccessToken: body.pageAccessToken,
      appSecret: body.appSecret,
    });
    if (ownership) return ownership;

    const response = await this.messengerConfigService.createRecord(
      currUser.organizationId,
      body.workflowId,
      body.pageId,
      body.pageName,
      body.pageAccessToken,
      body.appSecret,
      body.description,
    );
    if (response) {
      apiResponse
        .setStatusCode(HttpStatus.CREATED)
        .setData(true)
        .setMessage('Messenger config created successfully');
      return res.status(HttpStatus.CREATED).json(apiResponse.build());
    }

    apiResponse
      .setStatusCode(HttpStatus.INTERNAL_SERVER_ERROR)
      .setData(false)
      .setMessage('Failed to create Messenger config');
    return res.status(HttpStatus.INTERNAL_SERVER_ERROR).json(apiResponse.build());
  }

  @Delete(':id')
  @Audit('delete', 'messenger')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async deleteConfig(
    @CurrentUser() currUser: UserPayload,
    @Param('id') id: string,
    @Res() res: Response,
  ): Promise<Response<ApiResponse<boolean>>> {
    const apiResponse = new ApiResponseBuilder<boolean>();
    if (!(await this.findOwnedConfig(currUser.organizationId, id))) {
      return this.configNotFound(res);
    }
    const deleted = await this.messengerConfigService.deleteRecord(id);
    if (deleted) {
      apiResponse
        .setStatusCode(HttpStatus.OK)
        .setData(true)
        .setMessage('Messenger config deleted successfully');
      return res.status(HttpStatus.OK).json(apiResponse.build());
    }

    apiResponse
      .setStatusCode(HttpStatus.INTERNAL_SERVER_ERROR)
      .setData(false)
      .setMessage('Failed to delete Messenger config');
    return res.status(HttpStatus.INTERNAL_SERVER_ERROR).json(apiResponse.build());
  }

  @Get('list/:workflowId')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.VIEWER)
  async listConfigsByOrgAndWorkflow(
    @CurrentUser() currUser: UserPayload,
    @Param('workflowId') workflowId: string,
    @Res() res: Response,
  ): Promise<Response<ApiResponse<MessengerConfig[]>>> {
    const apiResponse = new ApiResponseBuilder<MessengerConfig[]>();
    const records = await this.messengerConfigService.getConfigsByOrganizationAndWorkflow(
      currUser.organizationId,
      workflowId,
    );
    apiResponse
      .setStatusCode(HttpStatus.OK)
      // Ninguna de las dos credenciales sale del backend, ni cifrada.
      .setData(
        records.map(
          ({ pageAccessToken: _token, appSecret: _secret, ...config }) => config as MessengerConfig,
        ),
      )
      .setMessage('Messenger configs retrieved');
    return res.status(HttpStatus.OK).json(apiResponse.build());
  }

  /**
   * Edita los datos de una página desde la pantalla de configuración del canal.
   *
   * Convive con los dos PATCH de credenciales, que siguen sirviendo para rotar una sola
   * cosa; este es el que respalda el formulario completo.
   */
  @Patch(':id')
  @Audit('update', 'messenger')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async updateConfig(
    @CurrentUser() currUser: UserPayload,
    @Param('id') id: string,
    @Body() body: UpdateMessengerConfigDto,
    @Res() res: Response,
  ): Promise<Response<ApiResponse<boolean>>> {
    const apiResponse = new ApiResponseBuilder<boolean>();

    const config = await this.findOwnedConfig(currUser.organizationId, id);
    if (!config) {
      return this.configNotFound(res);
    }

    // Cambiar la página o cualquiera de sus credenciales vuelve a exigir que el par resultante
    // sea de esa página: si no, bastaba editar el pageId para quedarse con la de otro.
    if (body.pageId?.trim() || body.pageAccessToken?.trim() || body.appSecret?.trim()) {
      const ownership = await this.checkOwnership(
        res,
        {
          pageId: body.pageId?.trim() || config.pageId,
          pageAccessToken: body.pageAccessToken,
          appSecret: body.appSecret,
        },
        config,
      );
      if (ownership) return ownership;
    }

    const success = await this.messengerConfigService.updateConfig(id, body);
    if (success) {
      apiResponse
        .setStatusCode(HttpStatus.OK)
        .setData(true)
        .setMessage('Messenger config updated successfully');
      return res.status(HttpStatus.OK).json(apiResponse.build());
    }

    apiResponse
      .setStatusCode(HttpStatus.INTERNAL_SERVER_ERROR)
      .setData(false)
      .setMessage('Failed to update Messenger config');
    return res.status(HttpStatus.INTERNAL_SERVER_ERROR).json(apiResponse.build());
  }

  @Patch(':id/isActive')
  @Audit('update', 'messenger', { toggle: IS_ACTIVE_TOGGLE })
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async setIsActive(
    @CurrentUser() currUser: UserPayload,
    @Param('id') id: string,
    @Body('isActive') isActive: boolean,
    @Res() res: Response,
  ): Promise<Response<ApiResponse<boolean>>> {
    const apiResponse = new ApiResponseBuilder<boolean>();
    if (!(await this.findOwnedConfig(currUser.organizationId, id))) {
      return this.configNotFound(res);
    }
    const success = await this.messengerConfigService.updateIsActive(id, isActive);
    if (success) {
      apiResponse
        .setStatusCode(HttpStatus.OK)
        .setData(true)
        .setMessage(`Messenger config isActive set to ${isActive}`);
      return res.status(HttpStatus.OK).json(apiResponse.build());
    }

    apiResponse
      .setStatusCode(HttpStatus.INTERNAL_SERVER_ERROR)
      .setData(false)
      .setMessage('Failed to update isActive status');
    return res.status(HttpStatus.INTERNAL_SERVER_ERROR).json(apiResponse.build());
  }

  @Patch(':id/page-access-token')
  @Audit('update-credentials', 'messenger')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async updatePageAccessToken(
    @CurrentUser() currUser: UserPayload,
    @Param('id') id: string,
    @Body() body: UpdatePageAccessTokenDto,
    @Res() res: Response,
  ): Promise<Response<ApiResponse<boolean>>> {
    const apiResponse = new ApiResponseBuilder<boolean>();
    const config = await this.findOwnedConfig(currUser.organizationId, id);
    if (!config) {
      return this.configNotFound(res);
    }
    const ownership = await this.checkOwnership(
      res,
      { pageId: config.pageId, pageAccessToken: body.pageAccessToken },
      config,
    );
    if (ownership) return ownership;
    const success = await this.messengerConfigService.updatePageAccessToken(
      id,
      body.pageAccessToken,
    );
    if (success) {
      apiResponse
        .setStatusCode(HttpStatus.OK)
        .setData(true)
        .setMessage('Messenger page access token updated');
      return res.status(HttpStatus.OK).json(apiResponse.build());
    }

    apiResponse
      .setStatusCode(HttpStatus.INTERNAL_SERVER_ERROR)
      .setData(false)
      .setMessage('Failed to update page access token');
    return res.status(HttpStatus.INTERNAL_SERVER_ERROR).json(apiResponse.build());
  }

  @Patch(':id/app-secret')
  @Audit('update-credentials', 'messenger')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async updateAppSecret(
    @CurrentUser() currUser: UserPayload,
    @Param('id') id: string,
    @Body() body: UpdateAppSecretDto,
    @Res() res: Response,
  ): Promise<Response<ApiResponse<boolean>>> {
    const apiResponse = new ApiResponseBuilder<boolean>();
    const config = await this.findOwnedConfig(currUser.organizationId, id);
    if (!config) {
      return this.configNotFound(res);
    }
    const ownership = await this.checkOwnership(
      res,
      { pageId: config.pageId, appSecret: body.appSecret },
      config,
    );
    if (ownership) return ownership;
    const success = await this.messengerConfigService.updateAppSecret(id, body.appSecret);
    if (success) {
      apiResponse
        .setStatusCode(HttpStatus.OK)
        .setData(true)
        .setMessage('Messenger app secret updated');
      return res.status(HttpStatus.OK).json(apiResponse.build());
    }

    apiResponse
      .setStatusCode(HttpStatus.INTERNAL_SERVER_ERROR)
      .setData(false)
      .setMessage('Failed to update app secret');
    return res.status(HttpStatus.INTERNAL_SERVER_ERROR).json(apiResponse.build());
  }

  // ─── Propiedad por organización ───────────────────────────────────────

  /**
   * El id de la config llega en la URL, así que ninguna ruta debe tocar la fila sin antes
   * confirmar que es de la organización de quien llama. Una fila ajena se contesta igual que
   * una inexistente (404), para no confirmar que el id existe.
   */
  private async findOwnedConfig(
    organizationId: string,
    configId: string,
  ): Promise<MessengerConfig | null> {
    const config = await this.messengerConfigService.getMessengerConfigById(configId);
    return config?.organizationId === organizationId ? config : null;
  }

  /**
   * Corre la prueba de propiedad y, si falla, contesta 400 con el motivo. Devuelve la respuesta
   * ya enviada para que el handler la regrese, o `null` si las credenciales son de la página.
   */
  private async checkOwnership(
    res: Response,
    input: { pageId: string; pageAccessToken?: string; appSecret?: string },
    current?: MessengerConfig,
  ): Promise<Response | null> {
    try {
      await this.messengerConfigService.assertCredentialsOwnPage(input, current);
      return null;
    } catch (error) {
      if (!(error instanceof BadRequestException)) throw error;
      const apiResponse = new ApiResponseBuilder<boolean>()
        .setStatusCode(HttpStatus.BAD_REQUEST)
        .setData(false)
        .setMessage(error.message);
      return res.status(HttpStatus.BAD_REQUEST).json(apiResponse.build());
    }
  }

  private configNotFound(res: Response): Response {
    const apiResponse = new ApiResponseBuilder<boolean>()
      .setStatusCode(HttpStatus.NOT_FOUND)
      .setData(false)
      .setMessage('Messenger config not found');
    return res.status(HttpStatus.NOT_FOUND).json(apiResponse.build());
  }
}
