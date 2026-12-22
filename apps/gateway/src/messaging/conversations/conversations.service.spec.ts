import { Test, TestingModule } from '@nestjs/testing';
import { HttpService } from '@nestjs/axios';
import { ConversationsService } from './conversations.service';
import { PrismaService } from '@/platform/database/prisma.service';
import { CursorPaginatedResponseUtils } from '@/platform/common/responses/cursor-paginated-response';
import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { UtilityService } from '@/platform/utility/utility.service';
import { KmsService } from '@/automation/tools/core/kms.service';
import { ChatRole, ConversationChannel } from '@tesseract/database';
import { CHANNEL_FILTER_GROUPS } from '@tesseract/types';

// Mock CursorPaginatedResponseUtils
const mockBuild = jest.fn();
jest.spyOn(CursorPaginatedResponseUtils, 'getInstance').mockReturnValue({
  build: mockBuild,
});

// Mock PrismaService
const mockPrismaService = {
  conversation: {
    findUnique: jest.fn(),
    findFirst: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    findMany: jest.fn(),
    count: jest.fn(),
    updateMany: jest.fn(),
  },
  workflow: {
    findUnique: jest.fn(),
  },
  whatsAppConfig: {
    findFirst: jest.fn(),
  },
  messengerConfig: {
    findFirst: jest.fn(),
  },
  endUser: {
    upsert: jest.fn(),
    create: jest.fn().mockResolvedValue({ id: 'anon-1' }),
  },
  message: {
    findMany: jest.fn(),
    count: jest.fn(),
    create: jest.fn(),
  },
  subscription: {
    findFirst: jest.fn(),
  },
  scheduledEvent: {
    count: jest.fn().mockResolvedValue(0),
  },
  $transaction: jest.fn(),
};

const mockUtilityService = {
  sendNotificationToAppClients: jest.fn(),
};

// Solo los usa la resolución del nombre de quien escribe por Messenger (Graph API y
// descifrado del token de la página), que ningún caso de este archivo ejercita todavía.
const mockHttpService = {
  get: jest.fn(),
};

const mockKmsService = {
  decrypt: jest.fn(),
};

describe('ConversationsService', () => {
  let service: ConversationsService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ConversationsService,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: UtilityService, useValue: mockUtilityService },
        { provide: HttpService, useValue: mockHttpService },
        { provide: KmsService, useValue: mockKmsService },
      ],
    }).compile();

    service = module.get<ConversationsService>(ConversationsService);
    jest.clearAllMocks();
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('findOrCreateConversation', () => {
    it('should return existing conversation if conversationId is provided and exists', async () => {
      const mockConversation = { id: 'conv-123' };
      mockPrismaService.workflow.findUnique.mockResolvedValue({ organizationId: 'org-1' });
      mockPrismaService.conversation.findFirst.mockResolvedValue(mockConversation);

      const result = await service.findOrCreateConversation(
        'wf-1',
        'api',
        undefined,
        undefined,
        'conv-123',
      );

      expect(mockPrismaService.conversation.findFirst).toHaveBeenCalledWith({
        where: { id: 'conv-123', organizationId: 'org-1' },
      });
      expect(result).toEqual(mockConversation);
    });

    // El conversationId llega en la metadata del execute: quien llama lo elige.
    it('no reutiliza una conversación de otra organización: crea una propia', async () => {
      mockPrismaService.workflow.findUnique.mockResolvedValue({ organizationId: 'org-1' });
      // La búsqueda filtra por org-1, así que la conversación de otro tenant no aparece.
      mockPrismaService.conversation.findFirst.mockResolvedValue(null);
      mockPrismaService.conversation.create.mockResolvedValue({ id: 'new-conv-1' });

      const result = await service.findOrCreateConversation(
        'wf-1',
        'api',
        undefined,
        undefined,
        'conv-de-otro-tenant',
      );

      expect(mockPrismaService.conversation.findFirst).toHaveBeenCalledWith({
        where: { id: 'conv-de-otro-tenant', organizationId: 'org-1' },
      });
      expect(mockPrismaService.conversation.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ organizationId: 'org-1' }) }),
      );
      expect(result).toEqual({ id: 'new-conv-1' });
    });

    it('should throw Error if workflow not found', async () => {
      mockPrismaService.workflow.findUnique.mockResolvedValue(null);

      await expect(service.findOrCreateConversation('wf-1', 'api')).rejects.toThrow(
        'Workflow no encontrado: wf-1',
      );
    });

    it('should create a new conversation if no conversationId provided and workflow exists', async () => {
      mockPrismaService.workflow.findUnique.mockResolvedValue({ organizationId: 'org-1' });
      const mockNewConversation = { id: 'new-conv-1' };
      mockPrismaService.conversation.create.mockResolvedValue(mockNewConversation);

      const result = await service.findOrCreateConversation('wf-1', 'api', 'user-1', 'endUser-1');

      expect(mockPrismaService.conversation.create).toHaveBeenCalledWith({
        data: {
          workflowId: 'wf-1',
          organizationId: 'org-1',
          channel: 'API',
          userId: 'user-1',
          endUserId: 'endUser-1',
          status: 'ACTIVE',
          messageCount: 0,
          totalTokens: 0,
          totalCost: 0,
          // Se puebla al crear para que la conversación no flote al tope del listado
          lastMessageAt: expect.any(Date),
          isInternalWorkflow: false,
        },
      });
      expect(result).toEqual(mockNewConversation);
    });

    // Llamada por API key: sin usuario ni contacto, la restricción de la tabla la rechazaba.
    it('crea un contacto anónimo cuando no llega usuario ni contacto', async () => {
      mockPrismaService.workflow.findUnique.mockResolvedValue({ organizationId: 'org-1' });
      mockPrismaService.conversation.create.mockResolvedValue({ id: 'new-conv-1' });

      await service.findOrCreateConversation('wf-1', 'WEB');

      expect(mockPrismaService.endUser.create).toHaveBeenCalledWith({
        data: { organizationId: 'org-1', sessionId: expect.any(String) },
        select: { id: true },
      });
      expect(mockPrismaService.conversation.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ endUserId: 'anon-1' }) }),
      );
    });

    it('congela isInternalWorkflow en la fila al crearla', async () => {
      mockPrismaService.workflow.findUnique.mockResolvedValue({ organizationId: 'org-1' });
      mockPrismaService.conversation.create.mockResolvedValue({ id: 'new-conv-1' });

      await service.findOrCreateConversation('wf-1', 'api', 'user-1', 'endUser-1', undefined, true);

      expect(mockPrismaService.conversation.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ isInternalWorkflow: true }),
        }),
      );
    });
  });

  describe('findOne', () => {
    // `id: undefined` no filtra nada en Prisma: sin la guarda devolvía la primera
    // conversación de la organización.
    it('rechaza un id vacío sin consultar la base', async () => {
      await expect(service.findOne('org-1', undefined)).rejects.toThrow(NotFoundException);
      expect(mockPrismaService.conversation.findFirst).not.toHaveBeenCalled();
    });
  });

  describe('findOrCreateConversationFromMessengerMessage', () => {
    // El pageId es público y puede llegar en la metadata del execute: sin el filtro, un
    // tenant podía crear conversaciones colgadas de la página (y el token) de otro.
    it('solo resuelve páginas de la organización del workflow', async () => {
      mockPrismaService.workflow.findUnique.mockResolvedValue({ organizationId: 'org-1' });
      mockPrismaService.messengerConfig.findFirst.mockResolvedValue(null);

      await expect(
        service.findOrCreateConversationFromMessengerMessage('wf-1', 'page-ajena', 'psid-1'),
      ).rejects.toThrow('Messenger config no encontrada para la página: page-ajena');

      expect(mockPrismaService.messengerConfig.findFirst).toHaveBeenCalledWith({
        where: { pageId: 'page-ajena', organizationId: 'org-1' },
      });
      expect(mockPrismaService.conversation.create).not.toHaveBeenCalled();
    });
  });

  describe('findOrCreateConversationFromWhatsAppMessage', () => {
    const CONFIG = { id: 'wac-1' };

    beforeEach(() => {
      mockPrismaService.whatsAppConfig.findFirst.mockResolvedValue(CONFIG);
      mockPrismaService.workflow.findUnique.mockResolvedValue({ organizationId: 'org-1' });
      mockPrismaService.endUser.upsert.mockResolvedValue({ id: 'eu-1' });
    });

    it('should ignore soft-deleted conversations when looking for an existing one', async () => {
      mockPrismaService.conversation.findFirst.mockResolvedValue(null);
      mockPrismaService.conversation.create.mockResolvedValue({ id: 'new-conv-1' });

      const result = await service.findOrCreateConversationFromWhatsAppMessage(
        'wf-1',
        '+52111',
        '+52222',
      );

      // La regresión que cubrimos: sin `deletedAt: null` se reutilizaba una
      // conversación borrada desde la UI y el webhook moría en findOne.
      expect(mockPrismaService.conversation.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ deletedAt: null }),
        }),
      );
      expect(mockPrismaService.conversation.create).toHaveBeenCalled();
      expect(result).toEqual({ id: 'new-conv-1' });
    });

    it('should reuse an existing conversation that is not deleted', async () => {
      const existing = { id: 'conv-existing' };
      mockPrismaService.conversation.findFirst.mockResolvedValue(existing);

      const result = await service.findOrCreateConversationFromWhatsAppMessage(
        'wf-1',
        '+52111',
        '+52222',
      );

      expect(result).toEqual(existing);
      expect(mockPrismaService.conversation.create).not.toHaveBeenCalled();
    });
  });

  describe('findOne', () => {
    it('should return conversation with messages', async () => {
      const mockConversation = { id: 'c-1', messages: [] };
      mockPrismaService.conversation.findFirst.mockResolvedValue(mockConversation);

      const result = await service.findOne('org-1', 'c-1');
      expect(mockPrismaService.conversation.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'c-1', organizationId: 'org-1', deletedAt: null, isInternalWorkflow: false },
        }),
      );
      // La identidad del cliente se aplana para que la UI no tenga que navegar relaciones
      expect(result).toEqual({
        ...mockConversation,
        endUserPhoneNumber: null,
        endUserName: null,
        endUserBlockedAt: null,
        endUserBlockedReason: null,
        messengerPageName: null,
        // Sin workflow cargado no hay zona propia ni de organización: cae al valor por defecto.
        timezone: 'UTC',
        scheduledEventsEnabled: false,
      });
    });

    it('expone la zona del workflow, o la de la organización si el workflow no la fija', async () => {
      mockPrismaService.conversation.findFirst.mockResolvedValue({
        id: 'c-1',
        messages: [],
        workflow: {
          timezone: null,
          organization: { timezone: 'America/Mexico_City' },
          tenantTools: [],
        },
      });
      expect((await service.findOne('org-1', 'c-1')).timezone).toBe('America/Mexico_City');

      mockPrismaService.conversation.findFirst.mockResolvedValue({
        id: 'c-1',
        messages: [],
        workflow: {
          timezone: 'America/Bogota',
          organization: { timezone: 'America/Mexico_City' },
          tenantTools: [],
        },
      });
      expect((await service.findOne('org-1', 'c-1')).timezone).toBe('America/Bogota');
    });

    it('indica si el workflow tiene la tool de eventos programados', async () => {
      const withTools = (tenantTools: { id: string }[]) =>
        mockPrismaService.conversation.findFirst.mockResolvedValue({
          id: 'c-1',
          messages: [],
          workflow: { timezone: null, organization: { timezone: 'UTC' }, tenantTools },
        });

      withTools([{ id: 'tool-1' }]);
      expect((await service.findOne('org-1', 'c-1')).scheduledEventsEnabled).toBe(true);

      withTools([]);
      expect((await service.findOne('org-1', 'c-1')).scheduledEventsEnabled).toBe(false);
    });

    it('should expose the end user phone number when present', async () => {
      mockPrismaService.conversation.findFirst.mockResolvedValue({
        id: 'c-1',
        messages: [],
        endUser: { phoneNumber: '+5215555555555' },
      });

      const result = await service.findOne('org-1', 'c-1');
      expect(result.endUserPhoneNumber).toBe('+5215555555555');
    });

    it('should throw NotFoundException if conversation not found', async () => {
      mockPrismaService.conversation.findFirst.mockResolvedValue(null);

      await expect(service.findOne('org-1', 'c-1')).rejects.toThrow(NotFoundException);
    });
  });

  describe('update', () => {
    it('should update conversation if ownership verified and no forbidden HITL update', async () => {
      mockPrismaService.conversation.findFirst.mockResolvedValue({
        id: 'c-1',
        workflow: { inactivityHours: null },
        lastMessageAt: null,
      });
      mockPrismaService.conversation.findUnique.mockResolvedValue({ userId: null });
      mockPrismaService.conversation.update.mockResolvedValue({ id: 'c-1', status: 'closed' });

      const result = await service.update('org-1', 'c-1', {
        status: 'closed',
        isHumanInTheLoop: true,
      });
      expect(result).toEqual({ id: 'c-1', status: 'closed' });
      expect(mockPrismaService.conversation.update).toHaveBeenCalledWith({
        where: { id: 'c-1' },
        data: {
          status: 'CLOSED',
          isHumanInTheLoop: true,
          closedAt: expect.any(Date),
          autoCloseAt: null,
        },
      });
    });

    it('rechaza cerrar una conversación con eventos programados vivos', async () => {
      mockPrismaService.conversation.findFirst.mockResolvedValue({
        id: 'c-1',
        workflow: { inactivityHours: null },
        lastMessageAt: null,
      });
      mockPrismaService.scheduledEvent.count.mockResolvedValueOnce(2);
      mockPrismaService.conversation.update.mockClear();

      await expect(service.update('org-1', 'c-1', { status: 'closed' })).rejects.toThrow(
        ConflictException,
      );
      expect(mockPrismaService.scheduledEvent.count).toHaveBeenCalledWith({
        where: { conversationId: 'c-1', status: { in: ['PENDING', 'QUEUED', 'RUNNING'] } },
      });
      expect(mockPrismaService.conversation.update).not.toHaveBeenCalled();
    });

    it('should throw ForbiddenException if internal user tries to toggle HITL', async () => {
      mockPrismaService.conversation.findFirst.mockResolvedValue({
        id: 'c-1',
        userId: 'u-1',
        workflow: { inactivityHours: null },
        lastMessageAt: null,
      });

      await expect(service.update('org-1', 'c-1', { isHumanInTheLoop: true })).rejects.toThrow(
        ForbiddenException,
      );
    });
  });

  describe('findAll', () => {
    it('should return paginated conversations', async () => {
      const mockConversations = [{ id: 'c-1', userId: 'u-1', messages: [] }];
      mockPrismaService.conversation.findMany.mockResolvedValue(mockConversations);
      mockBuild.mockReturnValue({ items: mockConversations, nextCursor: null });

      const result = await service.findAll({
        paginationAction: 'next',
        organizationId: 'org-1',
        take: 10,
      });

      expect(mockBuild).toHaveBeenCalled();
      expect(result.items[0].isInternal).toBe(true);
    });

    it('ordena por último mensaje con los NULL al final y el id como desempate', async () => {
      mockPrismaService.conversation.findMany.mockResolvedValue([]);
      mockBuild.mockReturnValue({ items: [], nextCursor: null });

      await service.findAll({
        paginationAction: 'next',
        organizationId: 'org-1',
        take: 10,
      });

      expect(mockPrismaService.conversation.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          orderBy: [
            { isHumanInTheLoop: 'desc' },
            { needsFollowUp: 'desc' },
            { status: 'asc' },
            { lastMessageAt: { sort: 'desc', nulls: 'last' } },
            { createdAt: 'desc' },
            { id: 'desc' },
          ],
        }),
      );
    });

    it('filtra por los canales recibidos', async () => {
      mockPrismaService.conversation.findMany.mockResolvedValue([]);
      mockBuild.mockReturnValue({ items: [], nextCursor: null });

      await service.findAll({
        paginationAction: 'next',
        organizationId: 'org-1',
        take: 10,
        channels: [ConversationChannel.WHATSAPP, ConversationChannel.MESSENGER],
      });

      expect(mockPrismaService.conversation.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            channel: { in: [ConversationChannel.WHATSAPP, ConversationChannel.MESSENGER] },
          }),
        }),
      );
    });

    it.each([
      ['sin la clave', undefined],
      ['con una lista vacía', [] as ConversationChannel[]],
    ])('%s no añade el filtro de canal', async (_caso, channels) => {
      // Una lista vacía dentro de un `in` no devolvería nada: tiene que significar lo
      // mismo que no filtrar, o el listado se vaciaría.
      mockPrismaService.conversation.findMany.mockResolvedValue([]);
      mockBuild.mockReturnValue({ items: [], nextCursor: null });

      await service.findAll({
        paginationAction: 'next',
        organizationId: 'org-1',
        take: 10,
        channels,
      });

      const where = mockPrismaService.conversation.findMany.mock.calls.at(-1)?.[0].where;
      expect(where).not.toHaveProperty('channel');
    });

    it('la búsqueda se suma a los demás filtros sin soltar la organización', async () => {
      mockPrismaService.conversation.findMany.mockResolvedValue([]);
      mockBuild.mockReturnValue({ items: [], nextCursor: null });

      await service.findAll({
        paginationAction: 'next',
        organizationId: 'org-1',
        take: 10,
        channels: [ConversationChannel.WHATSAPP],
        search: ' 449 123 4567 ',
      });

      const where = mockPrismaService.conversation.findMany.mock.calls.at(-1)?.[0].where;
      expect(where).toMatchObject({
        organizationId: 'org-1',
        deletedAt: null,
        isInternalWorkflow: false,
        channel: { in: [ConversationChannel.WHATSAPP] },
      });
      expect(where.OR).toContainEqual({ phoneNumberSender: { contains: '4491234567' } });
    });

    it.each([
      ['sin la clave', undefined],
      ['vacía', '   '],
    ])('una búsqueda %s no añade filtro', async (_caso, search) => {
      mockPrismaService.conversation.findMany.mockResolvedValue([]);
      mockBuild.mockReturnValue({ items: [], nextCursor: null });

      await service.findAll({
        paginationAction: 'next',
        organizationId: 'org-1',
        take: 10,
        search,
      });

      const where = mockPrismaService.conversation.findMany.mock.calls.at(-1)?.[0].where;
      expect(where).not.toHaveProperty('OR');
    });

    it('expone el nombre del cliente y la página de Messenger', async () => {
      const row = {
        id: 'c-1',
        userId: null,
        endUser: { name: 'Juan Pérez', phoneNumber: null },
        messengerConfig: { pageName: 'Tacos El Fractal' },
        messages: [],
      };
      mockPrismaService.conversation.findMany.mockResolvedValue([row]);
      mockBuild.mockReturnValue({ items: [row], nextCursor: null });

      const result = await service.findAll({
        paginationAction: 'next',
        organizationId: 'org-1',
        take: 10,
      });

      expect(result.items[0]).toEqual(
        expect.objectContaining({
          endUserName: 'Juan Pérez',
          messengerPageName: 'Tacos El Fractal',
          endUserPhoneNumber: null,
        }),
      );
    });

    it('resume el último mensaje y quién lo escribió, sin devolver el mensaje', async () => {
      const row = {
        id: 'c-1',
        userId: null,
        messages: [
          {
            role: ChatRole.ASSISTANT,
            content: 'Ya te lo mando\npor aquí',
            metadata: { source: 'messenger_echo' },
          },
        ],
      };
      mockPrismaService.conversation.findMany.mockResolvedValue([row]);
      mockBuild.mockReturnValue({ items: [row], nextCursor: null });

      const result = await service.findAll({
        paginationAction: 'next',
        organizationId: 'org-1',
        take: 10,
      });

      expect(result.items[0]).toEqual(
        expect.objectContaining({
          lastMessagePreview: 'Ya te lo mando por aquí',
          lastMessageAuthor: 'HUMAN_AGENT',
        }),
      );
      // El mensaje crudo no viaja al front: de él solo salen esos dos campos.
      expect(result.items[0]).not.toHaveProperty('messages');
    });

    it('deja los campos del último mensaje en null cuando no hay mensajes', async () => {
      const row = { id: 'c-1', userId: null, messages: [] };
      mockPrismaService.conversation.findMany.mockResolvedValue([row]);
      mockBuild.mockReturnValue({ items: [row], nextCursor: null });

      const result = await service.findAll({
        paginationAction: 'next',
        organizationId: 'org-1',
        take: 10,
      });

      expect(result.items[0]).toEqual(
        expect.objectContaining({ lastMessagePreview: null, lastMessageAuthor: null }),
      );
    });

    it('pide solo el último turno USER/ASSISTANT del hilo', async () => {
      mockPrismaService.conversation.findMany.mockResolvedValue([]);
      mockBuild.mockReturnValue({ items: [], nextCursor: null });

      await service.findAll({
        paginationAction: 'next',
        organizationId: 'org-1',
        take: 10,
      });

      const include = mockPrismaService.conversation.findMany.mock.calls.at(-1)?.[0].include;
      expect(include.messages).toEqual({
        where: { role: { in: [ChatRole.USER, ChatRole.ASSISTANT] } },
        orderBy: { createdAt: 'desc' },
        take: 1,
        select: { role: true, content: true, metadata: true },
      });
    });

    it('sin priorización ordena por último mensaje, no por fecha de creación', async () => {
      mockPrismaService.conversation.findMany.mockResolvedValue([]);
      mockBuild.mockReturnValue({ items: [], nextCursor: null });

      await service.findAll({
        paginationAction: 'next',
        organizationId: 'org-1',
        take: 10,
        prioritizeHitl: false,
      });

      expect(mockPrismaService.conversation.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          orderBy: [
            { lastMessageAt: { sort: 'desc', nulls: 'last' } },
            { createdAt: 'desc' },
            { id: 'desc' },
          ],
        }),
      );
    });
  });

  describe('findAllForAdmin', () => {
    it('no excluye conversaciones de workflows internos (a diferencia de findAll)', async () => {
      mockPrismaService.conversation.findMany.mockResolvedValue([]);
      mockBuild.mockReturnValue({ items: [], nextCursor: null });

      await service.findAllForAdmin({ organizationId: 'org-1', workflowId: 'wf-1' });

      const where = mockPrismaService.conversation.findMany.mock.calls.at(-1)?.[0].where;
      expect(where).not.toHaveProperty('isInternalWorkflow');
      expect(where).not.toHaveProperty('executions');
    });

    it('con onlyErrors, filtra las que tienen al menos una ejecución FAILED', async () => {
      mockPrismaService.conversation.findMany.mockResolvedValue([]);
      mockBuild.mockReturnValue({ items: [], nextCursor: null });

      await service.findAllForAdmin({
        organizationId: 'org-1',
        workflowId: 'wf-1',
        onlyErrors: true,
      });

      expect(mockPrismaService.conversation.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            executions: { some: { status: 'FAILED' } },
          }),
        }),
      );
    });

    it('marca hasError según el conteo de ejecuciones fallidas incluido', async () => {
      const row = { id: 'c-1', title: 'Consulta de stock', _count: { executions: 2 } };
      const rowOk = { id: 'c-2', title: 'Todo bien', _count: { executions: 0 } };
      mockPrismaService.conversation.findMany.mockResolvedValue([row, rowOk]);
      mockBuild.mockReturnValue({ items: [row, rowOk], nextCursor: null });

      const result = await service.findAllForAdmin({ organizationId: 'org-1', workflowId: 'wf-1' });

      expect(result.items[0]).toEqual(expect.objectContaining({ id: 'c-1', hasError: true }));
      expect(result.items[1]).toEqual(expect.objectContaining({ id: 'c-2', hasError: false }));
    });
  });

  describe('findOneForAdmin', () => {
    it('devuelve la conversación con mensajes y ejecuciones', async () => {
      const mockConversation = { id: 'c-1', messages: [], executions: [] };
      mockPrismaService.conversation.findFirst.mockResolvedValue(mockConversation);

      const result = await service.findOneForAdmin('org-1', 'wf-1', 'c-1');

      expect(result).toEqual(mockConversation);
      expect(mockPrismaService.conversation.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'c-1', organizationId: 'org-1', workflowId: 'wf-1', deletedAt: null },
        }),
      );
    });

    it('lanza NotFoundException si no existe', async () => {
      mockPrismaService.conversation.findFirst.mockResolvedValue(null);

      await expect(service.findOneForAdmin('org-1', 'wf-1', 'c-x')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('renameForAdmin', () => {
    it('actualiza el título cuando la conversación existe en esa organización', async () => {
      mockPrismaService.conversation.updateMany.mockResolvedValue({ count: 1 });

      await service.renameForAdmin('org-1', 'c-1', 'Bug de checkout');

      expect(mockPrismaService.conversation.updateMany).toHaveBeenCalledWith({
        where: { id: 'c-1', organizationId: 'org-1' },
        data: { title: 'Bug de checkout' },
      });
    });

    it('lanza NotFoundException si no hay ninguna fila que coincida', async () => {
      mockPrismaService.conversation.updateMany.mockResolvedValue({ count: 0 });

      await expect(service.renameForAdmin('org-1', 'c-x', 'Título')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('getMessageHistory', () => {
    it('should return messages', async () => {
      const mockMessages = [{ role: 'user', content: 'hello', attachments: [] }];
      mockPrismaService.message.findMany.mockResolvedValue(mockMessages);

      const result = await service.getMessageHistory('c-1');
      expect(result).toEqual([{ role: 'user', content: 'hello' }]);
      expect(mockPrismaService.message.findMany).toHaveBeenCalledWith({
        where: { conversationId: 'c-1' },
        orderBy: { createdAt: 'asc' },
        select: {
          role: true,
          content: true,
          attachments: {
            select: {
              type: true,
              processingStatus: true,
              processedText: true,
            },
          },
        },
      });
    });

    it('should append processed media text to message content', async () => {
      mockPrismaService.message.findMany.mockResolvedValue([
        {
          role: 'user',
          content: 'audio message',
          attachments: [
            {
              type: 'AUDIO',
              processingStatus: 'PROCESSED',
              processedText: 'Quiero agendar una demo',
            },
          ],
        },
      ]);

      const result = await service.getMessageHistory('c-1');

      expect(result).toEqual([
        {
          role: 'user',
          content: 'audio message\n\n[audio] Quiero agendar una demo',
        },
      ]);
    });
  });

  describe('addMessage', () => {
    it('should create message and update conversation in transaction', async () => {
      const mockMessage = { id: 'm-1' };
      mockPrismaService.$transaction.mockResolvedValue(mockMessage);

      const result = await service.addMessage('conv-1', 'USER', 'Hello');
      expect(result).toEqual(mockMessage);
      expect(mockPrismaService.$transaction).toHaveBeenCalled();
    });

    /**
     * Corre de verdad el callback de la transacción y devuelve el `data` del update, que
     * es donde se decide si la conversación se renombra.
     */
    const runAddMessage = async (opts: { title: string | null; role: string; content: string }) => {
      const tx = {
        conversation: {
          findUnique: jest.fn().mockResolvedValue({
            organizationId: 'org-1',
            title: opts.title,
            workflow: null,
            organization: null,
          }),
          update: jest.fn().mockResolvedValue({}),
        },
        message: { create: jest.fn().mockResolvedValue({ id: 'm-1' }) },
      };
      mockPrismaService.$transaction.mockImplementation((fn: any) => fn(tx));

      await service.addMessage('conv-1', opts.role as any, opts.content);

      return tx.conversation.update.mock.calls[0][0].data;
    };

    it('nombra la conversación con el primer mensaje del usuario, venga del canal que venga', async () => {
      const data = await runAddMessage({
        title: null,
        role: 'USER',
        content: 'hola quiero información sobre los precios',
      });

      expect(data.title).toBe('hola quiero información sobre los');
    });

    it('no renombra una conversación que ya tiene título', async () => {
      // El segundo mensaje del cliente no debe pisar el nombre, y menos uno puesto a mano.
      const data = await runAddMessage({
        title: 'Pedido de tacos',
        role: 'USER',
        content: 'y también unas quesadillas por favor',
      });

      expect(data).not.toHaveProperty('title');
    });

    it('no deja que el agente bautice la conversación', async () => {
      const data = await runAddMessage({
        title: null,
        role: 'ASSISTANT',
        content: '¡Hola! ¿En qué puedo ayudarte?',
      });

      expect(data).not.toHaveProperty('title');
    });

    it('deja el título vacío si el mensaje no trae texto aprovechable', async () => {
      // Un adjunto sin transcribir: se reintenta con el mensaje siguiente en vez de
      // guardar una cadena en blanco.
      const data = await runAddMessage({ title: null, role: 'USER', content: '   ' });

      expect(data).not.toHaveProperty('title');
    });
  });

  describe('count', () => {
    it('should count conversations', async () => {
      mockPrismaService.conversation.count.mockResolvedValue(5);
      const result = await service.count({ organizationId: 'org-1' });
      expect(result).toBe(5);
    });
  });

  describe('remove', () => {
    it('should soft delete conversation', async () => {
      mockPrismaService.conversation.findFirst.mockResolvedValue({ id: 'c-1' });
      mockPrismaService.conversation.update.mockResolvedValue({
        id: 'c-1',
        deletedAt: new Date(),
      });

      await service.remove('org-1', 'c-1');
      expect(mockPrismaService.conversation.update).toHaveBeenCalledWith({
        where: { id: 'c-1' },
        data: { deletedAt: expect.any(Date) },
      });
    });
  });

  describe('getStats', () => {
    it('should calculate stats', async () => {
      mockPrismaService.subscription.findFirst.mockResolvedValue({
        currentPeriodStart: new Date(),
      });
      mockPrismaService.conversation.count.mockImplementation((args) => {
        if (args.where.status === 'ACTIVE') return 2;
        return 5;
      });
      mockPrismaService.message.count.mockResolvedValue(20);

      const result = await service.getStats('org-1');
      expect(result).toEqual({
        totalConversations: 5,
        activeConversations: 2,
        totalMessagesMonth: 20,
      });
    });
  });
});

/**
 * Este es el único sitio donde conviven el enum de Prisma y los grupos que pinta el
 * filtro: el web-client no importa `@tesseract/database`, así que allí no se puede
 * comprobar. Sin esta prueba, añadir un séptimo canal al schema lo dejaría sin grupo y,
 * por tanto, imposible de filtrar desde el panel, sin que nada avisara.
 */
describe('CHANNEL_FILTER_GROUPS', () => {
  it('cubre todos los valores de ConversationChannel', () => {
    const agrupados = Object.values(CHANNEL_FILTER_GROUPS).flat();

    expect([...agrupados].sort()).toEqual(Object.values(ConversationChannel).sort());
  });

  it('no repite un canal en dos grupos', () => {
    const agrupados = Object.values(CHANNEL_FILTER_GROUPS).flat();

    expect(agrupados).toHaveLength(new Set(agrupados).size);
  });
});
