import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import {
  Prisma,
  ScheduledEventActorType,
  ScheduledEventLevel,
  ScheduledEventStatus,
  TriggerType,
  WorkflowCronTrigger,
} from '@tesseract/database';
import { PrismaService } from '../../platform/database/prisma.service';
import { InvalidTimezoneException } from '../../platform/common/exceptions';
import { isValidTimezone } from '../../platform/common/utils/resolve-timezone';
import { WorkflowsService } from '../workflows/workflows.service';
import { isValidCron, nextCronOccurrence } from '../scheduled-events/core/event-time';
import {
  cronTriggerSystemKey,
  ScheduledEventAction,
} from '../scheduled-events/core/scheduled-events.constants';
import { ScheduledEventsService } from '../scheduled-events/core/scheduled-events.service';
import { CreateCronTriggerDto, UpdateCronTriggerDto } from './dto';

/**
 * Cron triggers de workflows: ejecutar un workflow con un mensaje fijo según una expresión cron.
 *
 * No hay ningún cron dentro del proceso: cada trigger activo es un evento programado recurrente
 * (nivel `WORKFLOW`, acción `RUN_CRON_TRIGGER`) y lo dispara el despachador de eventos, que corre
 * aunque Cloud Run esté en cero. Antes se registraban en memoria al arrancar y solo corrían si había
 * una instancia encendida justo a esa hora. Aquí se mantiene ese evento sincronizado con el trigger.
 */
@Injectable()
export class CronTriggersService {
  private readonly logger = new Logger(CronTriggersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly workflowsService: WorkflowsService,
    private readonly scheduledEventsService: ScheduledEventsService,
  ) {}

  // ─── Public CRUD ──────────────────────────────────────────────────────────

  async create(organizationId: string, dto: CreateCronTriggerDto): Promise<WorkflowCronTrigger> {
    const tz = dto.timezone ?? 'UTC';
    this.validateCronExpression(dto.cronExpression, tz);
    if (dto.timezone) this.validateTimezone(dto.timezone);

    const workflow = await this.prisma.workflow.findFirst({
      // isInternal: false — un workflow interno de super admin no es del cliente; que no
      // aparezca ni pueda programarse un cron trigger sobre él es solo fail-fast (UX), la
      // barrera real está en WorkflowsService.execute()/executeStream().
      where: { id: dto.workflowId, organizationId, deletedAt: null, isInternal: false },
    });
    if (!workflow) throw new NotFoundException('Workflow not found');

    if (dto.whatsAppConfigId) {
      const wac = await this.prisma.whatsAppConfig.findFirst({
        where: { id: dto.whatsAppConfigId, organizationId, deletedAt: null },
      });
      if (!wac) throw new NotFoundException('WhatsApp config not found');
    }

    const trigger = await this.prisma.workflowCronTrigger.create({
      data: {
        name: dto.name,
        cronExpression: dto.cronExpression,
        timezone: tz,
        triggerMessage: dto.triggerMessage,
        workflowId: dto.workflowId,
        whatsAppConfigId: dto.whatsAppConfigId ?? null,
        organizationId,
        isActive: dto.isActive ?? true,
        nextRunAt: this.calcNextRunAt(dto.cronExpression, tz),
      },
    });

    await this.syncEvent(trigger);
    return trigger;
  }

  async update(
    organizationId: string,
    triggerId: string,
    dto: UpdateCronTriggerDto,
  ): Promise<WorkflowCronTrigger> {
    const trigger = await this.findOwnedOrFail(triggerId, organizationId);

    const newCron = dto.cronExpression ?? trigger.cronExpression;
    const newTz = dto.timezone ?? trigger.timezone;
    if (dto.timezone) this.validateTimezone(dto.timezone);
    this.validateCronExpression(newCron, newTz);

    if (dto.whatsAppConfigId) {
      const wac = await this.prisma.whatsAppConfig.findFirst({
        where: { id: dto.whatsAppConfigId, organizationId, deletedAt: null },
      });
      if (!wac) throw new NotFoundException('WhatsApp config not found');
    }

    const updated = await this.prisma.workflowCronTrigger.update({
      where: { id: triggerId },
      data: { ...dto, nextRunAt: this.calcNextRunAt(newCron, newTz) },
    });

    await this.syncEvent(updated);
    return updated;
  }

  async delete(organizationId: string, triggerId: string): Promise<void> {
    await this.findOwnedOrFail(triggerId, organizationId);
    await this.prisma.scheduledEvent.deleteMany({
      where: { systemKey: cronTriggerSystemKey(triggerId) },
    });
    await this.prisma.workflowCronTrigger.delete({ where: { id: triggerId } });
  }

  async setActive(
    organizationId: string,
    triggerId: string,
    isActive: boolean,
  ): Promise<WorkflowCronTrigger> {
    await this.findOwnedOrFail(triggerId, organizationId);

    const updated = await this.prisma.workflowCronTrigger.update({
      where: { id: triggerId },
      data: { isActive },
    });

    await this.syncEvent(updated);
    return updated;
  }

  async listByOrg(organizationId: string): Promise<WorkflowCronTrigger[]> {
    return this.prisma.workflowCronTrigger.findMany({
      where: { organizationId },
      orderBy: { createdAt: 'desc' },
    });
  }

  async findOne(organizationId: string, triggerId: string): Promise<WorkflowCronTrigger> {
    return this.findOwnedOrFail(triggerId, organizationId);
  }

  // ─── Ejecución (la llama el ejecutor de eventos) ───────────────────────────

  /**
   * Ejecuta el trigger dueño del evento `cron-trigger:<id>`. Lanza si la ejecución falla: el evento
   * guarda el error en `lastError` y, como es recurrente, se rearma para su siguiente ocurrencia.
   */
  async runFromEvent(systemKey: string | null): Promise<Prisma.InputJsonObject> {
    const prefix = cronTriggerSystemKey('');
    const triggerId = systemKey?.startsWith(prefix) ? systemKey.slice(prefix.length) : null;
    const trigger = triggerId
      ? await this.prisma.workflowCronTrigger.findUnique({ where: { id: triggerId } })
      : null;

    if (!trigger?.isActive) {
      this.logger.warn(`El cron trigger de ${systemKey} ya no existe o está inactivo`);
      return { executed: false, reason: 'inactive' };
    }

    const now = new Date();
    await this.prisma.workflowCronTrigger.update({
      where: { id: trigger.id },
      data: {
        lastRunAt: now,
        nextRunAt: this.calcNextRunAt(trigger.cronExpression, trigger.timezone),
      },
    });

    this.logger.log(
      `Cron trigger "${trigger.name}" [${trigger.id}] ejecuta el workflow ${trigger.workflowId}`,
    );

    const execution = await this.workflowsService.execute(
      trigger.organizationId,
      trigger.workflowId,
      { message: trigger.triggerMessage },
      {
        channel: 'CRON',
        cronTriggerId: trigger.id,
        ...(trigger.whatsAppConfigId && { whatsAppConfigId: trigger.whatsAppConfigId }),
      },
      undefined,
      undefined,
      undefined,
      TriggerType.SCHEDULE,
    );

    return { executed: true, triggerId: trigger.id, executionId: execution.id };
  }

  // ─── Private helpers ──────────────────────────────────────────────────────

  /**
   * Mantiene el evento recurrente del trigger: lo crea o actualiza si está activo, lo borra si no.
   * Cada cambio sube la versión, así que una tarea ya encolada con la expresión vieja se descarta.
   */
  private async syncEvent(trigger: WorkflowCronTrigger): Promise<void> {
    const systemKey = cronTriggerSystemKey(trigger.id);

    if (!trigger.isActive) {
      await this.prisma.scheduledEvent.deleteMany({ where: { systemKey } });
      return;
    }

    const dueAt = nextCronOccurrence(trigger.cronExpression, trigger.timezone, new Date());
    const event = await this.prisma.scheduledEvent.upsert({
      where: { systemKey },
      create: {
        level: ScheduledEventLevel.WORKFLOW,
        action: ScheduledEventAction.RUN_CRON_TRIGGER,
        systemKey,
        organizationId: trigger.organizationId,
        workflowId: trigger.workflowId,
        dueAt,
        recurrence: trigger.cronExpression,
        recurrenceTimezone: trigger.timezone,
        createdByType: ScheduledEventActorType.SYSTEM,
      },
      update: {
        workflowId: trigger.workflowId,
        dueAt,
        recurrence: trigger.cronExpression,
        recurrenceTimezone: trigger.timezone,
        status: ScheduledEventStatus.PENDING,
        queuedAt: null,
        lastError: null,
        version: { increment: 1 },
      },
    });

    await this.scheduledEventsService.queueIfDueSoon(event);
  }

  private async findOwnedOrFail(
    triggerId: string,
    organizationId: string,
  ): Promise<WorkflowCronTrigger> {
    const trigger = await this.prisma.workflowCronTrigger.findFirst({
      where: { id: triggerId, organizationId },
    });
    if (!trigger) throw new NotFoundException(`Cron trigger ${triggerId} not found`);
    return trigger;
  }

  private calcNextRunAt(cronExpression: string, timezone: string): Date {
    return nextCronOccurrence(cronExpression, timezone, new Date());
  }

  private validateCronExpression(expr: string, timezone: string): void {
    if (!isValidCron(expr, isValidTimezone(timezone) ? timezone : 'UTC')) {
      throw new Error(`Invalid cron expression: "${expr}"`);
    }
  }

  private validateTimezone(tz: string): void {
    if (!isValidTimezone(tz)) throw new InvalidTimezoneException(tz);
  }
}
