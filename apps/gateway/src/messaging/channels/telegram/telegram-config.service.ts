import { HttpService } from '@nestjs/axios';
import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { ChatRole, TelegramConfig, TelegramConnectionStatus } from '@tesseract/database';
import { JsonObject } from '@prisma/client/runtime/client';
import { isAxiosError } from 'axios';
import * as crypto from 'crypto';
import { WINSTON_MODULE_PROVIDER } from 'nest-winston';
import { firstValueFrom } from 'rxjs';
import { Logger } from 'winston';
import { KmsService } from '@/automation/tools/core/kms.service';
import { ConversationsService } from '@/messaging/conversations/conversations.service';
import {
  PostTurnAction,
  PostTurnActionHandler,
  runPostTurnActions,
} from '@/messaging/post-turn-actions';
import { EmailService } from '@/messaging/notifications/email/email.service';
import { GoogleDriveService } from '@/platform/cloud/google-drive/google-drive.service';
import { PrismaService } from '@/platform/database/prisma.service';
import { toText } from '@/platform/common/utils/to-text';
import { httpErrorDetail } from '@/platform/common/utils/error-message';

const TELEGRAM_API_BASE = process.env.TELEGRAM_API_BASE ?? 'https://api.telegram.org';

/**
 * Tope de `sendMessage`. Un texto más largo se rechaza entero, así que se parte antes
 * de enviarlo en vez de perder la respuesta.
 * https://core.telegram.org/bots/api#sendmessage
 */
const TELEGRAM_MAX_TEXT_LENGTH = 4096;

/** Forma común de cualquier respuesta de la Bot API. */
interface TelegramApiResponse<T> {
  ok: boolean;
  result?: T;
  error_code?: number;
  description?: string;
}

interface TelegramUser {
  id: number;
  username?: string;
  first_name?: string;
}

@Injectable()
export class TelegramConfigService {
  constructor(
    private readonly prismaService: PrismaService,
    private readonly httpService: HttpService,
    private readonly kmsService: KmsService,
    private readonly driveService: GoogleDriveService,
    private readonly conversationsService: ConversationsService,
    @Inject(WINSTON_MODULE_PROVIDER) private readonly logger: Logger,
    private readonly emailService: EmailService,
  ) {}

  // ─── Bot API ───────────────────────────────────────────────────────────

  /**
   * Llama un método de la Bot API y devuelve `result`. Lanza con la `description` que
   * manda Telegram si `ok` viene en `false` (token revocado, chat bloqueado, parámetro
   * inválido...): es un mensaje pensado para mostrarse, no un código a interpretar.
   */
  private async callBotApi<T>(
    botToken: string,
    method: string,
    body?: Record<string, unknown>,
  ): Promise<T> {
    let data: TelegramApiResponse<T>;
    try {
      ({ data } = await firstValueFrom(
        this.httpService.post<TelegramApiResponse<T>>(
          `${TELEGRAM_API_BASE}/bot${botToken}/${method}`,
          body ?? {},
        ),
      ));
    } catch (error) {
      throw this.withoutToken(error, botToken, method);
    }

    if (!data.ok) {
      throw new Error(data.description ?? `Telegram rechazó ${method}`);
    }

    return data.result as T;
  }

  /**
   * El token viaja en la URL de la Bot API, y un error de axios la lleva dentro (`config.url`,
   * `request.path`): loguearlo o guardar su mensaje filtraría la credencial a los logs y a
   * `connectionError`, que la API sí devuelve. Se relanza un error nuevo, sin esas
   * referencias, con el motivo que dio Telegram.
   */
  private withoutToken(error: unknown, botToken: string, method: string): Error {
    if (isAxiosError<{ description?: string }>(error)) {
      const reason = error.response?.data?.description ?? error.message;
      return new Error(reason.split(botToken).join('[token]') || `Telegram rechazó ${method}`);
    }
    const message = error instanceof Error ? error.message : String(error);
    return new Error(message.split(botToken).join('[token]'));
  }

  /**
   * Comprueba que el token sea válido y vivo, y devuelve el `username` del bot para
   * mostrarlo en el panel. Es la prueba de propiedad: a diferencia de Messenger (donde
   * cualquiera puede pegar el pageId de otro), aquí basta con que el token funcione —
   * solo quien lo generó en BotFather lo tiene.
   *
   * @throws BadRequestException con un mensaje que se puede mostrar tal cual en el formulario.
   */
  async assertBotTokenIsValid(botToken: string): Promise<TelegramUser> {
    const trimmed = botToken.trim();
    if (!trimmed) {
      throw new BadRequestException('El token del bot es obligatorio');
    }

    try {
      return await this.callBotApi<TelegramUser>(trimmed, 'getMe');
    } catch (error) {
      this.logger.error(`Telegram: getMe rechazó el token: ${httpErrorDetail(error)}`);
      throw new BadRequestException(
        `Telegram rechazó el token del bot${this.telegramReason(error)}`,
      );
    }
  }

  private telegramReason(error: unknown): string {
    if (error instanceof Error && error.message) return `: ${error.message}`;
    if (isAxiosError<{ description?: string }>(error)) {
      const description = error.response?.data?.description;
      if (description) return `: ${description}`;
    }
    return '';
  }

  // ─── Config lookup ────────────────────────────────────────────────────

  async getTelegramConfigById(id: string): Promise<TelegramConfig | null> {
    try {
      return await this.prismaService.telegramConfig.findUnique({ where: { id } });
    } catch (error) {
      this.logger.error('Error fetching Telegram config by ID:', error);
      return null;
    }
  }

  // ─── Config CRUD ──────────────────────────────────────────────────────

  /**
   * @param approved `true` solo desde el panel de super admin. El alta que hace el cliente
   * nace pendiente (`approvedAt` NULL) y no recibe ni envía nada hasta que un super admin la
   * aprueba — mismo criterio que `WhatsAppConfig.approvedAt`.
   */
  async createRecord(
    organizationId: string,
    workflowId: string | undefined,
    botToken: string,
    presentation?: { displayName?: string; description?: string },
    approved = false,
  ): Promise<TelegramConfig> {
    const bot = await this.assertBotTokenIsValid(botToken);

    return this.prismaService.telegramConfig.create({
      data: {
        organizationId,
        defaultWorkflowId: workflowId,
        botUsername: bot.username,
        botToken: await this.kmsService.encrypt(botToken.trim()),
        displayName: presentation?.displayName?.trim() || undefined,
        description: presentation?.description?.trim() || undefined,
        isActive: true,
        approvedAt: approved ? new Date() : null,
      },
    });
  }

  async deleteRecord(configId: string): Promise<boolean> {
    try {
      await this.prismaService.telegramConfig.delete({ where: { id: configId } });
      return true;
    } catch (error) {
      this.logger.error('Error deleting Telegram config record:', error);
      return false;
    }
  }

  /**
   * Borra el bot y, antes, su webhook en Telegram: sin eso Telegram sigue entregando
   * updates a una URL cuya fila ya no existe. De mejor esfuerzo: un token revocado o una
   * caída de Telegram no deben impedir que se elimine el bot.
   */
  async deleteRecordAndWebhook(config: TelegramConfig): Promise<boolean> {
    if (config.webhookUrl) {
      try {
        await this.unregisterWebhook(config);
      } catch (error) {
        this.logger.warn(
          `No se pudo borrar el webhook del bot ${config.id} antes de eliminarlo: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    return this.deleteRecord(config.id);
  }

  async getConfigsByOrganization(organizationId: string): Promise<TelegramConfig[]> {
    try {
      return await this.prismaService.telegramConfig.findMany({
        where: { organizationId },
        orderBy: { createdAt: 'desc' },
      });
    } catch (error) {
      this.logger.error('Error fetching Telegram configs by organization:', error);
      return [];
    }
  }

  async getConfigsByOrganizationAndWorkflow(
    organizationId: string,
    workflowId: string,
  ): Promise<TelegramConfig[]> {
    try {
      return await this.prismaService.telegramConfig.findMany({
        where: { organizationId, defaultWorkflowId: workflowId },
        orderBy: { createdAt: 'desc' },
      });
    } catch (error) {
      this.logger.error('Error fetching Telegram configs by organization and workflow:', error);
      return [];
    }
  }

  /**
   * Edita un bot desde la pantalla de configuración del canal.
   *
   * Solo se escribe lo que llegó; un campo ausente se queda como estaba. Si llega
   * `botToken`, se revalida contra `getMe` (igual que al crear) y `botUsername` se
   * refresca con lo que Telegram responda — rotar el token no debe dejar un username
   * obsoleto en el panel.
   */
  async updateConfig(
    configId: string,
    fields: {
      displayName?: string;
      description?: string;
      workflowId?: string | null;
      botToken?: string;
    },
    options: { requireReapprovalOnBotChange?: boolean } = {},
  ): Promise<boolean> {
    try {
      let reregisterWebhook = false;
      const data: {
        displayName?: string | null;
        description?: string | null;
        defaultWorkflowId?: string | null;
        botUsername?: string;
        botToken?: string;
        approvedAt?: null;
        webhookUrl?: string | null;
        webhookSecretToken?: string | null;
        connectionStatus?: TelegramConnectionStatus;
      } = {};

      if (fields.displayName !== undefined) {
        data.displayName = fields.displayName.trim() || null;
      }

      if (fields.description !== undefined) {
        data.description = fields.description.trim() || null;
      }

      if (fields.workflowId !== undefined) {
        data.defaultWorkflowId = fields.workflowId;
      }

      const trimmedToken = fields.botToken?.trim();
      if (trimmedToken) {
        const bot = await this.assertBotTokenIsValid(trimmedToken);
        data.botUsername = bot.username;
        data.botToken = await this.kmsService.encrypt(trimmedToken);

        // Rotar el token del MISMO bot no toca su webhook (vive en Telegram, ligado al bot).
        // Cambiarlo por el de OTRO bot sí: el webhook viejo seguiría entregando mensajes al
        // bot anterior y el nuevo nacería sin ninguno.
        const current = await this.getTelegramConfigById(configId);
        const isDifferentBot = (current?.botUsername ?? null) !== (bot.username ?? null);

        // La aprobación del super admin avala UN bot. Si el cliente lo cambia por otro, esa
        // aprobación ya no aplica: vuelve a pendiente hasta que se revise el nuevo.
        if (isDifferentBot && options.requireReapprovalOnBotChange) {
          data.approvedAt = null;
        }

        if (isDifferentBot && current?.webhookUrl) {
          await this.dropWebhookOfReplacedBot(current);
          data.webhookUrl = null;
          data.webhookSecretToken = null;
          data.connectionStatus = TelegramConnectionStatus.DISCONNECTED;
          reregisterWebhook = true;
        }
      }

      if (Object.keys(data).length === 0) return true;

      const updated = await this.prismaService.telegramConfig.update({ where: { id: configId }, data });
      if (reregisterWebhook) await this.reregisterWebhook(updated);
      return true;
    } catch (error) {
      this.logger.error('Error updating Telegram config:', error);
      return false;
    }
  }

  /**
   * Borra el webhook que el bot reemplazado tenía en Telegram, con SU token (el nuevo no
   * tiene permiso sobre ese bot). De mejor esfuerzo: si el token viejo ya está revocado no
   * hay nada que borrar y no debe impedir el cambio.
   */
  private async dropWebhookOfReplacedBot(previous: TelegramConfig): Promise<void> {
    try {
      await this.callBotApi(await this.decryptBotToken(previous), 'deleteWebhook');
    } catch (error) {
      this.logger.warn(
        `No se pudo borrar el webhook del bot reemplazado en ${previous.id}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  /**
   * El workflow ya recibía mensajes por este canal, así que el bot nuevo queda conectado
   * sin pedirle otro paso al usuario. Si falla, el token ya se guardó: el error queda en
   * la fila y la tarjeta ofrece reintentar.
   */
  private async reregisterWebhook(config: TelegramConfig): Promise<void> {
    try {
      await this.registerWebhook(config);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`No se pudo registrar el webhook del bot nuevo en ${config.id}: ${message}`);
      await this.updateConnectionError(config.id, message);
    }
  }

  async updateIsActive(configId: string, isActive: boolean): Promise<boolean> {
    try {
      await this.prismaService.telegramConfig.update({ where: { id: configId }, data: { isActive } });
      return true;
    } catch (error) {
      this.logger.error('Error updating Telegram config isActive status:', error);
      return false;
    }
  }

  /** Marca el bot como verificado por un super admin. Idempotente: no pisa la fecha original. */
  async approve(configId: string): Promise<boolean> {
    try {
      await this.prismaService.telegramConfig.updateMany({
        where: { id: configId, approvedAt: null },
        data: { approvedAt: new Date() },
      });
      return true;
    } catch (error) {
      this.logger.error('Error approving Telegram config:', error);
      return false;
    }
  }

  async updateConnectionStatus(
    configId: string,
    connectionStatus: TelegramConnectionStatus,
  ): Promise<boolean> {
    try {
      await this.prismaService.telegramConfig.update({
        where: { id: configId },
        data: {
          connectionStatus,
          lastConnectedAt:
            connectionStatus === TelegramConnectionStatus.CONNECTED ? new Date() : undefined,
        },
      });
      return true;
    } catch (error) {
      this.logger.error('Error updating Telegram config connection status:', error);
      return false;
    }
  }

  async updateConnectionError(configId: string, connectionError: string): Promise<boolean> {
    try {
      await this.prismaService.telegramConfig.update({
        where: { id: configId },
        data: { connectionError },
      });
      return true;
    } catch (error) {
      this.logger.error('Error updating Telegram config connection error:', error);
      return false;
    }
  }

  /**
   * Avisa a soporte que un cliente pidió dar de alta un bot. Es la señal para que un
   * super admin lo revise y lo apruebe desde el panel. No lanza: si el correo falla, la
   * solicitud sigue viva y visible como pendiente en ese panel.
   */
  async notifyBotRequested(
    config: TelegramConfig,
    requester: { name: string; email: string },
  ): Promise<void> {
    try {
      const organization = await this.prismaService.organization.findUnique({
        where: { id: config.organizationId },
        select: { name: true },
      });
      const workflow = config.defaultWorkflowId
        ? await this.prismaService.workflow.findUnique({
            where: { id: config.defaultWorkflowId },
            select: { name: true },
          })
        : null;
      const now = new Date();
      const dateTime = `${now.toLocaleDateString('es-ES', {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
      })} a las ${now.toLocaleTimeString('es-ES')}`;

      const sent = await this.emailService.sendServiceRequestEmail(
        process.env.SMTP_EMAIL_FROM ?? 'no-reply@fractalops.com.mx',
        process.env.SUPPORT_EMAIL_TO ?? 'support@fractalops.com.mx',
        requester.email,
        requester.name,
        'Solicitud de alta de bot de Telegram',
        `Bot: @${config.botUsername ?? 'desconocido'} (${config.id})\n` +
          `Workflow: ${workflow?.name ?? 'sin asignar'} (${config.defaultWorkflowId ?? '-'})\n` +
          'Queda pendiente: apruébalo en el panel de super admin (Organizaciones → Canales) ' +
          'una vez confirmado que el bot es de esta organización.',
        organization?.name ?? 'Organización desconocida',
        config.organizationId,
        dateTime,
      );
      if (!sent) {
        this.logger.error(`No se pudo avisar a soporte del bot @${config.botUsername}`);
      }
    } catch (error) {
      this.logger.error('Error avisando a soporte de un bot nuevo:', error);
    }
  }

  // ─── Webhook register / unregister ────────────────────────────────────

  /**
   * Registra el webhook de este bot ante Telegram.
   *
   * A diferencia de Meta (donde la URL de callback se fija a mano en el panel de la
   * app y aplica a todos los números), cada bot de Telegram necesita su PROPIA llamada
   * a `setWebhook`, porque es lo único que le dice a Telegram a dónde entregar SUS
   * updates. La URL lleva el id de esta fila (`/telegram-config/webhook/:id`) porque el
   * body del update nunca trae un identificador de cuenta — ver el comentario de
   * `TelegramConfig` en schema.prisma.
   *
   * El `secret_token` se genera aquí, nunca lo elige el usuario: Telegram lo devuelve
   * tal cual en cada entrega (header `X-Telegram-Bot-Api-Secret-Token`) y es lo único
   * que distingue una entrega legítima de un POST cualquiera contra esa URL — que SÍ es
   * adivinable, es solo un uuid.
   */
  async registerWebhook(config: TelegramConfig): Promise<{ webhookUrl: string }> {
    const botToken = await this.decryptBotToken(config);
    const domainBaseUrl = (process.env.DOMAIN_BASE_URL ?? '').replace(/\/$/, '');
    if (!domainBaseUrl) {
      throw new Error('DOMAIN_BASE_URL no está configurado');
    }

    const secretToken = crypto.randomBytes(32).toString('hex');
    // `DOMAIN_BASE_URL` ya termina en el prefijo global `api` que fija `main.ts` (así lo
    // usan WhatsApp y el OAuth de tools), así que no se vuelve a añadir: con `/api/api`
    // la ruta no existe y Telegram nunca entregaría un mensaje.
    const webhookUrl = `${domainBaseUrl}/telegram-config/webhook/${config.id}`;

    await this.callBotApi(botToken, 'setWebhook', {
      url: webhookUrl,
      secret_token: secretToken,
      allowed_updates: ['message'],
    });

    await this.prismaService.telegramConfig.update({
      where: { id: config.id },
      data: {
        webhookUrl,
        webhookSecretToken: await this.kmsService.encrypt(secretToken),
        connectionStatus: TelegramConnectionStatus.CONNECTED,
        lastConnectedAt: new Date(),
        connectionError: null,
      },
    });

    return { webhookUrl };
  }

  /** Borra el webhook en Telegram y limpia lo guardado. El bot deja de recibir updates. */
  async unregisterWebhook(config: TelegramConfig): Promise<void> {
    const botToken = await this.decryptBotToken(config);
    await this.callBotApi(botToken, 'deleteWebhook');

    await this.prismaService.telegramConfig.update({
      where: { id: config.id },
      data: {
        webhookUrl: null,
        webhookSecretToken: null,
        connectionStatus: TelegramConnectionStatus.DISCONNECTED,
      },
    });
  }

  /**
   * Compara el header `X-Telegram-Bot-Api-Secret-Token` contra el secreto guardado.
   *
   * `false` si el webhook nunca se registró (no hay secreto que comparar) o si el
   * descifrado falla: ante la duda, se rechaza.
   */
  async verifyWebhookSecret(config: TelegramConfig, received: string): Promise<boolean> {
    if (!config.webhookSecretToken || !received) return false;

    try {
      const expected = await this.kmsService.decrypt(config.webhookSecretToken);
      return this.safeEquals(received, expected);
    } catch (error) {
      this.logger.error(
        `No se pudo descifrar el secreto del webhook del bot ${config.id}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return false;
    }
  }

  private async decryptBotToken(config: Pick<TelegramConfig, 'id' | 'botToken'>): Promise<string> {
    if (!config.botToken) {
      throw new Error(`TelegramConfig ${config.id} no tiene botToken`);
    }
    return this.kmsService.decrypt(config.botToken);
  }

  // ─── Outbound messaging ───────────────────────────────────────────────

  /** Envía un texto al chat. Se sanea a la sintaxis de Telegram y se parte en trozos. */
  async sendTextMessage(
    config: Pick<TelegramConfig, 'id' | 'botToken'>,
    chatId: string,
    message: string,
  ): Promise<void> {
    const botToken = await this.decryptBotToken(config);
    const sanitized = this.sanitizeOutput(message);

    for (const chunk of this.splitIntoChunks(sanitized, TELEGRAM_MAX_TEXT_LENGTH)) {
      await this.callBotApi(botToken, 'sendMessage', {
        chat_id: chatId,
        text: chunk,
        parse_mode: 'Markdown',
      });
    }
  }

  /**
   * Indicador de "escribiendo...". Telegram no tiene equivalente a la palomita azul de
   * WhatsApp (los bots no pueden marcar mensajes como leídos), así que esto es lo único
   * que hay como señal de vida mientras el agente piensa. Best-effort: no debe tumbar
   * el resto del turno.
   */
  async sendTypingIndicator(
    config: Pick<TelegramConfig, 'id' | 'botToken'>,
    chatId: string,
  ): Promise<void> {
    try {
      const botToken = await this.decryptBotToken(config);
      await this.callBotApi(botToken, 'sendChatAction', { chat_id: chatId, action: 'typing' });
    } catch (error) {
      this.logger.warn(`No se pudo mandar el "escribiendo..." a ${chatId}`, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** Envía un documento, foto o video por URL. Telegram descarga el archivo desde ahí. */
  async sendFile(
    config: Pick<TelegramConfig, 'id' | 'botToken'>,
    chatId: string,
    file: { type: 'image' | 'video' | 'document'; name: string; link: string },
  ): Promise<void> {
    const botToken = await this.decryptBotToken(config);
    const method = file.type === 'image' ? 'sendPhoto' : file.type === 'video' ? 'sendVideo' : 'sendDocument';
    const field = file.type === 'image' ? 'photo' : file.type;

    await this.callBotApi(botToken, method, { chat_id: chatId, [field]: file.link });
  }

  /** Manda imágenes por enlace, en orden. Una que falle se registra y no detiene a las demás. */
  async sendImageLinks(
    config: Pick<TelegramConfig, 'id' | 'botToken'>,
    chatId: string,
    files: { name: string; link: string }[],
  ): Promise<void> {
    for (const file of files) {
      try {
        await this.sendFile(config, chatId, { type: 'image', name: file.name, link: file.link });
      } catch (error) {
        this.logger.error(`Error enviando imagen ${file.name}: ${(error as Error).message}`);
      }
    }
  }

  // ─── Post-turn actions ────────────────────────────────────────────────

  /**
   * Ejecuta las acciones post-turno DECLARADAS en la config del workflow
   * (workflow.config.post_turn_actions). Gemelo de `MessengerConfigService` —ver ahí
   * el porqué—; sin comportamiento legacy que preservar.
   */
  async handleActionsDerivatedFromMetadata(
    conversationId: string,
    organizationId: string,
    executionMetadata: JsonObject,
    config: Pick<TelegramConfig, 'id' | 'botToken'>,
    chatId: string,
    workflowId?: string,
  ): Promise<void> {
    const variables = ((executionMetadata ?? {})?.variables ?? {}) as Record<string, unknown>;
    if (Object.keys(variables).length === 0) {
      return;
    }

    let declaredActions: PostTurnAction[] | null = null;
    if (workflowId) {
      try {
        const workflow = await this.prismaService.workflow.findUnique({
          where: { id: workflowId },
          select: { config: true },
        });
        const configured = (workflow?.config as JsonObject | null)?.post_turn_actions;
        if (Array.isArray(configured)) {
          declaredActions = configured as unknown as PostTurnAction[];
        }
      } catch (error) {
        this.logger.error(`post_turn_actions: error cargando workflow ${workflowId}:`, error);
      }
    }

    if (declaredActions === null) {
      return;
    }

    const sendAndRecord = async (actionId: string, text: string) => {
      await this.sendTextMessage(config, chatId, text);
      try {
        await this.conversationsService.addMessage(conversationId, ChatRole.ASSISTANT, text, {
          postTurnAction: actionId,
        });
      } catch (error) {
        this.logger.error(
          `post_turn_actions: no se pudo registrar el mensaje de '${actionId}': ${(error as Error).message}`,
        );
      }
    };

    const handlers: Record<string, PostTurnActionHandler> = {
      send_drive_folder_media: async (triggerValue, params, actionId) => {
        const urls = Array.isArray(triggerValue) ? triggerValue : toText(triggerValue).split(',');
        const intro = toText(params.intro_message);
        if (intro) {
          await sendAndRecord(actionId, intro);
        }
        for (const url of urls) {
          const normalized = toText(url).trim();
          if (!normalized) continue;
          await this.sendFolderMediaToUser(normalized, config, chatId);
        }
      },
      send_text_message: async (_triggerValue, params, actionId) => {
        const text = toText(params.text);
        if (text) {
          await sendAndRecord(actionId, text);
        }
      },
    };

    const previousFlags = (executionMetadata?.postTurnActions as Record<string, boolean>) ?? {};

    const updatedFlags = await runPostTurnActions({
      actions: declaredActions,
      variables,
      doneFlags: previousFlags,
      handlers,
      log: (level, message) => this.logger[level](message),
    });

    if (JSON.stringify(updatedFlags) !== JSON.stringify(previousFlags)) {
      await this.conversationsService.update(organizationId, conversationId, {
        metadata: {
          ...executionMetadata,
          postTurnActions: updatedFlags,
        },
      });
    }
  }

  /** Reenvía los archivos de una carpeta pública de Drive. Uno que falle no detiene a los demás. */
  private async sendFolderMediaToUser(
    folderUrl: string,
    config: Pick<TelegramConfig, 'id' | 'botToken'>,
    chatId: string,
  ): Promise<void> {
    const files = await this.driveService.getFilesFromPublicFolder(folderUrl);

    this.logger.info(`Procesando ${files.length} archivos para el cliente.`);

    for (const file of files) {
      if (file.type === 'unknown') {
        this.logger.warn(
          `Archivo ignorado por formato no soportado: ${file.name} (${file.mimeType})`,
        );
        continue;
      }

      try {
        await this.sendFile(config, chatId, {
          type: file.type,
          name: file.name,
          link: file.downloadUrl,
        });
        await new Promise((resolve) => setTimeout(resolve, 500));
      } catch (error) {
        this.logger.error(`Error enviando archivo ${file.name}: ${httpErrorDetail(error)}`);
      }
    }
  }

  /**
   * Convierte el Markdown que genera el agente al subconjunto que Telegram entiende con
   * `parse_mode: 'Markdown'` (la variante *legacy*, tolerante con lo que no reconoce —a
   * diferencia de MarkdownV2, que exige escapar cada símbolo especial o rechaza el
   * mensaje entero). Soporta `*bold*`, `_italic_`, `` `code` ``, ` ```pre``` ` y
   * `[texto](url)` de forma nativa, así que hace falta transformar mucho menos que para
   * WhatsApp o Messenger.
   */
  sanitizeOutput(text: string): string {
    if (!text) return text;

    return text
      // Títulos (#, ##, ...) → negrita en su propia línea.
      .replace(/^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/gm, '*$1*')
      // Líneas horizontales (---, ***, ___) → se eliminan.
      .replace(/^\s*([-*_])\1{2,}\s*$/gm, '')
      // Viñetas de lista (-, +; `*` se deja, es también el marcador de negrita) → •.
      .replace(/^(\s*)[-+]\s+/gm, '$1• ')
      // Tachado: no existe en el modo Markdown legacy → se quita el marcado, se deja el texto.
      .replace(/~~(.+?)~~/g, '$1');
  }

  /**
   * Parte un texto en trozos que quepan en el límite de `sendMessage`. Se corta por
   * párrafo, luego por línea y solo en última instancia a lo bruto.
   */
  private splitIntoChunks(text: string, maxLength: number): string[] {
    if (text.length <= maxLength) {
      return text.trim() ? [text] : [];
    }

    const chunks: string[] = [];
    let current = '';

    const flush = () => {
      if (current.trim()) chunks.push(current.trim());
      current = '';
    };

    for (const paragraph of text.split(/\n{2,}/)) {
      for (const line of paragraph.split('\n')) {
        if (line.length > maxLength) {
          flush();
          for (let i = 0; i < line.length; i += maxLength) {
            chunks.push(line.slice(i, i + maxLength));
          }
          continue;
        }

        if (current.length + line.length + 1 > maxLength) {
          flush();
        }
        current = current ? `${current}\n${line}` : line;
      }

      if (current.length + 1 > maxLength) {
        flush();
      } else if (current) {
        current += '\n';
      }
    }

    flush();
    return chunks;
  }

  /** Comparación en tiempo constante, tolerante a largos distintos. */
  private safeEquals(received: string, expected: string): boolean {
    const receivedBuffer = Buffer.from(received, 'utf8');
    const expectedBuffer = Buffer.from(expected, 'utf8');
    if (receivedBuffer.length !== expectedBuffer.length) return false;
    return crypto.timingSafeEqual(receivedBuffer, expectedBuffer);
  }
}
