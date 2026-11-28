import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ConversationStatus,
  Prisma,
  ScheduledEvent,
  ScheduledEventActorType,
  ScheduledEventLevel,
  ScheduledEventStatus,
} from '@tesseract/database';
import { getPlanLimits } from '@tesseract/types';
import { PrismaService } from '@/platform/database/prisma.service';
import { CloudTasksService } from '@/platform/tasks/cloud-tasks.service';
import { resolveTimezone } from '@/platform/common/utils/resolve-timezone';
import { describeError } from '@/platform/common/utils/error-message';
import { parseLocalDateTime } from './event-time';
import {
  EVENTS_EXECUTE_PATH,
  SCHEDULED_EVENTS_TOOL_NAME,
  ScheduledEventAction,
} from './scheduled-events.constants';
import { readScheduledEventsSettings, ScheduledEventsSettings } from './scheduled-events.settings';

/** Estados de un evento que todavía puede ejecutarse. */
export const LIVE_STATUSES: ScheduledEventStatus[] = [
  ScheduledEventStatus.PENDING,
  ScheduledEventStatus.QUEUED,
  ScheduledEventStatus.RUNNING,
];

export interface EventActor {
  type: ScheduledEventActorType;
  id?: string | null;
}

export interface EventLimits {
  maxPendingPerConversation: number;
  horizonDays: number;
}

export interface CreateConversationEventInput {
  organizationId: string;
  conversationId: string;
  dueAt: Date;
  notes?: string | null;
  toleranceMinutes?: number | null;
  actor: EventActor;
}

export interface UpdateEventInput {
  dueAt?: Date;
  notes?: string | null;
  toleranceMinutes?: number | null;
  actor: EventActor;
}

/** Forma pública de un evento (panel y tool del agente). */
export interface ScheduledEventView {
  id: string;
  level: ScheduledEventLevel;
  action: string;
  status: ScheduledEventStatus;
  dueAt: Date;
  notes: string | null;
  toleranceMinutes: number | null;
  organizationId: string | null;
  workflowId: string | null;
  conversationId: string | null;
  recurrence: string | null;
  recurrenceTimezone: string | null;
  createdByType: ScheduledEventActorType;
  createdById: string | null;
  updatedByType: ScheduledEventActorType | null;
  updatedById: string | null;
  executedAt: Date | null;
  lastError: string | null;
  result: Prisma.JsonValue | null;
  createdAt: Date;
  updatedAt: Date;
}

export function toEventView(event: ScheduledEvent): ScheduledEventView {
  return {
    id: event.id,
    level: event.level,
    action: event.action,
    status: event.status,
    dueAt: event.dueAt,
    notes: event.notes,
    toleranceMinutes: event.toleranceMinutes,
    organizationId: event.organizationId,
    workflowId: event.workflowId,
    conversationId: event.conversationId,
    recurrence: event.recurrence,
    recurrenceTimezone: event.recurrenceTimezone,
    createdByType: event.createdByType,
    createdById: event.createdById,
    updatedByType: event.updatedByType,
    updatedById: event.updatedById,
    executedAt: event.executedAt,
    lastError: event.lastError,
    result: event.result,
    createdAt: event.createdAt,
    updatedAt: event.updatedAt,
  };
}

/**
 * Alta, edición, borrado y encolado de eventos programados. Es la única puerta: la usan el panel,
 * la tool del agente y el super admin, así que los límites se aplican igual venga de donde venga.
 * Ver docs/plans/eventos-programados.md.
 */
@Injectable()
export class ScheduledEventsService {
  private readonly logger = new Logger(ScheduledEventsService.name);
  readonly settings: ScheduledEventsSettings;

  constructor(
    private readonly prisma: PrismaService,
    private readonly cloudTasks: CloudTasksService,
    configService: ConfigService,
  ) {
    this.settings = readScheduledEventsSettings(configService);
  }

  // ─── Límites ──────────────────────────────────────────────────────────

  /** Límites efectivos: los del plan, salvo override de la organización. */
  async getLimits(organizationId: string): Promise<EventLimits> {
    const organization = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      select: {
        plan: true,
        customMaxPendingEventsPerConversation: true,
        customMaxEventHorizonDays: true,
      },
    });

    if (!organization) {
      throw new NotFoundException('Organización no encontrada');
    }

    const planLimits = getPlanLimits(organization.plan);
    return {
      maxPendingPerConversation:
        organization.customMaxPendingEventsPerConversation ??
        planLimits.maxPendingEventsPerConversation,
      horizonDays: organization.customMaxEventHorizonDays ?? planLimits.maxEventHorizonDays,
    };
  }

  // ─── Fechas del panel ─────────────────────────────────────────────────

  /**
   * Convierte la fecha sin zona que manda el panel ("2026-11-27T14:00") al instante real, en la
   * zona del workflow de la conversación. Es la misma regla que sigue el agente: así una persona
   * en otro país que escribe "14:00" agenda las 14:00 del workflow, no las suyas.
   *
   * Se identifica la conversación directamente (alta) o por el evento (edición).
   */
  async resolveLocalDueAt(
    organizationId: string,
    target: { conversationId: string } | { eventId: string },
    localDateTime: string,
  ): Promise<Date> {
    let conversationId: string | null;
    if ('eventId' in target) {
      const event = await this.prisma.scheduledEvent.findFirst({
        where: { id: target.eventId, organizationId },
        select: { conversationId: true },
      });
      if (!event) throw new NotFoundException('Evento no encontrado');
      conversationId = event.conversationId;
    } else {
      conversationId = target.conversationId;
    }
    if (!conversationId) {
      throw new BadRequestException('Solo los eventos de una conversación se editan desde aquí');
    }

    const conversation = await this.prisma.conversation.findFirst({
      where: { id: conversationId, organizationId, deletedAt: null },
      select: { workflow: { select: { timezone: true, organization: { select: { timezone: true } } } } },
    });
    if (!conversation) throw new NotFoundException('Conversación no encontrada');

    const timezone = resolveTimezone(
      conversation.workflow?.organization?.timezone,
      conversation.workflow?.timezone,
    );
    const instant = parseLocalDateTime(localDateTime, timezone);
    if (!instant) {
      throw new BadRequestException(`Fecha inválida: "${localDateTime}"`);
    }
    return instant;
  }

  // ─── Lectura ──────────────────────────────────────────────────────────

  /** Eventos vivos de una conversación, del más próximo al más lejano. */
  async listLiveForConversation(
    organizationId: string,
    conversationId: string,
  ): Promise<ScheduledEvent[]> {
    return this.prisma.scheduledEvent.findMany({
      where: { organizationId, conversationId, status: { in: LIVE_STATUSES } },
      orderBy: { dueAt: 'asc' },
    });
  }

  /**
   * Listado para el panel de la organización. Nunca devuelve `PLATFORM_INTERNAL`: el filtro va en
   * la consulta, no en la UI.
   */
  async listForOrganization(
    organizationId: string,
    filters: {
      conversationId?: string;
      workflowId?: string;
      status?: ScheduledEventStatus;
      take?: number;
    },
  ): Promise<ScheduledEvent[]> {
    return this.prisma.scheduledEvent.findMany({
      where: {
        organizationId,
        level: { not: ScheduledEventLevel.PLATFORM_INTERNAL },
        ...(filters.conversationId && { conversationId: filters.conversationId }),
        ...(filters.workflowId && { workflowId: filters.workflowId }),
        ...(filters.status && { status: filters.status }),
      },
      orderBy: { dueAt: 'desc' },
      take: Math.min(filters.take ?? 100, 500),
    });
  }

  /** Listado del super admin: todos los niveles, de todas las organizaciones. */
  async listForAdmin(filters: {
    organizationId?: string;
    workflowId?: string;
    level?: ScheduledEventLevel;
    status?: ScheduledEventStatus;
    action?: string;
    take?: number;
  }): Promise<ScheduledEvent[]> {
    return this.prisma.scheduledEvent.findMany({
      where: {
        ...(filters.organizationId && { organizationId: filters.organizationId }),
        ...(filters.workflowId && { workflowId: filters.workflowId }),
        ...(filters.level && { level: filters.level }),
        ...(filters.status && { status: filters.status }),
        ...(filters.action && { action: filters.action }),
      },
      orderBy: { updatedAt: 'desc' },
      take: Math.min(filters.take ?? 100, 500),
    });
  }

  async getForOrganization(organizationId: string, eventId: string): Promise<ScheduledEvent> {
    const event = await this.prisma.scheduledEvent.findFirst({
      where: {
        id: eventId,
        organizationId,
        level: { not: ScheduledEventLevel.PLATFORM_INTERNAL },
      },
    });
    if (!event) {
      throw new NotFoundException('Evento no encontrado');
    }
    return event;
  }

  // ─── Escritura ────────────────────────────────────────────────────────

  /**
   * Programa un evento en una conversación. La fila de la conversación se bloquea durante la
   * validación para que dos altas simultáneas no se salten el límite de pendientes.
   */
  async createConversationEvent(input: CreateConversationEventInput): Promise<ScheduledEvent> {
    const notes = this.normalizeNotes(input.notes);
    const toleranceMinutes = this.resolveTolerance(input.toleranceMinutes);
    const limits = await this.getLimits(input.organizationId);
    this.assertDueAt(input.dueAt, limits);

    const event = await this.prisma.$transaction(async (tx) => {
      const conversation = await this.lockConversation(
        tx,
        input.organizationId,
        input.conversationId,
      );

      if (conversation.status === ConversationStatus.CLOSED) {
        throw new ConflictException(
          'La conversación está cerrada: no se le pueden programar eventos',
        );
      }

      // Sin la herramienta en el workflow el evento se creaba y fallaba al ejecutarse
      // (FAILED en el executor). Se rechaza aquí, donde quien lo programa puede corregirlo.
      const hasTool = await tx.tenantTool.count({
        where: {
          organizationId: input.organizationId,
          deletedAt: null,
          toolCatalog: { toolName: SCHEDULED_EVENTS_TOOL_NAME },
          workflows: { some: { id: conversation.workflowId } },
        },
      });
      if (!hasTool) {
        throw new ConflictException(
          'El workflow de esta conversación no tiene la herramienta de eventos programados',
        );
      }

      await this.assertCapacityAndSeparation(tx, {
        organizationId: input.organizationId,
        conversationId: input.conversationId,
        dueAt: input.dueAt,
        limits,
      });

      return tx.scheduledEvent.create({
        data: {
          level: ScheduledEventLevel.CONVERSATION,
          action: ScheduledEventAction.AGENT_TURN,
          organizationId: input.organizationId,
          workflowId: conversation.workflowId,
          conversationId: input.conversationId,
          dueAt: input.dueAt,
          notes,
          toleranceMinutes,
          createdByType: input.actor.type,
          createdById: input.actor.id ?? null,
        },
      });
    });

    await this.queueIfDueSoon(event);
    return event;
  }

  /**
   * Edita fecha, nota o tolerancia. Sube la versión y regresa el evento a `PENDING`: si ya había
   * una tarea en Cloud Tasks, llega con la versión vieja y se descarta sola.
   */
  async updateEvent(
    organizationId: string,
    eventId: string,
    input: UpdateEventInput,
    options: { conversationId?: string; allowSystemLevels?: boolean } = {},
  ): Promise<ScheduledEvent> {
    const limits = await this.getLimits(organizationId);
    if (input.dueAt) this.assertDueAt(input.dueAt, limits);
    const notes = input.notes === undefined ? undefined : this.normalizeNotes(input.notes);
    const toleranceMinutes =
      input.toleranceMinutes === undefined
        ? undefined
        : this.resolveTolerance(input.toleranceMinutes);

    const event = await this.prisma.$transaction(async (tx) => {
      const current = await tx.scheduledEvent.findFirst({
        where: {
          id: eventId,
          organizationId,
          ...(options.conversationId && { conversationId: options.conversationId }),
        },
      });

      if (!current) throw new NotFoundException('Evento no encontrado');
      this.assertEditableLevel(current, options.allowSystemLevels);

      if (
        current.status !== ScheduledEventStatus.PENDING &&
        current.status !== ScheduledEventStatus.QUEUED
      ) {
        throw new ConflictException(`El evento ya no se puede editar (estado ${current.status})`);
      }

      if (input.dueAt && current.conversationId) {
        await this.lockConversation(tx, organizationId, current.conversationId);
        await this.assertCapacityAndSeparation(tx, {
          organizationId,
          conversationId: current.conversationId,
          dueAt: input.dueAt,
          limits,
          excludeEventId: current.id,
        });
      }

      return tx.scheduledEvent.update({
        where: { id: current.id },
        data: {
          ...(input.dueAt && { dueAt: input.dueAt }),
          ...(notes !== undefined && { notes }),
          ...(toleranceMinutes !== undefined && { toleranceMinutes }),
          status: ScheduledEventStatus.PENDING,
          queuedAt: null,
          version: { increment: 1 },
          updatedByType: input.actor.type,
          updatedById: input.actor.id ?? null,
        },
      });
    });

    await this.queueIfDueSoon(event);
    return event;
  }

  /**
   * Borra un evento. Es borrado real (no hay estado "cancelado"): si su tarea ya estaba en Cloud
   * Tasks, el ejecutor no lo encuentra y termina sin hacer nada.
   */
  async deleteEvent(
    organizationId: string,
    eventId: string,
    options: { conversationId?: string; allowSystemLevels?: boolean } = {},
  ): Promise<ScheduledEvent> {
    const current = await this.prisma.scheduledEvent.findFirst({
      where: {
        id: eventId,
        organizationId,
        ...(options.conversationId && { conversationId: options.conversationId }),
      },
    });

    if (!current) throw new NotFoundException('Evento no encontrado');
    this.assertEditableLevel(current, options.allowSystemLevels);

    if (current.status === ScheduledEventStatus.RUNNING) {
      throw new ConflictException('El evento se está ejecutando en este momento');
    }

    await this.prisma.scheduledEvent.delete({ where: { id: current.id } });
    return current;
  }

  /**
   * Borra los eventos vivos de una conversación. Solo para acciones que hacen imposible
   * cualquier evento futuro (bloquear al contacto): no lo usa el cierre normal, que se rechaza.
   */
  async deleteLiveForConversation(conversationId: string): Promise<number> {
    const { count } = await this.prisma.scheduledEvent.deleteMany({
      where: {
        conversationId,
        status: { in: [ScheduledEventStatus.PENDING, ScheduledEventStatus.QUEUED] },
      },
    });
    return count;
  }

  // ─── Encolado ─────────────────────────────────────────────────────────

  /**
   * Si el evento vence antes de la siguiente corrida del despachador (`now + W`), se encola ya.
   * No hace falta saber cuándo corrió el despachador: corre al menos una vez cada `W`, así que lo
   * que vence más lejos siempre encuentra una corrida antes.
   */
  async queueIfDueSoon(event: ScheduledEvent): Promise<void> {
    if (event.status !== ScheduledEventStatus.PENDING) return;

    const windowEnd = Date.now() + this.settings.dispatchWindowMinutes * 60_000;
    if (event.dueAt.getTime() > windowEnd) return;

    // Paso atómico PENDING → QUEUED: si el despachador lo toma a la vez, solo uno gana.
    const claimed = await this.prisma.scheduledEvent.updateMany({
      where: { id: event.id, version: event.version, status: ScheduledEventStatus.PENDING },
      data: { status: ScheduledEventStatus.QUEUED, queuedAt: new Date() },
    });

    if (claimed.count === 1) {
      await this.enqueueOrRevert(event.id, event.version, event.dueAt);
    }
  }

  /**
   * Crea la tarea de un evento ya `QUEUED`. Si Cloud Tasks falla, lo regresa a `PENDING` para que
   * la siguiente corrida del despachador lo vuelva a intentar.
   */
  async enqueueOrRevert(eventId: string, version: number, dueAt: Date): Promise<boolean> {
    try {
      await this.cloudTasks.enqueue({
        path: EVENTS_EXECUTE_PATH,
        queue: this.settings.queue,
        scheduleTime: dueAt.getTime() > Date.now() ? dueAt : new Date(),
        taskId: `evt-${eventId}-v${version}`,
        payload: { eventId, version },
      });
      return true;
    } catch (error) {
      // `describeError` y no solo `.message`: los errores de red de Node pueden venir sin
      // mensaje y el motivo real (cola, credenciales, conexión) queda en su causa.
      this.logger.error(
        `No se pudo encolar el evento ${eventId} v${version} en la cola ${
          this.settings.queue
        }: ${describeError(error)}`,
      );
      await this.prisma.scheduledEvent.updateMany({
        where: { id: eventId, version, status: ScheduledEventStatus.QUEUED },
        data: { status: ScheduledEventStatus.PENDING, queuedAt: null },
      });
      return false;
    }
  }

  // ─── Validaciones ─────────────────────────────────────────────────────

  private normalizeNotes(notes: string | null | undefined): string | null {
    const trimmed = (notes ?? '').trim();
    if (!trimmed) return null;
    if (trimmed.length > this.settings.maxNoteLength) {
      throw new BadRequestException(
        `La nota no puede pasar de ${this.settings.maxNoteLength} caracteres`,
      );
    }
    return trimmed;
  }

  private resolveTolerance(toleranceMinutes: number | null | undefined): number {
    if (toleranceMinutes === null || toleranceMinutes === undefined) {
      return this.settings.toleranceDefaultMinutes;
    }
    const { toleranceMinMinutes: min, toleranceMaxMinutes: max } = this.settings;
    if (!Number.isInteger(toleranceMinutes) || toleranceMinutes < min || toleranceMinutes > max) {
      throw new BadRequestException(`La tolerancia debe estar entre ${min} y ${max} minutos`);
    }
    return toleranceMinutes;
  }

  private assertDueAt(dueAt: Date, limits: EventLimits): void {
    if (Number.isNaN(dueAt.getTime())) {
      throw new BadRequestException('Fecha inválida');
    }

    if (limits.maxPendingPerConversation <= 0 || limits.horizonDays <= 0) {
      throw new ForbiddenException('El plan de la organización no incluye eventos programados');
    }

    const now = Date.now();
    if (dueAt.getTime() < now + 60_000) {
      throw new BadRequestException('El evento debe programarse al menos un minuto en el futuro');
    }

    const horizon = now + limits.horizonDays * 24 * 60 * 60_000;
    if (dueAt.getTime() > horizon) {
      throw new BadRequestException(
        `El evento no puede programarse a más de ${limits.horizonDays} días`,
      );
    }
  }

  private assertEditableLevel(event: ScheduledEvent, allowSystemLevels?: boolean): void {
    if (allowSystemLevels) return;
    if (
      event.level === ScheduledEventLevel.PLATFORM_INTERNAL ||
      event.level === ScheduledEventLevel.PLATFORM_ENFORCED
    ) {
      throw new ForbiddenException('Este evento lo administra la plataforma');
    }
  }

  private async lockConversation(
    tx: Prisma.TransactionClient,
    organizationId: string,
    conversationId: string,
  ) {
    // `FOR UPDATE` serializa altas y ediciones de la misma conversación: el conteo de pendientes y
    // la separación se validan sin que otra transacción los cambie a la vez.
    await tx.$queryRaw`SELECT "id" FROM "conversations" WHERE "id" = ${conversationId} FOR UPDATE`;

    const conversation = await tx.conversation.findFirst({
      where: { id: conversationId, organizationId, deletedAt: null },
      select: { id: true, workflowId: true, status: true },
    });

    if (!conversation) {
      throw new NotFoundException('Conversación no encontrada');
    }
    return conversation;
  }

  private async assertCapacityAndSeparation(
    tx: Prisma.TransactionClient,
    params: {
      organizationId: string;
      conversationId: string;
      dueAt: Date;
      limits: EventLimits;
      excludeEventId?: string;
    },
  ): Promise<void> {
    const live = await tx.scheduledEvent.findMany({
      where: {
        organizationId: params.organizationId,
        conversationId: params.conversationId,
        status: { in: LIVE_STATUSES },
        ...(params.excludeEventId && { id: { not: params.excludeEventId } }),
      },
      select: { id: true, dueAt: true },
    });

    if (!params.excludeEventId && live.length >= params.limits.maxPendingPerConversation) {
      throw new ConflictException(
        `La conversación ya tiene ${live.length} eventos pendientes (máximo ` +
          `${params.limits.maxPendingPerConversation}). Edita o elimina uno en lugar de crear otro.`,
      );
    }

    const separationMs = this.settings.minSeparationMinutes * 60_000;
    const tooClose = live.find(
      (other) => Math.abs(other.dueAt.getTime() - params.dueAt.getTime()) < separationMs,
    );

    if (tooClose) {
      throw new ConflictException(
        `Ya hay un evento a menos de ${this.settings.minSeparationMinutes} min de esa hora ` +
          `(id ${tooClose.id}). Edítalo en lugar de crear otro.`,
      );
    }
  }
}
