import { NotFoundException } from '@nestjs/common';
import { ScheduledEventLevel, ScheduledEventStatus } from '@tesseract/database';
import { CronTriggersService } from './cron-triggers.service';
import { CreateCronTriggerDto } from './dto';

describe('CronTriggersService', () => {
  let service: CronTriggersService;
  let prisma: any;
  let workflows: { execute: jest.Mock };
  let scheduledEvents: { queueIfDueSoon: jest.Mock };

  const dto: CreateCronTriggerDto = {
    name: 'Recordatorio diario',
    cronExpression: '0 9 * * *',
    triggerMessage: 'Hola',
    workflowId: 'wf-1',
  };

  beforeEach(() => {
    prisma = {
      workflow: { findFirst: jest.fn() },
      whatsAppConfig: { findFirst: jest.fn() },
      workflowCronTrigger: {
        create: jest.fn(),
        update: jest.fn(),
        findFirst: jest.fn(),
        findUnique: jest.fn(),
        delete: jest.fn(),
      },
      scheduledEvent: {
        upsert: jest.fn(({ create }) => Promise.resolve({ id: 'evt-1', version: 1, ...create })),
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    workflows = { execute: jest.fn().mockResolvedValue({ id: 'exec-1' }) };
    scheduledEvents = { queueIfDueSoon: jest.fn() };
    service = new CronTriggersService(prisma, workflows as any, scheduledEvents as any);
  });

  describe('create', () => {
    // Fail-fast de UX: la barrera real está en WorkflowsService.execute()/executeStream()
    // (allowInternal), pero rechazar aquí evita crear un trigger que jamás podrá disparar
    // sobre un workflow interno de super admin.
    it('rechaza un workflow interno (isInternal: true)', async () => {
      prisma.workflow.findFirst.mockResolvedValue(null);

      await expect(service.create('org-1', dto)).rejects.toThrow(NotFoundException);
      expect(prisma.workflow.findFirst).toHaveBeenCalledWith({
        where: { id: 'wf-1', organizationId: 'org-1', deletedAt: null, isInternal: false },
      });
    });

    it('rechaza una expresión cron inválida', async () => {
      await expect(
        service.create('org-1', { ...dto, cronExpression: 'cada lunes' }),
      ).rejects.toThrow('Invalid cron expression');
    });

    it('un trigger activo se vuelve un evento recurrente de workflow', async () => {
      prisma.workflow.findFirst.mockResolvedValue({ id: 'wf-1' });
      prisma.workflowCronTrigger.create.mockResolvedValue({
        id: 'trigger-1',
        organizationId: 'org-1',
        workflowId: 'wf-1',
        isActive: true,
        cronExpression: dto.cronExpression,
        timezone: 'UTC',
      });

      await service.create('org-1', dto);

      const { where, create } = prisma.scheduledEvent.upsert.mock.calls[0][0];
      expect(where).toEqual({ systemKey: 'cron-trigger:trigger-1' });
      expect(create).toMatchObject({
        level: ScheduledEventLevel.WORKFLOW,
        action: 'RUN_CRON_TRIGGER',
        organizationId: 'org-1',
        workflowId: 'wf-1',
        recurrence: '0 9 * * *',
        recurrenceTimezone: 'UTC',
      });
      expect(scheduledEvents.queueIfDueSoon).toHaveBeenCalled();
    });

    it('un trigger inactivo no deja evento', async () => {
      prisma.workflow.findFirst.mockResolvedValue({ id: 'wf-1' });
      prisma.workflowCronTrigger.create.mockResolvedValue({
        id: 'trigger-1',
        isActive: false,
        cronExpression: dto.cronExpression,
        timezone: 'UTC',
      });

      await service.create('org-1', { ...dto, isActive: false });

      expect(prisma.scheduledEvent.upsert).not.toHaveBeenCalled();
      expect(prisma.scheduledEvent.deleteMany).toHaveBeenCalledWith({
        where: { systemKey: 'cron-trigger:trigger-1' },
      });
    });
  });

  it('editar la expresión sube la versión del evento y lo regresa a PENDING', async () => {
    prisma.workflowCronTrigger.findFirst.mockResolvedValue({
      id: 'trigger-1',
      cronExpression: '0 9 * * *',
      timezone: 'UTC',
    });
    prisma.workflowCronTrigger.update.mockResolvedValue({
      id: 'trigger-1',
      organizationId: 'org-1',
      workflowId: 'wf-1',
      isActive: true,
      cronExpression: '30 18 * * 1-5',
      timezone: 'America/Mexico_City',
    });

    await service.update('org-1', 'trigger-1', {
      cronExpression: '30 18 * * 1-5',
      timezone: 'America/Mexico_City',
    });

    const { update } = prisma.scheduledEvent.upsert.mock.calls[0][0];
    expect(update).toMatchObject({
      recurrence: '30 18 * * 1-5',
      recurrenceTimezone: 'America/Mexico_City',
      status: ScheduledEventStatus.PENDING,
      version: { increment: 1 },
    });
  });

  it('borrar el trigger borra su evento', async () => {
    prisma.workflowCronTrigger.findFirst.mockResolvedValue({ id: 'trigger-1' });

    await service.delete('org-1', 'trigger-1');

    expect(prisma.scheduledEvent.deleteMany).toHaveBeenCalledWith({
      where: { systemKey: 'cron-trigger:trigger-1' },
    });
    expect(prisma.workflowCronTrigger.delete).toHaveBeenCalledWith({ where: { id: 'trigger-1' } });
  });

  describe('runFromEvent', () => {
    it('ejecuta el workflow con el mensaje del trigger por el canal CRON', async () => {
      prisma.workflowCronTrigger.findUnique.mockResolvedValue({
        id: 'trigger-1',
        name: 'Diario',
        isActive: true,
        organizationId: 'org-1',
        workflowId: 'wf-1',
        cronExpression: '0 9 * * *',
        timezone: 'UTC',
        triggerMessage: 'Hola',
        whatsAppConfigId: 'wac-1',
      });

      const result = await service.runFromEvent('cron-trigger:trigger-1');

      expect(workflows.execute).toHaveBeenCalledWith(
        'org-1',
        'wf-1',
        { message: 'Hola' },
        { channel: 'CRON', cronTriggerId: 'trigger-1', whatsAppConfigId: 'wac-1' },
        undefined,
        undefined,
        undefined,
        'SCHEDULE',
      );
      expect(prisma.workflowCronTrigger.update).toHaveBeenCalledWith({
        where: { id: 'trigger-1' },
        data: { lastRunAt: expect.any(Date), nextRunAt: expect.any(Date) },
      });
      expect(result).toEqual({ executed: true, triggerId: 'trigger-1', executionId: 'exec-1' });
    });

    it('si el trigger ya no está activo, no ejecuta nada', async () => {
      prisma.workflowCronTrigger.findUnique.mockResolvedValue({ id: 'trigger-1', isActive: false });

      await expect(service.runFromEvent('cron-trigger:trigger-1')).resolves.toEqual({
        executed: false,
        reason: 'inactive',
      });
      expect(workflows.execute).not.toHaveBeenCalled();
    });
  });
});
