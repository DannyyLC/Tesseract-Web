import { Injectable, Logger } from '@nestjs/common';
import {
  ScheduledEventActorType,
  ScheduledEventLevel,
  ScheduledEventStatus,
} from '@tesseract/database';
import { PrismaService } from '@/platform/database/prisma.service';
import { nextCronOccurrence, toPgTimestamp } from './event-time';
import {
  cronTriggerSystemKey,
  ENFORCED_CLOSE_RECURRENCE,
  enforcedCloseSystemKey,
  PLATFORM_INTERNAL_EVENTS,
  ScheduledEventAction,
} from './scheduled-events.constants';
import { ScheduledEventsService } from './scheduled-events.service';

/** Eventos por lote. En memoria solo viven los ids de un lote a la vez. */
const BATCH_SIZE = 500;
/**
 * Presupuesto de tiempo de una corrida. Queda por debajo del plazo del intento del job de Cloud
 * Scheduler (180 s): lo que no alcance, lo toma la siguiente corrida.
 */
const TIME_BUDGET_MS = 150_000;
/** Un evento `QUEUED` con esta antigüedad pasada su hora perdió su tarea (o nunca se creó). */
const ORPHAN_QUEUED_MINUTES = 30;
/** Un evento `RUNNING` con esta antigüedad se quedó a medias (la instancia murió). */
const STUCK_RUNNING_MINUTES = 30;

export interface DispatchSummary {
  ensured: number;
  expired: number;
  orphansRequeued: number;
  stuckFailed: number;
  queued: number;
  failedToQueue: number;
  durationMs: number;
}

interface ClaimedRow {
  id: string;
  version: number;
  dueAt: Date;
}

/**
 * Lo que corre cada vez que Cloud Scheduler despierta al gateway (cada hora). No ejecuta nada:
 * reparte. Toma los eventos que vencen dentro de la ventana `W`, los pasa a `QUEUED` y crea una
 * tarea por evento con su hora exacta. Puede haber dos corridas a la vez (varias instancias,
 * Scheduler entrega al menos una vez): `SKIP LOCKED` y el paso atómico a `QUEUED` garantizan que
 * cada evento lo toma una sola.
 */
@Injectable()
export class ScheduledEventsDispatcherService {
  private readonly logger = new Logger(ScheduledEventsDispatcherService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly scheduledEventsService: ScheduledEventsService,
  ) {}

  async dispatch(): Promise<DispatchSummary> {
    const startedAt = Date.now();
    const settings = this.scheduledEventsService.settings;
    const summary: DispatchSummary = {
      ensured: 0,
      expired: 0,
      orphansRequeued: 0,
      stuckFailed: 0,
      queued: 0,
      failedToQueue: 0,
      durationMs: 0,
    };

    const now = new Date();
    summary.ensured = await this.ensureSystemEvents(now);
    summary.expired = await this.expireOverdue(now);
    summary.orphansRequeued = await this.requeueOrphans(now);
    summary.stuckFailed = await this.failStuckRunning(now);

    const windowEnd = new Date(now.getTime() + settings.dispatchWindowMinutes * 60_000);

    while (Date.now() - startedAt < TIME_BUDGET_MS) {
      const claimed = await this.claimBatch(windowEnd);
      if (claimed.length === 0) break;

      for (const row of claimed) {
        const ok = await this.scheduledEventsService.enqueueOrRevert(
          row.id,
          row.version,
          row.dueAt,
        );
        if (ok) summary.queued += 1;
        else summary.failedToQueue += 1;
      }

      if (claimed.length < BATCH_SIZE) break;
    }

    summary.durationMs = Date.now() - startedAt;
    this.logger.log(`Despacho de eventos: ${JSON.stringify(summary)}`);
    return summary;
  }

  /**
   * Asegura que existan los eventos de plataforma (uno por clave) y el cierre obligatorio de cada
   * organización. Idempotente por `systemKey`: agregar una definición o una organización basta para
   * que empiece a correr en la siguiente corrida.
   */
  async ensureSystemEvents(now: Date): Promise<number> {
    let created = 0;

    for (const definition of PLATFORM_INTERNAL_EVENTS) {
      const result = await this.prisma.scheduledEvent.createMany({
        data: [
          {
            level: ScheduledEventLevel.PLATFORM_INTERNAL,
            action: definition.action,
            systemKey: definition.systemKey,
            dueAt: nextCronOccurrence(definition.recurrence, definition.timezone, now),
            recurrence: definition.recurrence,
            recurrenceTimezone: definition.timezone,
            createdByType: ScheduledEventActorType.SYSTEM,
          },
        ],
        skipDuplicates: true,
      });
      created += result.count;
    }

    // Organizaciones vivas sin su evento de cierre. Una sola consulta, no una por organización.
    const missing = await this.prisma.organization.findMany({
      where: {
        deletedAt: null,
        scheduledEvents: {
          none: { action: ScheduledEventAction.CLOSE_INACTIVE_CONVERSATIONS },
        },
      },
      select: { id: true },
    });

    if (missing.length > 0) {
      const dueAt = nextCronOccurrence(ENFORCED_CLOSE_RECURRENCE, 'UTC', now);
      const result = await this.prisma.scheduledEvent.createMany({
        data: missing.map((organization) => ({
          level: ScheduledEventLevel.PLATFORM_ENFORCED,
          action: ScheduledEventAction.CLOSE_INACTIVE_CONVERSATIONS,
          systemKey: enforcedCloseSystemKey(organization.id),
          organizationId: organization.id,
          dueAt,
          recurrence: ENFORCED_CLOSE_RECURRENCE,
          recurrenceTimezone: 'UTC',
          createdByType: ScheduledEventActorType.SYSTEM,
        })),
        skipDuplicates: true,
      });
      created += result.count;
    }

    // Cron triggers activos de los workflows sin su evento (los creados antes de los eventos, o si
    // algo falló al sincronizarlos). `CronTriggersService` los mantiene al día; esto lo repara.
    const triggers = await this.prisma.workflowCronTrigger.findMany({
      where: { isActive: true, workflow: { deletedAt: null } },
      select: {
        id: true,
        organizationId: true,
        workflowId: true,
        cronExpression: true,
        timezone: true,
      },
    });

    if (triggers.length > 0) {
      const existing = new Set(
        (
          await this.prisma.scheduledEvent.findMany({
            where: {
              systemKey: { in: triggers.map((trigger) => cronTriggerSystemKey(trigger.id)) },
            },
            select: { systemKey: true },
          })
        ).map((event) => event.systemKey),
      );

      const data = [];
      for (const trigger of triggers) {
        const systemKey = cronTriggerSystemKey(trigger.id);
        if (existing.has(systemKey)) continue;
        try {
          data.push({
            level: ScheduledEventLevel.WORKFLOW,
            action: ScheduledEventAction.RUN_CRON_TRIGGER,
            systemKey,
            organizationId: trigger.organizationId,
            workflowId: trigger.workflowId,
            dueAt: nextCronOccurrence(trigger.cronExpression, trigger.timezone, now),
            recurrence: trigger.cronExpression,
            recurrenceTimezone: trigger.timezone,
            createdByType: ScheduledEventActorType.SYSTEM,
          });
        } catch (error) {
          this.logger.error(
            `Cron trigger ${trigger.id} con expresión inválida (${trigger.cronExpression}): ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
      }

      if (data.length > 0) {
        const result = await this.prisma.scheduledEvent.createMany({ data, skipDuplicates: true });
        created += result.count;
      }
    }

    return created;
  }

  /** `PENDING` cuyo retraso ya supera su tolerancia. Los de sistema (`NULL`) no caducan. */
  private async expireOverdue(now: Date): Promise<number> {
    return this.prisma.$executeRaw`
      UPDATE "scheduled_events"
      SET "status" = 'EXPIRED'::"ScheduledEventStatus",
          "lastError" = 'Caducó: no se ejecutó dentro de su tolerancia',
          "executedAt" = ${toPgTimestamp(now)}::timestamp(3),
          "updatedAt" = ${toPgTimestamp(now)}::timestamp(3)
      WHERE "status" = 'PENDING'::"ScheduledEventStatus"
        AND "toleranceMinutes" IS NOT NULL
        AND "dueAt" + make_interval(mins => "toleranceMinutes") < ${toPgTimestamp(now)}::timestamp(3)`;
  }

  /**
   * `QUEUED` que debió ejecutarse hace rato y sigue ahí: su tarea se perdió o nunca se creó. Se
   * regresa a `PENDING` con otra versión (si la tarea vieja aparece, se descarta) y esta misma
   * corrida lo vuelve a encolar, o lo caduca la siguiente si ya pasó su tolerancia.
   */
  private async requeueOrphans(now: Date): Promise<number> {
    const cutoff = new Date(now.getTime() - ORPHAN_QUEUED_MINUTES * 60_000);
    const { count } = await this.prisma.scheduledEvent.updateMany({
      where: {
        status: ScheduledEventStatus.QUEUED,
        dueAt: { lt: cutoff },
        queuedAt: { lt: cutoff },
      },
      data: {
        status: ScheduledEventStatus.PENDING,
        queuedAt: null,
        version: { increment: 1 },
      },
    });
    return count;
  }

  /**
   * `RUNNING` que se quedó a medias. No se reintenta: pudo haber mandado el mensaje antes de morir,
   * y para el cliente vale más perder un seguimiento que recibirlo dos veces. Los recurrentes se
   * vuelven a armar para su siguiente ocurrencia.
   */
  private async failStuckRunning(now: Date): Promise<number> {
    const cutoff = new Date(now.getTime() - STUCK_RUNNING_MINUTES * 60_000);
    const stuck = await this.prisma.scheduledEvent.findMany({
      where: { status: ScheduledEventStatus.RUNNING, updatedAt: { lt: cutoff } },
      select: { id: true, version: true, recurrence: true, recurrenceTimezone: true },
    });

    for (const event of stuck) {
      if (event.recurrence) {
        await this.prisma.scheduledEvent.updateMany({
          where: { id: event.id, version: event.version, status: ScheduledEventStatus.RUNNING },
          data: {
            status: ScheduledEventStatus.PENDING,
            version: { increment: 1 },
            queuedAt: null,
            lastError: 'La ejecución anterior se interrumpió',
            dueAt: nextCronOccurrence(event.recurrence, event.recurrenceTimezone ?? 'UTC', now),
          },
        });
      } else {
        await this.prisma.scheduledEvent.updateMany({
          where: { id: event.id, version: event.version, status: ScheduledEventStatus.RUNNING },
          data: {
            status: ScheduledEventStatus.FAILED,
            lastError: 'La ejecución se interrumpió y no se reintenta para no duplicar el envío',
            executedAt: now,
          },
        });
      }
    }

    return stuck.length;
  }

  /** Un lote de `PENDING` que vencen dentro de la ventana, ya marcados `QUEUED`. */
  private async claimBatch(windowEnd: Date): Promise<ClaimedRow[]> {
    const now = toPgTimestamp(new Date());
    return this.prisma.$queryRaw<ClaimedRow[]>`
      WITH due AS (
        SELECT "id"
        FROM "scheduled_events"
        WHERE "status" = 'PENDING'::"ScheduledEventStatus"
          AND "dueAt" <= ${toPgTimestamp(windowEnd)}::timestamp(3)
        ORDER BY "dueAt"
        LIMIT ${BATCH_SIZE}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE "scheduled_events" AS e
      SET "status" = 'QUEUED'::"ScheduledEventStatus",
          "queuedAt" = ${now}::timestamp(3),
          "updatedAt" = ${now}::timestamp(3)
      FROM due
      WHERE e."id" = due."id"
      RETURNING e."id", e."version", e."dueAt"`;
  }
}
