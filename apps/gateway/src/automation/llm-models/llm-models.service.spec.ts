import { Test, TestingModule } from '@nestjs/testing';
import { NotFoundException, ConflictException, BadRequestException } from '@nestjs/common';
import { Prisma } from '@tesseract/database';
import { LlmModelsService } from './llm-models.service';
import { PrismaService } from '@/platform/database/prisma.service';
import { ModelTier } from '@tesseract/database';

/** Fila del catálogo tal como la devuelve Prisma (precios Decimal). */
function catalogRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'm1',
    provider: 'openai',
    modelName: 'gpt-6-luna',
    tier: ModelTier.STANDARD,
    llmCategoryId: 'cat-1',
    inputPricePer1m: new Prisma.Decimal(0.1),
    outputPricePer1m: new Prisma.Decimal(0.5),
    supportsPromptCache: false,
    cacheReadPricePer1m: null,
    cacheWritePricePer1m: null,
    contextWindow: 1050000,
    recommendedMaxTokens: 128000,
    maxOutputTokens: 128000,
    supportsTemperature: true,
    allowedParams: {},
    currency: 'USD',
    notes: 'old',
    ...overrides,
  };
}

const mockPrismaService = {
  llmModel: {
    findFirst: jest.fn(),
    create: jest.fn(),
    findMany: jest.fn(),
    count: jest.fn(),
    findUnique: jest.fn(),
    update: jest.fn(),
  },
  // El array-form de $transaction resuelve todas las operaciones en orden.
  $transaction: jest.fn((ops: Promise<unknown>[]) => Promise.all(ops)),
};

describe('LlmModelsService', () => {
  let service: LlmModelsService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [LlmModelsService, { provide: PrismaService, useValue: mockPrismaService }],
    }).compile();

    service = module.get<LlmModelsService>(LlmModelsService);
    jest.clearAllMocks();
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('create', () => {
    const createDto = {
      provider: 'openai' as const,
      modelName: 'gpt-4o',
      tier: ModelTier.STANDARD,
      inputPricePer1m: 2.5,
      outputPricePer1m: 10.0,
      contextWindow: 128000,
      recommendedMaxTokens: 100000,
      maxOutputTokens: 16384,
      effectiveFrom: '2025-01-01T00:00:00.000Z',
    };

    it('should create a new LLM model successfully', async () => {
      mockPrismaService.llmModel.findFirst.mockResolvedValue(null);
      mockPrismaService.llmModel.create.mockResolvedValue({ id: 'model-1', ...createDto });

      const result = await service.create(createDto);

      expect(mockPrismaService.llmModel.findFirst).toHaveBeenCalled();
      expect(mockPrismaService.llmModel.create).toHaveBeenCalled();
      expect(result).toHaveProperty('id', 'model-1');
    });

    it('should throw ConflictException if model is already active in that date range', async () => {
      mockPrismaService.llmModel.findFirst.mockResolvedValue({ id: 'existing-model' });

      await expect(service.create(createDto)).rejects.toThrow(ConflictException);
      expect(mockPrismaService.llmModel.create).not.toHaveBeenCalled();
    });

    describe('reglas del catálogo', () => {
      beforeEach(() => {
        mockPrismaService.llmModel.findFirst.mockResolvedValue(null);
        mockPrismaService.llmModel.create.mockResolvedValue({ id: 'model-1' });
      });

      it('rechaza un modelo con caché sin precio de lectura', async () => {
        await expect(service.create({ ...createDto, supportsPromptCache: true })).rejects.toThrow(
          BadRequestException,
        );
        expect(mockPrismaService.llmModel.create).not.toHaveBeenCalled();
      });

      it('exige el precio de escritura a un proveedor que la cobra (Anthropic)', async () => {
        const anthropic = {
          ...createDto,
          provider: 'anthropic' as const,
          modelName: 'claude-haiku-5-5',
          supportsPromptCache: true,
          cacheReadPricePer1m: 0.01,
        };

        await expect(service.create(anthropic)).rejects.toThrow(BadRequestException);
        await expect(
          service.create({ ...anthropic, cacheWritePricePer1m: 0.125 }),
        ).resolves.toEqual({ id: 'model-1' });
      });

      it('en OpenAI la escritura es opcional: depende del modelo', async () => {
        // gpt-5.6 en adelante la cobra (1.25× la entrada); los anteriores no.
        const withCache = { ...createDto, supportsPromptCache: true, cacheReadPricePer1m: 0.25 };

        await expect(service.create(withCache)).resolves.toEqual({ id: 'model-1' });
        await expect(
          service.create({ ...withCache, cacheWritePricePer1m: 3.125 }),
        ).resolves.toEqual({ id: 'model-1' });
      });

      it('rechaza precios de caché en un modelo sin caché', async () => {
        await expect(service.create({ ...createDto, cacheReadPricePer1m: 0.25 })).rejects.toThrow(
          BadRequestException,
        );
      });

      it('rechaza allowedParams que el contrato del proveedor no declara', async () => {
        await expect(
          service.create({
            ...createDto,
            provider: 'anthropic',
            modelName: 'claude-haiku-5-5',
            allowedParams: { reasoning_effort: ['low'] },
          }),
        ).rejects.toThrow(BadRequestException);
        await expect(
          service.create({ ...createDto, allowedParams: { reasoning_effort: ['none', 'low'] } }),
        ).resolves.toEqual({ id: 'model-1' });
      });

      it('rechaza un parámetro sin valores', async () => {
        const error: unknown = await service
          .create({ ...createDto, allowedParams: { reasoning_effort: [] } })
          .catch((e: unknown) => e);
        expect(error).toBeInstanceOf(BadRequestException);
        expect(JSON.stringify((error as BadRequestException).getResponse())).toContain(
          'reasoning_effort no tiene valores',
        );
      });

      it('rechaza un tope de salida mayor que la ventana de contexto', async () => {
        await expect(service.create({ ...createDto, maxOutputTokens: 200000 })).rejects.toThrow(
          BadRequestException,
        );
      });
    });
  });

  describe('findAll', () => {
    it('should return paginated models', async () => {
      const query = { page: 1, limit: 10 };
      const mockModels = [{ id: 'model-1' }, { id: 'model-2' }];

      mockPrismaService.llmModel.findMany.mockResolvedValue(mockModels);
      mockPrismaService.llmModel.count.mockResolvedValue(2);

      const result = await service.findAll(query);

      expect(mockPrismaService.llmModel.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {},
          skip: 0,
          take: 10,
        }),
      );
      expect(result.data).toEqual(mockModels);
      expect(result.meta).toEqual({
        total: 2,
        page: 1,
        limit: 10,
        totalPages: 1,
      });
    });

    // El DTO no expone un filtro `provider`: la busqueda por proveedor va dentro
    // de `search`, que ademas cubre el nombre del modelo.
    it('should turn search into an OR over provider and model name', async () => {
      mockPrismaService.llmModel.findMany.mockResolvedValue([]);
      mockPrismaService.llmModel.count.mockResolvedValue(0);

      await service.findAll({ search: 'openai', page: 2, limit: 5 });

      expect(mockPrismaService.llmModel.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            OR: [
              { provider: { contains: 'openai', mode: 'insensitive' } },
              { modelName: { contains: 'openai', mode: 'insensitive' } },
            ],
          },
          skip: 5,
          take: 5,
        }),
      );
    });

    it('should apply the declared filters', async () => {
      mockPrismaService.llmModel.findMany.mockResolvedValue([]);
      mockPrismaService.llmModel.count.mockResolvedValue(0);

      await service.findAll({
        tier: ModelTier.PREMIUM,
        isActive: true,
        llmCategoryId: 'cat-1',
      });

      expect(mockPrismaService.llmModel.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { tier: ModelTier.PREMIUM, isActive: true, llmCategoryId: 'cat-1' },
        }),
      );
    });
  });

  describe('getActiveModels', () => {
    it('should query and return currently active models', async () => {
      const mockModels = [{ id: 'model-1', isActive: true }];
      mockPrismaService.llmModel.findMany.mockResolvedValue(mockModels);

      const result = await service.getActiveModels();

      expect(mockPrismaService.llmModel.findMany).toHaveBeenCalled();
      expect(result).toEqual(mockModels);
    });
  });

  describe('findOne', () => {
    it('should return a model if found', async () => {
      const mockModel = { id: 'model-1', modelName: 'gpt-4' };
      mockPrismaService.llmModel.findUnique.mockResolvedValue(mockModel);

      const result = await service.findOne('model-1');

      expect(mockPrismaService.llmModel.findUnique).toHaveBeenCalledWith({
        where: { id: 'model-1' },
        include: { llmCategory: true },
      });
      expect(result).toEqual(mockModel);
    });

    it('should throw NotFoundException if not found', async () => {
      mockPrismaService.llmModel.findUnique.mockResolvedValue(null);

      await expect(service.findOne('invalid-id')).rejects.toThrow(NotFoundException);
    });
  });

  describe('getModel', () => {
    it('should query active model by name sorting by effectiveFrom desc', async () => {
      const mockModel = { id: 'm1', modelName: 'claude-3' };
      mockPrismaService.llmModel.findFirst.mockResolvedValue(mockModel);

      const result = await service.getModel('claude-3');

      expect(mockPrismaService.llmModel.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            modelName: 'claude-3',
            isActive: true,
          }),
          orderBy: { effectiveFrom: 'desc' },
        }),
      );
      expect(result).toEqual(mockModel);
    });
  });

  describe('getConnectorInfo', () => {
    it('toma proveedor y tope de salida de la fila vigente de cada modelo', async () => {
      // Orden desc por effectiveFrom: la primera fila de cada modelo es la vigente.
      mockPrismaService.llmModel.findMany.mockResolvedValue([
        {
          modelName: 'gpt-6-luna',
          contextWindow: 1050000,
          provider: 'openai',
          maxOutputTokens: 128000,
        },
        {
          modelName: 'claude-haiku-5-5',
          contextWindow: 1000000,
          provider: 'anthropic',
          maxOutputTokens: 128000,
        },
        { modelName: 'gpt-6-luna', contextWindow: 400000, provider: 'viejo', maxOutputTokens: 1 },
      ]);

      const info = await service.getConnectorInfo(['gpt-6-luna', 'claude-haiku-5-5', 'x']);

      expect(info).toEqual(
        new Map([
          ['gpt-6-luna', { provider: 'openai', maxOutputTokens: 128000 }],
          ['claude-haiku-5-5', { provider: 'anthropic', maxOutputTokens: 128000 }],
        ]),
      );
    });

    it('sin modelos no consulta la base', async () => {
      await expect(service.getConnectorInfo([])).resolves.toEqual(new Map());
      expect(mockPrismaService.llmModel.findMany).not.toHaveBeenCalled();
    });
  });

  describe('update', () => {
    it('should update model if it exists', async () => {
      mockPrismaService.llmModel.findUnique.mockResolvedValue(catalogRow());
      mockPrismaService.llmModel.update.mockResolvedValue({ id: 'm1', notes: 'updated' });

      const result = await service.update('m1', { notes: 'updated' });

      expect(mockPrismaService.llmModel.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'm1' } }),
      );
      expect(result.notes).toBe('updated');
    });

    it('should throw NotFoundException if model does not exist', async () => {
      mockPrismaService.llmModel.findUnique.mockResolvedValue(null);

      await expect(service.update('invalid', { notes: 'updated' })).rejects.toThrow(
        NotFoundException,
      );
      expect(mockPrismaService.llmModel.update).not.toHaveBeenCalled();
    });

    // La regla se evalúa sobre la fila combinada: un cambio parcial válido por sí solo
    // puede dejarla incoherente con lo que ya estaba guardado.
    it('rechaza bajar la ventana por debajo del tope de salida guardado', async () => {
      mockPrismaService.llmModel.findUnique.mockResolvedValue(catalogRow());

      await expect(service.update('m1', { contextWindow: 64000 })).rejects.toThrow(
        BadRequestException,
      );
      expect(mockPrismaService.llmModel.update).not.toHaveBeenCalled();
    });

    it('rechaza apagar la caché sin borrar sus precios', async () => {
      mockPrismaService.llmModel.findUnique.mockResolvedValue(
        catalogRow({
          supportsPromptCache: true,
          cacheReadPricePer1m: new Prisma.Decimal(0.01),
        }),
      );

      await expect(service.update('m1', { supportsPromptCache: false })).rejects.toThrow(
        BadRequestException,
      );
      mockPrismaService.llmModel.update.mockResolvedValue({ id: 'm1' });
      await expect(
        service.update('m1', { supportsPromptCache: false, cacheReadPricePer1m: null }),
      ).resolves.toEqual({ id: 'm1' });
    });
  });

  describe('supersedePricing', () => {
    it('should close the current row and create a new active price row copying attributes', async () => {
      const current = catalogRow({
        modelName: 'gpt-4o',
        contextWindow: 128000,
        recommendedMaxTokens: 100000,
        maxOutputTokens: 16384,
      });
      mockPrismaService.llmModel.findUnique.mockResolvedValue(current);
      // Primer update: cierra la fila vigente. create: nueva fila.
      mockPrismaService.llmModel.update.mockResolvedValue({ id: 'm1' });
      mockPrismaService.llmModel.create.mockResolvedValue({ id: 'm2' });

      const result = await service.supersedePricing('m1', {
        inputPricePer1m: 3,
        outputPricePer1m: 12,
        supportsPromptCache: false,
        notes: 'Q3',
      });

      // Se usó una transacción.
      expect(mockPrismaService.$transaction).toHaveBeenCalled();
      // Cerró la fila vigente con effectiveTo.
      expect(mockPrismaService.llmModel.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'm1' },
          data: expect.objectContaining({ effectiveTo: expect.any(Date) }),
        }),
      );
      // Creó la nueva fila con los precios nuevos, activa, copiando atributos.
      expect(mockPrismaService.llmModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            provider: 'openai',
            modelName: 'gpt-4o',
            llmCategoryId: 'cat-1',
            inputPricePer1m: 3,
            outputPricePer1m: 12,
            contextWindow: 128000,
            maxOutputTokens: 16384,
            isActive: true,
            effectiveTo: null,
          }),
        }),
      );
      expect(result).toEqual({ id: 'm2' });
    });

    it('copies the capabilities to the new price row', async () => {
      // Las capacidades son del modelo: un cambio de precio no debe regresarlas al default.
      mockPrismaService.llmModel.findUnique.mockResolvedValue(
        catalogRow({
          provider: 'openai',
          modelName: 'gpt-6.1-sol',
          llmCategoryId: null,
          contextWindow: 1000000,
          notes: null,
          supportsTemperature: false,
          allowedParams: { reasoning_effort: ['low', 'medium'] },
        }),
      );
      mockPrismaService.llmModel.update.mockResolvedValue({ id: 'm1' });
      mockPrismaService.llmModel.create.mockResolvedValue({ id: 'm2' });

      await service.supersedePricing('m1', {
        inputPricePer1m: 2,
        outputPricePer1m: 10,
        supportsPromptCache: false,
      });

      expect(mockPrismaService.llmModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            supportsTemperature: false,
            allowedParams: { reasoning_effort: ['low', 'medium'] },
          }),
        }),
      );
    });

    it('should throw NotFoundException if model does not exist', async () => {
      mockPrismaService.llmModel.findUnique.mockResolvedValue(null);

      await expect(
        service.supersedePricing('invalid', {
          inputPricePer1m: 1,
          outputPricePer1m: 2,
          supportsPromptCache: false,
        }),
      ).rejects.toThrow(NotFoundException);
      expect(mockPrismaService.$transaction).not.toHaveBeenCalled();
    });

    // La caché es parte del precio: la nueva versión lleva la que se manda, no la anterior.
    it('toma la caché del cambio de precio, no de la fila anterior', async () => {
      mockPrismaService.llmModel.findUnique.mockResolvedValue(
        catalogRow({
          provider: 'anthropic',
          modelName: 'claude-haiku-5-5',
          supportsPromptCache: true,
          cacheReadPricePer1m: new Prisma.Decimal(0.01),
          cacheWritePricePer1m: new Prisma.Decimal(0.125),
        }),
      );
      mockPrismaService.llmModel.update.mockResolvedValue({ id: 'm1' });
      mockPrismaService.llmModel.create.mockResolvedValue({ id: 'm2' });

      await service.supersedePricing('m1', {
        inputPricePer1m: 0.2,
        outputPricePer1m: 1,
        supportsPromptCache: true,
        cacheReadPricePer1m: 0.02,
        cacheWritePricePer1m: 0.25,
      });

      expect(mockPrismaService.llmModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            supportsPromptCache: true,
            cacheReadPricePer1m: 0.02,
            cacheWritePricePer1m: 0.25,
          }),
        }),
      );
    });

    it('rechaza un cambio de precio con caché incoherente sin tocar la fila vigente', async () => {
      mockPrismaService.llmModel.findUnique.mockResolvedValue(
        catalogRow({ provider: 'anthropic', modelName: 'claude-haiku-5-5' }),
      );

      await expect(
        service.supersedePricing('m1', {
          inputPricePer1m: 0.2,
          outputPricePer1m: 1,
          supportsPromptCache: true,
          cacheReadPricePer1m: 0.02,
        }),
      ).rejects.toThrow(BadRequestException);
      expect(mockPrismaService.$transaction).not.toHaveBeenCalled();
    });
  });

  describe('delete', () => {
    it('should set isActive to false and update effectiveTo', async () => {
      mockPrismaService.llmModel.findUnique.mockResolvedValue({
        id: 'm1',
        notes: 'original notes',
      });
      mockPrismaService.llmModel.update.mockResolvedValue({ id: 'm1', isActive: false });

      const result = await service.delete('m1');

      expect(mockPrismaService.llmModel.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'm1' },
          data: expect.objectContaining({
            isActive: false,
            notes: expect.stringContaining('original notes | Desactivado:'),
          }),
        }),
      );
      expect(result.isActive).toBe(false);
    });
  });

  describe('calculateCost', () => {
    it('should calculate cost correctly for an existing model', async () => {
      mockPrismaService.llmModel.findFirst.mockResolvedValue({
        id: 'm1',
        modelName: 'gpt-4o',
        provider: 'openai',
        inputPricePer1m: { toNumber: () => 5 },
        outputPricePer1m: { toNumber: () => 15 },
      });

      const usage = { inputTokens: 1_000_000, outputTokens: 2_000_000, totalTokens: 3_000_000 };
      const result = await service.calculateCost('gpt-4o', usage);

      expect(result).toEqual({
        model: 'gpt-4o',
        provider: 'openai',
        inputCost: 5, // (1M / 1M) * 5
        cacheReadCost: 0,
        cacheWriteCost: 0,
        outputCost: 30, // (2M / 1M) * 15
        totalCost: 35,
      });
    });

    describe('con caché', () => {
      const usage = {
        inputTokens: 100_000,
        cacheReadTokens: 800_000,
        cacheWriteTokens: 100_000,
        outputTokens: 50_000,
        totalTokens: 1_050_000,
      };

      it('cobra cada término a su precio', async () => {
        mockPrismaService.llmModel.findFirst.mockResolvedValue({
          modelName: 'claude-haiku-5-5',
          provider: 'anthropic',
          inputPricePer1m: new Prisma.Decimal(1),
          outputPricePer1m: new Prisma.Decimal(5),
          supportsPromptCache: true,
          cacheReadPricePer1m: new Prisma.Decimal(0.1),
          cacheWritePricePer1m: new Prisma.Decimal(1.25),
        });

        const result = await service.calculateCost('claude-haiku-5-5', usage);

        expect(result).toMatchObject({
          inputCost: 0.1, // 0.1M × 1
          cacheReadCost: 0.08, // 0.8M × 0.1
          cacheWriteCost: 0.125, // 0.1M × 1.25
          outputCost: 0.25, // 0.05M × 5
          totalCost: 0.555,
        });
      });

      it('sin precios de caché en el catálogo, la caché se cobra como entrada normal', async () => {
        // Nunca baja el costo en silencio por un precio que falta: es el techo de antes.
        mockPrismaService.llmModel.findFirst.mockResolvedValue({
          modelName: 'gpt-6-luna',
          provider: 'openai',
          inputPricePer1m: new Prisma.Decimal(1),
          outputPricePer1m: new Prisma.Decimal(5),
          supportsPromptCache: false,
          cacheReadPricePer1m: null,
          cacheWritePricePer1m: null,
        });

        const result = await service.calculateCost('gpt-6-luna', usage);

        expect(result).toMatchObject({ cacheReadCost: 0.8, cacheWriteCost: 0.1, totalCost: 1.25 });
      });

      it('con caché pero sin precio de escritura, la escritura va a precio de entrada', async () => {
        mockPrismaService.llmModel.findFirst.mockResolvedValue({
          modelName: 'gpt-5.4-mini',
          provider: 'openai',
          inputPricePer1m: new Prisma.Decimal(1),
          outputPricePer1m: new Prisma.Decimal(5),
          supportsPromptCache: true,
          cacheReadPricePer1m: new Prisma.Decimal(0.1),
          cacheWritePricePer1m: null,
        });

        const result = await service.calculateCost('gpt-5.4-mini', usage);

        expect(result).toMatchObject({ cacheReadCost: 0.08, cacheWriteCost: 0.1 });
      });

      it('rechaza contadores de caché negativos', async () => {
        await expect(service.calculateCost('x', { ...usage, cacheReadTokens: -1 })).rejects.toThrow(
          'negative',
        );
      });
    });

    it('should use fallback prices if model not found', async () => {
      mockPrismaService.llmModel.findFirst.mockResolvedValue(null);

      const usage = { inputTokens: 1_000_000, outputTokens: 1_000_000, totalTokens: 2_000_000 };
      const result = await service.calculateCost('unknown-model', usage);

      expect(result.provider).toBe('unknown');
      // Precios del modelo BASIC vigente (gpt-6-luna), ya no los de gpt-4o-mini.
      expect(result.inputCost).toBe(0.1);
      expect(result.outputCost).toBe(0.5);
      expect(result.totalCost).toBe(0.6);
    });

    it('should throw error for invalid token counts', async () => {
      await expect(
        service.calculateCost('m1', { inputTokens: -10, outputTokens: 5, totalTokens: -5 }),
      ).rejects.toThrow('Token counts cannot be negative');
    });
  });

  describe('calculateCostBatch', () => {
    it('usa la fila de precio vigente aunque haya versiones anteriores en rango', async () => {
      // findMany llega por effectiveFrom desc: la primera fila de cada modelo es la vigente.
      // Antes ganaba la última (la más vieja) y un cambio de precio no se aplicaba.
      mockPrismaService.llmModel.findMany.mockResolvedValue([
        {
          modelName: 'gpt-6-luna',
          provider: 'openai',
          inputPricePer1m: new Prisma.Decimal(2),
          outputPricePer1m: new Prisma.Decimal(4),
        },
        {
          modelName: 'gpt-6-luna',
          provider: 'openai',
          inputPricePer1m: new Prisma.Decimal(1),
          outputPricePer1m: new Prisma.Decimal(1),
        },
      ]);

      const [result] = await service.calculateCostBatch({
        'gpt-6-luna': { inputTokens: 1_000_000, outputTokens: 0, totalTokens: 1_000_000 },
      });

      expect(result.inputCost).toBe(2);
    });

    it('should correctly calculate costs for a batch of models', async () => {
      mockPrismaService.llmModel.findMany.mockResolvedValue([
        {
          modelName: 'model-a',
          provider: 'prov-a',
          inputPricePer1m: { toNumber: () => 2 },
          outputPricePer1m: { toNumber: () => 4 },
        },
        {
          modelName: 'model-b',
          provider: 'prov-b',
          inputPricePer1m: { toNumber: () => 1 },
          outputPricePer1m: { toNumber: () => 2 },
        },
      ]);

      const usages = {
        'model-a': { inputTokens: 500_000, outputTokens: 1_000_000, totalTokens: 1_500_000 },
        'model-b': { inputTokens: 2_000_000, outputTokens: 0, totalTokens: 2_000_000 },
        'unknown-model': {
          inputTokens: 1_000_000,
          outputTokens: 1_000_000,
          totalTokens: 2_000_000,
        },
      };

      const result = await service.calculateCostBatch(usages);

      expect(result).toHaveLength(3);

      const calcA = result.find((c) => c.model === 'model-a');
      expect(calcA).toBeDefined();
      expect(calcA?.totalCost).toBe(5); // (0.5 * 2) + (1 * 4) = 1 + 4 = 5

      const calcB = result.find((c) => c.model === 'model-b');
      expect(calcB).toBeDefined();
      expect(calcB?.totalCost).toBe(2); // (2 * 1) + 0 = 2

      const calcUnknown = result.find((c) => c.model === 'unknown-model');
      expect(calcUnknown).toBeDefined();
      expect(calcUnknown?.provider).toBe('unknown'); // Used fallback
    });

    it('should return empty array if provided empty object', async () => {
      const result = await service.calculateCostBatch({});
      expect(result).toEqual([]);
    });
  });
});
