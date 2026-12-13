import {
  Injectable,
  Logger,
  NotFoundException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import {
  DEFAULT_PAGE_SIZE,
  llmModelCatalogProblems,
  type LlmModelCatalogFields,
} from '@tesseract/types';
import { PrismaService } from '@/platform/database/prisma.service';
import { Prisma } from '@tesseract/database';
import {
  CreateLlmModelDto,
  UpdateLlmModelDto,
  SupersedePricingDto,
  QueryLlmModelsDto,
  TokenUsage,
  CostCalculation,
} from './dto';
import { toAllowedParams } from './model-capabilities';

/** Precio por 1M tokens de cada contador de `TokenUsage`. */
interface ModelPrices {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
}

/**
 * Precios de una fila del catálogo. Sin caché en el catálogo, la leída se cobra como entrada
 * normal; sin precio de escritura, la escrita también (el modelo no cobra un sobreprecio).
 */
function pricesOf(row: {
  inputPricePer1m: Prisma.Decimal;
  outputPricePer1m: Prisma.Decimal;
  supportsPromptCache: boolean;
  cacheReadPricePer1m: Prisma.Decimal | null;
  cacheWritePricePer1m: Prisma.Decimal | null;
}): ModelPrices {
  const input = row.inputPricePer1m.toNumber();
  return {
    input,
    cacheRead:
      row.supportsPromptCache && row.cacheReadPricePer1m
        ? row.cacheReadPricePer1m.toNumber()
        : input,
    cacheWrite: row.cacheWritePricePer1m ? row.cacheWritePricePer1m.toNumber() : input,
    output: row.outputPricePer1m.toNumber(),
  };
}

/** Lo que el motor necesita del catálogo para construir un modelo. */
export interface ConnectorModelInfo {
  provider: string;
  maxOutputTokens: number;
}

@Injectable()
export class LlmModelsService {
  private readonly logger = new Logger(LlmModelsService.name);

  constructor(private prisma: PrismaService) {}

  //==========================================================
  // CRUD DE MODELOS LLM
  //==========================================================
  /**
   * Crear un nuevo modelo LLM
   */
  async create(createLlmModelDto: CreateLlmModelDto) {
    this.assertCatalogConsistent({
      provider: createLlmModelDto.provider,
      contextWindow: createLlmModelDto.contextWindow,
      maxOutputTokens: createLlmModelDto.maxOutputTokens,
      supportsPromptCache: createLlmModelDto.supportsPromptCache ?? false,
      cacheReadPricePer1m: createLlmModelDto.cacheReadPricePer1m ?? null,
      cacheWritePricePer1m: createLlmModelDto.cacheWritePricePer1m ?? null,
      allowedParams: createLlmModelDto.allowedParams ?? {},
    });

    // Verificar si ya existe un modelo activo en el mismo rango de fechas
    const existingModel = await this.prisma.llmModel.findFirst({
      where: {
        provider: createLlmModelDto.provider,
        modelName: createLlmModelDto.modelName,
        isActive: true,
        effectiveFrom: createLlmModelDto.effectiveFrom
          ? new Date(createLlmModelDto.effectiveFrom)
          : { lte: new Date() },
        OR: [
          { effectiveTo: null },
          {
            effectiveTo: createLlmModelDto.effectiveTo
              ? { gte: new Date(createLlmModelDto.effectiveTo) }
              : { gte: new Date() },
          },
        ],
      },
    });

    if (existingModel) {
      throw new ConflictException(
        `Ya existe un modelo activo para ${createLlmModelDto.provider}/${createLlmModelDto.modelName} en el rango de fechas especificado`,
      );
    }

    return this.prisma.llmModel.create({
      data: {
        ...createLlmModelDto,
        effectiveFrom: createLlmModelDto.effectiveFrom
          ? new Date(createLlmModelDto.effectiveFrom)
          : new Date(),
        effectiveTo: createLlmModelDto.effectiveTo ? new Date(createLlmModelDto.effectiveTo) : null,
      },
    });
  }

  /**
   * Obtener todos los modelos LLM con filtros y paginación
   */
  async findAll(query: QueryLlmModelsDto) {
    const { search, tier, isActive, llmCategoryId, page = 1, limit = DEFAULT_PAGE_SIZE } = query;
    const skip = (page - 1) * limit;

    const where: Prisma.LlmModelWhereInput = {};
    if (search) {
      where.OR = [
        { provider: { contains: search, mode: 'insensitive' } },
        { modelName: { contains: search, mode: 'insensitive' } },
      ];
    }
    if (tier) where.tier = tier;
    if (isActive !== undefined) where.isActive = isActive;
    if (llmCategoryId) where.llmCategoryId = llmCategoryId;

    const [data, total] = await Promise.all([
      this.prisma.llmModel.findMany({
        where,
        skip,
        take: limit,
        include: { llmCategory: true },
        orderBy: [{ provider: 'asc' }, { modelName: 'asc' }, { effectiveFrom: 'desc' }],
      }),
      this.prisma.llmModel.count({ where }),
    ]);

    return {
      data,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  /**
   * Obtener todos los modelos activos
   */
  async getActiveModels() {
    return this.prisma.llmModel.findMany({
      where: {
        isActive: true,
        effectiveFrom: { lte: new Date() },
        OR: [{ effectiveTo: null }, { effectiveTo: { gte: new Date() } }],
      },
      orderBy: [{ provider: 'asc' }, { modelName: 'asc' }],
    });
  }

  /**
   * Obtener un modelo LLM por ID
   */
  async findOne(id: string) {
    const llmModel = await this.prisma.llmModel.findUnique({
      where: { id },
      include: { llmCategory: true },
    });

    if (!llmModel) {
      throw new NotFoundException(`Modelo LLM con ID ${id} no encontrado`);
    }

    return llmModel;
  }

  /**
   * Obtener modelo específico por nombre
   */
  async getModel(modelName: string) {
    return this.prisma.llmModel.findFirst({
      where: {
        modelName,
        isActive: true,
        effectiveFrom: { lte: new Date() },
        OR: [{ effectiveTo: null }, { effectiveTo: { gte: new Date() } }],
      },
      orderBy: { effectiveFrom: 'desc' },
    });
  }

  /**
   * Ventana de contexto de varios modelos, en una sola consulta.
   *
   * Misma resolución de vigencia que `getModel` (la tabla versiona precios, así que hay
   * varias filas por `modelName` y solo una vigente). Los modelos que no resuelven
   * simplemente no aparecen en el resultado: quien llama decide qué hacer con la
   * ausencia, que no siempre es un error.
   */
  async getContextWindows(modelNames: string[]): Promise<Map<string, number>> {
    const rows = await this.currentRows(modelNames);
    return new Map(Array.from(rows, ([name, row]) => [name, row.contextWindow]));
  }

  /**
   * Lo que el motor necesita del catálogo para construir cada modelo: el proveedor (elige el
   * conector) y el tope de salida (default cuando el agente no define `max_tokens`). Ver
   * docs/plans/router-proveedores-llm.md. Misma resolución de vigencia y mismo trato de los
   * ausentes que `getContextWindows`.
   */
  async getConnectorInfo(modelNames: string[]): Promise<Map<string, ConnectorModelInfo>> {
    const rows = await this.currentRows(modelNames);
    return new Map(
      Array.from(rows, ([name, row]) => [
        name,
        { provider: row.provider, maxOutputTokens: row.maxOutputTokens },
      ]),
    );
  }

  /** Fila vigente de cada modelo pedido (solo los campos que leen los métodos de arriba). */
  private async currentRows(
    modelNames: string[],
  ): Promise<Map<string, { contextWindow: number } & ConnectorModelInfo>> {
    if (modelNames.length === 0) return new Map();

    const now = new Date();
    const rows = await this.prisma.llmModel.findMany({
      where: {
        modelName: { in: modelNames },
        isActive: true,
        effectiveFrom: { lte: now },
        OR: [{ effectiveTo: null }, { effectiveTo: { gte: now } }],
      },
      select: { modelName: true, contextWindow: true, provider: true, maxOutputTokens: true },
      orderBy: { effectiveFrom: 'desc' },
    });

    // El orden descendente deja primero la fila vigente de cada modelo; las versiones
    // viejas que sigan dentro de su rango no deben pisarla.
    const current = new Map<string, { contextWindow: number } & ConnectorModelInfo>();
    for (const row of rows) {
      if (!current.has(row.modelName)) {
        current.set(row.modelName, {
          contextWindow: row.contextWindow,
          provider: row.provider,
          maxOutputTokens: row.maxOutputTokens,
        });
      }
    }

    return current;
  }

  /**
   * Actualizar un modelo LLM
   */
  async update(id: string, updateLlmModelDto: UpdateLlmModelDto) {
    const current = await this.findOne(id);

    // La regla se evalúa sobre la fila como quedaría: un cambio parcial (subir solo
    // contextWindow, apagar solo la caché) puede romper la coherencia con lo que ya estaba.
    // `undefined` = no se toca; `null` en un precio de caché = se borra.
    // Sin `??` a propósito: trataría el `null` (borrar) como "no se toca".
    // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
    const pick = <T>(next: T | undefined, prev: T): T => (next !== undefined ? next : prev);
    this.assertCatalogConsistent({
      provider: pick(updateLlmModelDto.provider, current.provider),
      contextWindow: pick(updateLlmModelDto.contextWindow, current.contextWindow),
      maxOutputTokens: pick(updateLlmModelDto.maxOutputTokens, current.maxOutputTokens),
      supportsPromptCache: pick(updateLlmModelDto.supportsPromptCache, current.supportsPromptCache),
      cacheReadPricePer1m: pick(
        updateLlmModelDto.cacheReadPricePer1m,
        current.cacheReadPricePer1m?.toNumber() ?? null,
      ),
      cacheWritePricePer1m: pick(
        updateLlmModelDto.cacheWritePricePer1m,
        current.cacheWritePricePer1m?.toNumber() ?? null,
      ),
      allowedParams: pick(updateLlmModelDto.allowedParams, toAllowedParams(current.allowedParams)),
    });

    return this.prisma.llmModel.update({
      where: { id },
      data: {
        ...updateLlmModelDto,
        effectiveFrom: updateLlmModelDto.effectiveFrom
          ? new Date(updateLlmModelDto.effectiveFrom)
          : undefined,
        effectiveTo: updateLlmModelDto.effectiveTo
          ? new Date(updateLlmModelDto.effectiveTo)
          : undefined,
      },
    });
  }

  /**
   * Cambio de precio versionado.
   *
   * Cierra la fila de precio vigente (`effectiveTo = now`) y crea una nueva
   * fila activa (`effectiveFrom = now`) copiando el resto de atributos del
   * modelo. Preserva el historial de precios, tal como está diseñada la tabla.
   *
   * El cálculo de costos (`getModel`/`calculateCost`) ordena por
   * `effectiveFrom` desc, así que tras el supersede la nueva fila es la vigente.
   */
  async supersedePricing(id: string, dto: SupersedePricingDto) {
    const current = await this.findOne(id);
    const cache = {
      supportsPromptCache: dto.supportsPromptCache,
      cacheReadPricePer1m: dto.cacheReadPricePer1m ?? null,
      cacheWritePricePer1m: dto.cacheWritePricePer1m ?? null,
    };
    this.assertCatalogConsistent({
      provider: current.provider,
      contextWindow: current.contextWindow,
      maxOutputTokens: current.maxOutputTokens,
      allowedParams: toAllowedParams(current.allowedParams),
      ...cache,
    });
    const now = new Date();

    const [, newModel] = await this.prisma.$transaction([
      // Cerrar la fila vigente conservando su historial.
      this.prisma.llmModel.update({
        where: { id },
        data: {
          effectiveTo: now,
          notes: dto.notes
            ? `${current.notes ? `${current.notes} | ` : ''}Reemplazado: ${now.toISOString()}`
            : current.notes,
        },
      }),
      // Crear la nueva fila de precio vigente copiando el resto de atributos.
      this.prisma.llmModel.create({
        data: {
          provider: current.provider,
          modelName: current.modelName,
          tier: current.tier,
          llmCategoryId: current.llmCategoryId,
          inputPricePer1m: dto.inputPricePer1m,
          outputPricePer1m: dto.outputPricePer1m,
          ...cache,
          contextWindow: current.contextWindow,
          recommendedMaxTokens: current.recommendedMaxTokens,
          maxOutputTokens: current.maxOutputTokens,
          // Las capacidades son del modelo, no del precio: sin copiarlas, un cambio de
          // precio dejaba al modelo con los defaults y el validador empezaba a rechazar
          // configs que antes pasaban (o a dejar pasar temperature donde no aplica).
          supportsTemperature: current.supportsTemperature,
          allowedParams: current.allowedParams as Prisma.InputJsonValue,
          currency: current.currency,
          effectiveFrom: now,
          effectiveTo: null,
          isActive: true,
          notes: dto.notes ?? null,
        },
      }),
    ]);

    this.logger.log(
      `Precio versionado para ${current.provider}/${current.modelName}: ` +
        `${current.id} cerrado, nueva fila ${newModel.id}`,
    );

    return newModel;
  }

  /**
   * Desactivar un modelo LLM
   * Marca el modelo como inactivo y establece la fecha de fin de vigencia
   */
  async delete(id: string) {
    // Verificar que existe
    const llmModel = await this.findOne(id);

    const now = new Date();
    const updatedModel = await this.prisma.llmModel.update({
      where: { id },
      data: {
        isActive: false,
        effectiveTo: now,
        notes: llmModel.notes
          ? `${llmModel.notes} | Desactivado: ${now.toISOString()}`
          : `Desactivado: ${now.toISOString()}`,
      },
    });

    this.logger.log(
      `Modelo LLM desactivado: ${llmModel.provider}/${llmModel.modelName} (ID: ${id})`,
    );

    return updatedModel;
  }

  /** Rechaza una fila del catálogo incoherente; las reglas son las de `llmModelCatalogProblems`. */
  private assertCatalogConsistent(fields: LlmModelCatalogFields): void {
    const problems = llmModelCatalogProblems(fields);
    if (problems.length > 0) {
      throw new BadRequestException(problems);
    }
  }

  //==========================================================
  // CÁLCULO DE COSTOS Y FUNCIONES AUXILIARES
  //==========================================================
  // Precios de respaldo para un modelo que no está en el catálogo: los del modelo BASIC
  // vigente (gpt-6-luna, octubre 2026). Antes eran los de gpt-4o-mini, que OpenAI retira.
  private readonly FALLBACK_PRICES = {
    inputPricePer1m: 0.1, // $0.10 por 1M tokens input
    outputPricePer1m: 0.5, // $0.50 por 1M tokens output
  } as const;

  /**
   * Costo en USD de los tokens de un modelo, con los precios de su fila vigente.
   *
   * Cuatro términos, uno por contador (ver `TokenUsage`): entrada, caché leída, caché escrita y
   * salida. Un modelo sin precio de caché cobra esos tokens a precio de entrada: es lo que
   * se hacía antes de modelar la caché (un techo) y evita que el costo baje en silencio porque
   * falte un precio.
   */
  async calculateCost(modelName: string, usage: TokenUsage): Promise<CostCalculation> {
    this.validateTokenUsage(usage);

    const llmModel = await this.prisma.llmModel.findFirst({
      where: {
        modelName,
        isActive: true,
        effectiveFrom: { lte: new Date() },
        OR: [{ effectiveTo: null }, { effectiveTo: { gte: new Date() } }],
      },
      orderBy: { effectiveFrom: 'desc' },
    });

    if (!llmModel) {
      this.logger.warn(`No pricing found for model: ${modelName}. Using fallback prices.`);
      return this.calculateWithFallbackPrices(modelName, usage);
    }

    const calculation = this.performCostCalculation(
      usage,
      pricesOf(llmModel),
      llmModel.modelName,
      llmModel.provider,
    );

    this.logger.debug(
      `Cost calculated for ${modelName}: $${calculation.totalCost} ` +
        `(${usage.inputTokens} input + ${usage.cacheReadTokens ?? 0} cache read + ` +
        `${usage.cacheWriteTokens ?? 0} cache write + ${usage.outputTokens} output tokens)`,
    );

    return calculation;
  }

  /**
   * Calcular costos para múltiples modelos en batch (evita N+1)
   *
   * @param usageByModel - Map de modelName → TokenUsage
   * @returns Array de cálculos de costo por modelo
   */
  async calculateCostBatch(usageByModel: Record<string, TokenUsage>): Promise<CostCalculation[]> {
    const modelNames = Object.keys(usageByModel);

    if (modelNames.length === 0) {
      return [];
    }

    for (const usage of Object.values(usageByModel)) {
      this.validateTokenUsage(usage);
    }

    const llmModels = await this.prisma.llmModel.findMany({
      where: {
        modelName: { in: modelNames },
        isActive: true,
        effectiveFrom: { lte: new Date() },
        OR: [{ effectiveTo: null }, { effectiveTo: { gte: new Date() } }],
      },
      orderBy: { effectiveFrom: 'desc' },
    });

    // El orden descendente deja primero la fila vigente de cada modelo.
    const modelMap = new Map<string, (typeof llmModels)[number]>();
    for (const m of llmModels) {
      if (!modelMap.has(m.modelName)) modelMap.set(m.modelName, m);
    }

    const calculations: CostCalculation[] = [];
    for (const [modelName, usage] of Object.entries(usageByModel)) {
      const llmModel = modelMap.get(modelName);

      if (!llmModel) {
        this.logger.warn(`No pricing found for model: ${modelName}. Using fallback prices.`);
        calculations.push(this.calculateWithFallbackPrices(modelName, usage));
      } else {
        calculations.push(
          this.performCostCalculation(
            usage,
            pricesOf(llmModel),
            llmModel.modelName,
            llmModel.provider,
          ),
        );
      }
    }

    this.logger.debug(`Batch cost calculated for ${calculations.length} models`);

    return calculations;
  }

  /** Precios por defecto cuando el modelo no está en la BD (la caché, a precio de entrada). */
  private calculateWithFallbackPrices(modelName: string, usage: TokenUsage): CostCalculation {
    const input = this.FALLBACK_PRICES.inputPricePer1m;
    return this.performCostCalculation(
      usage,
      {
        input,
        cacheRead: input,
        cacheWrite: input,
        output: this.FALLBACK_PRICES.outputPricePer1m,
      },
      modelName,
      'unknown',
    );
  }

  /** Cálculo con 6 decimales de precisión (suficiente para costos en USD). */
  private performCostCalculation(
    usage: TokenUsage,
    prices: ModelPrices,
    modelName: string,
    provider: string,
  ): CostCalculation {
    const perToken = (tokens: number | undefined, pricePer1m: number) =>
      ((tokens ?? 0) / 1_000_000) * pricePer1m;

    const inputCost = perToken(usage.inputTokens, prices.input);
    const cacheReadCost = perToken(usage.cacheReadTokens, prices.cacheRead);
    const cacheWriteCost = perToken(usage.cacheWriteTokens, prices.cacheWrite);
    const outputCost = perToken(usage.outputTokens, prices.output);
    const totalCost = inputCost + cacheReadCost + cacheWriteCost + outputCost;

    return {
      inputCost: Number(inputCost.toFixed(6)),
      cacheReadCost: Number(cacheReadCost.toFixed(6)),
      cacheWriteCost: Number(cacheWriteCost.toFixed(6)),
      outputCost: Number(outputCost.toFixed(6)),
      totalCost: Number(totalCost.toFixed(6)),
      model: modelName,
      provider,
    };
  }

  /**
   * Valida que el uso de tokens sea válido
   *
   * @param usage - Objeto con tokens de input/output
   * @throws Error si los tokens son inválidos
   */
  private validateTokenUsage(usage: TokenUsage): void {
    if (!usage) {
      throw new Error('Token usage is required');
    }

    const counts = [
      usage.inputTokens,
      usage.outputTokens,
      usage.cacheReadTokens ?? 0,
      usage.cacheWriteTokens ?? 0,
    ];

    if (counts.some((n) => n < 0)) {
      throw new Error('Token counts cannot be negative');
    }

    if (!counts.every((n) => Number.isFinite(n))) {
      throw new Error('Token counts must be finite numbers');
    }
  }
}
