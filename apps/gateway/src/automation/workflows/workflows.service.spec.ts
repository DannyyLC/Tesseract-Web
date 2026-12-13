import { PassThrough } from 'stream';
import { DEFAULT_CONTENT_BLOCKED_MESSAGE } from './content-policy';
import { Test, TestingModule } from '@nestjs/testing';
import { WorkflowsService } from './workflows.service';
import { WorkflowConfigValidator } from './workflow-config.validator';
import { DatasetImagesService } from '../datasets/core/dataset-images.service';
import { TemplateImageTokenService } from '@/messaging/channels/whatsapp-config/templates/template-image-token.service';
import { DatasetTokenService } from '../datasets/core/dataset-token.service';
import { InterventionTokenService } from '@/messaging/conversations/core/intervention-token.service';
import { EndUsersService } from '@/identity/end-users/end-users.service';
import { SecretFieldsCipher } from '@/automation/tools/core/secret-fields-cipher.service';
import { ScheduledEventsContextService } from '../scheduled-events/core/scheduled-events-context.service';
import { PrismaService } from '@/platform/database/prisma.service';
import { ExecutionsService } from '@/automation/executions/executions.service';
import { OrganizationsService } from '@/identity/organizations/organizations.service';
import { AgentsService } from '../agents/agents.service';
import { CreditsService } from '@/billing/credits/credits.service';
import { LlmModelsService } from '@/automation/llm-models/llm-models.service';
import { ConversationsService } from '@/messaging/conversations/conversations.service';
import { ToolsService } from '../tools/core/tools.service';
import { MediaProcessingService } from '../media-processing/media-processing.service';
import { ConfigService } from '@nestjs/config';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import {
  AgentLlmFailedException,
  InvalidWorkflowConfigException,
  WorkflowInactiveException,
  WorkflowNotFoundException,
  WorkflowPausedException,
} from '@/platform/common/exceptions';
import { WorkflowCategory } from '@tesseract/types';
import { ExecutionStatus, TriggerType } from '@tesseract/database';

describe('WorkflowsService', () => {
  let service: WorkflowsService;
  let prisma: PrismaService;
  let organizationsService: OrganizationsService;

  const mockPrismaService = {
    workflow: {
      create: jest.fn(),
      findMany: jest.fn(),
      findFirst: jest.fn(),
      count: jest.fn(),
      groupBy: jest.fn(),
      update: jest.fn(),
    },
    subscription: {
      findFirst: jest.fn(),
    },
    execution: {
      count: jest.fn(),
      aggregate: jest.fn(),
      groupBy: jest.fn(),
      findMany: jest.fn(),
    },
    creditTransaction: {
      aggregate: jest.fn(),
    },
    organization: {
      findUnique: jest.fn(),
    },
    llmModel: {
      findMany: jest.fn().mockResolvedValue([{ modelName: 'gpt-4o' }]),
    },
    $queryRawUnsafe: jest.fn(),
  };

  const mockExecutionsService = {
    create: jest.fn(),
    linkToConversation: jest.fn(),
    getByIdFull: jest.fn(),
    updateStatus: jest.fn(),
    updateUsageStats: jest.fn(),
  };
  const mockOrganizationsService = {
    canAddWorkflow: jest.fn(),
    getWorkflowLimit: jest.fn(),
  };
  const mockAgentsService = {
    execute: jest.fn(),
  };
  const mockCreditsService = {
    canExecuteWorkflow: jest.fn(),
    deductCredits: jest.fn(),
  };
  const mockLlmModelsService = {
    getActiveModels: jest.fn().mockResolvedValue([{ name: 'gpt-4o' }]),
    // Devuelve un array (CostCalculation[]) como el servicio real; antes
    // devolvia un numero y el codigo logueaba "calculations is not iterable".
    calculateCostBatch: jest.fn().mockResolvedValue([]),
    getConnectorInfo: jest
      .fn()
      .mockResolvedValue(new Map([['gpt-4o', { provider: 'openai', maxOutputTokens: 16384 }]])),
  };
  const mockConversationsService = {
    findOrCreateConversation: jest.fn(),
    findOrCreateConversationFromWhatsAppMessage: jest.fn(),
    getMessageHistory: jest.fn(),
    getMessageHistoryWithIds: jest.fn().mockResolvedValue([]),
    addMessage: jest.fn(),
    update: jest.fn(),
    requestHumanIntervention: jest.fn(),
    tryAcquireCompactionLock: jest.fn().mockResolvedValue(false),
    releaseCompactionLock: jest.fn(),
    getActiveCompactionSummary: jest.fn().mockResolvedValue(null),
    getActiveCompaction: jest.fn().mockResolvedValue(null),
    createAndActivateCompaction: jest.fn(),
  };
  const mockToolsService = {
    findToolById: jest.fn(),
    populateDecryptedCredentials: jest.fn().mockResolvedValue({}),
  };

  const mockMediaProcessingService = {
    processIncomingAttachments: jest.fn().mockResolvedValue({ attachments: [], derivedText: null }),
  };

  const mockConfigService = {
    get: jest.fn((_key: string, defaultValue?: string) => defaultValue),
  };

  const mockDatasetImagesService = {
    resolveOutbound: jest.fn().mockResolvedValue([]),
    hasCatalogImages: jest.fn().mockResolvedValue(true),
  };
  const mockTemplateImageTokenService = {
    sign: jest.fn().mockResolvedValue('template-image-token'),
  };
  const mockDatasetTokenService = {
    sign: jest.fn().mockResolvedValue('dataset-token'),
  };

  const mockInterventionTokenService = {
    sign: jest.fn().mockResolvedValue('intervention-token'),
  };

  // Por defecto el workflow no tiene la tool de eventos, y sin ella esto no se llama.
  const mockScheduledEventsContext = {
    buildToolEnrichment: jest.fn().mockResolvedValue({
      config: { api_base: 'https://gw/api', context_block: 'EVENTOS PROGRAMADOS ...' },
      credentials: { access_token: 'events-token' },
    }),
  };

  // Por defecto nadie está bloqueado: la lista negra es la excepción, no el caso normal.
  const mockEndUsersService = {
    isBlockedById: jest.fn().mockResolvedValue(false),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        WorkflowsService,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: ExecutionsService, useValue: mockExecutionsService },
        { provide: OrganizationsService, useValue: mockOrganizationsService },
        { provide: AgentsService, useValue: mockAgentsService },
        { provide: CreditsService, useValue: mockCreditsService },
        { provide: LlmModelsService, useValue: mockLlmModelsService },
        { provide: ConversationsService, useValue: mockConversationsService },
        { provide: ToolsService, useValue: mockToolsService },
        { provide: MediaProcessingService, useValue: mockMediaProcessingService },
        { provide: ConfigService, useValue: mockConfigService },
        { provide: DatasetTokenService, useValue: mockDatasetTokenService },
        { provide: DatasetImagesService, useValue: mockDatasetImagesService },
        { provide: TemplateImageTokenService, useValue: mockTemplateImageTokenService },
        { provide: InterventionTokenService, useValue: mockInterventionTokenService },
        { provide: EndUsersService, useValue: mockEndUsersService },
        { provide: ScheduledEventsContextService, useValue: mockScheduledEventsContext },
        {
          provide: SecretFieldsCipher,
          useValue: { decryptFields: jest.fn((data: unknown) => Promise.resolve(data)) },
        },
        // El validador real, no un mock: los tests de config de abajo existen para
        // ejercer esa lógica, y mockearla los dejaría sin verificar nada.
        WorkflowConfigValidator,
      ],
    }).compile();

    service = module.get<WorkflowsService>(WorkflowsService);
    prisma = module.get<PrismaService>(PrismaService);
    organizationsService = module.get<OrganizationsService>(OrganizationsService);

    jest.clearAllMocks();
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('create', () => {
    const orgId = 'org1';
    const createDto = {
      name: 'New Workflow',
      description: 'Desc',
      category: WorkflowCategory.STANDARD,
      maxHistoryTokens: 1000,
      config: {
        graph: {
          nodes: [{ id: 'agente', type: 'agent', agent: 'agent1' }],
          edges: [
            { from: 'START', to: 'agente' },
            { from: 'agente', to: 'END' },
          ],
        },
        agents: { agent1: { model: 'gpt-4o' } },
        models: [{ name: 'gpt-4o' }],
      },
      isActive: true,
      tagIds: ['tag1'],
    };

    it('should create a workflow successfully', async () => {
      mockOrganizationsService.canAddWorkflow.mockResolvedValue(true);
      prisma.workflow.create = jest.fn().mockResolvedValue({ id: 'wf1', ...createDto });

      const result = await service.create(orgId, createDto);

      expect(organizationsService.canAddWorkflow).toHaveBeenCalledWith(orgId);
      expect(prisma.workflow.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            name: 'New Workflow',
            organizationId: orgId,
            tags: { connect: [{ id: 'tag1' }] },
          }),
        }),
      );
      expect(result.id).toBe('wf1');
    });

    it('should throw ForbiddenException if limit reached', async () => {
      mockOrganizationsService.canAddWorkflow.mockResolvedValue(false);
      mockOrganizationsService.getWorkflowLimit.mockResolvedValue(5);

      await expect(service.create(orgId, createDto as any)).rejects.toThrow(ForbiddenException);
      expect(prisma.workflow.create).not.toHaveBeenCalled();
    });

    it('should throw InvalidWorkflowConfigException if config is invalid', async () => {
      const invalidDto = { ...createDto, config: { models: 'not-an-array' } };
      await expect(service.create(orgId, invalidDto as any)).rejects.toThrow(
        InvalidWorkflowConfigException,
      );
    });
  });

  describe('update', () => {
    const orgId = 'org1';
    const wfId = 'wf1';

    it('actualiza solo los campos que el cliente puede tocar', async () => {
      prisma.workflow.findFirst = jest.fn().mockResolvedValue({ id: wfId, version: 1 });
      prisma.workflow.update = jest.fn().mockResolvedValue({ id: wfId, version: 2 });

      const result = await service.update(orgId, wfId, {
        name: 'Updated',
        description: 'Nueva descripción',
        isActive: false,
        timezone: null,
      });

      expect(prisma.workflow.update).toHaveBeenCalledWith({
        where: { id: wfId },
        data: {
          name: 'Updated',
          description: 'Nueva descripción',
          isActive: false,
          timezone: null,
          version: 2,
        },
        include: { tags: true },
      });
      expect(result.version).toBe(2);
    });

    it('ignora config y demás campos de super admin aunque lleguen por fuera del DTO', async () => {
      prisma.workflow.findFirst = jest.fn().mockResolvedValue({ id: wfId, version: 1 });
      prisma.workflow.update = jest.fn().mockResolvedValue({ id: wfId, version: 2 });

      await service.update(orgId, wfId, {
        name: 'Updated',
        config: { interactiveButtons: true },
        category: 'ADVANCED',
        tagIds: ['tag-de-otra-org'],
      } as any);

      const data = (prisma.workflow.update as jest.Mock).mock.calls[0][0].data;
      expect(data).not.toHaveProperty('config');
      expect(data).not.toHaveProperty('category');
      expect(data).not.toHaveProperty('tags');
    });
  });

  describe('remove', () => {
    it('should soft delete workflow', async () => {
      prisma.workflow.findFirst = jest.fn().mockResolvedValue({ id: 'wf1' });
      prisma.workflow.update = jest.fn().mockResolvedValue({ id: 'wf1', isActive: false });

      const result = await service.remove('org1', 'wf1');

      expect(prisma.workflow.update).toHaveBeenCalledWith({
        where: { id: 'wf1' },
        data: { deletedAt: expect.any(Date), isActive: false },
      });
      expect(result.message).toBe('Workflow eliminado exitosamente');
    });

    it('should throw NotFoundException if workflow does not exist', async () => {
      prisma.workflow.findFirst = jest.fn().mockResolvedValue(null);
      await expect(service.remove('org1', 'wf1')).rejects.toThrow(NotFoundException);
    });
  });

  describe('getDashboardData', () => {
    it('should return paginated items', async () => {
      const mockWf = { id: 'wf1', name: 'Work 1', category: 'STANDARD' };
      prisma.workflow.findMany = jest.fn().mockResolvedValue([mockWf]);

      const result = await service.getDashboardData('org1', null, 10);

      expect(prisma.workflow.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ organizationId: 'org1', deletedAt: null }),
          take: 11,
        }),
      );
      expect(result.items).toHaveLength(1);
    });

    // Un workflow interno lo construye/prueba super admin dentro de la organización real
    // del cliente; no debe aparecer nunca en lo que el cliente ve.
    it('should exclude internal workflows', async () => {
      prisma.workflow.findMany = jest.fn().mockResolvedValue([]);

      await service.getDashboardData('org1', null, 10);

      expect(prisma.workflow.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ isInternal: false }),
        }),
      );
    });
  });

  describe('getStats', () => {
    it('should calculate global stats correctly', async () => {
      prisma.subscription.findFirst = jest
        .fn()
        .mockResolvedValue({ currentPeriodStart: new Date('2023-01-01') });
      prisma.workflow.count = jest.fn().mockResolvedValueOnce(10).mockResolvedValueOnce(5); // total, active
      prisma.execution.count = jest.fn().mockResolvedValue(100);
      prisma.creditTransaction.aggregate = jest.fn().mockResolvedValue({ _sum: { amount: -50.5 } });
      prisma.workflow.groupBy = jest.fn().mockResolvedValue([{ category: 'STANDARD', _count: 10 }]);

      const result = await service.getStats('org1');

      expect(result).toEqual({
        totalWorkflows: 10,
        activeWorkflows: 5,
        totalExecutionsMonth: 100,
        creditsConsumedMonth: 50.5,
        byCategory: { STANDARD: 10 },
      });

      // Los 4 conteos que puede ver el cliente (total, activos, ejecuciones del mes,
      // por categoría) excluyen workflows internos.
      expect(prisma.workflow.count).toHaveBeenNthCalledWith(1, {
        where: { organizationId: 'org1', deletedAt: null, isInternal: false },
      });
      expect(prisma.workflow.count).toHaveBeenNthCalledWith(2, {
        where: { organizationId: 'org1', deletedAt: null, isActive: true, isInternal: false },
      });
      expect(prisma.execution.count).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ isInternalWorkflow: false }),
        }),
      );
      expect(prisma.workflow.groupBy).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { organizationId: 'org1', deletedAt: null, isInternal: false },
        }),
      );
    });

    describe('findOne', () => {
      it('should return a workflow', async () => {
        const mockWf = { id: 'wf1', name: 'Work 1' };
        prisma.workflow.findFirst = jest.fn().mockResolvedValue(mockWf);

        const result = await service.findOne('org1', 'wf1');
        expect(result).toEqual(mockWf);
      });

      it('should throw NotFoundException if workflow not found', async () => {
        prisma.workflow.findFirst = jest.fn().mockResolvedValue(null);
        await expect(service.findOne('org1', 'wf1')).rejects.toThrow(NotFoundException);
      });

      it('should exclude internal workflows from the tenant lookup', async () => {
        prisma.workflow.findFirst = jest.fn().mockResolvedValue(null);

        await expect(service.findOne('org1', 'wf1')).rejects.toThrow(NotFoundException);
        expect(prisma.workflow.findFirst).toHaveBeenCalledWith(
          expect.objectContaining({
            where: expect.objectContaining({ isInternal: false }),
          }),
        );
      });
    });

    describe('getMetrics', () => {
      it('should throw Error if workflow not found', async () => {
        prisma.workflow.findFirst = jest.fn().mockResolvedValue(null);
        await expect(service.getMetrics('org1', 'wf1')).rejects.toThrow(NotFoundException);
      });

      it('should return metrics for 30d period', async () => {
        prisma.workflow.findFirst = jest
          .fn()
          .mockResolvedValue({ id: 'wf1', createdAt: new Date('2023-01-01') });
        prisma.execution.aggregate = jest
          .fn()
          .mockResolvedValue({ _count: { id: 10 }, _avg: { duration: 15.5 } });
        prisma.execution.groupBy = jest.fn().mockResolvedValue([
          { status: 'COMPLETED', _count: 8 },
          { status: 'FAILED', _count: 2 },
        ]);
        prisma.$queryRawUnsafe = jest
          .fn()
          .mockResolvedValue([{ date: '2023-11-01', success: 1, failed: 0, count: 1 }]);
        prisma.execution.findMany = jest.fn().mockResolvedValue([{ error: 'Rate limit exceeded' }]);

        const result = await service.getMetrics('org1', 'wf1', '30d');

        expect(result.totalExecutions).toBe(10);
        expect(result.successRate).toBe(80);
        expect(result.avgDuration).toBe(15.5);
        expect(result.granularity).toBe('day');
        expect(result.errorDistribution).toEqual({ RATE_LIMIT: 1 });
      });
    });

    describe('execute', () => {
      const orgId = 'org1';
      const wfId = 'wf1';
      const wfMock = {
        id: wfId,
        isActive: true,
        isPaused: false,
        organizationId: orgId,
        category: WorkflowCategory.STANDARD,
        organization: { id: orgId, name: 'Org 1', plan: 'STANDARD' },
        tenantTools: [],
        config: {
          graph: { nodes: [], edges: [] },
          agents: { agent1: { model: 'gpt-4o' } },
          models: [{ name: 'gpt-4o' }],
        },
      };

      it('should throw exceptions for inactive or paused workflows', async () => {
        prisma.workflow.findFirst = jest.fn().mockResolvedValue({ ...wfMock, isActive: false });
        // Su propio error, no "configuración inválida": el workflow está bien, solo apagado.
        await expect(service.execute(orgId, wfId, {})).rejects.toThrow(WorkflowInactiveException);

        prisma.workflow.findFirst = jest.fn().mockResolvedValue({ ...wfMock, isPaused: true });
        await expect(service.execute(orgId, wfId, {})).rejects.toThrow(WorkflowPausedException);
      });

      it('should throw ForbiddenException if credits insufficient', async () => {
        prisma.workflow.findFirst = jest.fn().mockResolvedValue(wfMock);
        (mockCreditsService as any).canExecuteWorkflow = jest
          .fn()
          .mockResolvedValue({ allowed: false, reason: 'No credits' });

        await expect(service.execute(orgId, wfId, {})).rejects.toThrow(ForbiddenException);
      });

      it('should execute workflow successfully via agentsService', async () => {
        prisma.workflow.findFirst = jest.fn().mockResolvedValue(wfMock);
        (mockCreditsService as any).canExecuteWorkflow = jest
          .fn()
          .mockResolvedValue({ allowed: true });
        (mockExecutionsService as any).create = jest.fn().mockResolvedValue({ id: 'exec1' });
        (mockExecutionsService as any).linkToConversation = jest.fn();
        (mockExecutionsService as any).getByIdFull = jest
          .fn()
          .mockResolvedValue({ id: 'exec1', status: 'completed' });
        (mockExecutionsService as any).updateStatus = jest.fn();
        (mockExecutionsService as any).updateUsageStats = jest.fn();
        (mockConversationsService as any).findOrCreateConversation = jest
          .fn()
          .mockResolvedValue({ id: 'conv1', isHumanInTheLoop: false });
        (mockConversationsService as any).getMessageHistory = jest.fn().mockResolvedValue([]);
        (mockConversationsService as any).addMessage = jest.fn();

        (mockAgentsService as any).execute = jest.fn().mockResolvedValue({
          messages: [{ role: 'assistant', content: 'Success response' }],
          metadata: { total_tokens: 15, usage_by_model: { 'gpt-4o': 15 } },
        });
        (prisma as any).modelPrice = {
          findMany: jest.fn().mockResolvedValue([{ modelName: 'gpt-4o', tokenGenPriceBase: 0.01 }]),
        };

        const result = await service.execute(orgId, wfId, { message: 'Hello' });

        expect((mockAgentsService as any).execute).toHaveBeenCalled();
        expect((mockExecutionsService as any).updateStatus).toHaveBeenCalledWith(
          'exec1',
          'COMPLETED',
          expect.any(Object),
        );
        expect(result.id).toBe('exec1');
      });

      describe('opciones [[opciones: …]] del agente', () => {
        const raw = '¿Qué desea?\n[[opciones: Agendar || Precios]]';
        const numbered = '¿Qué desea?\n\n1. Agendar\n2. Precios';
        const whatsappData: any = {
          getToNumber: () => '+525511111111',
          getFromNumber: () => '+525522222222',
          getMessageType: () => 'text',
        };

        const run = async (config: object, channel: 'WHATSAPP' | 'API') => {
          prisma.workflow.findFirst = jest.fn().mockResolvedValue({ ...wfMock, config });
          (mockCreditsService as any).canExecuteWorkflow = jest
            .fn()
            .mockResolvedValue({ allowed: true });
          (mockExecutionsService as any).create = jest.fn().mockResolvedValue({ id: 'exec1' });
          (mockExecutionsService as any).linkToConversation = jest.fn();
          (mockExecutionsService as any).getByIdFull = jest.fn().mockResolvedValue({ id: 'exec1' });
          (mockExecutionsService as any).updateStatus = jest.fn();
          (mockExecutionsService as any).updateUsageStats = jest.fn();
          const conversation = { id: 'conv1', isHumanInTheLoop: false };
          (mockConversationsService as any).findOrCreateConversation = jest
            .fn()
            .mockResolvedValue(conversation);
          (mockConversationsService as any).findOrCreateConversationFromWhatsAppMessage = jest
            .fn()
            .mockResolvedValue(conversation);
          (mockConversationsService as any).getMessageHistory = jest.fn().mockResolvedValue([]);
          (mockConversationsService as any).addMessage = jest.fn();
          (mockAgentsService as any).execute = jest.fn().mockResolvedValue({
            messages: [{ role: 'assistant', content: raw }],
            metadata: {},
          });

          await service.execute(
            orgId,
            wfId,
            { message: 'Hola' },
            { channel, preProcessedAttachments: [] },
            undefined,
            channel === 'WHATSAPP' ? whatsappData : undefined,
          );

          const assistantSave = (mockConversationsService as any).addMessage.mock.calls.find(
            (call: unknown[]) => call[1] === 'ASSISTANT',
          );
          const completed = (mockExecutionsService as any).updateStatus.mock.calls.find(
            (call: unknown[]) => call[1] === 'COMPLETED',
          );
          return { assistantSave, result: completed?.[2]?.result };
        };

        it('WhatsApp con la bandera: guarda el texto numerado y deja los botones al worker', async () => {
          const { assistantSave, result } = await run(
            { ...wfMock.config, whatsappButtons: true },
            'WHATSAPP',
          );

          expect(assistantSave[2]).toBe(numbered);
          expect(assistantSave[3]).toEqual({
            interactive: expect.objectContaining({ kind: 'buttons' }),
          });
          expect(result.messages.at(-1).content).toBe(numbered);
          expect(result.interactive).toMatchObject({ kind: 'buttons', body: '¿Qué desea?' });
        });

        it('WhatsApp sin la bandera: solo texto numerado, sin botones', async () => {
          const { assistantSave, result } = await run(wfMock.config, 'WHATSAPP');

          expect(assistantSave[2]).toBe(numbered);
          expect(assistantSave[3]).toBeUndefined();
          expect(result.interactive).toBeUndefined();
        });

        it('otro canal con la bandera: nunca botones, y la marca no queda cruda', async () => {
          const { assistantSave, result } = await run(
            { ...wfMock.config, whatsappButtons: true },
            'API',
          );

          expect(assistantSave[2]).toBe(numbered);
          expect(result.interactive).toBeUndefined();
        });
      });

      describe('imágenes de catálogo que pide el agente', () => {
        const refs = [{ dataset_id: 'ds-1', record_id: 'r1', field: 'foto' }];
        const resolved = [
          { datasetId: 'ds-1', recordId: 'r1', fieldKey: 'foto', imageId: 'img-1', caption: 'Foto · Hilux' },
        ];

        const run = async (outboundImagesJson?: string) => {
          prisma.workflow.findFirst = jest.fn().mockResolvedValue(wfMock);
          (mockCreditsService as any).canExecuteWorkflow = jest
            .fn()
            .mockResolvedValue({ allowed: true });
          (mockExecutionsService as any).create = jest.fn().mockResolvedValue({ id: 'exec1' });
          (mockExecutionsService as any).linkToConversation = jest.fn();
          (mockExecutionsService as any).getByIdFull = jest.fn().mockResolvedValue({ id: 'exec1' });
          (mockExecutionsService as any).updateStatus = jest.fn();
          (mockExecutionsService as any).updateUsageStats = jest.fn();
          const conversation = { id: 'conv1', isHumanInTheLoop: false };
          (mockConversationsService as any).findOrCreateConversation = jest
            .fn()
            .mockResolvedValue(conversation);
          (mockConversationsService as any).getMessageHistory = jest.fn().mockResolvedValue([]);
          (mockConversationsService as any).addMessage = jest.fn();
          (mockAgentsService as any).execute = jest.fn().mockResolvedValue({
            messages: [{ role: 'assistant', content: 'Le comparto la foto.' }],
            metadata: { outbound_images_json: outboundImagesJson },
          });

          await service.execute(orgId, wfId, { message: 'Hola' }, { channel: 'API', preProcessedAttachments: [] });

          const assistantSave = (mockConversationsService as any).addMessage.mock.calls.find(
            (call: unknown[]) => call[1] === 'ASSISTANT',
          );
          const completed = (mockExecutionsService as any).updateStatus.mock.calls.find(
            (call: unknown[]) => call[1] === 'COMPLETED',
          );
          return { assistantSave, result: completed?.[2]?.result };
        };

        it('valida lo que pidió el agente con la organización y el workflow de la ejecución', async () => {
          mockDatasetImagesService.resolveOutbound.mockResolvedValue(resolved);

          const { assistantSave, result } = await run(JSON.stringify(refs));

          // Nunca con algo que diga el modelo: la organización y el workflow son los de la ejecución.
          expect(mockDatasetImagesService.resolveOutbound).toHaveBeenCalledWith(orgId, wfId, refs);
          expect(assistantSave[3]).toEqual({ images: resolved });
          expect(result.images).toEqual(resolved);
        });

        it('si la validación falla, la respuesta sale igual, sin imágenes', async () => {
          mockDatasetImagesService.resolveOutbound.mockRejectedValue(new Error('base caída'));

          const { assistantSave, result } = await run(JSON.stringify(refs));

          expect(assistantSave[2]).toBe('Le comparto la foto.');
          expect(assistantSave[3]).toBeUndefined();
          expect(result.images).toBeUndefined();
        });

        it('sin imágenes pedidas no consulta nada', async () => {
          mockDatasetImagesService.resolveOutbound.mockClear();

          await run('[]');

          expect(mockDatasetImagesService.resolveOutbound).not.toHaveBeenCalled();
        });
      });

      it('inyecta el token de intervención con alcance a la conversación en la tool human_handoff', async () => {
        prisma.workflow.findFirst = jest.fn().mockResolvedValue({
          ...wfMock,
          timeout: 120,
          tenantTools: [
            {
              id: 'tt-hh-1',
              toolCatalog: {
                toolName: 'human_handoff',
                functions: [
                  { functionName: 'request_human_handoff' },
                  { functionName: 'activate_human_intervention' },
                ],
              },
              config: {},
            },
          ],
          config: {
            ...wfMock.config,
            agents: { agent1: { model: 'gpt-4o', tools: ['tt-hh-1'] } },
          },
        });
        (mockCreditsService as any).canExecuteWorkflow = jest
          .fn()
          .mockResolvedValue({ allowed: true });
        (mockExecutionsService as any).create = jest.fn().mockResolvedValue({ id: 'exec1' });
        (mockExecutionsService as any).linkToConversation = jest.fn();
        (mockExecutionsService as any).getByIdFull = jest
          .fn()
          .mockResolvedValue({ id: 'exec1', status: 'completed' });
        (mockExecutionsService as any).updateStatus = jest.fn();
        (mockExecutionsService as any).updateUsageStats = jest.fn();
        (mockConversationsService as any).findOrCreateConversation = jest
          .fn()
          .mockResolvedValue({ id: 'conv1', isHumanInTheLoop: false });
        (mockConversationsService as any).getMessageHistory = jest.fn().mockResolvedValue([]);
        (mockConversationsService as any).addMessage = jest.fn();

        (mockAgentsService as any).execute = jest.fn().mockResolvedValue({
          messages: [{ role: 'assistant', content: 'Success response' }],
          metadata: { total_tokens: 15, usage_by_model: { 'gpt-4o': 15 } },
        });
        (prisma as any).modelPrice = {
          findMany: jest.fn().mockResolvedValue([{ modelName: 'gpt-4o', tokenGenPriceBase: 0.01 }]),
        };

        await service.execute(orgId, wfId, { message: 'Hello' });

        expect(mockInterventionTokenService.sign).toHaveBeenCalledWith(
          { organizationId: orgId, conversationId: 'conv1', workflowId: wfId },
          120,
        );

        const payload = (mockAgentsService as any).execute.mock.calls[0][0];
        const toolInstance = payload.agent_tool_instances.agent1['tt-hh-1'];

        expect(toolInstance.credentials.access_token).toBe('intervention-token');
        expect(toolInstance.config.api_base).toBeDefined();
      });

      it('manda el proveedor del catálogo en la config de cada agente, sin `tools`', async () => {
        prisma.workflow.findFirst = jest.fn().mockResolvedValue({
          ...wfMock,
          timeout: 120,
          tenantTools: [],
          config: {
            ...wfMock.config,
            agents: { agent1: { model: 'gpt-4o', fallbacks: ['fuera-del-catalogo'], tools: [] } },
          },
        });
        (mockCreditsService as any).canExecuteWorkflow = jest
          .fn()
          .mockResolvedValue({ allowed: true });
        (mockExecutionsService as any).create = jest.fn().mockResolvedValue({ id: 'exec1' });
        (mockExecutionsService as any).linkToConversation = jest.fn();
        (mockExecutionsService as any).getByIdFull = jest
          .fn()
          .mockResolvedValue({ id: 'exec1', status: 'completed' });
        (mockExecutionsService as any).updateStatus = jest.fn();
        (mockExecutionsService as any).updateUsageStats = jest.fn();
        (mockConversationsService as any).findOrCreateConversation = jest
          .fn()
          .mockResolvedValue({ id: 'conv1', isHumanInTheLoop: false });
        (mockConversationsService as any).getMessageHistory = jest.fn().mockResolvedValue([]);
        (mockConversationsService as any).addMessage = jest.fn();
        (mockAgentsService as any).execute = jest.fn().mockResolvedValue({
          messages: [{ role: 'assistant', content: 'ok' }],
          metadata: { total_tokens: 15, usage_by_model: {} },
        });

        await service.execute(orgId, wfId, { message: 'Hola' });

        const agent = (mockAgentsService as any).execute.mock.calls[0][0].agents_config.agent1;
        expect(agent).toEqual({
          model: 'gpt-4o',
          fallbacks: ['fuera-del-catalogo'],
          provider: 'openai',
          max_output_tokens: 16384,
          fallback_models: [{ model: 'fuera-del-catalogo', provider: '', max_output_tokens: 0 }],
        });
      });

      describe('bloqueo de contenido', () => {
        const arrange = (agentResponse: Record<string, unknown>, config: object = {}) => {
          prisma.workflow.findFirst = jest.fn().mockResolvedValue({
            ...wfMock,
            timeout: 120,
            tenantTools: [],
            config: { ...wfMock.config, agents: { agent1: { model: 'gpt-4o' } }, ...config },
          });
          (mockCreditsService as any).canExecuteWorkflow = jest
            .fn()
            .mockResolvedValue({ allowed: true });
          (mockExecutionsService as any).create = jest.fn().mockResolvedValue({ id: 'exec1' });
          (mockExecutionsService as any).linkToConversation = jest.fn();
          (mockExecutionsService as any).getByIdFull = jest
            .fn()
            .mockResolvedValue({ id: 'exec1', status: 'completed' });
          (mockExecutionsService as any).updateStatus = jest.fn();
          (mockExecutionsService as any).updateUsageStats = jest.fn();
          (mockConversationsService as any).findOrCreateConversation = jest
            .fn()
            .mockResolvedValue({ id: 'conv1', isHumanInTheLoop: false });
          (mockConversationsService as any).getMessageHistory = jest.fn().mockResolvedValue([]);
          (mockConversationsService as any).addMessage = jest.fn();
          // Copia por llamada: el gateway completa la respuesta del motor en su lugar.
          (mockAgentsService as any).execute = jest
            .fn()
            .mockImplementation(() => Promise.resolve(structuredClone(agentResponse)));
        };

        const blocked = {
          messages: [],
          metadata: {
            total_tokens: 40,
            usage_by_model: {},
            content_blocked: { blocked: true, reason: 'refusal', agent: 'agent1' },
          },
        };

        const savedAssistant = () =>
          (mockConversationsService as any).addMessage.mock.calls.filter(
            (call: unknown[]) => call[1] === 'ASSISTANT',
          );

        it('responde con el mensaje del workflow, lo guarda y marca la ejecución', async () => {
          arrange(blocked, { contentPolicy: { blockedMessage: 'De eso no puedo hablar.' } });

          await service.execute(orgId, wfId, { message: 'pregunta peligrosa' });

          expect(savedAssistant()[0][2]).toBe('De eso no puedo hablar.');
          // COMPLETED (no es un error), marcada y con la respuesta en el resultado.
          expect((mockExecutionsService as any).updateStatus).toHaveBeenCalledWith(
            'exec1',
            ExecutionStatus.COMPLETED,
            expect.objectContaining({
              contentBlocked: true,
              contentBlockReason: 'refusal',
              result: expect.objectContaining({
                messages: [{ role: 'assistant', content: 'De eso no puedo hablar.' }],
              }),
            }),
          );
        });

        it('sin mensaje configurado usa el default', async () => {
          arrange(blocked);

          await service.execute(orgId, wfId, { message: 'pregunta peligrosa' });

          expect(savedAssistant()[0][2]).toBe(DEFAULT_CONTENT_BLOCKED_MESSAGE);
        });

        it('si otro agente sí respondió, se conserva su respuesta', async () => {
          arrange({
            ...blocked,
            messages: [{ role: 'assistant', content: 'Respuesta del sintetizador' }],
          });

          await service.execute(orgId, wfId, { message: 'hola' });

          expect(savedAssistant()[0][2]).toBe('Respuesta del sintetizador');
          expect((mockExecutionsService as any).updateStatus).toHaveBeenCalledWith(
            'exec1',
            ExecutionStatus.COMPLETED,
            expect.objectContaining({ contentBlocked: true }),
          );
        });

        it('sin bloqueo no marca nada', async () => {
          arrange({
            messages: [{ role: 'assistant', content: 'ok' }],
            metadata: { total_tokens: 5 },
          });

          await service.execute(orgId, wfId, { message: 'hola' });

          const [, , data] = (mockExecutionsService as any).updateStatus.mock.calls.at(-1);
          expect(data).not.toHaveProperty('contentBlocked');
        });
      });

      describe('plantillas de WhatsApp y catálogos con imágenes', () => {
        const outboundTool = {
          id: 'tt-wa',
          toolCatalog: {
            toolName: 'send_bulk_whatsapp',
            functions: [{ functionName: 'send_bulk_whatsapp', isRequired: false }],
          },
          config: {},
        };
        const datasetTool = {
          id: 'tt-ds',
          toolCatalog: { toolName: 'dataset', functions: [] },
          config: { dataset_id: 'ds-1' },
        };
        const template = (overrides: Record<string, unknown>) => ({
          id: 'tpl',
          name: 'aviso',
          language: 'es_MX',
          body: 'Hola {{1}}',
          variables: { body: ['nombre'] },
          parameterFormat: 'POSITIONAL',
          headerFormat: null,
          headerImageId: null,
          ...overrides,
        });
        const conversation = { id: 'conv1', isHumanInTheLoop: false };

        const arrange = (templates: Record<string, unknown>[]) => {
          prisma.workflow.findFirst = jest.fn().mockResolvedValue({
            ...wfMock,
            organizationId: orgId,
            timeout: 120,
            tenantTools: [outboundTool, datasetTool],
            config: {
              ...wfMock.config,
              agents: { agent1: { model: 'gpt-4o', tools: ['tt-wa', 'tt-ds'] } },
            },
          });
          (mockCreditsService as any).canExecuteWorkflow = jest
            .fn()
            .mockResolvedValue({ allowed: true });
          (mockCreditsService as any).deductCredits = jest.fn();
          (mockExecutionsService as any).create = jest.fn().mockResolvedValue({ id: 'exec1' });
          (mockExecutionsService as any).linkToConversation = jest.fn();
          (mockExecutionsService as any).getByIdFull = jest.fn().mockResolvedValue({ id: 'exec1' });
          (mockExecutionsService as any).updateStatus = jest.fn();
          (mockConversationsService as any).findOrCreateConversation = jest
            .fn()
            .mockResolvedValue(conversation);
          (mockConversationsService as any).getMessageHistory = jest.fn().mockResolvedValue([]);
          (mockConversationsService as any).addMessage = jest.fn();
          (mockConversationsService as any).update = jest.fn();
          (prisma as any).conversation = {
            ...((prisma as any).conversation ?? {}),
            findFirst: jest.fn().mockResolvedValue(conversation),
          };
          (prisma as any).dataset = {
            findFirst: jest.fn().mockResolvedValue({
              id: 'ds-1',
              name: 'Autos',
              description: null,
              fields: [{ key: 'foto', label: 'Foto', type: 'image' }],
            }),
          };
          (prisma as any).whatsAppConfig = {
            findMany: jest.fn().mockResolvedValue([{ id: 'wac-1', isDefaultForOutbound: false }]),
            findFirst: jest.fn().mockResolvedValue({
              id: 'wac-1',
              provider: 'ycloud',
              phoneNumber: '+5210000000000',
              sessionData: {},
              templates,
            }),
          };
          (mockAgentsService as any).execute = jest.fn().mockResolvedValue({
            messages: [{ role: 'assistant', content: 'ok' }],
            metadata: { total_tokens: 5 },
          });
        };
        const tools = () =>
          (mockAgentsService as any).execute.mock.calls[0][0].agent_tool_instances.agent1;

        it('la tool recibe el texto, los campos y si lleva imagen; nunca una URL', async () => {
          arrange([
            template({ id: 'tpl-texto' }),
            template({ id: 'tpl-foto', name: 'promo', headerFormat: 'IMAGE', headerImageId: 'i' }),
          ]);

          await service.execute(orgId, wfId, { message: 'Hola' });

          const { config, credentials } = tools()['tt-wa'];
          expect(config.available_templates['tpl-texto']).toEqual({
            name: 'aviso',
            language: 'es_MX',
            body: 'Hola {{1}}',
            variables: { body: ['nombre'] },
            parameter_format: 'POSITIONAL',
          });
          expect(config.available_templates['tpl-foto']).toMatchObject({
            name: 'promo',
            header_format: 'IMAGE',
          });
          expect(JSON.stringify(config.available_templates)).not.toContain('http');
          expect(config.catalog_images).toBe(true);
          expect(credentials).toEqual({ access_token: 'template-image-token' });
          expect(mockTemplateImageTokenService.sign).toHaveBeenCalledWith(
            { organizationId: orgId, workflowId: wfId, whatsAppConfigId: 'wac-1' },
            120,
          );
        });

        it('sin plantillas con imagen no se firma ningún token', async () => {
          mockTemplateImageTokenService.sign.mockClear();
          arrange([template({ id: 'tpl-texto' })]);

          await service.execute(orgId, wfId, { message: 'Hola' });

          expect(mockTemplateImageTokenService.sign).not.toHaveBeenCalled();
        });

        it('si no se puede firmar, se omiten solo las plantillas con imagen', async () => {
          mockTemplateImageTokenService.sign.mockRejectedValueOnce(new Error('sin secreto'));
          arrange([
            template({ id: 'tpl-texto' }),
            template({ id: 'tpl-foto', headerFormat: 'IMAGE', headerImageId: 'i' }),
          ]);

          await service.execute(orgId, wfId, { message: 'Hola' });

          expect(Object.keys(tools()['tt-wa'].config.available_templates)).toEqual(['tpl-texto']);
        });

        it('en un turno de evento el catálogo no ofrece mandar imágenes tras la respuesta', async () => {
          arrange([]);
          await service.execute(orgId, wfId, { message: 'Hola' });
          expect(tools()['tt-ds'].config.can_send_images).toBe(true);

          arrange([]);
          await service.execute(
            orgId,
            wfId,
            { message: '[EVENTO PROGRAMADO]' },
            {
              channel: 'WHATSAPP',
              scheduledEventTurn: { conversationId: 'conv1', eventId: 'evt-1', mode: 'free' },
            },
          );
          expect(tools()['tt-ds'].config.can_send_images).toBe(false);
        });
      });

      describe('eventos programados', () => {
        const eventsTool = {
          id: 'tt-ev-1',
          toolCatalog: {
            toolName: 'scheduled_events',
            functions: [
              { functionName: 'crear_evento', isRequired: false },
              { functionName: 'responder_evento', isRequired: true },
            ],
          },
          config: { templates: {} },
        };

        const arrange = (conversation: Record<string, unknown>) => {
          prisma.workflow.findFirst = jest.fn().mockResolvedValue({
            ...wfMock,
            timeout: 120,
            tenantTools: [eventsTool],
            config: {
              ...wfMock.config,
              agents: { agent1: { model: 'gpt-4o', tools: ['tt-ev-1'] } },
            },
          });
          (mockCreditsService as any).canExecuteWorkflow = jest
            .fn()
            .mockResolvedValue({ allowed: true });
          (mockCreditsService as any).deductCredits = jest.fn();
          (mockExecutionsService as any).create = jest.fn().mockResolvedValue({ id: 'exec1' });
          (mockExecutionsService as any).linkToConversation = jest.fn();
          (mockExecutionsService as any).getByIdFull = jest
            .fn()
            .mockResolvedValue({ id: 'exec1', status: 'completed' });
          (mockExecutionsService as any).updateStatus = jest.fn();
          (mockConversationsService as any).findOrCreateConversation = jest
            .fn()
            .mockResolvedValue(conversation);
          (mockConversationsService as any).getMessageHistory = jest.fn().mockResolvedValue([]);
          (mockConversationsService as any).addMessage = jest.fn();
          (mockConversationsService as any).update = jest.fn();
          (prisma as any).conversation = {
            ...((prisma as any).conversation ?? {}),
            findFirst: jest.fn().mockResolvedValue(conversation),
          };
          (mockAgentsService as any).execute = jest.fn().mockResolvedValue({
            messages: [{ role: 'assistant', content: 'texto final que no debe salir' }],
            metadata: { total_tokens: 15, usage_by_model: { 'gpt-4o': 15 } },
          });
        };

        it('enriquece la tool scheduled_events con token y bloque de eventos de la conversación', async () => {
          arrange({ id: 'conv1', isHumanInTheLoop: false });

          await service.execute(orgId, wfId, { message: 'Hola' });

          expect(mockScheduledEventsContext.buildToolEnrichment).toHaveBeenCalledWith(
            expect.objectContaining({
              organizationId: orgId,
              workflowId: wfId,
              conversationId: 'conv1',
              workflowTimeoutSeconds: 120,
              eventTurn: undefined,
            }),
          );

          const payload = (mockAgentsService as any).execute.mock.calls[0][0];
          const tool = payload.agent_tool_instances.agent1['tt-ev-1'];
          expect(tool.credentials.access_token).toBe('events-token');
          expect(tool.config.context_block).toBe('EVENTOS PROGRAMADOS ...');
        });

        it('responder_evento va siempre, aunque la tool o el agente la hayan quitado', async () => {
          arrange({ id: 'conv1', isHumanInTheLoop: false });
          prisma.workflow.findFirst = jest.fn().mockResolvedValue({
            ...wfMock,
            timeout: 120,
            tenantTools: [{ ...eventsTool, allowedFunctions: ['crear_evento'] }],
            config: {
              ...wfMock.config,
              agents: {
                agent1: { model: 'gpt-4o', tools: ['tt-ev-1'] },
                agent2: {
                  model: 'gpt-4o',
                  tools: [{ id: 'tt-ev-1', functions: ['crear_evento'] }],
                },
              },
            },
          });

          await service.execute(orgId, wfId, { message: 'Hola' });

          const payload = (mockAgentsService as any).execute.mock.calls[0][0];
          expect(payload.agent_tool_instances.agent1['tt-ev-1'].enabled_functions).toEqual([
            'crear_evento',
            'responder_evento',
          ]);
          expect(payload.agent_tool_instances.agent2['tt-ev-1'].enabled_functions).toEqual([
            'crear_evento',
            'responder_evento',
          ]);
        });

        it('un turno de evento no guarda mensaje del cliente ni la respuesta del agente', async () => {
          arrange({
            id: 'conv-ev',
            isHumanInTheLoop: false,
            channel: 'WHATSAPP',
            whatsappConfigId: 'wac-1',
            phoneNumberSender: '5215511111111',
          });
          const eventTurn = {
            conversationId: 'conv-ev',
            eventId: 'evt-1',
            version: 2,
            mode: 'free',
            notes: 'seguimiento 1',
            dueAt: new Date(),
            createdByType: 'AGENT',
          };

          await service.execute(
            orgId,
            wfId,
            { message: '[EVENTO PROGRAMADO]' },
            { channel: 'WHATSAPP', scheduledEventTurn: eventTurn },
            undefined,
            undefined,
            undefined,
            TriggerType.SCHEDULE,
          );

          // La conversación se toma por id: no se busca ni crea por número.
          expect((mockConversationsService as any).findOrCreateConversation).not.toHaveBeenCalled();
          expect((mockConversationsService as any).addMessage).not.toHaveBeenCalled();
          expect(mockScheduledEventsContext.buildToolEnrichment).toHaveBeenCalledWith(
            expect.objectContaining({ conversationId: 'conv-ev', eventTurn }),
          );

          const payload = (mockAgentsService as any).execute.mock.calls[0][0];
          expect(payload.user_metadata.client_number).toBe('5215511111111');

          // Ni contador de mensajes ni lastMessageAt: no se guardó ningún mensaje.
          const update = (mockConversationsService as any).update.mock.calls[0][2];
          expect(update.messageCount).toBeUndefined();
          expect(update.lastMessageAt).toBeUndefined();
        });

        it('un turno de evento con la conversación intervenida no despierta al agente', async () => {
          arrange({ id: 'conv-ev', isHumanInTheLoop: true, channel: 'WHATSAPP' });

          await service.execute(
            orgId,
            wfId,
            { message: '[EVENTO PROGRAMADO]' },
            {
              channel: 'WHATSAPP',
              scheduledEventTurn: {
                conversationId: 'conv-ev',
                eventId: 'evt-1',
                version: 1,
                mode: 'free',
                notes: null,
                dueAt: new Date(),
                createdByType: 'AGENT',
              },
            },
          );

          expect((mockAgentsService as any).execute).not.toHaveBeenCalled();
          expect((mockConversationsService as any).addMessage).not.toHaveBeenCalled();
          expect((mockExecutionsService as any).updateStatus).toHaveBeenCalledWith(
            'exec1',
            'COMPLETED',
            expect.objectContaining({ result: expect.objectContaining({ skipped: 'hitl' }) }),
          );
        });
      });

      it('no persiste sourceUrl de los adjuntos en triggerData, aunque sí lo use para armar el mensaje', async () => {
        // El link de media de YCloud (docs/todo.md, punto 7) no debe duplicarse en
        // Execution.triggerData, que no expira nunca — ya queda en message_attachments.
        prisma.workflow.findFirst = jest.fn().mockResolvedValue(wfMock);
        (mockCreditsService as any).canExecuteWorkflow = jest
          .fn()
          .mockResolvedValue({ allowed: true });
        (mockExecutionsService as any).create = jest.fn().mockResolvedValue({ id: 'exec1' });
        (mockExecutionsService as any).linkToConversation = jest.fn();
        (mockExecutionsService as any).getByIdFull = jest
          .fn()
          .mockResolvedValue({ id: 'exec1', status: 'completed' });
        (mockExecutionsService as any).updateStatus = jest.fn();
        (mockExecutionsService as any).updateUsageStats = jest.fn();
        (mockConversationsService as any).findOrCreateConversation = jest
          .fn()
          .mockResolvedValue({ id: 'conv1', isHumanInTheLoop: false });
        (mockConversationsService as any).getMessageHistory = jest.fn().mockResolvedValue([]);
        (mockConversationsService as any).addMessage = jest.fn();

        (mockAgentsService as any).execute = jest.fn().mockResolvedValue({
          messages: [{ role: 'assistant', content: 'Success response' }],
          metadata: { total_tokens: 15, usage_by_model: { 'gpt-4o': 15 } },
        });
        (prisma as any).modelPrice = {
          findMany: jest.fn().mockResolvedValue([{ modelName: 'gpt-4o', tokenGenPriceBase: 0.01 }]),
        };

        const preProcessedAttachments = [
          {
            type: 'AUDIO',
            mimeType: 'audio/ogg',
            sourceUrl: 'https://api.ycloud.com/v2/whatsapp/media/secret-link',
            contentHash: 'hash1',
            processingStatus: 'PROCESSED',
            processedText: 'transcripción',
          },
        ];

        await service.execute(orgId, wfId, { message: 'nota de voz' }, { preProcessedAttachments });

        const triggerDataArg = (mockExecutionsService as any).create.mock.calls[0][2];
        expect(triggerDataArg.metadata.preProcessedAttachments[0]).not.toHaveProperty('sourceUrl');
        expect(triggerDataArg.metadata.preProcessedAttachments[0].processedText).toBe(
          'transcripción',
        );
        // El adjunto real (con el link) sigue armándose para message_attachments, sin tocar.
        expect((mockConversationsService as any).addMessage).toHaveBeenCalled();
      });

      it('marca el resultado con skipped:hitl cuando un humano atiende la conversación', async () => {
        // El worker de WhatsApp se apoya en esta marca para distinguir el silencio
        // deliberado de una ejecución que quedó vacía por un fallo. Sin ella volvería a
        // mandarle al cliente una disculpa inventada cada vez que escribe.
        prisma.workflow.findFirst = jest.fn().mockResolvedValue(wfMock);
        (mockCreditsService as any).canExecuteWorkflow = jest
          .fn()
          .mockResolvedValue({ allowed: true });
        (mockExecutionsService as any).create = jest.fn().mockResolvedValue({ id: 'exec1' });
        (mockExecutionsService as any).linkToConversation = jest.fn();
        (mockExecutionsService as any).getByIdFull = jest.fn().mockResolvedValue({ id: 'exec1' });
        (mockExecutionsService as any).updateStatus = jest.fn();
        (mockConversationsService as any).findOrCreateConversation = jest.fn().mockResolvedValue({
          id: 'conv1',
          isHumanInTheLoop: true,
          endUserId: 'end-user-1',
        });
        (mockConversationsService as any).addMessage = jest.fn();
        (mockConversationsService as any).update = jest.fn();
        (mockAgentsService as any).execute = jest.fn();

        await service.execute(orgId, wfId, { message: 'Hola, sigo esperando' });

        expect((mockAgentsService as any).execute).not.toHaveBeenCalled();
        expect((mockExecutionsService as any).updateStatus).toHaveBeenCalledWith(
          'exec1',
          'COMPLETED',
          expect.objectContaining({
            result: expect.objectContaining({ messages: [], skipped: 'hitl' }),
          }),
        );
      });

      describe('intervención durante la generación', () => {
        const arrange = (intervenedAfterGenerating: boolean) => {
          prisma.workflow.findFirst = jest.fn().mockResolvedValue(wfMock);
          (mockCreditsService as any).canExecuteWorkflow = jest
            .fn()
            .mockResolvedValue({ allowed: true });
          (mockCreditsService as any).deductCredits = jest.fn();
          (mockExecutionsService as any).create = jest.fn().mockResolvedValue({ id: 'exec1' });
          (mockExecutionsService as any).linkToConversation = jest.fn();
          (mockExecutionsService as any).getByIdFull = jest.fn().mockResolvedValue({ id: 'exec1' });
          (mockExecutionsService as any).updateStatus = jest.fn();
          (mockConversationsService as any).findOrCreateConversation = jest.fn().mockResolvedValue({
            id: 'conv1',
            isHumanInTheLoop: false,
            endUserId: 'end-user-1',
          });
          (mockConversationsService as any).getMessageHistory = jest.fn().mockResolvedValue([]);
          (mockConversationsService as any).addMessage = jest.fn();
          (mockConversationsService as any).update = jest.fn();
          (mockAgentsService as any).execute = jest.fn().mockResolvedValue({
            messages: [{ role: 'assistant', content: 'Respuesta del bot' }],
            metadata: { total_tokens: 15, usage_by_model: { 'gpt-4o': 15 } },
          });
          // Relectura de la bandera después de generar: ahí es donde se nota el echo.
          (prisma as any).conversation = {
            findUnique: jest
              .fn()
              .mockResolvedValue({ isHumanInTheLoop: intervenedAfterGenerating }),
          };
        };

        it('descarta la respuesta pero cobra y completa la ejecución', async () => {
          arrange(true);

          await service.execute(orgId, wfId, { message: 'Hola' });

          const addMessage = (mockConversationsService as any).addMessage;
          expect(addMessage).toHaveBeenCalledTimes(1);
          expect(addMessage).toHaveBeenCalledWith(
            'conv1',
            'USER',
            'Hola',
            undefined,
            expect.anything(),
          );
          expect((mockExecutionsService as any).updateStatus).toHaveBeenCalledWith(
            'exec1',
            'COMPLETED',
            expect.objectContaining({
              result: expect.objectContaining({
                messages: [],
                skipped: 'hitl',
                suppressedMessages: [{ role: 'assistant', content: 'Respuesta del bot' }],
              }),
            }),
          );
          expect((mockCreditsService as any).deductCredits).toHaveBeenCalled();
          expect((mockConversationsService as any).update).toHaveBeenCalledWith(
            orgId,
            'conv1',
            expect.objectContaining({ messageCount: { increment: 1 } }),
          );
        });

        it('sin intervención, guarda la respuesta como siempre', async () => {
          arrange(false);

          await service.execute(orgId, wfId, { message: 'Hola' });

          // Sin bloque de opciones no hay metadata de botones: el cuarto argumento va vacío.
          expect((mockConversationsService as any).addMessage).toHaveBeenCalledWith(
            'conv1',
            'ASSISTANT',
            'Respuesta del bot',
            undefined,
          );
          const { result } = (mockExecutionsService as any).updateStatus.mock.calls[0][2];
          expect(result.skipped).toBeUndefined();
          expect(result.messages).toEqual([{ role: 'assistant', content: 'Respuesta del bot' }]);
        });
      });

      it('salta el chequeo y el descuento de créditos para un workflow interno (allowInternal:true)', async () => {
        prisma.workflow.findFirst = jest.fn().mockResolvedValue({ ...wfMock, isInternal: true });
        (mockExecutionsService as any).create = jest.fn().mockResolvedValue({ id: 'exec1' });
        (mockExecutionsService as any).linkToConversation = jest.fn();
        (mockExecutionsService as any).getByIdFull = jest
          .fn()
          .mockResolvedValue({ id: 'exec1', status: 'completed' });
        (mockExecutionsService as any).updateStatus = jest.fn();
        (mockConversationsService as any).findOrCreateConversation = jest
          .fn()
          .mockResolvedValue({ id: 'conv1', isHumanInTheLoop: false });
        (mockConversationsService as any).getMessageHistory = jest.fn().mockResolvedValue([]);
        (mockConversationsService as any).addMessage = jest.fn();
        (mockAgentsService as any).execute = jest.fn().mockResolvedValue({
          messages: [{ role: 'assistant', content: 'Success response' }],
          metadata: { total_tokens: 15, usage_by_model: { 'gpt-4o': 15 } },
        });
        (prisma as any).modelPrice = {
          findMany: jest.fn().mockResolvedValue([{ modelName: 'gpt-4o', tokenGenPriceBase: 0.01 }]),
        };

        const result = await service.execute(
          orgId,
          wfId,
          { message: 'Hello' },
          undefined, // metadata
          undefined, // userId
          undefined, // whatsappData
          undefined, // apiKeyId
          undefined, // trigger
          undefined, // executionId
          true, // allowInternal: es el escenario que prueba este test (test-execute de admin)
        );

        expect((mockCreditsService as any).canExecuteWorkflow).not.toHaveBeenCalled();
        expect((mockCreditsService as any).deductCredits).not.toHaveBeenCalled();
        expect((mockExecutionsService as any).create).toHaveBeenCalledWith(
          wfId,
          expect.anything(),
          expect.anything(),
          undefined,
          true, // isInternalWorkflow congelado desde workflow.isInternal
        );
        expect(result.id).toBe('exec1');
      });

      it('sin usage_by_model cobra con el modelo principal del workflow, no con uno fijo', async () => {
        prisma.workflow.findFirst = jest.fn().mockResolvedValue({
          ...wfMock,
          config: { ...wfMock.config, agents: { agent1: { model: 'gpt-6-luna' } } },
        });
        (mockCreditsService as any).canExecuteWorkflow = jest
          .fn()
          .mockResolvedValue({ allowed: true });
        (mockExecutionsService as any).create = jest.fn().mockResolvedValue({ id: 'exec1' });
        (mockExecutionsService as any).linkToConversation = jest.fn();
        (mockExecutionsService as any).getByIdFull = jest.fn().mockResolvedValue({ id: 'exec1' });
        (mockExecutionsService as any).updateStatus = jest.fn();
        (mockConversationsService as any).findOrCreateConversation = jest
          .fn()
          .mockResolvedValue({ id: 'conv1', isHumanInTheLoop: false });
        (mockConversationsService as any).getMessageHistory = jest.fn().mockResolvedValue([]);
        (mockConversationsService as any).addMessage = jest.fn();
        (mockLlmModelsService as any).calculateCost = jest
          .fn()
          .mockResolvedValue({ totalCost: 0.00001 });
        (mockAgentsService as any).execute = jest.fn().mockResolvedValue({
          messages: [{ role: 'assistant', content: 'ok' }],
          metadata: { total_tokens: 30, input_tokens: 20, output_tokens: 10 },
        });

        await service.execute(orgId, wfId, { message: 'Hola' });

        expect((mockLlmModelsService as any).calculateCost).toHaveBeenCalledWith('gpt-6-luna', {
          inputTokens: 20,
          outputTokens: 10,
          totalTokens: 30,
        });
      });

      describe('cuando el modelo no responde (AgentLlmFailedException)', () => {
        const arrange = (isInternal: boolean) => {
          prisma.workflow.findFirst = jest.fn().mockResolvedValue({ ...wfMock, isInternal });
          (mockCreditsService as any).canExecuteWorkflow = jest
            .fn()
            .mockResolvedValue({ allowed: true });
          (mockCreditsService as any).deductCredits = jest.fn();
          (mockExecutionsService as any).create = jest.fn().mockResolvedValue({ id: 'exec1' });
          (mockExecutionsService as any).linkToConversation = jest.fn();
          (mockExecutionsService as any).updateStatus = jest.fn();
          (mockConversationsService as any).findOrCreateConversation = jest
            .fn()
            .mockResolvedValue({ id: 'conv1', isHumanInTheLoop: false });
          (mockConversationsService as any).getMessageHistory = jest.fn().mockResolvedValue([]);
          (mockConversationsService as any).addMessage = jest.fn();
          (mockConversationsService as any).markNeedsFollowUp = jest.fn();
          (mockAgentsService as any).execute = jest
            .fn()
            .mockRejectedValue(new AgentLlmFailedException('LLM_CALL_FAILED: boom'));
        };

        it('marca la ejecución FAILED, pide seguimiento del equipo y relanza el error', async () => {
          arrange(false);

          await expect(service.execute(orgId, wfId, { message: 'Hola' })).rejects.toBeInstanceOf(
            AgentLlmFailedException,
          );

          expect((mockExecutionsService as any).updateStatus).toHaveBeenCalledWith(
            'exec1',
            'FAILED',
            expect.objectContaining({ error: expect.stringContaining('LLM_CALL_FAILED') }),
          );
          expect((mockConversationsService as any).markNeedsFollowUp).toHaveBeenCalledWith(
            orgId,
            'conv1',
            expect.stringContaining('falla del modelo'),
          );
          expect((mockCreditsService as any).deductCredits).not.toHaveBeenCalled();
        });

        it('en un workflow interno (prueba de super admin) no avisa a nadie', async () => {
          arrange(true);

          await expect(
            service.execute(
              orgId,
              wfId,
              { message: 'Hola' },
              undefined,
              undefined,
              undefined,
              undefined,
              undefined,
              undefined,
              true,
            ),
          ).rejects.toBeInstanceOf(AgentLlmFailedException);

          expect((mockConversationsService as any).markNeedsFollowUp).not.toHaveBeenCalled();
        });

        it('si marcar el seguimiento falla, el error que sube sigue siendo el del modelo', async () => {
          arrange(false);
          (mockConversationsService as any).markNeedsFollowUp = jest
            .fn()
            .mockRejectedValue(new Error('DB caída'));

          await expect(service.execute(orgId, wfId, { message: 'Hola' })).rejects.toBeInstanceOf(
            AgentLlmFailedException,
          );
        });
      });

      it('rechaza un workflow interno sin allowInternal (el cliente nunca lo ejecuta)', async () => {
        prisma.workflow.findFirst = jest.fn().mockResolvedValue({ ...wfMock, isInternal: true });
        (mockExecutionsService as any).create = jest.fn();

        await expect(service.execute(orgId, wfId, { message: 'Hello' })).rejects.toThrow(
          WorkflowNotFoundException,
        );
        expect((mockExecutionsService as any).create).not.toHaveBeenCalled();
      });

      it('rechaza igual con allowInternal:false explícito', async () => {
        prisma.workflow.findFirst = jest.fn().mockResolvedValue({ ...wfMock, isInternal: true });
        (mockExecutionsService as any).create = jest.fn();

        await expect(
          service.execute(
            orgId,
            wfId,
            { message: 'Hello' },
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            false,
          ),
        ).rejects.toThrow(WorkflowNotFoundException);
        expect((mockExecutionsService as any).create).not.toHaveBeenCalled();
      });
    });

    describe('executeStream', () => {
      const orgId = 'org1';
      const wfId = 'wf1';
      const wfMock = {
        id: wfId,
        isActive: true,
        isPaused: false,
        organizationId: orgId,
        category: WorkflowCategory.STANDARD,
        organization: { id: orgId, name: 'Org 1', plan: 'STANDARD' },
        tenantTools: [],
        config: {
          graph: { nodes: [], edges: [] },
          agents: { agent1: { model: 'gpt-4o' } },
          models: [{ name: 'gpt-4o' }],
        },
      };

      it('rechaza un workflow interno sin allowInternal (el cliente nunca lo ejecuta)', async () => {
        prisma.workflow.findFirst = jest.fn().mockResolvedValue({ ...wfMock, isInternal: true });
        (mockExecutionsService as any).create = jest.fn();

        await expect(service.executeStream(orgId, wfId, { message: 'Hello' })).rejects.toThrow(
          WorkflowNotFoundException,
        );
        expect((mockExecutionsService as any).create).not.toHaveBeenCalled();
      });

      it('con allowInternal:true pasa el gate, salta créditos y congela isInternalWorkflow', async () => {
        prisma.workflow.findFirst = jest.fn().mockResolvedValue({ ...wfMock, isInternal: true });
        // No hace falta mockear todo el pipeline de streaming: basta con que
        // executionsService.create reciba la llamada (prueba que pasó el gate y el
        // chequeo de créditos) y cortar ahí con un rechazo distintivo.
        const sentinel = new Error('sentinel: llegó a crear la ejecución');
        (mockExecutionsService as any).create = jest.fn().mockRejectedValue(sentinel);

        await expect(
          service.executeStream(
            orgId,
            wfId,
            { message: 'Hello' },
            undefined, // metadata
            undefined, // userId
            undefined, // apiKeyId
            undefined, // trigger
            undefined, // executionId
            true, // allowInternal: es el escenario que prueba este test (test-execute de admin)
          ),
        ).rejects.toThrow(sentinel);

        expect((mockCreditsService as any).canExecuteWorkflow).not.toHaveBeenCalled();
        expect((mockExecutionsService as any).create).toHaveBeenCalledWith(
          wfId,
          expect.anything(),
          expect.anything(),
          undefined,
          true, // isInternalWorkflow congelado desde workflow.isInternal
        );
      });

      it('reenvía al cliente un evento `error` genérico cuando el agente falla a media ejecución', async () => {
        // Antes el error del agente solo se registraba: el cliente veía el stream cerrarse
        // sin tokens ni error (p. ej. "agents_config is required" con un workflow sin agentes).
        const raw = new PassThrough({ objectMode: true });
        const client = (service as any).handleStreamFilteringAndMonitoring(
          raw,
          { id: 'exec1' },
          { id: 'conv1' },
          wfMock,
          orgId,
        ) as PassThrough;

        let output = '';
        client.on('data', (chunk: Buffer) => (output += chunk.toString()));
        const ended = new Promise((resolve) => client.on('end', resolve));

        raw.write({ type: 'error', content: 'agents_config is required' });
        raw.end();
        await ended;

        expect(output).toContain('event: error\n');
        expect(output).toContain('"errorCode":"EXECUTION_3002"');
        // El detalle interno se queda en la ejecución, no viaja al cliente.
        expect(output).not.toContain('agents_config');
      });

      describe('imágenes de catálogo en el stream', () => {
        const resolved = [
          { datasetId: 'ds-1', recordId: 'r1', fieldKey: 'foto', imageId: 'img-1', caption: 'Foto · Hilux' },
        ];

        /** Corre un turno de stream y devuelve lo que recibió el cliente y lo que se guardó. */
        const runStream = async (outboundImagesJson: string) => {
          (mockConversationsService as any).addMessage = jest.fn().mockResolvedValue({ id: 'msg-1' });
          const raw = new PassThrough({ objectMode: true });
          const client = (service as any).handleStreamFilteringAndMonitoring(
            raw,
            { id: 'exec1' },
            { id: 'conv1' },
            wfMock,
            orgId,
          ) as PassThrough;

          let output = '';
          client.on('data', (chunk: Buffer) => (output += chunk.toString()));
          const ended = new Promise((resolve) => client.on('end', resolve));

          raw.write({ type: 'token', content: 'Le comparto la foto.' });
          raw.write({
            type: 'metadata',
            metadata: JSON.stringify({ outbound_images_json: outboundImagesJson }),
          });
          raw.end();
          await ended;
          // Deja correr el post-procesamiento en background (costos, guardado si no fue antes).
          await new Promise((resolve) => setImmediate(resolve));

          const saves = (mockConversationsService as any).addMessage.mock.calls.filter(
            (call: unknown[]) => call[1] === 'ASSISTANT',
          );
          return { output, saves };
        };

        it('guarda el mensaje antes de cerrar y avisa al panel con su id real', async () => {
          mockDatasetImagesService.resolveOutbound.mockResolvedValue(resolved);

          const { output, saves } = await runStream(
            JSON.stringify([{ dataset_id: 'ds-1', record_id: 'r1', field: 'foto' }]),
          );

          // Solo la descripción: lo demás (dataset, fila, imagen) no sale del gateway.
          expect(output).toContain(
            'event: images\ndata: {"conversationId":"conv1","messageId":"msg-1","images":[{"caption":"Foto · Hilux"}]}\n\n',
          );
          // Una sola vez: el post-procesamiento no lo vuelve a guardar.
          expect(saves).toHaveLength(1);
          expect(saves[0][3]).toEqual({ images: resolved });
        });

        it('sin imágenes no manda el evento', async () => {
          const { output, saves } = await runStream('[]');

          expect(output).not.toContain('event: images');
          expect(saves).toHaveLength(1);
        });
      });
    });
  });

  describe('assertInternalForTesting', () => {
    const orgId = 'org1';
    const wfId = 'wf1';

    it('no lanza si el workflow es interno', async () => {
      prisma.workflow.findFirst = jest.fn().mockResolvedValue({ isInternal: true });
      await expect(service.assertInternalForTesting(orgId, wfId)).resolves.toBeUndefined();
    });

    it('rechaza un workflow publicado (isInternal: false)', async () => {
      prisma.workflow.findFirst = jest.fn().mockResolvedValue({ isInternal: false });
      await expect(service.assertInternalForTesting(orgId, wfId)).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('lanza NotFound si el workflow no existe en esa organización', async () => {
      prisma.workflow.findFirst = jest.fn().mockResolvedValue(null);
      await expect(service.assertInternalForTesting(orgId, wfId)).rejects.toThrow();
    });
  });

  describe('compactación: request al modelo', () => {
    const fetchBody = async (extraParams: Record<string, unknown>) => {
      const internals = service as any;
      internals.compactionApiKey = 'sk-test';
      internals.compactionExtraParams = extraParams;
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValue(
          new Response(JSON.stringify({ choices: [{ message: { content: 'resumen' } }] })),
        );

      const summary = await internals.summarizeArchivedConversation(null, [
        { role: 'USER', content: 'hola' },
      ]);

      expect(summary).toBe('resumen');
      const body = JSON.parse(fetchSpy.mock.calls[0][1]?.body as string);
      fetchSpy.mockRestore();
      return body;
    };

    it('usa el modelo vigente por default y no manda temperature', async () => {
      const body = await fetchBody({});
      expect(body.model).toBe('gpt-6-luna');
      expect(body).not.toHaveProperty('temperature');
    });

    it('mezcla COMPACTION_EXTRA_PARAMS sin poder pisar el modelo', async () => {
      const body = await fetchBody({ reasoning_effort: 'none', model: 'otro' });
      expect(body).toMatchObject({ reasoning_effort: 'none', model: 'gpt-6-luna' });
    });
  });
});
