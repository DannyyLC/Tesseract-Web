import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ScheduledEventActorType,
  ScheduledEventLevel,
  ScheduledEventStatus,
} from '@tesseract/database';
import { ScheduledEventsService } from './scheduled-events.service';

const ORG = 'org-1';
const CONV = 'conv-1';
const AGENT = { type: ScheduledEventActorType.AGENT };
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

function configWith(env: Record<string, string>): ConfigService {
  return { get: (key: string, fallback?: unknown) => env[key] ?? fallback } as ConfigService;
}

function makeEvent(overrides: Record<string, unknown> = {}) {
  return {
    id: 'evt-1',
    level: ScheduledEventLevel.CONVERSATION,
    action: 'AGENT_TURN',
    status: ScheduledEventStatus.PENDING,
    version: 1,
    dueAt: new Date(Date.now() + 3 * 60 * MINUTE),
    organizationId: ORG,
    conversationId: CONV,
    ...overrides,
  };
}

describe('ScheduledEventsService', () => {
  let prisma: any;
  let tx: any;
  let cloudTasks: { enqueue: jest.Mock };
  let service: ScheduledEventsService;

  const build = (env: Record<string, string> = {}) => {
    service = new ScheduledEventsService(prisma, cloudTasks as any, configWith(env));
  };

  beforeEach(() => {
    tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      conversation: {
        findFirst: jest.fn().mockResolvedValue({ id: CONV, workflowId: 'wf-1', status: 'ACTIVE' }),
      },
      // Por defecto el workflow tiene la tool de eventos.
      tenantTool: { count: jest.fn().mockResolvedValue(1) },
      scheduledEvent: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn(),
        create: jest.fn(({ data }) => Promise.resolve(makeEvent({ ...data, id: 'evt-new' }))),
        update: jest.fn(({ data }) => Promise.resolve(makeEvent({ ...data, version: 2 }))),
      },
    };
    prisma = {
      organization: {
        findUnique: jest.fn().mockResolvedValue({
          plan: 'GROWTH',
          customMaxPendingEventsPerConversation: null,
          customMaxEventHorizonDays: null,
        }),
      },
      scheduledEvent: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findFirst: jest.fn(),
        delete: jest.fn(),
      },
      $transaction: jest.fn((callback: (client: unknown) => unknown) =>
        Promise.resolve(callback(tx)),
      ),
    };
    cloudTasks = { enqueue: jest.fn().mockResolvedValue({ created: true }) };
    build();
  });

  describe('getLimits', () => {
    it('usa los del plan de pago (3 pendientes, 30 días)', async () => {
      await expect(service.getLimits(ORG)).resolves.toEqual({
        maxPendingPerConversation: 3,
        horizonDays: 30,
      });
    });

    it('el override de la organización gana', async () => {
      prisma.organization.findUnique.mockResolvedValue({
        plan: 'GROWTH',
        customMaxPendingEventsPerConversation: 10,
        customMaxEventHorizonDays: 365,
      });
      await expect(service.getLimits(ORG)).resolves.toEqual({
        maxPendingPerConversation: 10,
        horizonDays: 365,
      });
    });
  });

  describe('createConversationEvent', () => {
    const create = (dueInMs: number, extra: Record<string, unknown> = {}) =>
      service.createConversationEvent({
        organizationId: ORG,
        conversationId: CONV,
        dueAt: new Date(Date.now() + dueInMs),
        actor: AGENT,
        ...extra,
      });

    it('crea el evento con la tolerancia por defecto y bloquea la conversación', async () => {
      await create(3 * 60 * MINUTE, { notes: '  seguimiento 1 de 5  ' });

      expect(tx.$queryRaw).toHaveBeenCalled();
      expect(tx.scheduledEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          level: ScheduledEventLevel.CONVERSATION,
          action: 'AGENT_TURN',
          workflowId: 'wf-1',
          notes: 'seguimiento 1 de 5',
          toleranceMinutes: 120,
          createdByType: ScheduledEventActorType.AGENT,
        }),
      });
    });

    it('el plan gratuito (0) no puede crear eventos', async () => {
      prisma.organization.findUnique.mockResolvedValue({ plan: 'FREE' });
      await expect(create(3 * 60 * MINUTE)).rejects.toThrow(ForbiddenException);
    });

    it('rechaza fechas pasadas o más allá del horizonte', async () => {
      await expect(create(-MINUTE)).rejects.toThrow(BadRequestException);
      await expect(create(31 * DAY)).rejects.toThrow(BadRequestException);
    });

    it('rechaza si ya se llegó al máximo de pendientes', async () => {
      tx.scheduledEvent.findMany.mockResolvedValue([
        { id: 'a', dueAt: new Date(Date.now() + DAY) },
        { id: 'b', dueAt: new Date(Date.now() + 2 * DAY) },
        { id: 'c', dueAt: new Date(Date.now() + 3 * DAY) },
      ]);
      await expect(create(10 * DAY)).rejects.toThrow(ConflictException);
    });

    it('rechaza si hay otro evento a menos de la separación mínima', async () => {
      tx.scheduledEvent.findMany.mockResolvedValue([
        { id: 'cercano', dueAt: new Date(Date.now() + 3 * 60 * MINUTE + 20 * MINUTE) },
      ]);
      await expect(create(3 * 60 * MINUTE)).rejects.toThrow(/cercano/);
    });

    it('no programa en una conversación cerrada', async () => {
      tx.conversation.findFirst.mockResolvedValue({
        id: CONV,
        workflowId: 'wf-1',
        status: 'CLOSED',
      });
      await expect(create(3 * 60 * MINUTE)).rejects.toThrow(ConflictException);
    });

    it('no programa si el workflow no tiene la tool de eventos (409, no FAILED al ejecutar)', async () => {
      tx.tenantTool.count.mockResolvedValue(0);
      await expect(create(3 * 60 * MINUTE)).rejects.toThrow(ConflictException);
      expect(tx.tenantTool.count).toHaveBeenCalledWith({
        where: expect.objectContaining({
          organizationId: ORG,
          deletedAt: null,
          toolCatalog: { toolName: 'scheduled_events' },
          workflows: { some: { id: 'wf-1' } },
        }),
      });
      expect(tx.scheduledEvent.create).not.toHaveBeenCalled();
    });

    it('rechaza notas demasiado largas y tolerancias fuera de rango', async () => {
      await expect(create(3 * 60 * MINUTE, { notes: 'x'.repeat(1001) })).rejects.toThrow(
        BadRequestException,
      );
      await expect(create(3 * 60 * MINUTE, { toleranceMinutes: 5 })).rejects.toThrow(
        BadRequestException,
      );
    });

    it('si vence dentro de la ventana del despachador, lo encola ya con su hora exacta', async () => {
      const event = await create(30 * MINUTE);

      expect(prisma.scheduledEvent.updateMany).toHaveBeenCalledWith({
        where: { id: 'evt-new', version: 1, status: ScheduledEventStatus.PENDING },
        data: { status: ScheduledEventStatus.QUEUED, queuedAt: expect.any(Date) },
      });
      expect(cloudTasks.enqueue).toHaveBeenCalledWith({
        path: '/api/scheduled-events/internal/execute',
        queue: 'tesseract-events',
        scheduleTime: event.dueAt,
        taskId: 'evt-evt-new-v1',
        payload: { eventId: 'evt-new', version: 1 },
      });
    });

    it('si vence más allá de la ventana, lo deja al despachador', async () => {
      await create(5 * DAY);
      expect(cloudTasks.enqueue).not.toHaveBeenCalled();
    });

    it('si Cloud Tasks falla, regresa el evento a PENDING', async () => {
      cloudTasks.enqueue.mockRejectedValue(new Error('cola caída'));
      await create(30 * MINUTE);
      expect(prisma.scheduledEvent.updateMany).toHaveBeenLastCalledWith({
        where: { id: 'evt-new', version: 1, status: ScheduledEventStatus.QUEUED },
        data: { status: ScheduledEventStatus.PENDING, queuedAt: null },
      });
    });
  });

  describe('updateEvent', () => {
    it('sube la versión y regresa a PENDING para invalidar la tarea vieja', async () => {
      tx.scheduledEvent.findFirst.mockResolvedValue(
        makeEvent({ status: ScheduledEventStatus.QUEUED }),
      );

      await service.updateEvent(ORG, 'evt-1', {
        dueAt: new Date(Date.now() + 2 * DAY),
        actor: AGENT,
      });

      expect(tx.scheduledEvent.update).toHaveBeenCalledWith({
        where: { id: 'evt-1' },
        data: expect.objectContaining({
          status: ScheduledEventStatus.PENDING,
          queuedAt: null,
          version: { increment: 1 },
          updatedByType: ScheduledEventActorType.AGENT,
        }),
      });
    });

    it('no edita un evento que ya se ejecutó', async () => {
      tx.scheduledEvent.findFirst.mockResolvedValue(
        makeEvent({ status: ScheduledEventStatus.DONE }),
      );
      await expect(service.updateEvent(ORG, 'evt-1', { notes: 'x', actor: AGENT })).rejects.toThrow(
        ConflictException,
      );
    });

    it('la organización no edita eventos de plataforma', async () => {
      tx.scheduledEvent.findFirst.mockResolvedValue(
        makeEvent({ level: ScheduledEventLevel.PLATFORM_ENFORCED }),
      );
      await expect(service.updateEvent(ORG, 'evt-1', { notes: 'x', actor: AGENT })).rejects.toThrow(
        ForbiddenException,
      );
    });
  });

  describe('deleteEvent', () => {
    it('borra la fila', async () => {
      prisma.scheduledEvent.findFirst.mockResolvedValue(makeEvent());
      await service.deleteEvent(ORG, 'evt-1');
      expect(prisma.scheduledEvent.delete).toHaveBeenCalledWith({ where: { id: 'evt-1' } });
    });

    it('no borra un evento en ejecución', async () => {
      prisma.scheduledEvent.findFirst.mockResolvedValue(
        makeEvent({ status: ScheduledEventStatus.RUNNING }),
      );
      await expect(service.deleteEvent(ORG, 'evt-1')).rejects.toThrow(ConflictException);
    });

    it('no existe fuera de la organización', async () => {
      prisma.scheduledEvent.findFirst.mockResolvedValue(null);
      await expect(service.deleteEvent(ORG, 'evt-x')).rejects.toThrow(NotFoundException);
    });
  });

  describe('resolveLocalDueAt (fechas del panel)', () => {
    const workflowIn = (timezone: string | null, orgTimezone = 'America/Mexico_City') => ({
      workflow: { timezone, organization: { timezone: orgTimezone } },
    });

    it('interpreta la hora en la zona del workflow, no en la de quien agenda', async () => {
      prisma.conversation = { findFirst: jest.fn().mockResolvedValue(workflowIn(null)) };

      const dueAt = await service.resolveLocalDueAt(
        ORG,
        { conversationId: CONV },
        '2026-12-01T14:00',
      );

      // 14:00 en Ciudad de México (UTC-6) son las 20:00 UTC.
      expect(dueAt.toISOString()).toBe('2026-12-01T20:00:00.000Z');
      expect(prisma.conversation.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: CONV, organizationId: ORG, deletedAt: null } }),
      );
    });

    it('la zona propia del workflow manda sobre la de la organización', async () => {
      prisma.conversation = {
        findFirst: jest.fn().mockResolvedValue(workflowIn('America/Bogota')),
      };

      const dueAt = await service.resolveLocalDueAt(
        ORG,
        { conversationId: CONV },
        '2026-12-01T14:00',
      );

      expect(dueAt.toISOString()).toBe('2026-12-01T19:00:00.000Z');
    });

    it('en una edición resuelve la conversación por el evento, dentro de la organización', async () => {
      prisma.scheduledEvent.findFirst.mockResolvedValue({ conversationId: CONV });
      prisma.conversation = { findFirst: jest.fn().mockResolvedValue(workflowIn(null)) };

      await service.resolveLocalDueAt(ORG, { eventId: 'evt-1' }, '2026-12-01 09:30');

      expect(prisma.scheduledEvent.findFirst).toHaveBeenCalledWith({
        where: { id: 'evt-1', organizationId: ORG },
        select: { conversationId: true },
      });
    });

    it('rechaza fechas que no existen y conversaciones ajenas', async () => {
      prisma.conversation = { findFirst: jest.fn().mockResolvedValue(workflowIn(null)) };
      await expect(
        service.resolveLocalDueAt(ORG, { conversationId: CONV }, '2026-02-31T10:00'),
      ).rejects.toThrow(BadRequestException);

      prisma.conversation.findFirst.mockResolvedValue(null);
      await expect(
        service.resolveLocalDueAt(ORG, { conversationId: 'ajena' }, '2026-12-01T10:00'),
      ).rejects.toThrow(NotFoundException);
    });
  });
});
