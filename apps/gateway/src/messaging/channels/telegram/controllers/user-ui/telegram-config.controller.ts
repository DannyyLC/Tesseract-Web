import { WorkflowsService } from '@/automation/workflows/workflows.service';
import { CurrentUser } from '@/identity/auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '@/identity/auth/guards/jwt-auth.guard';
import { EndUsersService } from '@/identity/end-users/end-users.service';
import { ConversationsService } from '@/messaging/conversations/conversations.service';
import { UserPayload } from '@/platform/common/types/jwt-payload.type';
import { telegramExternalId } from '@/platform/common/utils/telegram-external-id';
import { CloudTasksService } from '@/platform/tasks/cloud-tasks.service';
import { WebhookDedupService } from '@/platform/webhooks/webhook-dedup.service';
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
  Res,
  UseGuards,
} from '@nestjs/common';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import { ApiResponse, ApiResponseBuilder, UserRole } from '@tesseract/types';
import { ChatRole, TelegramConfig } from '@tesseract/database';
import { Response } from 'express';
import { WINSTON_MODULE_PROVIDER } from 'nest-winston';
import { Logger } from 'winston';
import { RolesGuard } from '@/identity/auth/guards/roles.guard';
import { Roles } from '@/identity/auth/decorators/roles.decorator';
import { CreateTelegramConfigDto, SetTelegramActiveDto, UpdateTelegramConfigDto } from '../../dto';
import { TelegramMessage, TelegramUpdate } from '../../dto/telegram-inbound-event.dto';
import { interpretTelegramMessage, telegramTranscriptOf } from '../../telegram-message-interpreter';
import { PublicTelegramConfig, toPublicTelegramConfig } from '../../telegram-config.presenter';
import { TelegramConfigService } from '../../telegram-config.service';
import { TELEGRAM_WINDOW_SECONDS, TelegramMessageQueueService } from '../../telegram-message-queue.service';
import {
  TELEGRAM_TASK_PREFIX,
  TELEGRAM_WORKER_PATH,
  WEBHOOK_PROVIDER_TELEGRAM,
} from '../../telegram-worker.constants';
import { Audit, IS_ACTIVE_TOGGLE } from '@/platform/audit/audit.decorator';

const INVALID_SECRET_ERROR = 'Secreto inválido en webhook de Telegram';

@Controller('telegram-config')
export class TelegramConfigController {
  constructor(
    private readonly telegramConfigService: TelegramConfigService,
    @Inject(WINSTON_MODULE_PROVIDER) private readonly logger: Logger,
    private readonly telegramMessageQueueService: TelegramMessageQueueService,
    private readonly cloudTasks: CloudTasksService,
    private readonly webhookDedup: WebhookDedupService,
    private readonly workflowsService: WorkflowsService,
    private readonly conversationsService: ConversationsService,
    private readonly endUsersService: EndUsersService,
  ) {}

  // ─── Webhook ──────────────────────────────────────────────────────────

  /**
   * Webhook de mensajes entrantes de Telegram.
   *
   * A diferencia de Meta, Telegram manda un `Update` por request (nunca un lote) y no
   * incluye ningún identificador de cuenta en el body: por eso el bot se resuelve por
   * el `:configId` de la URL, que es con la que se registró `setWebhook` para ese bot
   * (ver `TelegramConfigService.registerWebhook`). El id es público (viaja en la URL
   * que Telegram ya conoce), así que lo único que autentica la entrega es el header
   * `X-Telegram-Bot-Api-Secret-Token`, verificado ANTES de tocar la base de datos o
   * decidir nada sobre el payload.
   *
   * Sigue el mismo contrato que WhatsApp/Messenger: este handler solo acusa recibo
   * —deduplica, guarda el mensaje en la ventana de agregación y encola una tarea—, todo
   * dentro del ciclo de la request. El trabajo pesado (ejecución del workflow,
   * respuesta) vive en `TelegramWorkerController`.
   *
   * El ThrottlerGuard global no aplica: Telegram entrega desde un rango fijo de IPs
   * propias, así que una ráfaga normal de mensajes compartiría un solo bucket y se
   * llevaría 429. Lo que protege este endpoint es el secreto del webhook y la
   * deduplicación, no un límite por IP.
   */
  @SkipThrottle()
  @Post('webhook/:configId')
  async handleWebhook(
    @Param('configId') configId: string,
    @Body() update: TelegramUpdate,
    @Res() res: Response,
    @Headers('x-telegram-bot-api-secret-token') secretHeader: string | undefined,
  ) {
    const config = await this.telegramConfigService.getTelegramConfigById(configId);
    if (!config) {
      // 200 para que Telegram no reintente para siempre contra un bot ya borrado.
      this.logger.warn('No Telegram config found for webhook', { configId });
      return res.status(HttpStatus.OK).send({ received: true, ignored: 'unknown-config' });
    }

    const secretValid = await this.telegramConfigService.verifyWebhookSecret(
      config,
      secretHeader ?? '',
    );
    if (!secretValid) {
      this.logger.warn(`Secreto inválido en webhook de Telegram para el bot ${configId}`);
      if (
        config.connectionStatus !== 'DISCONNECTED' ||
        config.connectionError !== INVALID_SECRET_ERROR
      ) {
        await this.telegramConfigService.updateConnectionStatus(configId, 'DISCONNECTED');
        await this.telegramConfigService.updateConnectionError(configId, INVALID_SECRET_ERROR);
      }
      return res.status(HttpStatus.UNAUTHORIZED).send({ received: false });
    }

    const message = update?.message;
    if (!message) {
      // `edited_message` u otro update no suscrito (solo se pide `['message']` al
      // registrar). No son mensajes nuevos; se descartan.
      return res.status(HttpStatus.OK).send({ received: true, ignored: 'no-message' });
    }

    const messageId = String(message.message_id);

    try {
      const result = await this.scheduleMessage(config, update, message);
      return res.status(HttpStatus.OK).send(result);
    } catch (error) {
      await this.webhookDedup.release(WEBHOOK_PROVIDER_TELEGRAM, this.dedupKey(configId, update));

      this.logger.error('No se pudo encolar el mensaje de Telegram', {
        configId,
        messageId,
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });

      return res.status(HttpStatus.INTERNAL_SERVER_ERROR).send({ received: false });
    }
  }

  /** `update_id` es secuencial y único por bot; se prefija con el id de la fila porque
   *  cada bot lleva su propia secuencia y dos bots pueden repetir el mismo número. */
  private dedupKey(configId: string, update: TelegramUpdate): string {
    return `${configId}:${update.update_id}`;
  }

  /**
   * Deduplica, valida la config y agenda el procesamiento de un mensaje.
   *
   * Devuelve el detalle de lo que pasó con ese mensaje. Lanza solo ante fallos
   * transitorios (base de datos, Redis, Cloud Tasks), que son los que sí ameritan que
   * Telegram reintente.
   */
  private async scheduleMessage(
    config: TelegramConfig,
    update: TelegramUpdate,
    message: TelegramMessage,
  ): Promise<Record<string, unknown>> {
    const configId = config.id;
    const chatId = String(message.chat.id);
    const messageId = String(message.message_id);

    // Deduplicación: Telegram reintenta, y reprocesar dispara el workflow dos veces (y
    // con él, el cobro de créditos al tenant).
    const isNew = await this.webhookDedup.claim(
      WEBHOOK_PROVIDER_TELEGRAM,
      this.dedupKey(configId, update),
      this.rawMessageType(message),
    );
    if (!isNew) {
      this.logger.warn(`Mensaje de Telegram ${this.dedupKey(configId, update)} duplicado, se omite`);
      return { messageId, duplicate: true };
    }

    if (!config.isActive) {
      this.logger.warn(`Received message for inactive Telegram config: ${configId}`);
      return { messageId, ignored: 'inactive-config' };
    }

    // Un bot que un super admin no ha aprobado no es todavía de nadie: sus mensajes no
    // se entregan a la organización que lo registró (ver `approvedAt` en schema.prisma).
    if (!config.approvedAt) {
      this.logger.warn(`Received message for unapproved Telegram config: ${configId}`);
      return { messageId, ignored: 'unapproved-config' };
    }

    if (!config.defaultWorkflowId) {
      this.logger.warn(`Received message for Telegram config with no associated workflow: ${configId}`);
      return { messageId, ignored: 'no-workflow' };
    }

    // Lista negra, ANTES de resolver el workflow — mismo orden y mismo porqué que
    // WhatsApp/Messenger: con el flujo apagado la rama de abajo registra el mensaje, y
    // si la comprobación fuera después, un contacto bloqueado empezaría a acumular
    // mensajes guardados cada vez que alguien apague el workflow.
    const isBlocked = await this.endUsersService.isBlocked(config.organizationId, {
      externalId: telegramExternalId(configId, chatId),
    });
    if (isBlocked) {
      this.logger.info('Mensaje de contacto bloqueado, se descarta', {
        organizationId: config.organizationId,
        configId,
        chatId,
        messageId,
      });
      return { messageId, ignored: 'blocked-contact' };
    }

    // Un workflow borrado (o de otra organización) no tiene a dónde rutear. No es
    // transitorio: reintentar no lo resucita, así que se corta aquí en vez de caer al
    // catch, devolver 500 y dejar a Telegram reintentando contra una config rota.
    const workflow = await this.workflowsService.getRoutingState(
      config.organizationId,
      config.defaultWorkflowId,
    );
    if (!workflow) {
      this.logger.warn(
        `Received message for Telegram config with missing workflow: ${config.defaultWorkflowId}`,
      );
      return { messageId, ignored: 'missing-workflow' };
    }

    // Con el flujo apagado nadie más lleva la conversación al día: se registra el
    // mensaje para que el historial no se quede corto.
    if (!workflow.isActive) {
      await this.recordMessageOutsideFlow(config, chatId, message);
      this.logger.warn(
        `Received message for Telegram config with inactive workflow: ${config.defaultWorkflowId}`,
      );
      return { messageId, ignored: 'inactive-workflow' };
    }

    // Telegram no tiene equivalente a los "echoes" de WhatsApp/Messenger (coexistencia
    // con la app oficial): el bot es la única identidad que manda desde esta cuenta, así
    // que todo mensaje entrante es del cliente y no hace falta esa rama.

    const bufferedAt = Date.now();
    const windowId = this.telegramMessageQueueService.buildWindowId(bufferedAt);

    await this.telegramMessageQueueService.bufferMessage(config.organizationId, configId, chatId, {
      messageId,
      sendTime: new Date(message.date * 1000).toISOString(),
      bufferedAt,
      event: {
        telegramConfigId: configId,
        chatId,
        updateId: String(update.update_id),
        messageId,
        timestamp: message.date * 1000,
        message,
      },
    });

    // El nombre de la tarea es determinista por ventana, así que el segundo y tercer
    // mensaje de la misma ráfaga no agendan nada nuevo: Cloud Tasks rechaza el nombre
    // repetido.
    await this.cloudTasks.enqueue({
      path: TELEGRAM_WORKER_PATH,
      delaySeconds: TELEGRAM_WINDOW_SECONDS,
      taskId: [
        TELEGRAM_TASK_PREFIX,
        CloudTasksService.sanitizeIdPart(config.organizationId),
        CloudTasksService.sanitizeIdPart(configId),
        CloudTasksService.sanitizeIdPart(chatId),
        windowId,
      ].join('-'),
      payload: { organizationId: config.organizationId, telegramConfigId: configId, chatId, windowId, windowStartedAt: bufferedAt },
    });

    return { messageId, scheduled: true, windowId };
  }

  /** `type` del mensaje tal como lo entiende la deduplicación (igual que `EBMessageType`). */
  private rawMessageType(message: TelegramMessage): string {
    if (message.text) return 'text';
    if (message.photo?.length) return 'image';
    if (message.video) return 'video';
    if (message.document) return 'document';
    return 'unsupported';
  }

  /**
   * Deja constancia en la conversación de un mensaje que el flujo no va a procesar
   * porque está apagado. Análogo a `recordMessageOutsideFlow` de
   * `WhatsappConfigController`, sin la rama de eco: Telegram no tiene una.
   */
  private async recordMessageOutsideFlow(
    config: TelegramConfig,
    chatId: string,
    message: TelegramMessage,
  ): Promise<void> {
    if (!config.defaultWorkflowId) return;

    const { mediaPolicy } = await this.workflowsService.getChannelPolicy(
      config.organizationId,
      config.defaultWorkflowId,
    );
    const content = telegramTranscriptOf(interpretTelegramMessage(message, mediaPolicy));
    if (!content) {
      this.logger.warn(`Telegram message without text for config ${config.id}, it's skipped`);
      return;
    }

    const conversation = await this.conversationsService.findOrCreateConversationFromTelegramMessage(
      config.defaultWorkflowId,
      config.id,
      chatId,
      message.from ? this.displayNameOf(message.from) : undefined,
    );

    await this.conversationsService.addMessage(conversation.id, ChatRole.USER, content, {
      source: 'telegram_message',
    });
  }

  private displayNameOf(from: { first_name?: string; last_name?: string; username?: string }): string | undefined {
    const name = [from.first_name, from.last_name].filter(Boolean).join(' ').trim();
    return name || from.username || undefined;
  }

  // ─── Config CRUD ──────────────────────────────────────────────────────

  @Post('create-config')
  @Audit('create', 'telegram-config')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async createConfig(
    @CurrentUser() currUser: UserPayload,
    @Body() body: CreateTelegramConfigDto,
    @Res() res: Response,
  ): Promise<Response<ApiResponse<{ id: string } | null>>> {
    // Devuelve el id para que la pantalla pueda registrar el webhook sin otra consulta.
    const apiResponse = new ApiResponseBuilder<{ id: string } | null>();

    if (body.workflowId) {
      const workflow = await this.workflowsService.getRoutingState(
        currUser.organizationId,
        body.workflowId,
      );
      if (!workflow) {
        apiResponse
          .setStatusCode(HttpStatus.BAD_REQUEST)
          .setData(null)
          .setMessage('Workflow not found in this organization');
        return res.status(HttpStatus.BAD_REQUEST).json(apiResponse.build());
      }
    }

    try {
      const record = await this.telegramConfigService.createRecord(
        currUser.organizationId,
        body.workflowId,
        body.botToken,
        { displayName: body.displayName, description: body.description },
      );
      // Nace pendiente: no recibe ni envía nada hasta que un super admin lo aprueba.
      await this.telegramConfigService.notifyBotRequested(record, currUser);
      apiResponse
        .setStatusCode(HttpStatus.CREATED)
        .setData({ id: record.id })
        .setMessage('Telegram bot requested; pending approval');
      return res.status(HttpStatus.CREATED).json(apiResponse.build());
    } catch (error) {
      if (error instanceof BadRequestException) {
        apiResponse.setStatusCode(HttpStatus.BAD_REQUEST).setData(null).setMessage(error.message);
        return res.status(HttpStatus.BAD_REQUEST).json(apiResponse.build());
      }
      this.logger.error('Error creating Telegram config:', error);
      apiResponse
        .setStatusCode(HttpStatus.INTERNAL_SERVER_ERROR)
        .setData(null)
        .setMessage('Failed to create Telegram config');
      return res.status(HttpStatus.INTERNAL_SERVER_ERROR).json(apiResponse.build());
    }
  }

  @Delete(':id')
  @Audit('delete', 'telegram-config')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async deleteConfig(
    @CurrentUser() currUser: UserPayload,
    @Param('id') id: string,
    @Res() res: Response,
  ): Promise<Response<ApiResponse<boolean>>> {
    const apiResponse = new ApiResponseBuilder<boolean>();
    const config = await this.findOwnedConfig(currUser.organizationId, id);
    if (!config) {
      return this.configNotFound(res);
    }
    const deleted = await this.telegramConfigService.deleteRecordAndWebhook(config);
    if (deleted) {
      apiResponse.setStatusCode(HttpStatus.OK).setData(true).setMessage('Telegram config deleted successfully');
      return res.status(HttpStatus.OK).json(apiResponse.build());
    }

    apiResponse
      .setStatusCode(HttpStatus.INTERNAL_SERVER_ERROR)
      .setData(false)
      .setMessage('Failed to delete Telegram config');
    return res.status(HttpStatus.INTERNAL_SERVER_ERROR).json(apiResponse.build());
  }

  @Get('list/:workflowId')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.VIEWER)
  async listConfigsByOrgAndWorkflow(
    @CurrentUser() currUser: UserPayload,
    @Param('workflowId') workflowId: string,
    @Res() res: Response,
  ): Promise<Response<ApiResponse<PublicTelegramConfig[]>>> {
    const apiResponse = new ApiResponseBuilder<PublicTelegramConfig[]>();
    const records = await this.telegramConfigService.getConfigsByOrganizationAndWorkflow(
      currUser.organizationId,
      workflowId,
    );
    apiResponse
      .setStatusCode(HttpStatus.OK)
      .setData(records.map(toPublicTelegramConfig))
      .setMessage('Telegram configs retrieved');
    return res.status(HttpStatus.OK).json(apiResponse.build());
  }

  @Patch(':id')
  @Audit('update', 'telegram-config')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async updateConfig(
    @CurrentUser() currUser: UserPayload,
    @Param('id') id: string,
    @Body() body: UpdateTelegramConfigDto,
    @Res() res: Response,
  ): Promise<Response<ApiResponse<boolean>>> {
    const apiResponse = new ApiResponseBuilder<boolean>();

    if (!(await this.findOwnedConfig(currUser.organizationId, id))) {
      return this.configNotFound(res);
    }

    if (body.workflowId) {
      const workflow = await this.workflowsService
        .findOne(currUser.organizationId, body.workflowId)
        .catch(() => null);
      if (!workflow) {
        apiResponse
          .setStatusCode(HttpStatus.BAD_REQUEST)
          .setData(false)
          .setMessage('Workflow not found in this organization');
        return res.status(HttpStatus.BAD_REQUEST).json(apiResponse.build());
      }
    }

    const success = await this.telegramConfigService.updateConfig(id, body, {
      requireReapprovalOnBotChange: true,
    });
    if (success) {
      apiResponse.setStatusCode(HttpStatus.OK).setData(true).setMessage('Telegram config updated successfully');
      return res.status(HttpStatus.OK).json(apiResponse.build());
    }

    apiResponse
      .setStatusCode(HttpStatus.INTERNAL_SERVER_ERROR)
      .setData(false)
      .setMessage('Failed to update Telegram config');
    return res.status(HttpStatus.INTERNAL_SERVER_ERROR).json(apiResponse.build());
  }

  @Patch(':id/isActive')
  @Audit('update', 'telegram-config', { toggle: IS_ACTIVE_TOGGLE })
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async setIsActive(
    @CurrentUser() currUser: UserPayload,
    @Param('id') id: string,
    @Body() { isActive }: SetTelegramActiveDto,
    @Res() res: Response,
  ): Promise<Response<ApiResponse<boolean>>> {
    const apiResponse = new ApiResponseBuilder<boolean>();
    if (!(await this.findOwnedConfig(currUser.organizationId, id))) {
      return this.configNotFound(res);
    }
    const success = await this.telegramConfigService.updateIsActive(id, isActive);
    if (success) {
      apiResponse.setStatusCode(HttpStatus.OK).setData(true).setMessage(`Telegram config isActive set to ${isActive}`);
      return res.status(HttpStatus.OK).json(apiResponse.build());
    }

    apiResponse
      .setStatusCode(HttpStatus.INTERNAL_SERVER_ERROR)
      .setData(false)
      .setMessage('Failed to update isActive status');
    return res.status(HttpStatus.INTERNAL_SERVER_ERROR).json(apiResponse.build());
  }

  // ─── Webhook register / unregister ────────────────────────────────────

  // Cada llamada rota el secreto del webhook y consume la cuota de la Bot API.
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @Post(':id/webhook/register')
  @Audit('register-webhook', 'telegram-config')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async registerWebhook(
    @CurrentUser() currUser: UserPayload,
    @Param('id') id: string,
    @Res() res: Response,
  ): Promise<Response<ApiResponse<{ webhookUrl: string } | boolean>>> {
    const config = await this.findOwnedConfig(currUser.organizationId, id);
    if (!config) {
      return this.configNotFound(res);
    }

    const apiResponse = new ApiResponseBuilder<{ webhookUrl: string } | boolean>();
    try {
      const result = await this.telegramConfigService.registerWebhook(config);
      apiResponse.setStatusCode(HttpStatus.OK).setData(result).setMessage('Webhook registered');
      return res.status(HttpStatus.OK).json(apiResponse.build());
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`No se pudo registrar el webhook del bot ${id}: ${message}`);
      await this.telegramConfigService.updateConnectionError(id, message);
      apiResponse
        .setStatusCode(HttpStatus.BAD_REQUEST)
        .setData(false)
        .setMessage(`No se pudo registrar el webhook: ${message}`);
      return res.status(HttpStatus.BAD_REQUEST).json(apiResponse.build());
    }
  }

  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @Delete(':id/webhook')
  @Audit('unregister-webhook', 'telegram-config')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async unregisterWebhook(
    @CurrentUser() currUser: UserPayload,
    @Param('id') id: string,
    @Res() res: Response,
  ): Promise<Response<ApiResponse<boolean>>> {
    const config = await this.findOwnedConfig(currUser.organizationId, id);
    if (!config) {
      return this.configNotFound(res);
    }

    const apiResponse = new ApiResponseBuilder<boolean>();
    try {
      await this.telegramConfigService.unregisterWebhook(config);
      apiResponse.setStatusCode(HttpStatus.OK).setData(true).setMessage('Webhook unregistered');
      return res.status(HttpStatus.OK).json(apiResponse.build());
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`No se pudo borrar el webhook del bot ${id}: ${message}`);
      apiResponse
        .setStatusCode(HttpStatus.BAD_REQUEST)
        .setData(false)
        .setMessage(`No se pudo borrar el webhook: ${message}`);
      return res.status(HttpStatus.BAD_REQUEST).json(apiResponse.build());
    }
  }

  // ─── Propiedad por organización ───────────────────────────────────────

  /**
   * El id de la config llega en la URL, así que ninguna ruta debe tocar la fila sin
   * antes confirmar que es de la organización de quien llama. Una fila ajena se
   * contesta igual que una inexistente (404), para no confirmar que el id existe.
   */
  private async findOwnedConfig(organizationId: string, configId: string): Promise<TelegramConfig | null> {
    const config = await this.telegramConfigService.getTelegramConfigById(configId);
    return config?.organizationId === organizationId ? config : null;
  }

  private configNotFound(res: Response): Response {
    const apiResponse = new ApiResponseBuilder<boolean>()
      .setStatusCode(HttpStatus.NOT_FOUND)
      .setData(false)
      .setMessage('Telegram config not found');
    return res.status(HttpStatus.NOT_FOUND).json(apiResponse.build());
  }
}
