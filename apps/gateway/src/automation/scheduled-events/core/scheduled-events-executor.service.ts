import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import {
  Prisma,
  ScheduledEvent,
  ScheduledEventLevel,
  ScheduledEventStatus,
} from '@tesseract/database';
import { AuditService } from '@/platform/audit/audit.service';
import { PrismaService } from '@/platform/database/prisma.service';
import { nextCronOccurrence } from './event-time';
import { ScheduledEventAgentTurnService } from './scheduled-event-agent-turn.service';
import { ScheduledEventAction, SYSTEM_ACTIONS } from './scheduled-events.constants';
import { ScheduledEventsSystemActionsService } from './scheduled-events-system-actions.service';

/** Lo que el endpoint le contesta a Cloud Tasks: el status decide si reintenta. */
export interface ExecuteOutcome {
  status: HttpStatus;
  body: Record<string, unknown>;
}

type FinalStatus = 'DONE' | 'EXPIRED' | 'FAILED';

/**
 * Ejecuta UN evento: lo que pide cada tarea de la cola `tesseract-events`.
 *
 * Contrato con Cloud Tasks:
 *  - 2xx: terminado, o nada que hacer (evento borrado, editado, ya ejecutado). No reintentar.
 *  - 503: la conversación tiene otro turno en curso. Reintentar en segundos.
 *
 * Nunca se manda dos veces un mensaje al cliente: el evento pasa a `RUNNING` antes de ejecutar, y
 * un reintento que lo encuentre así lo marca `FAILED` en vez de repetirlo.
 */
@Injectable()
export class ScheduledEventsExecutorService {
  private readonly logger = new Logger(ScheduledEventsExecutorService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly agentTurn: ScheduledEventAgentTurnService,
    private readonly systemActions: ScheduledEventsSystemActionsService,
    private readonly auditService: AuditService,
  ) {}

  async execute(eventId: string, version: number): Promise<ExecuteOutcome> {
    const event = await this.prisma.scheduledEvent.findUnique({ where: { id: eventId } });

    if (!event) {
      return ok({ processed: false, reason: 'deleted' });
    }
    if (event.version !== version) {
      // Se editó después de encolarse: la tarea vigente es la de la versión nueva.
      return ok({ processed: false, reason: 'stale-version' });
    }

    if (event.status === ScheduledEventStatus.RUNNING) {
      // Un reintento de una ejecución que murió a medias. Pudo haber enviado ya: no se repite.
      await this.finish(event, 'FAILED', {
        error: 'La ejecución anterior se interrumpió; no se reintenta para no duplicar el envío',
      });
      return ok({ processed: false, reason: 'interrupted' });
    }

    if (event.status !== ScheduledEventStatus.QUEUED) {
      return ok({ processed: false, reason: `status-${event.status}` });
    }

    const now = new Date();
    if (
      event.toleranceMinutes !== null &&
      now.getTime() > event.dueAt.getTime() + event.toleranceMinutes * 60_000
    ) {
      await this.finish(event, 'EXPIRED', {
        error: 'Caducó: se ejecutó fuera de su tolerancia',
      });
      return ok({ processed: false, reason: 'expired' });
    }

    // Paso atómico a RUNNING: si otra tarea con la misma versión llegó primero, esta no hace nada.
    const claimed = await this.prisma.scheduledEvent.updateMany({
      where: { id: event.id, version: event.version, status: ScheduledEventStatus.QUEUED },
      data: { status: ScheduledEventStatus.RUNNING, attempts: { increment: 1 } },
    });
    if (claimed.count === 0) {
      return ok({ processed: false, reason: 'already-claimed' });
    }

    try {
      if (event.action === String(ScheduledEventAction.AGENT_TURN)) {
        const outcome = await this.agentTurn.run(event);

        if (outcome.kind === 'busy') {
          // Se devuelve a la cola sin consumir el evento: Cloud Tasks reintenta en segundos.
          await this.prisma.scheduledEvent.updateMany({
            where: { id: event.id, version: event.version, status: ScheduledEventStatus.RUNNING },
            data: { status: ScheduledEventStatus.QUEUED },
          });
          return {
            status: HttpStatus.SERVICE_UNAVAILABLE,
            body: { processed: false, reason: 'conversation-busy' },
          };
        }

        if (outcome.kind === 'done') {
          await this.finish(event, 'DONE', { result: outcome.result });
        } else if (outcome.kind === 'expired') {
          await this.finish(event, 'EXPIRED', { error: outcome.reason });
        } else {
          await this.finish(event, 'FAILED', { error: outcome.reason, result: outcome.result });
        }
        return ok({ processed: true, outcome: outcome.kind });
      }

      if (SYSTEM_ACTIONS.has(event.action)) {
        const result = await this.systemActions.run(event);
        await this.finish(event, 'DONE', { result });
        return ok({ processed: true, outcome: 'done' });
      }

      await this.finish(event, 'FAILED', { error: `Acción desconocida: ${event.action}` });
      return ok({ processed: false, reason: 'unknown-action' });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Falló el evento ${event.id} (${event.action}): ${message}`);
      // Sin reintento: si alcanzó a enviar algo, repetirlo sería peor. Los recurrentes se rearman.
      await this.finish(event, 'FAILED', { error: message });
      return ok({ processed: false, reason: 'error' });
    }
  }

  /**
   * Cierra la ejecución. Un evento recurrente no termina: se rearma para su siguiente ocurrencia
   * (misma fila, nueva versión) y el resultado de esta corrida queda en `result`/`lastError`.
   */
  private async finish(
    event: ScheduledEvent,
    status: FinalStatus,
    detail: { error?: string; result?: Prisma.InputJsonObject },
  ): Promise<void> {
    const now = new Date();

    if (event.recurrence) {
      await this.prisma.scheduledEvent.update({
        where: { id: event.id },
        data: {
          status: ScheduledEventStatus.PENDING,
          version: { increment: 1 },
          queuedAt: null,
          executedAt: now,
          attempts: 0,
          dueAt: nextCronOccurrence(event.recurrence, event.recurrenceTimezone ?? 'UTC', now),
          lastError: status === 'DONE' ? null : (detail.error ?? null),
          ...(detail.result && { result: detail.result }),
        },
      });
    } else {
      await this.prisma.scheduledEvent.update({
        where: { id: event.id },
        data: {
          status,
          executedAt: now,
          lastError: detail.error ?? null,
          ...(detail.result && { result: detail.result }),
        },
      });
    }

    // Bitácora: toda ejecución de un evento de conversación, y los fallos de los demás. Las
    // limpiezas de cada hora que salen bien no se registran: solo harían ruido.
    const isConversationEvent = event.level === ScheduledEventLevel.CONVERSATION;
    if (isConversationEvent || status !== 'DONE') {
      await this.auditService.recordSystem({
        organizationId: event.organizationId,
        action: `scheduled_event_${status.toLowerCase()}`,
        resource: 'scheduled-events',
        resourceId: event.id,
        success: status !== 'FAILED',
        errorMessage: detail.error ?? null,
        metadata: {
          action: event.action,
          level: event.level,
          conversationId: event.conversationId,
          workflowId: event.workflowId,
        },
      });
    }
  }
}

function ok(body: Record<string, unknown>): ExecuteOutcome {
  return { status: HttpStatus.OK, body };
}
