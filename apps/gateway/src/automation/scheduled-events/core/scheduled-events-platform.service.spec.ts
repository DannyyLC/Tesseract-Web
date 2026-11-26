import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { ScheduledEventLevel, ScheduledEventStatus } from '@tesseract/database';
import { ScheduledEventsPlatformService } from './scheduled-events-platform.service';

function platformEvent(overrides: Record<string, unknown> = {}) {
  return {
    id: 'evt-1',
    level: ScheduledEventLevel.PLATFORM_INTERNAL,
    action: 'CLEANUP_REFRESH_TOKENS',
    status: ScheduledEventStatus.PENDING,
    version: 4,
    recurrence: '0 0 * * *',
    recurrenceTimezone: 'UTC',
    dueAt: new Date(),
    ...overrides,
  };
}

describe('ScheduledEventsPlatformService', () => {
  let prisma: any;
  let events: { queueIfDueSoon: jest.Mock };
  let service: ScheduledEventsPlatformService;

  beforeEach(() => {
    prisma = {
      scheduledEvent: {
        findFirst: jest.fn().mockResolvedValue(platformEvent()),
        update: jest.fn(({ data }) => Promise.resolve(platformEvent({ ...data }))),
      },
    };
    events = { queueIfDueSoon: jest.fn() };
    service = new ScheduledEventsPlatformService(prisma, events as any);
  });

  it('solo administra eventos PLATFORM_INTERNAL (el cierre obligatorio no)', async () => {
    prisma.scheduledEvent.findFirst.mockResolvedValue(null);
    await expect(service.pause('evt-enforced')).rejects.toThrow(NotFoundException);
    expect(prisma.scheduledEvent.findFirst).toHaveBeenCalledWith({
      where: { id: 'evt-enforced', level: ScheduledEventLevel.PLATFORM_INTERNAL },
    });
  });

  describe('updateSchedule', () => {
    it('cambia el horario, sube la versión y reprograma a la siguiente ocurrencia', async () => {
      await service.updateSchedule('evt-1', {
        recurrence: '15 2 * * *',
        timezone: 'America/Mexico_City',
      });

      const { data } = prisma.scheduledEvent.update.mock.calls[0][0];
      expect(data).toMatchObject({
        recurrence: '15 2 * * *',
        recurrenceTimezone: 'America/Mexico_City',
        version: { increment: 1 },
        status: ScheduledEventStatus.PENDING,
      });
      expect(data.dueAt.getTime()).toBeGreaterThan(Date.now());
      expect(events.queueIfDueSoon).toHaveBeenCalled();
    });

    it('rechaza cron o zona inválidos', async () => {
      await expect(service.updateSchedule('evt-1', { recurrence: 'cada día' })).rejects.toThrow(
        BadRequestException,
      );
      await expect(service.updateSchedule('evt-1', { timezone: 'Marte/Base' })).rejects.toThrow(
        BadRequestException,
      );
    });

    it('si está pausado, cambia el horario pero sigue pausado', async () => {
      prisma.scheduledEvent.findFirst.mockResolvedValue(
        platformEvent({ status: ScheduledEventStatus.PAUSED }),
      );
      await service.updateSchedule('evt-1', { recurrence: '0 5 * * *' });

      const { data } = prisma.scheduledEvent.update.mock.calls[0][0];
      expect(data.status).toBeUndefined();
      expect(events.queueIfDueSoon).not.toHaveBeenCalled();
    });
  });

  it('pausar deja el evento PAUSED con otra versión (la tarea encolada se descarta)', async () => {
    await service.pause('evt-1');
    expect(prisma.scheduledEvent.update).toHaveBeenCalledWith({
      where: { id: 'evt-1' },
      data: { status: ScheduledEventStatus.PAUSED, version: { increment: 1 }, queuedAt: null },
    });
  });

  it('no pausa un evento en ejecución', async () => {
    prisma.scheduledEvent.findFirst.mockResolvedValue(
      platformEvent({ status: ScheduledEventStatus.RUNNING }),
    );
    await expect(service.pause('evt-1')).rejects.toThrow(ConflictException);
  });

  it('reanudar lo regresa a PENDING desde la siguiente ocurrencia', async () => {
    prisma.scheduledEvent.findFirst.mockResolvedValue(
      platformEvent({ status: ScheduledEventStatus.PAUSED }),
    );
    await service.resume('evt-1');

    const { data } = prisma.scheduledEvent.update.mock.calls[0][0];
    expect(data.status).toBe(ScheduledEventStatus.PENDING);
    expect(data.dueAt.getTime()).toBeGreaterThan(Date.now());
    expect(events.queueIfDueSoon).toHaveBeenCalled();
  });
});
