import { Inject, Injectable } from '@nestjs/common';
import {
  ChatRole,
  ConversationStatus,
  Prisma,
  ScheduledEvent,
  TriggerType,
  WhatsAppTemplate,
} from '@tesseract/database';
import type { MessageImage } from '@tesseract/types';
import { WINSTON_MODULE_PROVIDER } from 'nest-winston';
import { Logger } from 'winston';
import { DatasetImagesService } from '@/automation/datasets/core/dataset-images.service';
import { readExecutionResult } from '@/automation/executions/execution-result';
import { WorkflowsService } from '@/automation/workflows/workflows.service';
import { MessengerConfigService } from '@/messaging/channels/messenger/messenger-config.service';
import { MessengerMessageQueueService } from '@/messaging/channels/messenger/messenger-message-queue.service';
import { TelegramConfigService } from '@/messaging/channels/telegram/telegram-config.service';
import { TelegramMessageQueueService } from '@/messaging/channels/telegram/telegram-message-queue.service';
import { CatalogImageLink, sendCatalogImages } from '@/messaging/channels/shared/send-catalog-images';
import { HEADER_IMAGE_SEND_TTL_SECONDS } from '@/messaging/channels/whatsapp-config/templates/template-header-image.service';
import { hasImageHeader } from '@/messaging/channels/whatsapp-config/templates/template-sendability';
import { WhatsappConfigService } from '@/messaging/channels/whatsapp-config/whatsapp-config.service';
import { WhatsappMessageQueueService } from '@/messaging/channels/whatsapp-config/whatsapp-message-queue.service';
import { ConversationsService } from '@/messaging/conversations/conversations.service';
import { resolveAssistantOutput } from '@/messaging/interactive-options/interactive-options';
import { PrismaService } from '@/platform/database/prisma.service';
import { maskPhone } from '@/platform/common/utils/mask-phone';
import { resolveTimezone } from '@/platform/common/utils/resolve-timezone';
import { resolveEventMode } from './channel-policies';
import { formatLocal } from './event-time';
import { EventTurnContext } from './scheduled-events-context.service';
import { SCHEDULED_EVENTS_TOOL_NAME } from './scheduled-events.constants';

/** Lo que dejó el agente con `responder_evento` (lo escribe `ScheduledEventsToolController`). */
export interface EventAgentResponse {
  send: boolean;
  text?: string;
  fields?: Record<string, string>;
  /** Imagen de un catálogo, ya validada al recibirla. */
  image?: MessageImage;
}

/** Lo que el ejecutor guarda en `ScheduledEvent.result` antes de despertar al agente. */
export interface EventTurnState {
  turn: {
    mode: 'free' | 'template';
    templateFields?: string[];
    templateHasImage?: boolean;
  };
  response?: EventAgentResponse;
}

export type AgentTurnOutcome =
  | { kind: 'done'; result: Prisma.InputJsonObject }
  | { kind: 'expired'; reason: string }
  | { kind: 'failed'; reason: string; result?: Prisma.InputJsonObject }
  /** Otro turno ocupa la conversación: se reintenta en segundos. */
  | { kind: 'busy' };

type TurnLock = { release: () => Promise<void> } | null;

/**
 * El cuerpo de la plantilla con sus valores, para el historial. `{{1}}`, `{{2}}`… van por posición;
 * `{{nombre}}` (plantillas `NAMED`) por la posición de ese nombre en `fields`.
 */
export function renderTemplateBody(
  body: string | null,
  values: string[],
  fields: string[] = [],
): string | null {
  if (!body) return null;
  return body.replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (_match, key: string) => {
    const index = /^\d+$/.test(key) ? Number(key) - 1 : fields.indexOf(key);
    return values[index] ?? '';
  });
}

/** Nombres de las variables del cuerpo de una plantilla, en orden posicional. */
export function templateBodyFields(template: Pick<WhatsAppTemplate, 'variables'>): string[] {
  const variables = (template.variables ?? {}) as { body?: unknown };
  return Array.isArray(variables.body) ? variables.body.map(String) : [];
}

/**
 * Corre el turno del agente que despierta un evento de conversación (`AGENT_TURN`) y entrega lo que
 * el agente decidió con `responder_evento`. Ver docs/plans/eventos-programados.md, "Ejecución".
 *
 * El texto final del agente se descarta: lo único que sale es lo que entregó por la tool. En modo
 * plantilla eso es lo único que permite WhatsApp fuera de la ventana de 24 h; en modo libre
 * mantiene un solo punto de salida, que además permite decidir no enviar nada.
 */
@Injectable()
export class ScheduledEventAgentTurnService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly workflowsService: WorkflowsService,
    private readonly conversationsService: ConversationsService,
    private readonly whatsappConfigService: WhatsappConfigService,
    private readonly whatsappQueue: WhatsappMessageQueueService,
    private readonly messengerConfigService: MessengerConfigService,
    private readonly messengerQueue: MessengerMessageQueueService,
    private readonly telegramConfigService: TelegramConfigService,
    private readonly telegramQueue: TelegramMessageQueueService,
    private readonly datasetImagesService: DatasetImagesService,
    @Inject(WINSTON_MODULE_PROVIDER) private readonly logger: Logger,
  ) {}

  async run(event: ScheduledEvent): Promise<AgentTurnOutcome> {
    if (!event.conversationId || !event.organizationId) {
      return { kind: 'failed', reason: 'El evento no tiene conversación' };
    }

    const conversation = await this.prisma.conversation.findFirst({
      where: { id: event.conversationId, organizationId: event.organizationId, deletedAt: null },
      include: {
        whatsappConfig: true,
        endUser: { select: { blockedAt: true } },
        workflow: {
          select: {
            id: true,
            isActive: true,
            isPaused: true,
            deletedAt: true,
            timezone: true,
            organization: { select: { timezone: true } },
            tenantTools: {
              where: { deletedAt: null, toolCatalog: { toolName: SCHEDULED_EVENTS_TOOL_NAME } },
              select: { id: true, config: true },
            },
          },
        },
      },
    });

    // ── Validaciones que caducan el evento (no es un error de nadie) ──
    if (!conversation) return { kind: 'expired', reason: 'La conversación ya no existe' };
    if (conversation.status === ConversationStatus.CLOSED) {
      return { kind: 'expired', reason: 'La conversación estaba cerrada' };
    }
    if (conversation.isHumanInTheLoop) {
      return { kind: 'expired', reason: 'La conversación estaba intervenida por un humano' };
    }
    if (conversation.endUser?.blockedAt) {
      return { kind: 'expired', reason: 'El contacto está bloqueado' };
    }
    const workflow = conversation.workflow;
    if (!workflow || workflow.deletedAt || !workflow.isActive || workflow.isPaused) {
      return { kind: 'expired', reason: 'El workflow está inactivo o en pausa' };
    }

    // ── Errores de configuración: son de la plataforma, van a FAILED y a la bitácora ──
    const tool = workflow.tenantTools[0];
    if (!tool) {
      return { kind: 'failed', reason: 'El workflow no tiene la tool de eventos programados' };
    }

    const mode = resolveEventMode(conversation.channel, conversation.lastInboundAt);
    if (mode.mode === 'unavailable') {
      return { kind: 'expired', reason: mode.reason };
    }

    let template: WhatsAppTemplate | null = null;
    if (mode.mode === 'template') {
      const templates = ((tool.config ?? {}) as { templates?: Record<string, string | null> })
        .templates;
      const templateId = templates?.[mode.templateKey];

      if (templateId && mode.templateKey === 'whatsapp') {
        template = await this.prisma.whatsAppTemplate.findFirst({
          where: {
            id: templateId,
            isActive: true,
            // La plantilla tiene que ser del número por el que se habla con este cliente.
            whatsAppConfigId: conversation.whatsappConfigId ?? undefined,
          },
        });
      }

      if (!template) {
        return {
          kind: 'failed',
          reason: `Ventana de 24 h cerrada y el workflow no tiene plantilla de eventos activa para ${mode.templateKey}`,
        };
      }
    }

    // ── Candado de turno: el mismo que usan los mensajes entrantes ──
    const lock = await this.acquireTurn(conversation);
    if (lock === undefined) return { kind: 'busy' };

    try {
      const templateFields = template ? templateBodyFields(template) : undefined;
      const turnState: EventTurnState = {
        turn: {
          mode: mode.mode,
          ...(templateFields && { templateFields }),
          ...(template && hasImageHeader(template) && { templateHasImage: true }),
        },
      };

      await this.prisma.scheduledEvent.update({
        where: { id: event.id },
        data: { result: turnState as unknown as Prisma.InputJsonObject },
      });

      const timezone = resolveTimezone(workflow.organization?.timezone, workflow.timezone);
      const eventTurn: EventTurnContext & { conversationId: string } = {
        conversationId: conversation.id,
        eventId: event.id,
        version: event.version,
        mode: mode.mode,
        notes: event.notes,
        dueAt: event.dueAt,
        createdByType: event.createdByType,
        catalogImages: await this.datasetImagesService.hasCatalogImages(
          event.organizationId,
          workflow.id,
        ),
        ...(template && {
          template: {
            name: template.name,
            body: template.body,
            fields: templateFields ?? [],
            hasImage: hasImageHeader(template),
          },
        }),
      };

      const execution = await this.workflowsService.execute(
        event.organizationId,
        workflow.id,
        { message: this.buildEventNotice(event, eventTurn, timezone) },
        {
          channel: conversation.channel,
          scheduledEventTurn: eventTurn,
          ...(conversation.whatsappConfigId && { whatsAppConfigId: conversation.whatsappConfigId }),
        },
        undefined,
        undefined,
        undefined,
        TriggerType.SCHEDULE,
      );

      const executionResult = readExecutionResult(execution.result);
      if (executionResult?.skipped === 'hitl') {
        return { kind: 'expired', reason: 'La conversación se intervino durante el turno' };
      }

      const fresh = await this.prisma.scheduledEvent.findUnique({
        where: { id: event.id },
        select: { result: true },
      });
      const response = (fresh?.result as EventTurnState | null)?.response;

      if (!response?.send) {
        return {
          kind: 'done',
          result: {
            ...turnState,
            ...(response && { response: response as unknown as Prisma.InputJsonObject }),
            sent: false,
            reason: response
              ? 'El agente decidió no enviar'
              : 'El agente no llamó responder_evento',
            executionId: execution.id,
          } as unknown as Prisma.InputJsonObject,
        };
      }

      const delivered = await this.deliver(conversation, mode.mode, response, template, event.id);
      if (!delivered.ok) {
        return {
          kind: 'failed',
          reason: delivered.error,
          result: { ...turnState, executionId: execution.id } as unknown as Prisma.InputJsonObject,
        };
      }

      return {
        kind: 'done',
        result: {
          ...turnState,
          response: response as unknown as Prisma.InputJsonObject,
          sent: true,
          executionId: execution.id,
        } as unknown as Prisma.InputJsonObject,
      };
    } finally {
      await lock?.release();
    }
  }

  /**
   * Lo que recibe el agente como "mensaje" del turno. No se guarda en el historial: el agente lo ve
   * solo en este turno, junto con el bloque de eventos y la configuración de la tool.
   */
  private buildEventNotice(
    event: ScheduledEvent,
    turn: EventTurnContext,
    timezone: string,
  ): string {
    const lines = [
      '[EVENTO PROGRAMADO — NO es un mensaje del cliente]',
      `Programado para: ${formatLocal(event.dueAt, timezone)}`,
      `Creado por: ${event.createdByType === 'AGENT' ? 'el agente' : event.createdByType === 'USER' ? 'una persona del equipo' : 'el sistema'}`,
    ];
    if (event.notes) lines.push(`Nota del evento: ${event.notes}`);

    if (turn.mode === 'free') {
      lines.push(
        'Puedes escribirle al cliente con texto libre: responder_evento({ enviar: true, texto }).',
      );
      if (turn.catalogImages) {
        lines.push(
          'Puedes acompañar el texto con la imagen de una fila del catálogo: agrega ' +
            'imagen: { fila, columna }.',
        );
      }
    } else {
      const fields = turn.template?.fields ?? [];
      lines.push(
        'La ventana de 24 h está cerrada: SOLO puedes enviar la plantilla aprobada ' +
          `"${turn.template?.name}"` +
          (fields.length ? ` llenando estos campos: ${fields.join(', ')}` : ' (no tiene campos)') +
          '. Usa responder_evento({ enviar: true, campos }).',
      );
      if (turn.template?.body) lines.push(`Texto de la plantilla: ${turn.template.body}`);
      if (turn.template?.hasImage) {
        lines.push(
          'La plantilla lleva una imagen arriba del texto. ' +
            (turn.catalogImages
              ? 'Para elegirla del catálogo agrega imagen: { fila, columna }; si la omites va la ' +
                'imagen predeterminada.'
              : 'Va la imagen predeterminada.'),
        );
      }
    }

    lines.push(
      'Revisa el historial: si ya no tiene sentido escribir (el cliente contestó, pidió que no le ' +
        'escriban, ya agendó), responde responder_evento({ enviar: false }).',
      'Si corresponde, programa el siguiente evento con crear_evento antes de responder.',
      'Tu texto final NO se envía al cliente: lo único que sale es lo que entregues en responder_evento.',
    );

    return lines.join('\n');
  }

  /** `null` = no hace falta candado (canales sin envío); `undefined` = ocupado. */
  private async acquireTurn(conversation: {
    organizationId: string;
    channel: string;
    phoneNumberSender: string | null;
    messengerConfigId: string | null;
    messengerSenderId: string | null;
    telegramConfigId: string | null;
    telegramChatId: string | null;
    whatsappConfig: { phoneNumber: string | null } | null;
  }): Promise<TurnLock | undefined> {
    if (conversation.channel === 'WHATSAPP') {
      const from = conversation.whatsappConfig?.phoneNumber;
      const to = conversation.phoneNumberSender;
      if (!from || !to) return null;

      const turn = await this.whatsappQueue.acquireTurn(conversation.organizationId, from, to);
      if (!turn.acquired) return undefined;
      return {
        release: () =>
          this.whatsappQueue.releaseTurn(conversation.organizationId, from, to, turn.token),
      };
    }

    if (conversation.channel === 'MESSENGER') {
      const account = conversation.messengerConfigId
        ? await this.messengerConfigService.getMessengerConfigById(conversation.messengerConfigId)
        : null;
      const senderId = conversation.messengerSenderId;
      if (!account || !senderId) return null;

      const turn = await this.messengerQueue.acquireTurn(
        conversation.organizationId,
        account.pageId,
        senderId,
      );
      if (!turn.acquired) return undefined;
      return {
        release: () =>
          this.messengerQueue.releaseTurn(
            conversation.organizationId,
            account.pageId,
            senderId,
            turn.token,
          ),
      };
    }

    if (conversation.channel === 'TELEGRAM') {
      const configId = conversation.telegramConfigId;
      const chatId = conversation.telegramChatId;
      if (!configId || !chatId) return null;

      // Mismo candado que el worker de Telegram: un evento no habla encima de un turno en curso.
      const turn = await this.telegramQueue.acquireTurn(
        conversation.organizationId,
        configId,
        chatId,
      );
      if (!turn.acquired) return undefined;
      return {
        release: () =>
          this.telegramQueue.releaseTurn(conversation.organizationId, configId, chatId, turn.token),
      };
    }

    return null;
  }

  /**
   * Entrega lo que decidió el agente por el canal de la conversación y lo guarda en el historial,
   * para que el agente sepa después qué se mandó.
   */
  private async deliver(
    conversation: {
      id: string;
      channel: string;
      organizationId: string;
      phoneNumberSender: string | null;
      messengerConfigId: string | null;
      messengerSenderId: string | null;
      telegramConfigId: string | null;
      telegramChatId: string | null;
      whatsappConfig: { phoneNumber: string | null } | null;
    },
    mode: 'free' | 'template',
    response: EventAgentResponse,
    template: WhatsAppTemplate | null,
    eventId: string,
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    let content: string;
    const metadata: Record<string, unknown> = { source: 'scheduled_event', eventId, mode };

    try {
      if (mode === 'template') {
        if (!template) return { ok: false, error: 'Sin plantilla para enviar' };
        const fields = templateBodyFields(template);
        const values = fields.map((field) => String(response.fields?.[field] ?? '').trim());
        const missing = fields.filter((_field, index) => !values[index]);
        if (missing.length) {
          return { ok: false, error: `Faltan campos de la plantilla: ${missing.join(', ')}` };
        }

        const from = conversation.whatsappConfig?.phoneNumber;
        const to = conversation.phoneNumberSender;
        if (!from || !to)
          return { ok: false, error: 'La conversación no tiene números de WhatsApp' };

        await this.whatsappConfigService.sendTemplateMessage(from, to, template, {
          body: values,
          ...(response.image && {
            headerImage: {
              link: await this.datasetImagesService.signedUrl(
                response.image,
                conversation.organizationId,
                HEADER_IMAGE_SEND_TTL_SECONDS,
              ),
            },
          }),
        });

        content =
          renderTemplateBody(template.body, values, fields) ??
          `[Plantilla ${template.name}] ${values.join(' | ')}`;
        metadata.template = template.name;
      } else {
        // Mismo tratamiento que una respuesta normal: si el agente escribió `[[opciones: …]]`, el
        // bloque nunca sale crudo; las opciones quedan numeradas en el texto.
        const text = resolveAssistantOutput((response.text ?? '').trim(), {
          interactiveAllowed: false,
        }).content.trim();
        if (!text) return { ok: false, error: 'El agente pidió enviar pero sin texto' };
        content = text;
        // Después del texto, como en una respuesta normal. Nunca lanza: si la imagen falla, el
        // mensaje ya salió y queda en el log.
        const sendImage = (send: (files: CatalogImageLink[]) => Promise<void>) =>
          sendCatalogImages(
            conversation.organizationId,
            response.image ? [response.image] : undefined,
            this.datasetImagesService,
            send,
            this.logger,
            { eventId, conversationId: conversation.id },
          );

        if (conversation.channel === 'WHATSAPP') {
          const from = conversation.whatsappConfig?.phoneNumber;
          const to = conversation.phoneNumberSender;
          if (!from || !to)
            return { ok: false, error: 'La conversación no tiene números de WhatsApp' };
          await this.whatsappConfigService.sendTextMessage(from, to, text);
          await sendImage((files) => this.whatsappConfigService.sendImageLinks(from, to, files));
        } else if (conversation.channel === 'MESSENGER') {
          const account = conversation.messengerConfigId
            ? await this.messengerConfigService.getMessengerConfigById(
                conversation.messengerConfigId,
              )
            : null;
          if (!account || !conversation.messengerSenderId) {
            return {
              ok: false,
              error: 'La conversación no tiene página o destinatario de Messenger',
            };
          }
          const senderId = conversation.messengerSenderId;
          await this.messengerConfigService.sendTextMessage(account, senderId, text);
          await sendImage((files) =>
            this.messengerConfigService.sendImageLinks(account, senderId, files),
          );
        } else if (conversation.channel === 'TELEGRAM') {
          const config = conversation.telegramConfigId
            ? await this.telegramConfigService.getTelegramConfigById(conversation.telegramConfigId)
            : null;
          if (!config || !conversation.telegramChatId) {
            return { ok: false, error: 'La conversación no tiene bot o chat de Telegram' };
          }
          const chatId = conversation.telegramChatId;
          await this.telegramConfigService.sendTextMessage(config, chatId, text);
          await sendImage((files) =>
            this.telegramConfigService.sendImageLinks(config, chatId, files),
          );
        }
        // DASHBOARD / WEB / API: solo se guarda; el usuario lo ve al abrir la conversación.
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error('No se pudo entregar el mensaje de un evento programado', {
        eventId,
        conversationId: conversation.id,
        channel: conversation.channel,
        to: conversation.phoneNumberSender ? maskPhone(conversation.phoneNumberSender) : undefined,
        error: message,
      });
      return { ok: false, error: `El canal rechazó el envío: ${message}` };
    }

    if (response.image) metadata.images = [response.image];

    // Ya salió: lo que falle a partir de aquí no debe convertir el evento en FAILED.
    try {
      await this.conversationsService.addMessage(
        conversation.id,
        ChatRole.ASSISTANT,
        content,
        metadata as Prisma.InputJsonObject,
      );
      await this.prisma.conversation.update({
        where: { id: conversation.id },
        data: { messageCount: { increment: 1 } },
      });
    } catch (error) {
      this.logger.error('Se envió el mensaje del evento pero no se pudo guardar en el historial', {
        eventId,
        conversationId: conversation.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }

    return { ok: true };
  }
}
