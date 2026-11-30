import { HttpStatus } from '@nestjs/common';
import { ScheduledEventLevel, ScheduledEventStatus } from '@tesseract/database';
import { ScheduledEventsExecutorService } from './scheduled-events-executor.service';

const MINUTE = 60_000;

function makeEvent(overrides: Record<string, unknown> = {}) {
  return {
    id: 'evt-1',
    level: ScheduledEventLevel.CONVERSATION,
    action: 'AGENT_TURN',
    status: ScheduledEventStatus.QUEUED,
    version: 3,
    dueAt: new Date(Date.now() - MINUTE),
    toleranceMinutes: 120,
    recurrence: null,
    recurrenceTimezone: null,
    organizationId: 'org-1',
    conversationId: 'conv-1',
    workflowId: 'wf-1',
    ...overrides,
  };
}

describe('ScheduledEventsExecutorService', () => {
  let prisma: any;
  let agentTurn: { run: jest.Mock };
  let systemActions: { run: jest.Mock };
  let audit: { recordSystem: jest.Mock };
  let service: ScheduledEventsExecutorService;

  beforeEach(() => {
    prisma = {
      scheduledEvent: {
        findUnique: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update: jest.fn(),
      },
    };
    agentTurn = { run: jest.fn() };
    systemActions = { run: jest.fn().mockResolvedValue({ deleted: 4 }) };
    audit = { recordSystem: jest.fn() };
    service = new ScheduledEventsExecutorService(
      prisma,
      agentTurn as any,
      systemActions as any,
      audit as any,
    );
  });

  it('ignora una tarea de una versión vieja (el evento se editó)', async () => {
    prisma.scheduledEvent.findUnique.mockResolvedValue(makeEvent({ version: 4 }));
    const outcome = await service.execute('evt-1', 3);
    expect(outcome).toEqual({
      status: HttpStatus.OK,
      body: { processed: false, reason: 'stale-version' },
    });
    expect(agentTurn.run).not.toHaveBeenCalled();
  });

  it('ignora un evento borrado', async () => {
    prisma.scheduledEvent.findUnique.mockResolvedValue(null);
    const outcome = await service.execute('evt-1', 3);
    expect(outcome.body.reason).toBe('deleted');
  });

  it('un reintento sobre RUNNING no reenvía: marca FAILED', async () => {
    prisma.scheduledEvent.findUnique.mockResolvedValue(
      makeEvent({ status: ScheduledEventStatus.RUNNING }),
    );
    await service.execute('evt-1', 3);

    expect(agentTurn.run).not.toHaveBeenCalled();
    expect(prisma.scheduledEvent.update).toHaveBeenCalledWith({
      where: { id: 'evt-1' },
      data: expect.objectContaining({ status: 'FAILED' }),
    });
  });

  it('caduca si llega fuera de su tolerancia', async () => {
    prisma.scheduledEvent.findUnique.mockResolvedValue(
      makeEvent({ dueAt: new Date(Date.now() - 3 * 60 * MINUTE), toleranceMinutes: 60 }),
    );
    await service.execute('evt-1', 3);

    expect(agentTurn.run).not.toHaveBeenCalled();
    expect(prisma.scheduledEvent.update).toHaveBeenCalledWith({
      where: { id: 'evt-1' },
      data: expect.objectContaining({ status: 'EXPIRED' }),
    });
    expect(audit.recordSystem).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'scheduled_event_expired', success: true }),
    );
  });

  it('reclama QUEUED → RUNNING antes de ejecutar; si otro ganó, no hace nada', async () => {
    prisma.scheduledEvent.findUnique.mockResolvedValue(makeEvent());
    prisma.scheduledEvent.updateMany.mockResolvedValueOnce({ count: 0 });

    const outcome = await service.execute('evt-1', 3);
    expect(prisma.scheduledEvent.updateMany).toHaveBeenCalledWith({
      where: { id: 'evt-1', version: 3, status: ScheduledEventStatus.QUEUED },
      data: { status: ScheduledEventStatus.RUNNING, attempts: { increment: 1 } },
    });
    expect(outcome.body.reason).toBe('already-claimed');
    expect(agentTurn.run).not.toHaveBeenCalled();
  });

  it('turno de agente exitoso: DONE con su resultado y a la bitácora', async () => {
    prisma.scheduledEvent.findUnique.mockResolvedValue(makeEvent());
    agentTurn.run.mockResolvedValue({ kind: 'done', result: { sent: true } });

    await service.execute('evt-1', 3);

    expect(prisma.scheduledEvent.update).toHaveBeenCalledWith({
      where: { id: 'evt-1' },
      data: expect.objectContaining({ status: 'DONE', result: { sent: true } }),
    });
    expect(audit.recordSystem).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'scheduled_event_done', resourceId: 'evt-1' }),
    );
  });

  it('conversación ocupada: regresa a QUEUED y responde 503 para que Cloud Tasks reintente', async () => {
    prisma.scheduledEvent.findUnique.mockResolvedValue(makeEvent());
    agentTurn.run.mockResolvedValue({ kind: 'busy' });

    const outcome = await service.execute('evt-1', 3);

    expect(outcome.status).toBe(HttpStatus.SERVICE_UNAVAILABLE);
    expect(prisma.scheduledEvent.updateMany).toHaveBeenLastCalledWith({
      where: { id: 'evt-1', version: 3, status: ScheduledEventStatus.RUNNING },
      data: { status: ScheduledEventStatus.QUEUED },
    });
    expect(prisma.scheduledEvent.update).not.toHaveBeenCalled();
  });

  it('un error inesperado no se reintenta: FAILED', async () => {
    prisma.scheduledEvent.findUnique.mockResolvedValue(makeEvent());
    agentTurn.run.mockRejectedValue(new Error('se cayó el canal'));

    const outcome = await service.execute('evt-1', 3);
    expect(outcome.status).toBe(HttpStatus.OK);
    expect(prisma.scheduledEvent.update).toHaveBeenCalledWith({
      where: { id: 'evt-1' },
      data: expect.objectContaining({ status: 'FAILED', lastError: 'se cayó el canal' }),
    });
  });

  it('una acción de sistema recurrente se rearma para su siguiente ocurrencia', async () => {
    prisma.scheduledEvent.findUnique.mockResolvedValue(
      makeEvent({
        level: ScheduledEventLevel.PLATFORM_INTERNAL,
        action: 'PURGE_SCHEDULED_EVENTS',
        toleranceMinutes: null,
        recurrence: '30 4 * * *',
        recurrenceTimezone: 'UTC',
        organizationId: null,
        conversationId: null,
      }),
    );

    await service.execute('evt-1', 3);

    expect(systemActions.run).toHaveBeenCalled();
    const { data } = prisma.scheduledEvent.update.mock.calls[0][0];
    expect(data.status).toBe(ScheduledEventStatus.PENDING);
    expect(data.version).toEqual({ increment: 1 });
    expect(data.dueAt.getTime()).toBeGreaterThan(Date.now());
    // Las limpiezas que salen bien no ensucian la bitácora.
    expect(audit.recordSystem).not.toHaveBeenCalled();
  });
});
