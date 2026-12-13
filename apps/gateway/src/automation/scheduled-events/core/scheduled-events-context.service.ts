import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ScheduledEvent } from '@tesseract/database';
import { EventTokenService } from './event-token.service';
import { formatLocal, formatRelative } from './event-time';
import { ScheduledEventsService } from './scheduled-events.service';

/** Lo que el gateway sabe del turno de evento en curso y le pasa a la tool. */
export interface EventTurnContext {
  eventId: string;
  version: number;
  mode: 'free' | 'template';
  notes: string | null;
  dueAt: Date;
  createdByType: string;
  /** Solo en modo plantilla. */
  template?: {
    name: string;
    body: string | null;
    /** Nombres de las variables del cuerpo, en orden posicional ({{1}}, {{2}}…). */
    fields: string[];
    /** La plantilla lleva una imagen en el encabezado. */
    hasImage: boolean;
  };
  /** El workflow tiene catálogos con imágenes: el agente puede acompañar el mensaje con una. */
  catalogImages: boolean;
}

export interface EventToolEnrichment {
  config: Record<string, unknown>;
  credentials: Record<string, unknown>;
}

/**
 * Arma lo que recibe la tool `scheduled_events` en cada ejecución: token con alcance a la
 * conversación, URL del gateway y el bloque de eventos pendientes que el motor agrega al system
 * prompt. El historial no guarda las llamadas a tools de turnos anteriores, así que sin este bloque
 * el agente no sabría qué eventos ya programó. Se lee de la tabla en cada turno: si alguien edita
 * un evento desde el panel, el agente lo ve en su siguiente turno.
 */
@Injectable()
export class ScheduledEventsContextService {
  private readonly logger = new Logger(ScheduledEventsContextService.name);

  constructor(
    private readonly scheduledEventsService: ScheduledEventsService,
    private readonly eventTokenService: EventTokenService,
    private readonly configService: ConfigService,
  ) {}

  async buildToolEnrichment(params: {
    organizationId: string;
    workflowId: string;
    conversationId: string;
    timezone: string;
    workflowTimeoutSeconds: number;
    eventTurn?: EventTurnContext;
  }): Promise<EventToolEnrichment | null> {
    if (!this.eventTokenService.isConfigured()) {
      // Sin secreto no hay token, y una tool sin token solo fallaría frente al cliente.
      this.logger.warn('EVENTS_TOKEN_SECRET sin configurar: la tool de eventos no se ofrece');
      return null;
    }

    // Sin tope fijo: la cantidad la acota el límite de pendientes de la organización.
    const events = await this.scheduledEventsService.listLiveForConversation(
      params.organizationId,
      params.conversationId,
    );

    const accessToken = await this.eventTokenService.sign(
      {
        organizationId: params.organizationId,
        conversationId: params.conversationId,
        workflowId: params.workflowId,
        ...(params.eventTurn && {
          eventId: params.eventTurn.eventId,
          eventVersion: params.eventTurn.version,
        }),
      },
      params.workflowTimeoutSeconds,
    );

    const now = new Date();

    return {
      config: {
        api_base: this.configService.get<string>('GATEWAY_INTERNAL_URL', ''),
        timezone: params.timezone,
        context_block: this.renderContextBlock(events, params.timezone, now, params.eventTurn),
        ...(params.eventTurn && {
          event_turn: {
            event_id: params.eventTurn.eventId,
            mode: params.eventTurn.mode,
            notes: params.eventTurn.notes ?? '',
            due_at_local: formatLocal(params.eventTurn.dueAt, params.timezone),
            created_by: params.eventTurn.createdByType,
            catalog_images: params.eventTurn.catalogImages,
            ...(params.eventTurn.template && {
              template: {
                name: params.eventTurn.template.name,
                body: params.eventTurn.template.body ?? '',
                fields: params.eventTurn.template.fields,
                has_image: params.eventTurn.template.hasImage,
              },
            }),
          },
        }),
      },
      credentials: { access_token: accessToken },
    };
  }

  /**
   * Bloque que el motor pega al final del system prompt. Lleva la hora ya calculada en la zona de
   * la organización ("en 2 h 40 min") para que el modelo no haga aritmética con fechas.
   */
  renderContextBlock(
    events: ScheduledEvent[],
    timezone: string,
    now: Date,
    eventTurn?: EventTurnContext,
  ): string {
    const lines = [
      `EVENTOS PROGRAMADOS DE ESTA CONVERSACIÓN (hora actual: ${formatLocal(now, timezone)}):`,
    ];

    const pending = events.filter((event) => event.id !== eventTurn?.eventId);
    if (pending.length === 0) {
      lines.push('- Ninguno.');
    } else {
      for (const event of pending) {
        const note = event.notes ? ` — nota: "${event.notes.replace(/\s+/g, ' ')}"` : '';
        lines.push(
          `- id ${event.id}: ${formatLocal(event.dueAt, timezone)} ` +
            `(${formatRelative(event.dueAt, now)})${note}`,
        );
      }
    }

    if (eventTurn) {
      lines.push(
        '',
        `ESTE TURNO LO DESPERTÓ EL EVENTO ${eventTurn.eventId}, no un mensaje del cliente. ` +
          'Responde únicamente con la herramienta responder_evento.',
      );
    }

    return lines.join('\n');
  }
}
