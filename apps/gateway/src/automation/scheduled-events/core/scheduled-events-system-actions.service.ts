import { Injectable, Logger } from '@nestjs/common';
import {
  ChatRole,
  ConversationStatus,
  Prisma,
  ScheduledEvent,
  ScheduledEventStatus,
} from '@tesseract/database';
import { PrismaService } from '@/platform/database/prisma.service';
import { AuditService } from '@/platform/audit/audit.service';
import { PlatformMaintenanceService } from '../actions/platform-maintenance.actions';
import { CronTriggersService } from '@/automation/cron-triggers/cron-triggers.service';
import { ScheduledEventAction } from './scheduled-events.constants';
import { LIVE_STATUSES, ScheduledEventsService } from './scheduled-events.service';

/** Filas por sentencia en las acciones masivas: nunca un UPDATE sobre toda la tabla. */
const CHUNK_SIZE = 1000;

/**
 * Acciones de los eventos de sistema: plataforma (`PLATFORM_INTERNAL`, `PLATFORM_ENFORCED`) y cron
 * triggers de workflow. El código de las limpiezas vive en `actions/platform-maintenance.actions.ts`.
 */
@Injectable()
export class ScheduledEventsSystemActionsService {
  private readonly logger = new Logger(ScheduledEventsSystemActionsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly maintenance: PlatformMaintenanceService,
    private readonly cronTriggers: CronTriggersService,
    private readonly auditService: AuditService,
    private readonly scheduledEventsService: ScheduledEventsService,
  ) {}

  /** Ejecuta la acción y devuelve un resumen para `ScheduledEvent.result`. */
  async run(event: ScheduledEvent): Promise<Prisma.InputJsonObject> {
    switch (event.action as ScheduledEventAction) {
      case ScheduledEventAction.CLOSE_INACTIVE_CONVERSATIONS:
        return { closed: await this.closeInactiveConversations(event.organizationId) };
      case ScheduledEventAction.CLEANUP_VERIFICATIONS:
        return { deleted: await this.maintenance.runVerificationCleanup() };
      case ScheduledEventAction.CLEANUP_REFRESH_TOKENS:
        return { deleted: await this.maintenance.runRefreshTokenCleanup() };
      case ScheduledEventAction.CLEANUP_WEBHOOK_EVENTS:
        return { deleted: await this.maintenance.runProcessedWebhookEventCleanup() };
      case ScheduledEventAction.CLEANUP_NOTIFICATIONS:
        return { archived: await this.maintenance.runNotificationCleanup() };
      case ScheduledEventAction.PROBE_TOOL_CREDENTIALS:
        return { probed: await this.maintenance.runToolCredentialProbe() };
      case ScheduledEventAction.RETRY_CFDI:
        return { attempted: await this.maintenance.runCfdiRetrySweep() };
      case ScheduledEventAction.PURGE_AUDIT_LOGS:
        return { deleted: await this.auditService.purgeExpired() };
      case ScheduledEventAction.PURGE_SCHEDULED_EVENTS:
        return { deleted: await this.purgeFinishedEvents() };
      case ScheduledEventAction.RUN_CRON_TRIGGER:
        return this.cronTriggers.runFromEvent(event.systemKey);
      default:
        throw new Error(`Acción de sistema desconocida: ${event.action}`);
    }
  }

  /**
   * Cierre obligatorio de las conversaciones inactivas de una organización. Usa el `autoCloseAt`
   * que cada conversación ya calcula con las horas de su workflow (acotadas por la plataforma). Se
   * salta:
   *  - las que tienen eventos vivos: cerrarlas los perdería;
   *  - las intervenidas cuyo último mensaje es del cliente: un humano le debe una respuesta.
   * Las que nunca tuvieron `autoCloseAt` (de antes de que el cierre fuera obligatorio) se cierran
   * con el valor por defecto de plataforma contado desde su último mensaje.
   */
  async closeInactiveConversations(organizationId: string | null): Promise<number> {
    if (!organizationId) return 0;

    const now = new Date();
    const defaultCutoff = new Date(
      now.getTime() - this.scheduledEventsService.settings.inactivityDefaultHours * 60 * 60 * 1000,
    );

    const where: Prisma.ConversationWhereInput = {
      organizationId,
      deletedAt: null,
      status: ConversationStatus.ACTIVE,
      OR: [
        { autoCloseAt: { not: null, lte: now } },
        { autoCloseAt: null, lastMessageAt: { not: null, lte: defaultCutoff } },
      ],
      NOT: { isHumanInTheLoop: true, lastMessageRole: ChatRole.USER },
      scheduledEvents: { none: { status: { in: LIVE_STATUSES } } },
    };

    let closed = 0;
    for (;;) {
      const batch = await this.prisma.conversation.findMany({
        where,
        select: { id: true },
        take: CHUNK_SIZE,
      });
      if (batch.length === 0) break;

      const result = await this.prisma.conversation.updateMany({
        where: { id: { in: batch.map((conversation) => conversation.id) }, ...where },
        data: { status: ConversationStatus.CLOSED, closedAt: now, autoCloseAt: null },
      });
      closed += result.count;

      if (batch.length < CHUNK_SIZE || result.count === 0) break;
    }

    if (closed > 0) {
      this.logger.log(`Cierre por inactividad: ${closed} conversaciones de ${organizationId}`);
    }
    return closed;
  }

  /**
   * Borra los eventos terminados más viejos que la retención. Los recurrentes nunca terminan (se
   * rearman) y no se tocan. El registro permanente ya quedó en la bitácora.
   */
  async purgeFinishedEvents(): Promise<number> {
    const cutoff = new Date(
      Date.now() - this.scheduledEventsService.settings.retentionDays * 24 * 60 * 60 * 1000,
    );

    const where: Prisma.ScheduledEventWhereInput = {
      recurrence: null,
      status: {
        in: [ScheduledEventStatus.DONE, ScheduledEventStatus.EXPIRED, ScheduledEventStatus.FAILED],
      },
      updatedAt: { lt: cutoff },
    };

    let deleted = 0;
    for (;;) {
      const batch = await this.prisma.scheduledEvent.findMany({
        where,
        select: { id: true },
        take: CHUNK_SIZE,
      });
      if (batch.length === 0) break;

      const result = await this.prisma.scheduledEvent.deleteMany({
        where: { id: { in: batch.map((event) => event.id) } },
      });
      deleted += result.count;

      if (batch.length < CHUNK_SIZE) break;
    }

    return deleted;
  }
}
