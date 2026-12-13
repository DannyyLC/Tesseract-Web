import { ExecutionsService } from '@/automation/executions/executions.service';
import { LlmModelsService } from '@/automation/llm-models/llm-models.service';
import { MediaPolicy, resolveMediaPolicy } from '@/automation/media-processing/media-policy';
import {
  MediaProcessingService,
  ProcessedAttachment,
  toAttachmentInput,
} from '@/automation/media-processing/media-processing.service';
import { SecretFieldsCipher } from '@/automation/tools/core/secret-fields-cipher.service';
import { CreditsService } from '@/billing/credits/credits.service';
import { EndUsersService } from '@/identity/end-users/end-users.service';
import { OrganizationsService } from '@/identity/organizations/organizations.service';
import {
  EBMessageType,
  IWBPayloadConsumer,
} from '@/messaging/channels/whatsapp-config/payload-consumers/wb-payload-consumer.interface';
import {
  WHATSAPP_SESSION_SECRET_FIELDS,
  whatsappSessionContext,
} from '@/messaging/channels/whatsapp-config/whatsapp-session-data';
import { ConversationsService } from '@/messaging/conversations/conversations.service';
import { InterventionTokenService } from '@/messaging/conversations/core/intervention-token.service';
import {
  AgentLlmFailedException,
  ErrorCode,
  InvalidWorkflowConfigException,
  WorkflowInactiveException,
  WorkflowNotFoundException,
  WorkflowPausedException,
} from '@/platform/common/exceptions';
import { CursorPaginatedResponseUtils } from '@/platform/common/responses/cursor-paginated-response';
import { resolveTimezone } from '@/platform/common/utils/resolve-timezone';
import { parseJsonObjectEnv } from '@/platform/common/utils/parse-json-env';
import { toText } from '@/platform/common/utils/to-text';
import {
  addDaysInZone,
  addMonthsInZone,
  startOfDayInZone,
  startOfMonthInZone,
  startOfWeekInZone,
  zonedDayKey,
  zonedHourKey,
  zonedIsoWeekKey,
  zonedMonthKey,
} from '@/platform/common/utils/zoned-dates';
import { PrismaService } from '@/platform/database/prisma.service';
import { ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ChatRole,
  CompactionStatus,
  Conversation,
  ConversationChannel,
  WorkflowCategory as DbWorkflowCategory,
  Execution,
  ExecutionStatus,
  MessageAttachmentType,
  Prisma,
  SubscriptionStatus,
  TriggerType,
} from '@tesseract/database';
import {
  DEFAULT_PAGE_SIZE,
  DashboardWorkflowDto,
  DatasetField,
  MessageImage,
  PaginatedResponse,
  WorkflowCategory as SharedWorkflowCategory,
  WorkflowMetricsDto,
  WorkflowStatsDto,
  getWorkflowCreditCost,
  withRequiredFunctions,
} from '@tesseract/types';
import { PassThrough, Readable } from 'stream';
import { AgentsService } from '../agents/agents.service';
import {
  AgentToolInstance,
  MessageHistoryDto,
  UserType,
} from '../agents/dto/agent-execution-request.dto';
import { ExecutionMetadataDto } from '../agents/dto/agent-execution-response.dto';
import { DatasetTokenService } from '../datasets/core/dataset-token.service';
import { DatasetImagesService } from '../datasets/core/dataset-images.service';
import { SCHEDULED_EVENTS_TOOL_NAME } from '../scheduled-events/core/scheduled-events.constants';
import {
  EventTurnContext,
  ScheduledEventsContextService,
} from '../scheduled-events/core/scheduled-events-context.service';
import {
  costBreakdownEntry,
  toTokenUsageByModel,
  type CostBreakdownEntry,
} from '../llm-models/dto/types';
import { ToolsService } from '../tools/core/tools.service';
import { assertMaxTokensWithinCategory } from './category-token-ceiling';
import { selectMessagesToArchive } from './compaction-window';
import { collectConfiguredModels, resolveContextWindowBudget } from './context-window-budget';
import { withModelCatalog } from './agent-model-catalog';
import { resolveContentBlockedMessage } from './content-policy';
import type { ConnectorModelInfo } from '../llm-models/llm-models.service';
import { CreateWorkflowDto } from './dto/create-workflow.dto';
import { UpdateWorkflowDto } from './dto/update-workflow.dto';
import { resolvePresenceIndicators } from './presence-indicators';
import { resolveWhatsappButtons } from './whatsapp-buttons';
import {
  InteractiveMessage,
  resolveAssistantOutput,
} from '@/messaging/interactive-options/interactive-options';
import { WorkflowConfigValidator } from './workflow-config.validator';
import { SENDABLE_TEMPLATE_WHERE } from '@/messaging/channels/whatsapp-config/templates/template-sendability';
import { TemplateImageTokenService } from '@/messaging/channels/whatsapp-config/templates/template-image-token.service';

/**
 * Variables reservadas de la plataforma. Un workflow las deja en sus variables
 * persistidas para pedir que alguien del equipo dé seguimiento a la conversación,
 * sea cual sea el canal o el motivo. Son convención, no configuración: funcionan
 * igual en todos los workflows sin declarar nada.
 */
const FOLLOW_UP_VARIABLE = 'requires_follow_up';
const FOLLOW_UP_REASON_VARIABLE = 'follow_up_reason';

/**
 * Service que maneja la lógica de negocio de workflows
 * Incluye validación de límites según el plan de la organización
 */
/**
 * Lo que `execute()` y `executeStream()` cargan del workflow para armar el payload del agente.
 *
 * El filtro por `deletedAt` en las tools es la red que atrapa cualquier tool borrada que se
 * quedó colgada de la relación: viajaría al agente con la config a medias y el runtime la
 * descartaría, dejando al agente sin la herramienta y sin explicación.
 */
const WORKFLOW_FOR_EXECUTION = {
  organization: {
    // La zona por defecto del tenant la hereda el payload cuando el workflow no define la suya.
    select: { id: true, name: true, plan: true, timezone: true },
  },
  tenantTools: {
    where: { deletedAt: null },
    include: { credential: true, toolCatalog: { include: { functions: true } } },
  },
} satisfies Prisma.WorkflowInclude;

type WorkflowForPayload = Prisma.WorkflowGetPayload<{ include: typeof WORKFLOW_FOR_EXECUTION }>;

/**
 * Lee un string de la metadata del execute, que es de forma libre (la manda quien llama). Un
 * valor que no sea string se trata como ausente en lugar de colarse donde se espera un id.
 */
function metadataString(
  metadata: Record<string, unknown> | undefined,
  key: string,
): string | undefined {
  const value = metadata?.[key];
  return typeof value === 'string' ? value : undefined;
}

/** El mensaje del usuario: `input.message` si viene, o el input entero como JSON. */
function messageFromInput(input: Record<string, unknown>): string {
  return input?.message != null ? toText(input.message) : JSON.stringify(input);
}

@Injectable()
export class WorkflowsService {
  private readonly logger = new Logger(WorkflowsService.name);
  /** Gatillo: a qué porcentaje del límite efectivo se dispara la compactación. */
  private readonly compactionThresholdRatio = 0.8;
  /**
   * Descuento sobre la capacidad del modelo: qué parte de su ventana se puede gastar en
   * historial. El 20% restante es para lo demás que viaja en la misma ventana y no se
   * cuenta aquí — system prompt, definiciones de tools y la respuesta a generar.
   *
   * No confundir con `compactionThresholdRatio`: aquel es un umbral sobre el límite ya
   * calculado, este decide cuál es ese límite. Se encadenan.
   */
  private readonly usableContextWindowRatio = 0.8;
  private readonly recentMessagesToKeepWithSummary = 7;
  private readonly maxArchivedMessagesForSummary = 40;
  /** Mensajes nuevos mínimos para compactar. Evita una llamada al LLM por cada mensaje. */
  private readonly minMessagesToCompact = 10;
  private readonly maxCompactionSummaryChars = 8000;
  private readonly compactionApiBaseUrl: string;
  private readonly compactionApiKey: string;
  private readonly compactionModel: string;
  private readonly compactionTimeoutMs: number;
  /** Parámetros extra para el modelo de compactación (COMPACTION_EXTRA_PARAMS, JSON). */
  private readonly compactionExtraParams: Record<string, unknown>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly executionsService: ExecutionsService,
    private readonly organizationsService: OrganizationsService,
    private readonly agentsService: AgentsService,
    private readonly creditsService: CreditsService,
    private readonly llmModelsService: LlmModelsService,
    private readonly conversationsService: ConversationsService,
    private readonly toolsService: ToolsService,
    private readonly mediaProcessingService: MediaProcessingService,
    private readonly configService: ConfigService,
    private readonly configValidator: WorkflowConfigValidator,
    private readonly datasetTokenService: DatasetTokenService,
    private readonly datasetImagesService: DatasetImagesService,
    private readonly templateImageTokenService: TemplateImageTokenService,
    private readonly interventionTokenService: InterventionTokenService,
    private readonly endUsersService: EndUsersService,
    private readonly secretFieldsCipher: SecretFieldsCipher,
    private readonly scheduledEventsContext: ScheduledEventsContextService,
  ) {
    this.compactionApiBaseUrl = this.configService
      .get<string>('COMPACTION_API_BASE_URL', 'https://api.openai.com/v1')
      .replace(/\/$/, '');
    this.compactionApiKey = this.configService.get<string>('COMPACTION_API_KEY', '');
    this.compactionModel = this.configService.get<string>('COMPACTION_MODEL', 'gpt-6-luna');
    this.compactionTimeoutMs = this.configService.get<number>('COMPACTION_TIMEOUT_MS', 20000);
    this.compactionExtraParams = parseJsonObjectEnv(
      'COMPACTION_EXTRA_PARAMS',
      this.configService.get<string>('COMPACTION_EXTRA_PARAMS', ''),
    );
  }

  //==========================================================
  // CRUD DE WORKFLOWS
  //==========================================================
  /**
   * Crear un nuevo workflow
   */
  async create(organizationId: string, dto: CreateWorkflowDto) {
    await this.validateConfig(dto.config);

    assertMaxTokensWithinCategory({
      category: this.mapDbWorkflowCategoryToShared(dto.category),
      maxHistoryTokens: dto.maxHistoryTokens,
    });

    // Validar límite de workflows según el plan
    const canAdd = await this.organizationsService.canAddWorkflow(organizationId);
    if (!canAdd) {
      // Límite efectivo (respeta un `customMaxWorkflows` si la organización tiene
      // uno puesto) y no el base del plan, que le mentiría al cliente si tiene un
      // override.
      const limit = await this.organizationsService.getWorkflowLimit(organizationId);
      throw new ForbiddenException(
        limit === -1
          ? 'No se pueden crear más workflows'
          : `Has alcanzado el límite de ${limit} workflows para tu plan`,
      );
    }

    const workflow = await this.prisma.workflow.create({
      data: {
        name: dto.name,
        description: dto.description,
        category: dto.category,
        maxHistoryTokens: dto.maxHistoryTokens,
        config: dto.config as unknown as Prisma.InputJsonObject,
        isActive: dto.isActive ?? true,
        isPaused: dto.isPaused ?? false,
        schedule: dto.schedule,
        // null (no 'UTC') para que herede la zona de la organización.
        timezone: dto.timezone ?? null,
        timeout: dto.timeout ?? 300,
        maxRetries: dto.maxRetries ?? 3,
        triggerType: dto.triggerType ? [dto.triggerType.toUpperCase() as TriggerType] : undefined,
        organizationId,
        // Asociar tags si se proporcionaron
        ...(dto.tagIds && {
          tags: {
            connect: dto.tagIds.map((id) => ({ id })),
          },
        }),
      },
      include: {
        tags: true,
      },
    });

    this.logger.log(`Workflow creado ${workflow.id} en organización ${organizationId}`);
    return workflow;
  }

  /**
   * Listar workflows para el dashboard
   */
  async getDashboardData(
    organizationId: string,
    cursor?: string | null,
    take = DEFAULT_PAGE_SIZE,
    paginationAction: 'next' | 'prev' | null = null,
    filters?: {
      search?: string;
      isActive?: boolean;
      category?: SharedWorkflowCategory;
    },
  ): Promise<PaginatedResponse<DashboardWorkflowDto>> {
    const where: Prisma.WorkflowWhereInput = {
      organizationId,
      deletedAt: null,
      // Los workflows internos los crea/prueba super admin dentro de esta organización;
      // el cliente nunca debe verlos.
      isInternal: false,
      ...(filters?.isActive !== undefined && { isActive: filters.isActive }),
      ...(filters?.category && { category: filters.category }),
      ...(filters?.search && {
        OR: [{ name: { contains: filters.search, mode: 'insensitive' } }],
      }),
    };

    const workflows = await this.prisma.workflow.findMany({
      take: paginationAction === 'prev' ? -(take + 1) : take + 1,
      skip: cursor ? 1 : 0,
      cursor: cursor ? { id: cursor } : undefined,
      where,
      select: {
        id: true,
        name: true,
        description: true,
        isActive: true,
        category: true,
        lastExecutedAt: true,
        createdAt: true,
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });

    const paginatedRes = await CursorPaginatedResponseUtils.getInstance().build(
      workflows,
      take,
      paginationAction,
    );

    const items = paginatedRes.items.map((wf) => ({
      id: wf.id,
      name: wf.name,
      description: wf.description,
      isActive: wf.isActive,
      category: this.mapDbWorkflowCategoryToShared(wf.category),
      lastExecutedAt: wf.lastExecutedAt,
    }));

    return {
      items,
      nextCursor: paginatedRes.nextCursor,
      prevCursor: paginatedRes.prevCursor,
      nextPageAvailable: paginatedRes.nextPageAvailable,
      pageSize: paginatedRes.pageSize,
    };
  }

  /**
   * Obtener estadísticas globales de workflows
   */
  async getStats(organizationId: string): Promise<WorkflowStatsDto> {
    const now = new Date();

    // Get organization's ACTIVE subscription to use their billing period
    // Fallback to calendar month for FREE plan or canceled subscriptions
    const subscription = await this.prisma.subscription.findFirst({
      where: {
        organizationId,
        status: SubscriptionStatus.ACTIVE, // Only use active subscriptions
      },
      select: { currentPeriodStart: true },
    });

    const startOfPeriod =
      subscription?.currentPeriodStart ?? new Date(now.getFullYear(), now.getMonth(), 1);

    const [totalWorkflows, activeWorkflows, executionsMonth, creditsMonth, byCategory] =
      await Promise.all([
        // Total Workflows
        this.prisma.workflow.count({
          where: { organizationId, deletedAt: null, isInternal: false },
        }),
        // Active Workflows
        this.prisma.workflow.count({
          where: { organizationId, deletedAt: null, isActive: true, isInternal: false },
        }),
        // Total Executions Month
        this.prisma.execution.count({
          where: {
            organizationId,
            startedAt: { gte: startOfPeriod },
            // Columna propia congelada en Execution, no un join a Workflow.isInternal
            // (mutable) — ver Execution.isInternalWorkflow.
            isInternalWorkflow: false,
          },
        }),
        // Credits Consumed Month (Query from CreditTransactions)
        // No necesita filtrar isInternal: las ejecuciones de workflows internos nunca
        // descuentan crédito, así que jamás generan una CreditTransaction.
        this.prisma.creditTransaction.aggregate({
          _sum: { amount: true },
          where: {
            organizationId,
            createdAt: { gte: startOfPeriod },
            amount: { lt: 0 }, // Gastos son negativos
          },
        }),
        // By Category
        this.prisma.workflow.groupBy({
          by: ['category'],
          where: { organizationId, deletedAt: null, isInternal: false },
          _count: true,
        }),
      ]);

    const categoryStats: Record<string, number> = {};
    byCategory.forEach((item) => {
      categoryStats[item.category] = item._count;
    });

    // Credits amount comes negative for spending, convert to positive for "consumed"
    const consumed = Math.abs(creditsMonth._sum.amount ?? 0);

    return {
      totalWorkflows,
      activeWorkflows,
      totalExecutionsMonth: executionsMonth,
      creditsConsumedMonth: Number(consumed.toFixed(2)),
      byCategory: categoryStats,
    };
  }

  /**
   * Obtener un workflow específico (Metadata only, NO CONFIG)
   */
  async findOne(organizationId: string, workflowId: string) {
    const workflow = await this.prisma.workflow.findFirst({
      where: {
        id: workflowId,
        organizationId,
        deletedAt: null,
        isInternal: false,
      },
      select: {
        id: true,
        name: true,
        description: true,
        category: true,
        isActive: true,
        isPaused: true,
        version: true,
        createdAt: true,
        updatedAt: true,
        // null = hereda de la organización. El front lo compara con la zona de la org
        // para decidir si merece la pena ofrecer el selector en las gráficas.
        timezone: true,
        organization: { select: { timezone: true } },
        tenantTools: {
          // Una tool borrada puede seguir colgada de la relación; contarla aquí infla el radio
          // de impacto con algo que el agente ya no recibe.
          where: { deletedAt: null },
          select: {
            id: true,
            displayName: true,
            // El detalle del workflow es donde el usuario entiende el radio de
            // impacto de una credencial rota: "este workflow usa 3 tools, 1 sin acceso".
            status: true,
            toolCatalog: {
              select: {
                id: true,
                displayName: true,
                icon: true,
              },
            },
          },
        },
      },
    });

    if (!workflow) {
      throw new NotFoundException('Workflow no encontrado');
    }

    return workflow;
  }

  /**
   * Obtener métricas detalladas de un workflow (Charts, KPIs)
   */
  async getMetrics(
    organizationId: string,
    workflowId: string,
    period = '30d',
    useWorkflowTimezone = false,
  ): Promise<WorkflowMetricsDto> {
    // Validate existence
    const wf = await this.prisma.workflow.findFirst({
      where: { id: workflowId, organizationId, isInternal: false },
      include: { organization: { select: { timezone: true } } },
    });
    if (!wf) throw new NotFoundException('Workflow no encontrado');

    // Las series se cortan en la zona de la organización, no en la del proceso Node
    // (UTC en Cloud Run). Es la misma zona que usa el histograma horario: si cada
    // gráfica del panel eligiera la suya, la misma página mostraría dos husos.
    const timezone = useWorkflowTimezone
      ? resolveTimezone(wf.organization?.timezone, wf.timezone)
      : resolveTimezone(wf.organization?.timezone);

    // El primer AT TIME ZONE declara que el timestamp sin zona contiene UTC; el
    // segundo lo lleva a `timezone`. Con uno solo Postgres leería el valor como hora
    // local y desplazaría toda la serie el offset completo.
    const localTimestamp = `("startedAt" AT TIME ZONE 'UTC') AT TIME ZONE $3`;

    // Determine granularity and date range
    const now = new Date();
    let startDate: Date;
    let granularity: 'hour' | 'day' | 'week' | 'month';
    let groupByClause: string;

    if (period === '24h') {
      // Today from 00:00 to current hour (hourly granularity)
      startDate = startOfDayInZone(now, timezone);
      granularity = 'hour';
      groupByClause = `TO_CHAR(${localTimestamp}, 'YYYY-MM-DD HH24:00:00')`;
    } else if (period === 'all') {
      // Adaptive granularity based on workflow age
      const daysSinceCreation = Math.floor(
        (now.getTime() - wf.createdAt.getTime()) / (1000 * 60 * 60 * 24),
      );

      if (daysSinceCreation > 365) {
        granularity = 'month';
        groupByClause = `TO_CHAR(${localTimestamp}, 'YYYY-MM')`;
        startDate = startOfMonthInZone(wf.createdAt, timezone);
      } else if (daysSinceCreation > 90) {
        granularity = 'week';
        groupByClause = `TO_CHAR(${localTimestamp}, 'IYYY-"W"IW')`;
        startDate = startOfWeekInZone(wf.createdAt, timezone);
      } else {
        granularity = 'day';
        groupByClause = `TO_CHAR(${localTimestamp}, 'YYYY-MM-DD')`;
        startDate = startOfDayInZone(wf.createdAt, timezone);
      }
    } else {
      // 7d, 30d, 90d - daily granularity
      granularity = 'day';
      groupByClause = `TO_CHAR(${localTimestamp}, 'YYYY-MM-DD')`;

      const daysBack = period === '7d' ? 6 : period === '90d' ? 89 : 29;
      startDate = addDaysInZone(startOfDayInZone(now, timezone), -daysBack, timezone);

      // Clamp to createdAt if workflow is newer than the requested period
      if (wf.createdAt > startDate) {
        startDate = startOfDayInZone(wf.createdAt, timezone);
      }
    }

    // Parallel Queries for Efficiency
    const [aggregations, failedExecutions, historyRaw] = await Promise.all([
      // A. KPI Aggregations (DB does the math)
      this.prisma.execution.aggregate({
        where: {
          workflowId,
          isInternalWorkflow: false,
          startedAt: { gte: startDate },
        },
        _count: {
          id: true, // Total
        },
        _avg: {
          duration: true, // Avg Duration
        },
      }),

      // B. Success Rate Helper (DB Count Only)
      this.prisma.execution.groupBy({
        by: ['status'],
        where: {
          workflowId,
          isInternalWorkflow: false,
          startedAt: { gte: startDate },
        },
        _count: true,
      }),

      // C. Dynamic History (Raw SQL with adaptive grouping)
      // Using TO_CHAR consistently to ensure string format matches JavaScript.
      // `groupByClause` solo se construye a partir de literales de este método; la
      // zona viaja como parámetro ($3) y nunca se interpola en el SQL.
      this.prisma.$queryRawUnsafe<
        { date: string; success: number; failed: number; count: number }[]
      >(
        `
        SELECT
          ${groupByClause} as date,
          COUNT(CASE WHEN status = 'COMPLETED' THEN 1 END)::int as success,
          COUNT(CASE WHEN status = 'FAILED' THEN 1 END)::int as failed,
          COUNT(*)::int as count
        FROM executions
        WHERE "workflowId" = $1
          AND "startedAt" >= $2
          AND "isInternalWorkflow" = false
        GROUP BY ${groupByClause}
        ORDER BY date ASC
      `,
        workflowId,
        startDate,
        timezone,
      ),
    ]);

    // Process Results

    // KPI Processing
    const totalExecutions = aggregations._count.id;
    const avgDuration = aggregations._avg.duration ?? 0;
    // Calculate Success Rate from GroupBy results
    const statusCounts = failedExecutions.reduce(
      (acc, curr) => {
        acc[curr.status] = curr._count;
        return acc;
      },
      {} as Record<string, number>,
    );

    const successfulCount = statusCounts.COMPLETED || 0;
    const failedCount = statusCounts.FAILED || 0;
    const successRate = totalExecutions > 0 ? (successfulCount / totalExecutions) * 100 : 0;

    // Error Distribution Processing
    const errorDistribution: Record<string, number> = {};
    if (failedCount > 0) {
      const failures = await this.prisma.execution.findMany({
        where: {
          workflowId,
          isInternalWorkflow: false,
          startedAt: { gte: startDate },
          status: ExecutionStatus.FAILED,
          error: { not: null },
        },
        select: { error: true },
        take: 1000,
      });

      failures.forEach((f) => {
        let errorKey = 'GENERIC_ERROR';
        const errText = f.error ?? '';
        if (errText.toLowerCase().includes('timeout')) errorKey = 'TIMEOUT';
        else if (errText.includes('API')) errorKey = 'API_ERROR';
        else if (errText.includes('Rate limit')) errorKey = 'RATE_LIMIT';
        else if (errText.toLowerCase().includes('hallucination')) errorKey = 'HALLUCINATION';

        errorDistribution[errorKey] = (errorDistribution[errorKey] || 0) + 1;
      });
    }

    // Fill gaps in execution history
    const executionHistoryChart = this.fillHistoryGaps(
      historyRaw,
      startDate,
      now,
      granularity,
      timezone,
    );

    return {
      workflowId,
      totalExecutions,
      successRate: parseFloat(successRate.toFixed(1)),
      avgDuration: parseFloat(avgDuration.toFixed(2)),
      granularity,
      executionHistoryChart,
      errorDistribution,
      timezone,
    };
  }

  /**
   * Fill gaps in execution history to ensure complete chart data.
   *
   * Las claves se generan en `timezone`, la misma que usa el `TO_CHAR` de la consulta.
   * Antes se construían con los getters locales de `Date` (`getFullYear`, `getHours`,
   * …), que leen la zona del proceso Node: en cuanto el SQL pasó a agrupar en hora de
   * la organización, esas claves habrían dejado de coincidir y la gráfica entera
   * habría salido en ceros sin ningún error visible.
   */
  private fillHistoryGaps(
    rawData: { date: string; success: number; failed: number; count: number }[],
    startDate: Date,
    endDate: Date,
    granularity: 'hour' | 'day' | 'week' | 'month',
    timezone: string,
  ): { date: string; count: number; success: number; failed: number }[] {
    // Create a map from raw data (normalize keys to match our format)
    const dataMap = new Map<string, { count: number; success: number; failed: number }>();
    rawData.forEach((row) => {
      // SQL returns strings, use them directly
      const dateStr = String(row.date).trim();
      dataMap.set(dateStr, {
        count: Number(row.count),
        success: Number(row.success),
        failed: Number(row.failed),
      });
    });

    const keyFor = (date: Date): string => {
      if (granularity === 'hour') return zonedHourKey(date, timezone);
      if (granularity === 'day') return zonedDayKey(date, timezone);
      if (granularity === 'week') return zonedIsoWeekKey(date, timezone);
      return zonedMonthKey(date, timezone);
    };

    const advance = (date: Date): Date => {
      if (granularity === 'hour') return new Date(date.getTime() + 3600000);
      if (granularity === 'day') return addDaysInZone(date, 1, timezone);
      if (granularity === 'week') return addDaysInZone(date, 7, timezone);
      return addMonthsInZone(date, 1, timezone);
    };

    // Generate all time slots
    const result: { date: string; count: number; success: number; failed: number }[] = [];
    let current = startDate;

    // Loop until we reach the current period (not including incomplete future periods)
    while (current < endDate) {
      const dateKey = keyFor(current);

      result.push({
        date: dateKey,
        count: dataMap.get(dateKey)?.count ?? 0,
        success: dataMap.get(dateKey)?.success ?? 0,
        failed: dataMap.get(dateKey)?.failed ?? 0,
      });

      current = advance(current);
    }

    return result;
  }

  /**
   * Actualizar un workflow
   */
  async update(organizationId: string, workflowId: string, dto: UpdateWorkflowDto) {
    // 1. Verificar que existe y pertenece a la organización
    const existing = await this.findOne(organizationId, workflowId);

    // 2. Actualizar (incrementando versión). Solo los campos que el cliente puede tocar;
    // ver `UpdateWorkflowDto`.
    const workflow = await this.prisma.workflow.update({
      where: { id: workflowId },
      data: {
        name: dto.name,
        description: dto.description,
        isActive: dto.isActive,
        timezone: dto.timezone,
        version: existing.version + 1,
      },
      include: {
        tags: true,
      },
    });

    this.logger.log(`Workflow actualizado: ${workflowId} (versión ${workflow.version})`);
    return workflow;
  }

  /**
   * Eliminar un workflow (soft delete)
   */
  async remove(organizationId: string, workflowId: string) {
    // 1. Verificar que existe y pertenece a la organización
    await this.findOne(organizationId, workflowId);

    // 2. Soft delete
    const workflow = await this.prisma.workflow.update({
      where: { id: workflowId },
      data: {
        deletedAt: new Date(),
        isActive: false,
      },
    });

    this.logger.log(`Workflow eliminado: ${workflowId}`);
    return { message: 'Workflow eliminado exitosamente', workflow };
  }

  //==========================================================
  // Ejecutar Workflow
  //==========================================================
  /**
   * Ejecutar un workflow
   */
  /**
   * ¿Puede un canal entregarle un mensaje a este workflow?
   *
   * Devuelve `null` cuando no hay a dónde rutear —borrado, de otra organización o interno— y
   * `{ isActive }` cuando existe, que es lo único que el canal necesita para decidir.
   *
   * Existe para no usar `findOne` en la ruta caliente: ese método es de la UI y arrastra
   * `tenantTools` con su join anidado a `toolCatalog` para que el usuario vea el radio de impacto
   * de una credencial rota. Traer todo eso por cada mensaje entrante, para leer un booleano, es
   * trabajo de más justo donde más se repite.
   *
   * El `where` es el mismo de `findOne` a propósito: si se separan, un workflow interno o borrado
   * dejaría de estar filtrado en el canal y empezaría a recibir mensajes de clientes.
   *
   * Devuelve `null` en vez de lanzar porque los llamadores necesitan distinguir "no existe" —que
   * no se arregla reintentando— de un fallo de base, que sí. Con una excepción de por medio los
   * dos casos se mezclan.
   */
  async getRoutingState(
    organizationId: string,
    workflowId: string,
  ): Promise<{ isActive: boolean } | null> {
    return this.prisma.workflow.findFirst({
      where: { id: workflowId, organizationId, deletedAt: null, isInternal: false },
      select: { isActive: true },
    });
  }

  /**
   * Lo que los workers de canal necesitan saber del workflow antes de ejecutarlo, con los
   * defaults ya aplicados: si mostrar visto/escribiendo y qué hacer con la media entrante.
   *
   * Lee solo `config`, en una sola consulta, porque se usa antes del acuse de lectura y mucho
   * antes de ejecutar nada.
   */
  async getChannelPolicy(
    organizationId: string,
    workflowId: string,
  ): Promise<{ mediaPolicy: MediaPolicy; presenceIndicators: boolean }> {
    const workflow = await this.prisma.workflow.findFirst({
      where: { id: workflowId, organizationId, deletedAt: null },
      select: { config: true },
    });

    return {
      mediaPolicy: resolveMediaPolicy(workflow?.config),
      presenceIndicators: resolvePresenceIndicators(workflow?.config),
    };
  }

  /**
   * Guardia de los endpoints de test-execute de super admin (`admin/workflows/:id/test-execute*`).
   *
   * `execute()`/`executeStream()` ya saltan créditos y estadísticas cuando `isInternal` es
   * `true`, para cualquier llamador. Sin este chequeo, alguien podría apuntar test-execute a
   * un workflow ya publicado y regalarle ejecuciones gratis e invisibles a un cliente real.
   */
  async assertInternalForTesting(organizationId: string, workflowId: string): Promise<void> {
    const workflow = await this.prisma.workflow.findFirst({
      where: { id: workflowId, organizationId, deletedAt: null },
      select: { isInternal: true },
    });

    if (!workflow) {
      throw new WorkflowNotFoundException(workflowId);
    }

    if (!workflow.isInternal) {
      throw new ForbiddenException(
        'Este workflow no es interno: test-execute solo aplica a workflows con isInternal=true. ' +
          'Usa el flujo normal de ejecución para uno publicado.',
      );
    }
  }

  /**
   * `metadata.preProcessedAttachments` trae `sourceUrl` —el link de media de YCloud—
   * porque el worker de WhatsApp lo necesita para armar el mensaje. Ese link ya queda
   * guardado donde corresponde, en `message_attachments` (vía `toAttachmentInput()`
   * más abajo en `execute()`/`executeStream()`). Copiarlo también a
   * `Execution.triggerData` es una segunda copia, y a diferencia del buffer de Redis
   * (TTL de 900s) esta columna no expira nunca. Se quita solo del snapshot que se
   * persiste como trigger, no de `metadata` en sí: el resto del flujo lo sigue usando
   * tal cual para procesar adjuntos.
   */
  private sanitizeMetadataForTrigger(
    metadata?: Record<string, unknown>,
  ): Record<string, unknown> | undefined {
    if (!metadata?.preProcessedAttachments) {
      return metadata;
    }

    return {
      ...metadata,
      preProcessedAttachments: (metadata.preProcessedAttachments as ProcessedAttachment[]).map(
        ({ sourceUrl: _sourceUrl, ...rest }) => rest,
      ),
    };
  }

  async execute(
    organizationId: string,
    workflowId: string,
    input: Record<string, unknown>,
    metadata?: Record<string, unknown>,
    userId?: string, // Opcional: quién ejecuta desde UI
    whatsappData?: IWBPayloadConsumer, // Opcional: datos de WhatsApp si la ejecución es por un mensaje entrante
    apiKeyId?: string, // Opcional: qué API key ejecuta
    trigger: TriggerType = TriggerType.API,
    executionId?: string, // Opcional: id ya generado por el llamador (test-execute async)
    allowInternal = false, // Solo true desde el controller admin de test-execute (ya validó isInternal con assertInternalForTesting)
  ) {
    // 1. VALIDACIONES PREVIAS - Cargar workflow con TODO lo necesario en 1 query
    const workflow = await this.prisma.workflow.findFirst({
      where: {
        id: workflowId,
        organizationId,
        deletedAt: null,
      },
      include: WORKFLOW_FOR_EXECUTION,
    });

    if (!workflow) {
      throw new WorkflowNotFoundException(workflowId);
    }

    // Barrera real de "el cliente nunca lo ejecuta": todo caller normal (UI, API key, cron,
    // WhatsApp/Messenger) llega aquí con `allowInternal` en false. Se trata como "no existe"
    // (misma excepción que arriba) para no revelarle a un caller sin acceso que el workflow
    // existe pero está oculto. Solo el controller admin de test-execute pasa `true`, después
    // de validar con `assertInternalForTesting()`.
    if (workflow.isInternal && !allowInternal) {
      throw new WorkflowNotFoundException(workflowId);
    }

    if (!workflow.isActive) {
      throw new WorkflowInactiveException(workflowId);
    }

    if (workflow.isPaused) {
      throw new WorkflowPausedException(workflowId);
    }

    // 2. VALIDAR ORGANIZACIÓN
    const org = workflow.organization;
    if (!org) {
      throw new NotFoundException('Organización no encontrada');
    }

    // 2.1. VALIDAR BALANCE DE CRÉDITOS
    // Los workflows internos (isInternal) los ejecuta solo super admin para construir/probar
    // dentro de la organización real del cliente: no gastan su saldo ni pueden quedar
    // bloqueados por falta de crédito.
    if (!workflow.isInternal) {
      const canExecute = await this.creditsService.canExecuteWorkflow(
        organizationId,
        workflow.category,
      );

      if (!canExecute.allowed) {
        throw new ForbiddenException(`Workflow execution blocked: ${canExecute.reason}`);
      }
    }

    // 3. CREAR REGISTRO DE EJECUCIÓN
    const execution = await this.executionsService.create(
      workflowId,
      trigger,
      {
        input,
        metadata: this.sanitizeMetadataForTrigger(metadata),
        organizationId: org.id,
        organizationName: org.name,
        userId, // Opcional
        apiKeyId, // Opcional
      },
      executionId,
      workflow.isInternal,
    );

    this.logger.log(`Iniciando ejecución ${execution.id} para workflow ${workflowId}`);

    // 4. GESTIONAR CONVERSACIÓN
    const channel = metadataString(metadata, 'channel') ?? 'API';
    // Turno que despertó un evento programado (ver ScheduledEventAgentTurnService). La
    // conversación ya existe y se toma por id; no hay mensaje del cliente que guardar, y la
    // respuesta del agente no se guarda ni se envía aquí: la decide `responder_evento`.
    const eventTurn = metadata?.scheduledEventTurn as
      | (EventTurnContext & { conversationId: string })
      | undefined;
    const conversationId = metadataString(metadata, 'conversationId');
    const endUserId = metadataString(metadata, 'endUserId');
    // El worker de WhatsApp procesa los adjuntos antes de llamar aquí, porque necesita
    // el texto para agregar varios mensajes en una sola respuesta. Cuando vienen, no se
    // vuelve a procesar nada.
    const preProcessedAttachments = metadata?.preProcessedAttachments as
      | ProcessedAttachment[]
      | undefined;
    // Metadata del mensaje del cliente que solo conoce el canal (p. ej. qué botón tocó en
    // WhatsApp). Se guarda tal cual; el agente no la ve.
    const userMessageMetadata = metadata?.userMessageMetadata as Prisma.InputJsonObject | undefined;
    let attachments:
      | {
          type: MessageAttachmentType;
          mimeType: string;
          sourceUrl: string;
          sha256?: string;
          metadata?: Prisma.InputJsonObject;
        }[]
      | undefined;
    let userMessage = '';

    let conversation;
    if (eventTurn) {
      conversation = await this.prisma.conversation.findFirst({
        where: {
          id: eventTurn.conversationId,
          organizationId,
          workflowId,
          deletedAt: null,
        },
      });

      if (!conversation) {
        throw new NotFoundException('La conversación del evento ya no existe');
      }
    } else if (channel === 'WHATSAPP') {
      if (whatsappData) {
        conversation = await this.conversationsService.findOrCreateConversationFromWhatsAppMessage(
          workflowId,
          whatsappData?.getToNumber() || '',
          whatsappData?.getFromNumber() || '',
          workflow.isInternal,
        );
      } else {
        this.logger.error(
          `WhatsApp channel requires whatsappData for conversation management. Workflow: ${workflowId}, Execution: ${execution.id}`,
        );
        throw new InvalidWorkflowConfigException(
          'WhatsApp channel requires whatsappData for conversation management',
          { workflowId, executionId: execution.id },
        );
      }

      // Si quien llama ya procesó los adjuntos —el worker de WhatsApp lo hace para
      // poder agregar varios mensajes en una sola respuesta— se usan tal cual. Antes se
      // rearmaban desde el link y se volvían a transcribir aquí, pagando dos veces por
      // el mismo audio y guardando el texto duplicado en el historial.
      if (preProcessedAttachments) {
        attachments = undefined;
      } else if (whatsappData.getMessageType() === EBMessageType.Image) {
        const imageSource = await whatsappData.imageSource();
        const imageLink = imageSource?.url;
        if (imageLink) {
          attachments = [
            {
              type: MessageAttachmentType.IMAGE,
              mimeType: imageSource?.mimeType || 'image/jpeg',
              sourceUrl: imageLink,
              sha256: imageSource?.sha256,
            },
          ];
        }
      } else if (whatsappData.getMessageType() === EBMessageType.Audio) {
        const audioSource = await whatsappData.audioSource();
        const audioLink = audioSource?.url;
        if (audioLink) {
          attachments = [
            {
              type: MessageAttachmentType.AUDIO,
              mimeType: audioSource?.mimeType || 'audio/ogg',
              sourceUrl: audioLink,
              sha256: audioSource?.sha256,
            },
          ];
        }
      }
    } else if (channel === 'MESSENGER') {
      // El canal viaja por metadata en lugar de por un parámetro propio como
      // `whatsappData`: el worker de Messenger ya dejó los adjuntos procesados, así que
      // lo único que hace falta aquí es identificar la conversación (página + PSID).
      const messengerData = metadata?.messengerData as
        | { pageId?: string; senderId?: string }
        | undefined;

      if (!messengerData?.pageId || !messengerData?.senderId) {
        this.logger.error(
          `Messenger channel requires messengerData for conversation management. Workflow: ${workflowId}, Execution: ${execution.id}`,
        );
        throw new InvalidWorkflowConfigException(
          'Messenger channel requires messengerData for conversation management',
          { workflowId, executionId: execution.id },
        );
      }

      conversation = await this.conversationsService.findOrCreateConversationFromMessengerMessage(
        workflowId,
        messengerData.pageId,
        messengerData.senderId,
        workflow.isInternal,
      );
    } else if (channel === 'TELEGRAM') {
      // Mismo criterio que Messenger: el worker de Telegram ya resolvió el texto, así
      // que lo único que hace falta aquí es identificar la conversación (bot + chat id).
      const telegramData = metadata?.telegramData as
        | { telegramConfigId?: string; chatId?: string }
        | undefined;

      if (!telegramData?.telegramConfigId || !telegramData?.chatId) {
        this.logger.error(
          `Telegram channel requires telegramData for conversation management. Workflow: ${workflowId}, Execution: ${execution.id}`,
        );
        throw new InvalidWorkflowConfigException(
          'Telegram channel requires telegramData for conversation management',
          { workflowId, executionId: execution.id },
        );
      }

      conversation = await this.conversationsService.findOrCreateConversationFromTelegramMessage(
        workflowId,
        telegramData.telegramConfigId,
        telegramData.chatId,
        undefined,
        workflow.isInternal,
      );
    } else {
      conversation = await this.conversationsService.findOrCreateConversation(
        workflowId,
        channel,
        userId,
        endUserId,
        conversationId,
        workflow.isInternal,
      );
    }
    userMessage = messageFromInput(input);

    if (eventTurn) {
      // Un turno de evento no trae adjuntos.
      attachments = undefined;
    } else if (preProcessedAttachments) {
      attachments = preProcessedAttachments.map(toAttachmentInput);
    } else {
      const ocrPrompt = (workflow.config as { mediaProcessing?: { ocrPrompt?: string } } | null)
        ?.mediaProcessing?.ocrPrompt;

      const processedMedia = await this.mediaProcessingService.processIncomingAttachments(
        organizationId,
        attachments,
        ocrPrompt,
      );
      attachments = processedMedia.attachments?.map(toAttachmentInput);

      if (
        processedMedia.derivedText &&
        (userMessage === 'Picture without caption' || !userMessage.trim())
      ) {
        userMessage = processedMedia.derivedText;
      }
    }

    // Asociar la ejecución a la conversación
    await this.executionsService.linkToConversation(execution.id, conversation.id);

    // VALIDACIÓN IMPORTANTE: Bloquear mensajes internos a externos si HITL está desactivado
    if (userId && conversation.endUserId && !conversation.isHumanInTheLoop) {
      throw new ForbiddenException(
        'Cannot send message to external conversation without Human in the Loop enabled',
      );
    }

    // 4.1 CHECK HITL BYPASS (Internal User acting as AI)
    if (conversation.isHumanInTheLoop && userId) {
      this.logger.log(`HITL Execution: User ${userId} acting as assistant.`);

      // 1. Guardar el mensaje del usuario como 'assistant' (la persona responde por la IA)
      await this.conversationsService.addMessage(
        conversation.id,
        ChatRole.ASSISTANT,
        userMessage,
        {
          is_hitl_bypass: true,
          original_user_id: userId,
        },
        attachments,
      );

      // 2. Actualizar ejecución como completada
      await this.executionsService.updateStatus(execution.id, ExecutionStatus.COMPLETED, {
        result: {
          messages: [{ role: ChatRole.ASSISTANT, content: userMessage }],
          conversationId: conversation.id,
        },
        cost: 0,
        tokensUsed: 0,
      });

      // 3. Actualizar contadores de conversación
      await this.conversationsService.update(organizationId, conversation.id, {
        messageCount: { increment: 1 },
      });

      return this.executionsService.getByIdFull(execution.id, organizationId);
    }

    // 4.1.4 TURNO DE EVENTO con la conversación intervenida: el humano manda y el agente no se
    // despierta. No se guarda nada (no hubo mensaje del cliente).
    if (eventTurn && conversation.isHumanInTheLoop) {
      await this.executionsService.updateStatus(execution.id, ExecutionStatus.COMPLETED, {
        result: { messages: [], skipped: 'hitl', conversationId: conversation.id },
        cost: 0,
        tokensUsed: 0,
      });
      return this.executionsService.getByIdFull(execution.id, organizationId);
    }

    // 4.1.5 LISTA NEGRA (External conversation): última guardia antes de gastar el LLM.
    //
    // El corte de verdad está en el webhook de cada canal, que descarta el mensaje sin gastar
    // nada. Esta comprobación cubre la ventana que aquel no alcanza a ver: entre que el mensaje
    // entra y que la Cloud Task corre pasan segundos —más los reintentos—, así que un bloqueo
    // hecho justo ahí ya pasó por el webhook. Sin esto, bloquear a alguien que acaba de escribir
    // le regala una respuesta más.
    //
    // A diferencia de HITL, el mensaje NO se guarda: bloquear es ignorar, no callar.
    if (
      conversation.endUserId &&
      !userId &&
      (await this.endUsersService.isBlockedById(conversation.endUserId))
    ) {
      this.logger.log(`Contacto bloqueado en la conversación ${conversation.id}. No se responde.`);

      await this.executionsService.updateStatus(execution.id, ExecutionStatus.COMPLETED, {
        result: {
          messages: [],
          skipped: 'blocked',
          conversationId: conversation.id,
        },
        cost: 0,
        tokensUsed: 0,
      });

      return this.executionsService.getByIdFull(execution.id, organizationId);
    }

    // 4.2 HITL LOCK (External conversation): guardar mensaje y detener respuesta de IA
    if (conversation.isHumanInTheLoop && conversation.endUserId && !userId) {
      this.logger.log(
        `HITL active for external conversation ${conversation.id}. Skipping AI response.`,
      );

      await this.conversationsService.addMessage(
        conversation.id,
        ChatRole.USER,
        userMessage,
        userMessageMetadata,
        attachments,
      );

      await this.executionsService.updateStatus(execution.id, ExecutionStatus.COMPLETED, {
        result: {
          messages: [],
          // Marca por qué no hay respuesta. Sin ella, quien consuma la ejecución no puede
          // distinguir este silencio deliberado de un fallo que dejó la ejecución vacía, y
          // los dos casos se ven iguales en logs y en la base.
          skipped: 'hitl',
          conversationId: conversation.id,
        },
        cost: 0,
        tokensUsed: 0,
      });

      await this.conversationsService.update(organizationId, conversation.id, {
        messageCount: { increment: 1 },
      });

      return this.executionsService.getByIdFull(execution.id, organizationId);
    }

    // OBTENER HISTORIAL ANTES de guardar el mensaje del usuario
    // Esto evita duplicados en el message_history que enviamos al agente
    const messageHistory = await this.conversationsService.getMessageHistory(conversation.id);

    // GUARDAR MENSAJE DEL USUARIO INMEDIATAMENTE (un turno de evento no tiene mensaje del cliente)
    if (!eventTurn) {
      await this.conversationsService.addMessage(
        conversation.id,
        ChatRole.USER,
        userMessage,
        userMessageMetadata,
        attachments,
      );
    }

    // 5. EJECUTAR WORKFLOW CON EL SERVICIO DE AGENTS
    try {
      const { historyForPayload, activeSummary } = await this.prepareHistoryForPayload(
        conversation.id,
        await this.resolveEffectiveMaxTokens(workflow),
        messageHistory,
        userMessage,
      );
      const compactionContext = { activeSummary };

      // Construir el payload completo con credenciales y configuración
      const payload = await this.buildAgentPayload(
        workflow,
        conversation,
        userMessage,
        userId ?? endUserId,
        channel,
        historyForPayload,
        compactionContext.activeSummary,
        metadataString(metadata, 'whatsAppConfigId') ?? conversation.whatsappConfigId ?? undefined,
        {
          client_number:
            whatsappData?.getFromNumber() ??
            (eventTurn ? (conversation.phoneNumberSender ?? undefined) : undefined),
        },
        eventTurn,
      );

      // Llamar al servicio de agents (Python)
      this.logger.debug(`Llamando al AgentsService`);
      const agentResponse = await this.agentsService.execute(payload);

      // Bloqueo de seguridad del proveedor: no es un error. Si no quedó ninguna respuesta, el
      // cliente recibe el mensaje que configuró el workflow; se guarda y se cobra como cualquier
      // turno (ver content-policy.ts).
      const contentBlocked = agentResponse.metadata?.content_blocked;
      if (contentBlocked?.blocked) {
        this.logger.warn(
          `Ejecución ${execution.id}: el proveedor bloqueó la respuesta del agente ` +
            `"${contentBlocked.agent}" (${contentBlocked.reason})`,
        );
        const hasAnswer = (agentResponse.messages ?? []).some(
          (m) => m.role?.toUpperCase() === ChatRole.ASSISTANT && m.content?.trim(),
        );
        if (!hasAnswer) {
          agentResponse.messages = [
            {
              role: 'assistant',
              content: resolveContentBlockedMessage(workflow.config),
            },
          ];
        }
      }

      // 6. GUARDAR SOLO EL ÚLTIMO MENSAJE (RESPUESTA DEL ASISTENTE)
      const messages = agentResponse.messages || [];
      const lastMessage = messages[messages.length - 1]; // Último mensaje = respuesta del asistente
      let assistantMessageSaved = false;
      let interactive: InteractiveMessage | undefined;
      let images: MessageImage[] = [];

      // Alguien pudo intervenir la conversación mientras el agente generaba (p.ej. un echo de
      // la app de WhatsApp Business en coexistencia). La bandera se leyó al inicio y la
      // generación tarda segundos: se vuelve a leer justo antes de guardar. Si ya está
      // intervenida, la respuesta no se guarda ni sale (`skipped: 'hitl'` hace que los
      // workers no envíen nada), pero la ejecución sí ocurrió: costo y créditos siguen igual.
      const suppressedByHitl =
        !!conversation.endUserId &&
        !userId &&
        (await this.isConversationIntervened(conversation.id));

      if (suppressedByHitl) {
        this.logger.log(
          `Conversación ${conversation.id} intervenida durante la ejecución ${execution.id}: ` +
            `la respuesta del asistente se descarta.`,
        );
      } else if (eventTurn) {
        // La respuesta de un turno de evento no se guarda ni se envía aquí: el agente la entregó
        // con `responder_evento` y el ejecutor de eventos decide qué sale.
        this.logger.debug(
          `Turno de evento ${eventTurn.eventId} en conversación ${conversation.id}: ` +
            `el texto final del agente se descarta`,
        );
      } else if (lastMessage?.role?.toUpperCase() === ChatRole.ASSISTANT) {
        // El `?.` del rol no es decorativo: si el servicio de agentes no devuelve ningún
        // mensaje, `lastMessage` es undefined y la versión anterior reventaba con TypeError.
        // La ejecución quedaba FAILED, Cloud Tasks reintentaba la ventana completa y se
        // volvía a pagar el LLM en cada intento, en vez de caer en el `else` de abajo.
        // El bloque `[[opciones: …]]` se resuelve aquí, antes de guardar: lo que queda en el
        // historial, lo que ve el panel y lo que mandan los workers sale de un solo lugar.
        // Botones solo con WhatsApp y la bandera del super admin; si no, lista numerada.
        const output = resolveAssistantOutput(lastMessage.content ?? '', {
          interactiveAllowed:
            channel === ConversationChannel.WHATSAPP && resolveWhatsappButtons(workflow.config),
        });
        lastMessage.content = output.content;
        interactive = output.interactive;
        images = await this.resolveOutboundImages(
          organizationId,
          workflow.id,
          agentResponse.metadata?.outbound_images_json,
        );

        const messageMetadata = {
          ...(interactive && { interactive: interactive as unknown as Prisma.InputJsonObject }),
          ...(images.length > 0 && { images: images as unknown as Prisma.InputJsonArray }),
        };

        await this.conversationsService.addMessage(
          conversation.id,
          lastMessage.role.toUpperCase() as ChatRole,
          output.content,
          Object.keys(messageMetadata).length > 0 ? messageMetadata : undefined,
        );
        assistantMessageSaved = true;

        this.logger.debug(`Guardado mensaje del asistente en conversación ${conversation.id}`);
      } else {
        this.logger.warn(
          `No se encontró mensaje del asistente en ejecución ${execution.id}. ` +
            `Messages: ${JSON.stringify(messages)}`,
        );
      }

      // 7. EXTRAER TOKENS Y CALCULAR COSTO (multi-modelo con BATCH QUERY)
      const responseMetadata: ExecutionMetadataDto = agentResponse.metadata ?? {};

      // Persistir el estado del workflow (ya filtrado por el servicer vía persist_variables)
      await this.persistConversationVariables(
        conversation,
        responseMetadata.variables_json,
        organizationId,
      );

      const humanHandoffRequested = responseMetadata.human_handoff_requested;
      const totalTokens = responseMetadata.total_tokens ?? 0;
      const usageByModel = responseMetadata.usage_by_model ?? {};

      let costUSD = 0;
      const costBreakdown: CostBreakdownEntry[] = [];

      // Si hay usage_by_model, usar batch query (1 query para todos los modelos)
      if (Object.keys(usageByModel).length > 0) {
        try {
          // BATCH QUERY: costos de todos los modelos en 1 query, con su caché.
          const calculations = await this.llmModelsService.calculateCostBatch(
            toTokenUsageByModel(usageByModel),
          );

          for (const calc of calculations) {
            costUSD += calc.totalCost;
            costBreakdown.push(costBreakdownEntry(calc));
          }
        } catch (error) {
          this.logger.error(`Error en batch calculation de costos: ${(error as Error).message}`);
        }
      } else {
        // Fallback: usar tokens totales con modelo por defecto
        const inputTokens = responseMetadata.input_tokens ?? 0;
        const outputTokens = responseMetadata.output_tokens ?? 0;
        // El motor no reporta un modelo único cuando no hay usage_by_model: se costea con el
        // modelo principal del workflow (ver `fallbackCostModel`).
        const modelUsed = this.fallbackCostModel(workflow.config);

        if (totalTokens > 0) {
          try {
            const costCalculation = await this.llmModelsService.calculateCost(modelUsed, {
              inputTokens,
              outputTokens,
              totalTokens,
            });
            costUSD = costCalculation.totalCost;
            costBreakdown.push(costBreakdownEntry(costCalculation));
          } catch (error) {
            this.logger.error(
              `Error calculando costo para modelo ${modelUsed}: ${(error as Error).message}`,
            );
          }
        }
      }

      this.logger.log(
        `Costo total de ejecución ${execution.id}: $${costUSD} ` +
          `(breakdown: ${JSON.stringify(costBreakdown)})`,
      );

      if (humanHandoffRequested?.requested) {
        await this.conversationsService.requestHumanIntervention(
          organizationId,
          conversation.id,
          humanHandoffRequested.reason,
        );
      }

      // 8. ACTUALIZAR EXECUTION Y CONVERSATION EN PARALELO
      // user + assistant (o solo user). En un turno de evento no se guardó ninguno de los dos.
      const messageIncrement = eventTurn ? 0 : assistantMessageSaved ? 2 : 1;

      // Execution y Conversation son tablas DIFERENTES → Seguro paralelizar. La
      // conversación de un workflow interno se crea con `isInternalWorkflow: true`
      // (findOrCreateConversation más arriba), y `ConversationsService.update()` filtra
      // `isInternalWorkflow: false` a propósito — es el ownership check para que un
      // cliente no pueda tocar la conversación de un workflow interno que ni ve.
      // Meterla igual en el Promise.all para un workflow interno tira un
      // NotFoundException sin capturar que revienta toda la ejecución; las stats de una
      // conversación de prueba tampoco le sirven a nadie, así que directamente se omite.
      const updates: Promise<unknown>[] = [
        // Update execution: TODOS los campos en 1 query (evita race condition)
        this.executionsService.updateStatus(execution.id, ExecutionStatus.COMPLETED, {
          ...(contentBlocked?.blocked && {
            contentBlocked: true,
            contentBlockReason: contentBlocked.reason,
          }),
          result: {
            ...agentResponse,
            // Descartada: los consumidores leen `messages`, así que se vacía para que nadie
            // la envíe, y el texto generado se conserva aparte para auditoría.
            ...(suppressedByHitl && {
              messages: [],
              skipped: 'hitl',
              suppressedMessages: agentResponse.messages ?? [],
            }),
            // Lo lee el worker de WhatsApp para mandar botones/lista en vez del texto.
            ...(interactive && { interactive }),
            // Las imágenes de catálogo ya validadas, que los workers mandan después del texto.
            ...(images.length > 0 && { images }),
            conversationId: conversation.id,
          },
          cost: costUSD,
          tokensUsed: totalTokens, // ← Consolidado en el mismo update
          credits: undefined, // Se actualizará en el siguiente paso
        }),
      ];

      if (!workflow.isInternal) {
        // Batch update de conversation (tabla diferente, sin conflicto)
        updates.push(
          this.conversationsService.update(organizationId, conversation.id, {
            ...(!eventTurn && {
              messageCount: { increment: messageIncrement },
              lastMessageAt: new Date(),
            }),
            ...(totalTokens > 0 ? { totalTokens: { increment: totalTokens } } : {}),
            ...(costUSD > 0 ? { totalCost: { increment: Number(costUSD.toFixed(9)) } } : {}),
          }),
        );
      }

      await Promise.all(updates);

      this.logger.log(`Ejecución ${execution.id} marcada como completada`);

      // 9. DESCONTAR CRÉDITOS SOLO EN EJECUCIONES EXITOSAS (workflows no internos)
      // Se descuentan después de confirmar que todo fue exitoso
      if (!workflow.isInternal) {
        const creditsToDeduct = getWorkflowCreditCost(
          this.mapDbWorkflowCategoryToShared(workflow.category),
        );

        await this.creditsService.deductCredits(
          organizationId,
          execution.id,
          workflow.id,
          workflow.category,
          workflow.name,
          costUSD,
          {
            input_tokens: responseMetadata.input_tokens ?? 0,
            output_tokens: responseMetadata.output_tokens ?? 0,
            total_tokens: totalTokens,
            usage_by_model: usageByModel,
            cost_breakdown: costBreakdown,
            execution_time_ms: responseMetadata.execution_time_ms,
          },
        );

        this.logger.log(
          `Créditos descontados para ejecución exitosa ${execution.id}: ` +
            `${creditsToDeduct} créditos (categoría: ${workflow.category}, costo real: $${costUSD.toFixed(4)})`,
        );
      } else {
        this.logger.log(
          `Ejecución ${execution.id} de workflow interno: no se descuentan créditos.`,
        );
      }

      // 10. RETORNAR EJECUCIÓN CON RELACIONES COMPLETAS (requiere query con joins)
      return this.executionsService.getByIdFull(execution.id, organizationId);
    } catch (error) {
      // MANEJAR ERRORES - NO SE DESCONTARÁN CRÉDITOS EN EJECUCIONES FALLIDAS
      this.logger.error(
        `Error en ejecución ${execution.id}: ${(error as Error).message}`,
        (error as Error).stack,
      );

      await this.executionsService.updateStatus(execution.id, ExecutionStatus.FAILED, {
        error: (error as Error).message,
        errorStack: (error as Error).stack,
      });

      this.logger.log(`Ejecución ${execution.id} marcada como fallida. Créditos NO descontados.`);

      if (error instanceof AgentLlmFailedException) {
        await this.flagModelFailure(organizationId, conversation?.id, workflow.isInternal);
      }

      throw error;
    }
  }

  /**
   * Modelo con el que se cobra una ejecución cuando el motor no reporta `usage_by_model`.
   *
   * Antes era `gpt-4o-mini` fijo: cobraba al precio de un modelo que el workflow ni usaba y
   * que OpenAI retira. Ahora es el primer modelo configurado del workflow. Sin modelos, el
   * nombre no existe en el catálogo y `calculateCost` aplica sus precios de respaldo.
   */
  private fallbackCostModel(config: unknown): string {
    return collectConfiguredModels(config)[0] ?? 'unknown';
  }

  /**
   * El modelo no respondió (reintentos y fallbacks agotados): el cliente se queda sin
   * respuesta, así que la conversación queda marcada para que alguien del equipo la
   * retome (`markNeedsFollowUp` notifica a OWNER/ADMIN y es idempotente).
   *
   * Best-effort: si falla, se registra y no tapa el error real de la ejecución. Los
   * workflows internos son pruebas de super admin: no se avisa a nadie.
   */
  private async flagModelFailure(
    organizationId: string,
    conversationId: string | undefined,
    isInternal: boolean,
  ): Promise<void> {
    if (isInternal || !conversationId) return;
    try {
      await this.conversationsService.markNeedsFollowUp(
        organizationId,
        conversationId,
        'El agente no pudo responder (falla del modelo)',
      );
    } catch (followUpError) {
      this.logger.error(
        `No se pudo marcar seguimiento en la conversación ${conversationId}: ${(followUpError as Error).message}`,
        (followUpError as Error).stack,
      );
    }
  }

  //==========================================================
  // Ejecutar Workflow (Streaming)
  //==========================================================
  /**
   * Ejecutar un workflow con streaming
   */
  async executeStream(
    organizationId: string,
    workflowId: string,
    input: Record<string, unknown>,
    metadata?: Record<string, unknown>,
    userId?: string, // Opcional: quién ejecuta desde UI
    apiKeyId?: string, // Opcional: qué API key ejecuta
    trigger: TriggerType = TriggerType.API,
    executionId?: string, // Opcional: id ya generado por el llamador (test-execute async)
    allowInternal = false, // Solo true desde el controller admin de test-execute (ya validó isInternal con assertInternalForTesting)
  ): Promise<Readable> {
    // 1. VALIDACIONES PREVIAS (Misma lógica que execute)
    const workflow = await this.prisma.workflow.findFirst({
      where: {
        id: workflowId,
        organizationId,
        deletedAt: null,
      },
      include: WORKFLOW_FOR_EXECUTION,
    });

    if (!workflow) {
      throw new WorkflowNotFoundException(workflowId);
    }

    // Ver el mismo chequeo en execute(): barrera real de "el cliente nunca lo ejecuta".
    if (workflow.isInternal && !allowInternal) {
      throw new WorkflowNotFoundException(workflowId);
    }

    if (!workflow.isActive) {
      throw new WorkflowInactiveException(workflowId);
    }

    if (workflow.isPaused) {
      throw new WorkflowPausedException(workflowId);
    }

    // 2. VALIDAR ORGANIZACIÓN
    const org = workflow.organization;
    if (!org) {
      throw new NotFoundException('Organización no encontrada');
    }

    // 2.1. VALIDAR BALANCE DE CRÉDITOS (los workflows internos no gastan saldo)
    if (!workflow.isInternal) {
      const canExecute = await this.creditsService.canExecuteWorkflow(
        organizationId,
        workflow.category,
      );

      if (!canExecute.allowed) {
        throw new ForbiddenException(`Workflow execution blocked: ${canExecute.reason}`);
      }
    }

    // 3. CREAR REGISTRO DE EJECUCIÓN
    const execution = await this.executionsService.create(
      workflowId,
      trigger,
      {
        input,
        metadata: this.sanitizeMetadataForTrigger(metadata),
        organizationId: org.id,
        organizationName: org.name,
        userId,
        apiKeyId,
      },
      executionId,
      workflow.isInternal,
    );

    this.logger.log(`Iniciando ejecución (stream) ${execution.id} para workflow ${workflowId}`);

    // 4. GESTIONAR CONVERSACIÓN
    const channel = metadataString(metadata, 'channel') ?? 'API';
    const conversationId = metadataString(metadata, 'conversationId');
    const endUserId = metadataString(metadata, 'endUserId');
    const userMessage = messageFromInput(input);

    const conversation = await this.conversationsService.findOrCreateConversation(
      workflowId,
      channel,
      userId,
      endUserId,
      conversationId,
      workflow.isInternal,
    );

    await this.executionsService.linkToConversation(execution.id, conversation.id);

    // VALIDACIÓN IMPORTANTE: Bloquear mensajes internos a externos si HITL está desactivado
    if (userId && conversation.endUserId && !conversation.isHumanInTheLoop) {
      throw new ForbiddenException(
        'Cannot send message to external conversation without Human in the Loop enabled',
      );
    }

    // 4.1 CHECK HITL BYPASS (Internal User acting as AI)
    if (conversation.isHumanInTheLoop && userId) {
      this.logger.log(`HITL Stream Execution: User ${userId} acting as assistant.`);

      // 1. Guardar el mensaje del usuario como 'assistant'
      await this.conversationsService.addMessage(conversation.id, ChatRole.ASSISTANT, userMessage, {
        is_hitl_bypass: true,
        original_user_id: userId,
      });

      // 2. Actualizar ejecución
      await this.executionsService.updateStatus(execution.id, ExecutionStatus.COMPLETED, {
        result: {
          messages: [{ role: ChatRole.ASSISTANT, content: userMessage }],
          conversationId: conversation.id,
        },
        cost: 0,
        tokensUsed: 0,
      });

      // 3. Actualizar contadores
      await this.conversationsService.update(organizationId, conversation.id, {
        messageCount: { increment: 1 },
      });

      // 4. Retornar stream simulado
      const stream = new PassThrough();
      stream.write(`event: conversation_id\ndata: "${conversation.id}"\n\n`);

      // Simular evento de token para consistencia en frontend
      const tokenEvent = { type: 'token', content: userMessage };
      stream.write(`data: ${JSON.stringify(tokenEvent)}\n\n`);

      // Simular evento finalización (opcional, pero buena práctica)
      // stream.write(`event: done\ndata: "[DONE]"\n\n`);

      stream.end();
      return stream;
    }

    // 4.1.5 LISTA NEGRA (External conversation): ver la rama equivalente de `execute()`.
    if (
      conversation.endUserId &&
      !userId &&
      (await this.endUsersService.isBlockedById(conversation.endUserId))
    ) {
      this.logger.log(`Contacto bloqueado en la conversación ${conversation.id}. No se responde.`);

      await this.executionsService.updateStatus(execution.id, ExecutionStatus.COMPLETED, {
        result: {
          messages: [],
          skipped: 'blocked',
          conversationId: conversation.id,
        },
        cost: 0,
        tokensUsed: 0,
      });

      const stream = new PassThrough();
      stream.write(`event: conversation_id\ndata: "${conversation.id}"\n\n`);
      stream.end();
      return stream;
    }

    // 4.2 HITL LOCK (External conversation): guardar mensaje y detener respuesta de IA
    if (conversation.isHumanInTheLoop && conversation.endUserId && !userId) {
      this.logger.log(
        `HITL active for external conversation ${conversation.id}. Skipping AI stream response.`,
      );

      await this.conversationsService.addMessage(conversation.id, ChatRole.USER, userMessage);

      await this.executionsService.updateStatus(execution.id, ExecutionStatus.COMPLETED, {
        result: {
          messages: [],
          // Ver la rama equivalente de `execute()`: marca el silencio como deliberado.
          skipped: 'hitl',
          conversationId: conversation.id,
        },
        cost: 0,
        tokensUsed: 0,
      });

      await this.conversationsService.update(organizationId, conversation.id, {
        messageCount: { increment: 1 },
      });

      const stream = new PassThrough();
      stream.write(`event: conversation_id\ndata: "${conversation.id}"\n\n`);
      stream.end();
      return stream;
    }

    const messageHistory = await this.conversationsService.getMessageHistory(conversation.id);

    await this.conversationsService.addMessage(conversation.id, ChatRole.USER, userMessage);

    // 5. EJECUTAR STREAM
    try {
      const { historyForPayload, activeSummary } = await this.prepareHistoryForPayload(
        conversation.id,
        await this.resolveEffectiveMaxTokens(workflow),
        messageHistory,
        userMessage,
      );
      const compactionContext = { activeSummary };

      const payload = await this.buildAgentPayload(
        workflow,
        conversation,
        userMessage,
        userId ?? endUserId,
        channel,
        historyForPayload,
        compactionContext.activeSummary,
        metadataString(metadata, 'whatsAppConfigId'),
      );

      this.logger.debug(`Llamando al AgentsService (Stream)`);
      const stream = await this.agentsService.executeStream(payload);

      // 6. FILTRAR Y MONITORIZAR STREAM
      // Devolvemos el stream filtrado al cliente, pero monitorizamos el raw internamente
      return this.handleStreamFilteringAndMonitoring(
        stream,
        execution,
        conversation,
        workflow,
        organizationId,
      );
    } catch (error) {
      this.logger.error(
        `Error iniciando stream ${execution.id}: ${(error as Error).message}`,
        (error as Error).stack,
      );

      await this.executionsService.updateStatus(execution.id, ExecutionStatus.FAILED, {
        error: (error as Error).message,
        errorStack: (error as Error).stack,
      });

      throw error;
    }
  }

  /**
   * Maneja el filtrado del stream para el cliente y la monitorización interna para efectos secundarios
   */
  private handleStreamFilteringAndMonitoring(
    rawStream: NodeJS.ReadableStream,
    execution: Pick<Execution, 'id'>,
    conversation: Conversation,
    workflow: WorkflowForPayload,
    organizationId: string,
  ): Readable {
    // highWaterMark: 0 deshabilita el buffer interno para que cada token se envíe inmediatamente
    const clientStream = new PassThrough({ highWaterMark: 0 });

    // 0. ENVIAR CONVERSATION ID Y EXECUTION ID AL INICIO (Eventos custom)
    // execution_id: para que el caller pueda consultar el detalle completo de esta
    // ejecución (GET /admin/workflows/test-executions/:id) apenas termine el stream,
    // sin tener que adivinarlo ni ir a buscarlo a otro lado.
    clientStream.write(`event: conversation_id\ndata: "${conversation.id}"\n\n`);
    clientStream.write(`event: execution_id\ndata: "${execution.id}"\n\n`);

    // Configurar un heartbeat para mantener la conexión viva
    const keepAliveInterval = setInterval(() => {
      clientStream.write(': keep-alive\n\n');
    }, 15000);

    let metadataEvent: ExecutionMetadataDto | null = null;
    let assistantMessageBuilder = '';
    // El agente puede reportar una falla (p. ej. grafo que no compila) como un evento
    // `data` normal en vez de cortar el stream — el stream sigue y termina por
    // `rawStream.on('end', ...)` como si nada. Sin capturar esto acá, la ejecución
    // quedaba COMPLETED con respuesta vacía y costo $0 aunque el agente haya reventado.
    let agentErrorContent: string | null = null;

    // gRPC data events emit decoded proto objects — no SSE parsing needed
    rawStream.on('data', (event: { type?: string; content?: unknown; metadata?: string }) => {
      if (event.type === 'token') {
        clientStream.write(`data: ${JSON.stringify(event.content)}\n\n`);
        assistantMessageBuilder += toText(event.content);
      } else if (event.type === 'metadata') {
        metadataEvent = event.metadata ? JSON.parse(event.metadata) : null;
        // Bloqueo de seguridad sin respuesta: el mensaje configurado sale como la respuesta
        // (llega antes del cierre, así que se guarda y se cobra igual que en `execute`).
        if (metadataEvent?.content_blocked?.blocked && !assistantMessageBuilder.trim()) {
          const blockedMessage = resolveContentBlockedMessage(workflow.config);
          clientStream.write(`data: ${JSON.stringify(blockedMessage)}\n\n`);
          assistantMessageBuilder = blockedMessage;
        }
      } else if (event.type === 'error') {
        agentErrorContent =
          typeof event.content === 'string' ? event.content : JSON.stringify(event.content);
        this.logger.error(`[${execution.id}] Agent stream error: ${toText(event.content)}`);
        // Sin este evento el cliente solo ve el stream cerrarse sin tokens: ni respuesta
        // ni error. El detalle (puede traer nombres de nodos, modelos o el mensaje del
        // proveedor) se queda en la ejecución; este stream también lo consumen clientes
        // externos por API key, así que al cliente le llega un mensaje genérico.
        clientStream.write(
          `event: error\ndata: ${JSON.stringify({
            message: 'El agente no pudo generar una respuesta.',
            errorCode: ErrorCode.EXECUTION_FAILED,
          })}\n\n`,
        );
      }
      // tool_start, tool_end, end: consumed silently
    });

    rawStream.on('error', (err: Error) => {
      clearInterval(keepAliveInterval);
      this.logger.error(`[${execution.id}] gRPC stream error: ${err.message}`, err.stack);
      void this.executionsService.updateStatus(execution.id, ExecutionStatus.FAILED, {
        error: err.message,
        errorStack: err.stack,
      });
      clientStream.destroy(err);
    });

    /** Guarda la respuesta del asistente con las imágenes de catálogo que pidió el agente. */
    const saveAssistantMessage = async () => {
      // El stream es del panel: nunca hay botones, pero el bloque `[[opciones: …]]`
      // tampoco debe quedar crudo en el historial. Las imágenes sí: el panel las muestra.
      const images = await this.resolveOutboundImages(
        organizationId,
        workflow.id,
        metadataEvent?.outbound_images_json,
      );
      const message = await this.conversationsService.addMessage(
        conversation.id,
        ChatRole.ASSISTANT,
        resolveAssistantOutput(assistantMessageBuilder, { interactiveAllowed: false }).content,
        images.length > 0 ? { images: images as unknown as Prisma.InputJsonArray } : undefined,
      );
      return { id: message.id, images };
    };

    rawStream.on('end', () => {
      // Limpiar el heartbeat al finalizar
      clearInterval(keepAliveInterval);

      void (async () => {
        // Con imágenes, el mensaje se guarda ANTES de cerrar: el panel necesita su id real para
        // pedirlas (`/conversations/:id/messages/:messageId/images/:i`) y así las pinta en el
        // mensaje que ya tiene en pantalla, sin volver a pedir la conversación (eso remonta los
        // mensajes y los re-anima). Solo esos turnos esperan el guardado; los demás cierran ya.
        let assistantMessageSaved = false;
        const outboundImages = metadataEvent?.outbound_images_json?.trim();
        if (assistantMessageBuilder && outboundImages && outboundImages !== '[]') {
          try {
            const saved = await saveAssistantMessage();
            assistantMessageSaved = true;
            if (saved.images.length > 0) {
              clientStream.write(
                `event: images\ndata: ${JSON.stringify({
                  conversationId: conversation.id,
                  messageId: saved.id,
                  images: saved.images.map((image) => ({ caption: image.caption })),
                })}\n\n`,
              );
            }
          } catch (error) {
            // Se reintenta abajo como cualquier turno; el panel las verá al recargar.
            this.logger.error(
              `Error guardando el mensaje con imágenes de ${execution.id}: ${(error as Error).message}`,
            );
          }
        }

        // Cerrar el stream del cliente para que el front reciba el fin de la respuesta
        // (reader done). El post-procesamiento (costos, créditos, estadísticas) continúa
        // en background y no escribe al cliente.
        clientStream.end();

        this.logger.log(`Stream finalizado para ejecución ${execution.id}`);

        try {
          // (Ya procesamos el contenido en el transformer, no necesitamos re-parsear fullContent)

          // 2. Procesar finalización
          if (!metadataEvent) {
            this.logger.warn(`No se recibió metadata event en stream ${execution.id}`);
          }

          const humanHandoffRequested = metadataEvent?.human_handoff_requested;

          const usageByModel = metadataEvent?.usage_by_model ?? {};
          const totalTokens = metadataEvent?.total_tokens ?? 0;
          let costUSD = 0;
          const costBreakdown: CostBreakdownEntry[] = [];

          // 3. Calcular Costos
          if (Object.keys(usageByModel).length > 0) {
            try {
              const calculations = await this.llmModelsService.calculateCostBatch(
                toTokenUsageByModel(usageByModel),
              );
              for (const calc of calculations) {
                costUSD += calc.totalCost;
                costBreakdown.push(costBreakdownEntry(calc));
              }
            } catch (e) {
              this.logger.error(`Error calculando costos stream: ${(e as Error).message}`);
            }
          } else {
            // Fallback: usar tokens totales con modelo por defecto
            const inputTokens = metadataEvent?.input_tokens ?? 0;
            const outputTokens = metadataEvent?.output_tokens ?? 0;
            // Sin usage_by_model el motor no reporta un modelo único: se costea con el
            // modelo principal del workflow (ver `fallbackCostModel`).
            const modelUsed = this.fallbackCostModel(workflow.config);

            if (totalTokens > 0) {
              try {
                const costCalculation = await this.llmModelsService.calculateCost(modelUsed, {
                  inputTokens,
                  outputTokens,
                  totalTokens,
                });
                costUSD = costCalculation.totalCost;
                costBreakdown.push(costBreakdownEntry(costCalculation));
              } catch (error) {
                this.logger.error(
                  `Error calculando costo stream para modelo ${modelUsed}: ${(error as Error).message}`,
                );
              }
            }
          }

          // 4. Guardar mensaje asistente (si no se guardó ya arriba por traer imágenes)
          if (assistantMessageBuilder && !assistantMessageSaved) {
            await saveAssistantMessage();
          }

          // 4b. Persistir el estado del workflow (ya filtrado por el servicer vía persist_variables)
          await this.persistConversationVariables(
            conversation,
            metadataEvent?.variables_json,
            organizationId,
          );

          // 5. Actualizar Ejecución
          // Si el agente reportó error (ver `agentErrorContent` arriba), esto NO fue un
          // éxito aunque el stream haya cerrado limpio — se marca FAILED con el mensaje
          // real en vez de COMPLETED con una respuesta vacía.
          await this.executionsService.updateStatus(
            execution.id,
            agentErrorContent ? ExecutionStatus.FAILED : ExecutionStatus.COMPLETED,
            {
              result: {
                messages: [{ role: ChatRole.ASSISTANT, content: assistantMessageBuilder }],
                conversationId: conversation.id,
              },
              cost: costUSD,
              tokensUsed: totalTokens,
              ...(agentErrorContent ? { error: agentErrorContent } : {}),
              ...(metadataEvent?.content_blocked?.blocked && {
                contentBlocked: true,
                contentBlockReason: metadataEvent.content_blocked.reason,
              }),
            },
          );

          if (agentErrorContent?.startsWith(AgentLlmFailedException.PREFIX)) {
            await this.flagModelFailure(organizationId, conversation.id, workflow.isInternal);
          }

          // 6. Actualizar Conversación (stats)
          // Las conversaciones de workflows internos se crean con `isInternalWorkflow: true`
          // (findOrCreateConversation más arriba), y `ConversationsService.update()` filtra
          // `isInternalWorkflow: false` a propósito (es el ownership check: sin él, un cliente
          // podría tocar la conversación de un workflow interno que ni ve). Llamarlo aquí sin
          // este guard tira un `NotFoundException` en cada ejecución de prueba desde el panel
          // de admin — inofensivo (está atrapado abajo) pero ruidoso, y las stats de una
          // conversación de prueba no le sirven a nadie de todos modos.
          if (!workflow.isInternal) {
            try {
              await this.conversationsService.update(organizationId, conversation.id, {
                messageCount: { increment: assistantMessageBuilder ? 2 : 1 },
                lastMessageAt: new Date(),
                ...(totalTokens > 0 ? { totalTokens: { increment: totalTokens } } : {}),
                ...(costUSD > 0 ? { totalCost: { increment: costUSD } } : {}),
              });
            } catch (nonCriticalConversationError) {
              this.logger.error(
                `Non-critical post-stream conversation update failed for ${execution.id}: ${(nonCriticalConversationError as Error).message}`,
                (nonCriticalConversationError as Error).stack,
              );
            }
          }

          // 7. Descontar Créditos (workflows internos no gastan saldo)
          if (!workflow.isInternal) {
            try {
              await this.creditsService.deductCredits(
                organizationId,
                execution.id,
                workflow.id,
                workflow.category,
                workflow.name,
                costUSD,
                {
                  input_tokens: metadataEvent?.input_tokens ?? 0,
                  output_tokens: metadataEvent?.output_tokens ?? 0,
                  total_tokens: totalTokens,
                  usage_by_model: usageByModel,
                  cost_breakdown: costBreakdown,
                  execution_time_ms: metadataEvent?.execution_time_ms ?? 0,
                },
              );
            } catch (nonCriticalCreditsError) {
              this.logger.error(
                `Non-critical post-stream credits deduction failed for ${execution.id}: ${(nonCriticalCreditsError as Error).message}`,
                (nonCriticalCreditsError as Error).stack,
              );
            }
          }

          if (humanHandoffRequested?.requested) {
            try {
              await this.conversationsService.requestHumanIntervention(
                organizationId,
                conversation.id,
                humanHandoffRequested.reason,
              );
            } catch (nonCriticalHitlError) {
              this.logger.error(
                `Non-critical post-stream HITL activation failed for ${execution.id}: ${(nonCriticalHitlError as Error).message}`,
                (nonCriticalHitlError as Error).stack,
              );
            }
          }

          this.logger.log(
            `Post-stream processing completed for ${execution.id}. Cost: $${costUSD}`,
          );
        } catch (criticalError) {
          try {
            await this.executionsService.updateStatus(execution.id, ExecutionStatus.FAILED, {
              error: (criticalError as Error).message,
              errorStack: (criticalError as Error).stack,
            });
          } catch (statusError) {
            this.logger.error(
              `Failed to mark post-stream critical failure for ${execution.id}: ${(statusError as Error).message}`,
              (statusError as Error).stack,
            );
          }

          this.logger.error(
            `Critical post-stream processing error ${execution.id}: ${(criticalError as Error).message}`,
            (criticalError as Error).stack,
          );
        }
      })();
    });

    return clientStream;
  }

  //==========================================================
  // Metodos Auxiliares
  //==========================================================
  /**
   * Construye el payload completo para el servicio de agents
   *
   * @param workflow - Workflow con todas las relaciones
   * @param conversation - Conversación actual
   * @param userMessage - Mensaje del usuario
   * @param userId - ID del usuario (interno o externo)
   * @param channel - Canal de origen
   * @param messageHistory - Historial de mensajes previo (sin incluir el mensaje actual)
   * @returns Payload listo para enviar al AgentsService
   */
  /**
   * Las imágenes de catálogo que pidió el agente, ya validadas contra la base (ver
   * `DatasetImagesService.resolveOutbound`). Un fallo aquí nunca tumba la respuesta: el cliente
   * recibe el texto sin imágenes y queda en el log.
   */
  private async resolveOutboundImages(
    organizationId: string,
    workflowId: string,
    raw: string | undefined,
  ): Promise<MessageImage[]> {
    if (!raw || raw === '[]') return [];

    try {
      return await this.datasetImagesService.resolveOutbound(
        organizationId,
        workflowId,
        JSON.parse(raw) as unknown,
      );
    } catch (error) {
      this.logger.error(
        `No se pudieron resolver las imágenes del workflow ${workflowId}: ${(error as Error).message}`,
      );
      return [];
    }
  }

  /**
   * Lo que necesita `send_bulk_whatsapp` para pedir la imagen de una plantilla al enviarla. `null`
   * si no se puede firmar el token: se ofrecen las demás plantillas y queda en el log.
   */
  private async templateImageAccess(
    workflow: Pick<WorkflowForPayload, 'id' | 'organizationId' | 'timeout'>,
    whatsAppConfigId: string,
  ): Promise<{ config: Record<string, unknown>; credentials: Record<string, unknown> } | null> {
    try {
      const [accessToken, hasCatalogImages] = await Promise.all([
        this.templateImageTokenService.sign(
          {
            organizationId: workflow.organizationId,
            workflowId: workflow.id,
            whatsAppConfigId,
          },
          workflow.timeout ?? 300,
        ),
        this.datasetImagesService.hasCatalogImages(workflow.organizationId, workflow.id),
      ]);
      return {
        config: {
          api_base: this.configService.get<string>('GATEWAY_INTERNAL_URL', ''),
          catalog_images: hasCatalogImages,
        },
        credentials: { access_token: accessToken },
      };
    } catch (error) {
      this.logger.error(
        `No se pudo dar acceso a las imágenes de plantillas del workflow ${workflow.id}; se omiten: ` +
          (error as Error).message,
      );
      return null;
    }
  }

  private async buildAgentPayload(
    workflow: WorkflowForPayload,
    conversation: Conversation,
    userMessage: string,
    userId?: string,
    channel = 'api',
    messageHistory: { role: string; content?: string | null }[] = [],
    activeSummary?: string | null,
    whatsAppConfigId?: string,
    // Datos del canal para este turno (p.ej. {client_number}). Se exponen en
    // user_metadata (→ {{context.user_metadata.*}} en el motor).
    channelContext?: Record<string, unknown>,
    // Solo cuando el turno lo despertó un evento programado.
    eventTurn?: EventTurnContext,
  ) {
    // 1. Extraer nueva estructura unificada de config
    // JSON libre del workflow; el validador ya comprobó graph y agents al guardarlo.
    const config = (workflow.config ?? {}) as {
      graph?: Record<string, unknown>;
      agents?: Record<string, unknown>;
    };
    // Siempre un pipeline. Sin `graph`, el motor responde con un error claro.
    const graphConfig = config.graph ?? {};
    const agentsConfig = config.agents ?? {};

    // 2. Construir tool_instances con UUIDs como keys
    const toolInstances: Record<string, AgentToolInstance> = {};

    // Obtener las credenciales descifradas de manera segura
    const credentialsMap = await this.toolsService.populateDecryptedCredentials(
      workflow.tenantTools,
    );

    // Funciones del catálogo por tool, para respetar las obligatorias (`isRequired`) también
    // cuando un agente define su propia lista de funciones.
    const catalogFunctionsByTool = new Map(
      workflow.tenantTools.map((tenantTool) => [tenantTool.id, tenantTool.toolCatalog.functions]),
    );

    for (const tenantTool of workflow.tenantTools) {
      const toolId = tenantTool.id; // UUID del TenantTool
      const toolName = tenantTool.toolCatalog.toolName;

      // Construir instancia completa
      toolInstances[toolId] = {
        tool_name: toolName,
        display_name: tenantTool.displayName,
        // Json de Prisma: la config de una tool siempre se guarda como objeto.
        config: (tenantTool.config ?? {}) as Record<string, unknown>,
        // Priorizar el RBAC a nivel de auth (allowedFunctions). Las obligatorias van siempre,
        // también en tools creadas antes de la regla (ver REQUIRED_TOOL_FUNCTIONS).
        enabled_functions: withRequiredFunctions(
          tenantTool.toolCatalog.functions,
          (tenantTool.allowedFunctions as string[] | null) ??
            tenantTool.toolCatalog.functions.map((fn) => fn.functionName),
        ),
        credentials: credentialsMap[toolId] ?? undefined,
      };

      // Enriquecer send_bulk_whatsapp con config del sistema (el modelo nunca elige el remitente)
      if (toolName === 'send_bulk_whatsapp') {
        // Los números de este workflow se consultan EN VIVO — no desde una foto guardada en
        // TenantTool.config (`whatsapp_config_id`, que ya no se lee acá). Esa foto solo se
        // llenaba al enlazar el workflow por primera vez y nunca se actualizaba después: un
        // número agregado más tarde quedaba invisible para la tool hasta volver a enlazar, y
        // no había forma de hacerlo desde la UI. Con la relación real (`defaultWorkflowId`)
        // agregar o quitar un número se refleja solo, sin tocar nada en Integraciones.
        const configuredNumbers = await this.prisma.whatsAppConfig.findMany({
          where: {
            organizationId: workflow.organizationId,
            deletedAt: null,
            isActive: true,
            // Un número sin aprobar no envía: saldría con la llave global de YCloud hablando en
            // nombre de un negocio que no se ha verificado que sea de esta organización.
            approvedAt: { not: null },
            defaultWorkflowId: workflow.id,
          },
          select: { id: true, isDefaultForOutbound: true },
        });
        const configuredIds = configuredNumbers.map((n) => n.id);

        let configId: string | undefined;
        if (
          whatsAppConfigId &&
          (configuredIds.length === 0 || configuredIds.includes(whatsAppConfigId))
        ) {
          configId = whatsAppConfigId;
        } else if (configuredIds.length === 1) {
          configId = configuredIds[0];
        } else if (configuredIds.length > 1 && channel != ConversationChannel.WHATSAPP) {
          // Por WhatsApp el número que recibió el mensaje siempre gana (rama de arriba); esto
          // solo resuelve el caso donde nunca hubo un número de origen que desambiguara solo
          // (API, Messenger). `isDefaultForOutbound` se marca desde la página del workflow, en
          // la tarjeta de cada número (WhatsappConfigService.updateConfig); sin ninguno
          // marcado, cae al primero — mismo comportamiento que antes de que existiera esta
          // opción.
          const preferred = configuredNumbers.find((n) => n.isDefaultForOutbound)?.id;
          configId = preferred ?? configuredIds[0];
        } else if (configuredIds.length > 1) {
          this.logger.warn(
            `send_bulk_whatsapp tool ${toolId}: ${configuredIds.length} numbers configured for workflow ${workflow.id} and no matching execution whatsAppConfigId to disambiguate`,
          );
        }

        if (configId) {
          const wac = await this.prisma.whatsAppConfig.findFirst({
            // `configId` puede venir de la metadata de la ejecución: se vuelve a exigir aprobado.
            where: {
              id: configId,
              organizationId: workflow.organizationId,
              deletedAt: null,
              approvedAt: { not: null },
            },
            include: { templates: { where: { isActive: true, ...SENDABLE_TEMPLATE_WHERE } } },
          });

          if (wac) {
            const imageAccess = wac.templates.some((tpl) => tpl.headerFormat === 'IMAGE')
              ? await this.templateImageAccess(workflow, wac.id)
              : null;
            const availableTemplates: Record<string, unknown> = {};
            for (const tpl of wac.templates) {
              // Con `name`, `body`, `variables` y `header_format` la tool se describe sola en cada
              // ejecución: el agente sabe qué texto manda, qué campos llena y si lleva imagen, sin
              // copiarlo en el system prompt, que se quedaría viejo al editar la plantilla.
              //
              // La imagen se pide al gateway al momento de enviar (`TemplateHeaderImageController`).
              // Sin token para pedirla, se omiten solo esas plantillas: el resto del workflow sigue.
              const hasImage = tpl.headerFormat === 'IMAGE';
              if (hasImage && !imageAccess) continue;
              availableTemplates[tpl.id] = {
                name: tpl.name,
                language: tpl.language,
                body: tpl.body,
                variables: tpl.variables,
                // `NAMED`: la tool manda cada valor con el nombre de su variable (`parameter_name`).
                parameter_format: tpl.parameterFormat ?? 'POSITIONAL',
                ...(hasImage && { header_format: 'IMAGE' }),
              };
            }
            // Meta no manda su credencial por env var global como YCloud: vive por número
            // en `sessionData` (igual que MetaTransporter.accessTokenOf/phoneNumberIdOf).
            // El token se guarda cifrado con KMS; se descifra aquí para armar la config de la tool.
            const sessionData = ((await this.secretFieldsCipher.decryptFields(
              wac.sessionData,
              WHATSAPP_SESSION_SECRET_FIELDS,
              whatsappSessionContext(wac.id),
            )) ?? {}) as {
              phoneNumberId?: string;
              accessToken?: string;
            };
            toolInstances[toolId].config = {
              ...toolInstances[toolId].config,
              provider: wac.provider,
              from_number: wac.phoneNumber,
              api_key: process.env.Y_CLOUD_API_KEY,
              phone_number_id: sessionData.phoneNumberId,
              access_token: sessionData.accessToken,
              available_templates: availableTemplates,
              ...(imageAccess?.config ?? {}),
            };
            if (imageAccess) toolInstances[toolId].credentials = imageAccess.credentials;
          } else {
            this.logger.warn(
              `send_bulk_whatsapp tool ${toolId}: whatsAppConfigId ${configId} not found`,
            );
          }
        } else {
          this.logger.warn(
            `send_bulk_whatsapp tool ${toolId}: no whatsapp_config_id in TenantTool.config or execution metadata`,
          );
        }
      }

      // Enriquecer la tool de datasets con el SCHEMA del catálogo y su credencial de consulta.
      //
      // Viaja el schema (30 columnas como mucho) y no las filas, que llegan a decenas de miles: con
      // él la tool arma su firma tipada sin ida y vuelta, y las filas las pide al Gateway en tiempo
      // de llamada. De paso el dato queda vivo — si el cliente corrige un precio, el siguiente
      // mensaje ya lo usa.
      if (toolName === 'dataset') {
        const datasetId = (tenantTool.config as { dataset_id?: string } | null)?.dataset_id;

        if (datasetId) {
          const dataset = await this.prisma.dataset.findFirst({
            where: {
              id: datasetId,
              organizationId: workflow.organizationId,
              deletedAt: null,
            },
            select: { id: true, name: true, description: true, fields: true },
          });

          if (dataset) {
            // Se proyecta en vez de mandar el field completo: `formula` es la lógica de márgenes
            // del cliente y no le sirve de nada a la tool —que solo necesita saber que la columna
            // es un número—, así que no tiene por qué salir del Gateway ni acabar en los registros
            // de lo que se le envía al servicio de agentes.
            const fields = (dataset.fields as unknown as (DatasetField & { deletedAt?: string })[])
              .filter((field) => !field?.deletedAt)
              .map((field) => ({
                key: field.key,
                label: field.label,
                type: field.type,
                ...(field.options ? { options: field.options } : {}),
              }));

            toolInstances[toolId].config = {
              ...toolInstances[toolId].config,
              dataset_id: dataset.id,
              dataset_name: dataset.name,
              dataset_description: dataset.description ?? '',
              fields,
              api_base: this.configService.get<string>('GATEWAY_INTERNAL_URL', ''),
              // En un turno de evento lo único que sale es lo que se entrega en `responder_evento`:
              // la tool que manda imágenes tras la respuesta prometería una que nunca se envía.
              can_send_images: !eventTurn,
            };

            // El token va por `credentials` para que la redacción de logs ya existente lo tape.
            toolInstances[toolId].credentials = {
              access_token: await this.datasetTokenService.sign(
                {
                  organizationId: workflow.organizationId,
                  datasetId: dataset.id,
                  workflowId: workflow.id,
                },
                workflow.timeout ?? 300,
              ),
            };
          } else {
            this.logger.warn(
              `dataset tool ${toolId}: dataset ${datasetId} no encontrado o borrado`,
            );
          }
        } else {
          this.logger.warn(`dataset tool ${toolId}: falta dataset_id en TenantTool.config`);
        }
      }

      // Enriquecer la tool de human_handoff con el token que le permite a
      // `activate_human_intervention` (la variante determinista, invocada desde un nodo `tool`
      // del graph, sin pasar por el LLM) activar HITL en ESTA conversación y ninguna otra.
      if (toolName === 'human_handoff') {
        toolInstances[toolId].config = {
          ...toolInstances[toolId].config,
          api_base: this.configService.get<string>('GATEWAY_INTERNAL_URL', ''),
        };

        // El token va por `credentials`, igual que dataset, para que la redacción de logs ya
        // existente lo tape.
        toolInstances[toolId].credentials = {
          access_token: await this.interventionTokenService.sign(
            {
              organizationId: workflow.organizationId,
              conversationId: conversation.id,
              workflowId: workflow.id,
            },
            workflow.timeout ?? 300,
          ),
        };
      }
    }

    // Enriquecer la tool de eventos programados: token con alcance a ESTA conversación, URL del
    // gateway y el bloque de eventos pendientes que el motor pega al system prompt (el historial no
    // guarda las llamadas a tools, así que sin él el agente no sabría qué programó).
    for (const tenantTool of workflow.tenantTools) {
      if (tenantTool.toolCatalog.toolName !== SCHEDULED_EVENTS_TOOL_NAME) continue;

      const enrichment = await this.scheduledEventsContext.buildToolEnrichment({
        organizationId: workflow.organizationId,
        workflowId: workflow.id,
        conversationId: conversation.id,
        timezone: resolveTimezone(workflow.organization?.timezone, workflow.timezone),
        workflowTimeoutSeconds: workflow.timeout ?? 300,
        eventTurn,
      });

      if (enrichment) {
        toolInstances[tenantTool.id].config = {
          ...toolInstances[tenantTool.id].config,
          ...enrichment.config,
        };
        toolInstances[tenantTool.id].credentials = enrichment.credentials;
      }
    }

    // 3. Filtrar tool_instances por agente según su configuración
    const agentToolInstances: Record<string, Record<string, AgentToolInstance>> = {};

    for (const [agentName, agentConfig] of Object.entries(agentsConfig)) {
      const agentTools =
        (agentConfig as { tools?: (string | { id?: string; functions?: string[] })[] }).tools ?? [];
      const filtered: Record<string, AgentToolInstance> = {};

      for (const tool of agentTools) {
        if (typeof tool === 'string') {
          // Formato simple: UUID completo sin restricciones
          if (toolInstances[tool]) {
            filtered[tool] = toolInstances[tool];
          }
        } else if (typeof tool === 'object' && tool.id) {
          // Formato granular: {id, functions} - override funciones permitidas
          if (toolInstances[tool.id]) {
            filtered[tool.id] = {
              ...toolInstances[tool.id],
              // Override con restricciones específicas del agente, sin quitar las obligatorias.
              enabled_functions: tool.functions
                ? withRequiredFunctions(catalogFunctionsByTool.get(tool.id) ?? [], tool.functions)
                : tool.functions,
            };
          }
        }
      }

      agentToolInstances[agentName] = filtered;

      // Validar: si el agente tiene tools configurados pero ninguno válido
      if (agentTools.length > 0 && Object.keys(filtered).length === 0) {
        this.logger.warn(
          `Agent "${agentName}" tiene tools configurados pero ninguno es válido. ` +
            `Tools configurados: ${JSON.stringify(agentTools)}`,
        );
      }
    }

    // 4. Limpiar agents_config - remover campo 'tools' (redundante, ya está en agent_tool_instances)
    //    y agregar el proveedor de cada modelo, que el motor usa para elegir el conector.
    const agentsWithoutTools: Record<string, unknown> = {};
    for (const [agentName, agentConfig] of Object.entries(agentsConfig)) {
      const { tools: _tools, ...configWithoutTools } = agentConfig as Record<string, unknown>;
      agentsWithoutTools[agentName] = configWithoutTools;
    }
    const cleanedAgentsConfig = withModelCatalog(
      agentsWithoutTools,
      await this.resolveModelCatalog(workflow.id, workflow.config),
    );

    // 5. Determinar tipo de usuario
    const userType = conversation.userId ? UserType.INTERNAL : UserType.EXTERNAL;
    const finalUserId = conversation.userId ?? conversation.endUserId ?? 'anonymous';

    // 6.1 Si existe compactación activa, inyectar resumen como contexto controlado.
    // El recorte de ventana se realiza fuera de este método para evitar doble transformación.
    // Fallback defensivo: cubre llamadas directas a buildAgentPayload sin contexto de compactación.
    const resolvedActiveSummary =
      activeSummary ??
      (await this.conversationsService.getActiveCompactionSummary(conversation.id));
    const safeRecentHistory =
      messageHistory.length > 0 &&
      ['assistant', 'ai'].includes(String(messageHistory[0]?.role ?? '').toLowerCase())
        ? messageHistory.slice(1)
        : messageHistory;

    const composedHistory = resolvedActiveSummary
      ? [
          {
            role: 'user',
            content:
              '[INTERNAL MEMORY CONTEXT - NOT A NEW USER REQUEST]\n' +
              'Use this only as background context:\n\n' +
              resolvedActiveSummary,
          },
          {
            role: 'assistant',
            content: 'Memory context loaded.',
          },
          ...safeRecentHistory,
        ]
      : messageHistory;

    // Variables persistidas de la conversación (las usa el workflow para recordar estado entre
    // mensajes). El Gateway es agnóstico: solo reenvía el blob tal cual lo guardó.
    const persistedVariables = (conversation.metadata as Record<string, unknown>)?.variables ?? {};

    // 7. Construir el payload final
    const payload = {
      // Identificación (OBLIGATORIOS)
      tenant_id: workflow.organizationId,
      workflow_id: workflow.id,
      conversation_id: conversation.id,
      user_type: userType,
      user_id: finalUserId,
      channel,
      user_message: userMessage,

      // Nueva estructura unificada
      graph_config: graphConfig,
      agents_config: cleanedAgentsConfig, // ← Sin campo 'tools'
      agent_tool_instances: agentToolInstances,

      // Historial y metadata
      // El rol viene del enum de la base (en mayúsculas); el motor lo pasa a minúsculas.
      message_history: composedHistory as MessageHistoryDto[],
      // Alimenta `build_time_context` en apps/agents, que le dice al LLM qué hora es.
      // Antes iba 'UTC' fijo porque `workflows.timezone` traía ese default y nadie lo
      // cambiaba: los agentes respondían con seis horas de desfase a cualquier
      // pregunta de horarios o de agenda.
      timezone: resolveTimezone(workflow.organization?.timezone, workflow.timezone),
      user_metadata: {
        variables: persistedVariables,
        // Contexto del canal accesible vía {{context.user_metadata.*}} en el motor
        ...(channelContext ?? {}),
      },
    };

    // Sanitizar payload para logging (remover credenciales)
    const sanitizedPayload = {
      ...payload,
      agent_tool_instances: Object.fromEntries(
        Object.entries(payload.agent_tool_instances).map(([agentName, tools]) => [
          agentName,
          Object.fromEntries(
            Object.entries(tools).map(([toolId, toolConfig]) => [
              toolId,
              {
                ...toolConfig,
                credentials: toolConfig.credentials ? '[REDACTED]' : undefined,
              },
            ]),
          ),
        ]),
      ),
    };

    this.logger.debug(
      `Payload construido para workflow ${workflow.id}:`,
      JSON.stringify(sanitizedPayload, null, 2),
    );

    return payload;
  }

  /** Lectura fresca de `isHumanInTheLoop`: la conversación en memoria es de antes de ejecutar. */
  private async isConversationIntervened(conversationId: string): Promise<boolean> {
    const current = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      select: { isHumanInTheLoop: true },
    });
    return current?.isHumanInTheLoop === true;
  }

  /**
   * Guarda el estado del workflow en Conversation.metadata.variables.
   *
   * El Gateway es 100% agnóstico: `variablesJson` ya viene filtrado por el servicer (solo las
   * claves que el workflow declaró en `persist_variables`). Aquí no se conoce ni filtra ningún
   * nombre de variable — se guarda verbatim. Nunca debe romper la respuesta al usuario.
   */
  private async persistConversationVariables(
    conversation: { id: string; metadata?: unknown },
    variablesJson?: string,
    organizationId?: string,
  ): Promise<void> {
    if (!variablesJson) return;
    try {
      const vars = JSON.parse(variablesJson);
      await this.prisma.conversation.update({
        where: { id: conversation.id },
        data: {
          metadata: {
            ...((conversation.metadata as object) ?? {}),
            variables: vars,
          },
        },
      });

      // Señal genérica de la plataforma: cualquier workflow puede pedir seguimiento
      // humano dejando `requires_follow_up: true` en sus variables persistidas.
      // Se evalúa aquí porque es el único punto por el que pasan TODOS los canales.
      if (organizationId && vars?.[FOLLOW_UP_VARIABLE] === true) {
        await this.conversationsService.markNeedsFollowUp(
          organizationId,
          conversation.id,
          typeof vars[FOLLOW_UP_REASON_VARIABLE] === 'string'
            ? vars[FOLLOW_UP_REASON_VARIABLE]
            : undefined,
        );
      }
    } catch (e) {
      this.logger.warn(
        `Failed to persist conversation variables for ${conversation.id}: ${(e as Error).message}`,
      );
    }
  }

  /**
   * Proveedor y tope de salida de cada modelo del workflow, desde el catálogo.
   *
   * Nunca lanza, por la misma razón que `resolveEffectiveMaxTokens`: corre en la ruta de
   * ejecución. Un modelo sin datos viaja con proveedor vacío y el motor lo resuelve por su
   * cuenta (lo deduce del nombre o falla con un error explícito).
   */
  private async resolveModelCatalog(
    workflowId: string,
    config: unknown,
  ): Promise<Map<string, ConnectorModelInfo>> {
    try {
      const modelNames = collectConfiguredModels(config);
      const catalog = await this.llmModelsService.getConnectorInfo(modelNames);

      const missing = modelNames.filter((name) => !catalog.has(name));
      if (missing.length > 0) {
        this.logger.warn(
          `Workflow ${workflowId}: sin datos en el catálogo para ${missing.join(', ')}.`,
        );
      }
      return catalog;
    } catch (error) {
      this.logger.warn(
        `Workflow ${workflowId}: no se pudo consultar el catálogo de sus modelos. ` +
          `${error instanceof Error ? error.message : String(error)}`,
      );
      return new Map();
    }
  }

  /**
   * Deja listo el historial que se le manda al agente: compacta si toca, recorta si hay
   * resumen, y aplica el tope duro.
   *
   * Vive en un solo lugar porque `execute` y `executeStream` hacían exactamente lo mismo
   * con código duplicado, y arreglar uno y olvidar el otro era cuestión de tiempo.
   */
  /**
   * Cuánto historial cabe de verdad en esta ejecución.
   *
   * El valor configurado en el workflow lo escribió una persona y nada garantizaba que le
   * cupiera al modelo. Aquí se contrasta contra la ventana del modelo más chico que la
   * ejecución puede llegar a usar, y manda el menor de los dos.
   *
   * Nunca lanza: esto corre en la ruta de ejecución y un problema resolviendo ventanas no
   * puede tumbar la conversación de un cliente. Si algo falla se sigue con el valor
   * configurado, que es exactamente el comportamiento que había antes de esta guarda.
   */
  private async resolveEffectiveMaxTokens(workflow: {
    id: string;
    config: unknown;
    maxHistoryTokens: number;
  }): Promise<number> {
    try {
      const modelNames = collectConfiguredModels(workflow.config);
      const windows = await this.llmModelsService.getContextWindows(modelNames);

      const missing = modelNames.filter((name) => !windows.has(name));
      if (missing.length > 0) {
        // No restringe, pero deja rastro: un modelo que no resuelve es una config rota
        // o un modelo dado de baja, y en ambos casos alguien tiene que enterarse.
        this.logger.warn(
          `Workflow ${workflow.id}: sin ventana de contexto para ${missing.join(', ')}. ` +
            `Esos modelos no acotan el límite de historial.`,
        );
      }

      const budget = resolveContextWindowBudget({
        configuredMaxTokens: workflow.maxHistoryTokens,
        contextWindows: Array.from(windows, ([modelName, contextWindow]) => ({
          modelName,
          contextWindow,
        })),
        marginRatio: this.usableContextWindowRatio,
      });

      if (budget.boundBy === 'context-window') {
        this.logger.log(
          `Workflow ${workflow.id}: límite de historial recortado a ${budget.effectiveMaxTokens} ` +
            `por la ventana de ${budget.limitingModel} (configurado: ${workflow.maxHistoryTokens})`,
        );
      }

      return budget.effectiveMaxTokens;
    } catch (error) {
      this.logger.warn(
        `Workflow ${workflow.id}: no se pudo resolver la ventana de contexto, se usa el ` +
          `valor configurado. ${error instanceof Error ? error.message : String(error)}`,
      );
      return workflow.maxHistoryTokens;
    }
  }

  private async prepareHistoryForPayload(
    conversationId: string,
    maxHistoryTokens: number,
    messageHistory: { role: string; content?: string | null }[],
    userMessage: string,
  ): Promise<{
    historyForPayload: { role: string; content?: string | null }[];
    activeSummary: string | null;
  }> {
    const historyForCompaction = [...messageHistory, { role: 'user', content: userMessage }];

    const compactionContext = await this.compactConversationIfThresholdReached(
      conversationId,
      maxHistoryTokens,
      historyForCompaction,
    );

    const finalMessageHistory = compactionContext.compactionApplied
      ? await this.conversationsService.getMessageHistory(conversationId)
      : messageHistory;

    // Si hay resumen vigente —lo haya generado este turno o uno anterior— el historial se
    // recorta. Antes solo se recortaba cuando la compactación corría en ese turno, así que
    // el resto del tiempo se mandaba resumen + historial completo.
    let historyForPayload = compactionContext.activeSummary
      ? this.calculateAdaptiveRecentMessages(finalMessageHistory, maxHistoryTokens)
      : finalMessageHistory;

    const finalTokens = this.estimateMessageHistoryTokens(historyForPayload);
    if (finalTokens > maxHistoryTokens) {
      this.logger.warn(
        `CRITICAL: conversation ${conversationId} exceeded hard cap ` +
          `(${finalTokens}/${maxHistoryTokens} tokens) after all reduction strategies. ` +
          `Forcing minimum history window.`,
      );
      historyForPayload = historyForPayload.slice(-2);
    }

    return { historyForPayload, activeSummary: compactionContext.activeSummary };
  }

  /**
   * Compacta el historial si hace falta y devuelve el resumen que aplica.
   *
   * Devuelve `activeSummary` SIEMPRE que exista uno, haya compactado en este turno o no.
   * Antes solo lo devolvía cuando compactaba, y como `buildAgentPayload` inyecta el
   * resumen guardado de todos modos, en los turnos sin compactación se mandaba resumen
   * MÁS historial completo: más tokens que si nunca se hubiera compactado.
   */
  private async compactConversationIfThresholdReached(
    conversationId: string,
    maxHistoryTokens: number,
    messageHistory: { role: string; content?: string | null }[],
  ): Promise<{ compactionApplied: boolean; activeSummary: string | null }> {
    const historyTokens = this.estimateMessageHistoryTokens(messageHistory);
    const threshold = Math.floor(maxHistoryTokens * this.compactionThresholdRatio);

    if (historyTokens < threshold) {
      const active = await this.conversationsService.getActiveCompaction(conversationId);
      return { compactionApplied: false, activeSummary: active?.summary ?? null };
    }

    const acquired = await this.conversationsService.tryAcquireCompactionLock(conversationId);
    if (!acquired) {
      this.logger.debug(`Compaction lock busy for conversation ${conversationId}. Skipping.`);
      const active = await this.conversationsService.getActiveCompaction(conversationId);
      return { compactionApplied: false, activeSummary: active?.summary ?? null };
    }

    let existingSummary: string | null = null;

    try {
      const fullHistory = await this.conversationsService.getMessageHistoryWithIds(conversationId);
      const active = await this.conversationsService.getActiveCompaction(conversationId);
      existingSummary = active?.summary ?? null;

      // Solo lo que llegó después de la compactación anterior, y solo si ya hay un lote
      // que lo justifique. Antes se recalculaba desde el índice 0 en cada turno: una
      // llamada al LLM por mensaje, resumiendo casi siempre el mismo contenido.
      const selection = selectMessagesToArchive({
        fullHistory,
        sourceMessageToId: active?.sourceMessageToId,
        recentToKeep: this.recentMessagesToKeepWithSummary,
        minBatch: this.minMessagesToCompact,
      });

      if (selection.messages.length === 0) {
        this.logger.debug(
          `Nada nuevo que compactar en ${conversationId} (${selection.reason ?? 'sin motivo'})`,
        );
        return { compactionApplied: false, activeSummary: existingSummary };
      }

      const archivedMessages = selection.messages;
      const archivedTail = archivedMessages.slice(-this.maxArchivedMessagesForSummary);
      const composedSummary = await this.summarizeArchivedConversation(
        existingSummary,
        archivedTail.map((msg) => ({ role: msg.role, content: String(msg.content ?? '') })),
      );

      const estimatedAfter = Math.max(1, Math.floor(composedSummary.length / 4));
      const compressionRatio =
        historyTokens > 0 ? Number((estimatedAfter / historyTokens).toFixed(6)) : 1;

      await this.conversationsService.createAndActivateCompaction({
        conversationId,
        summary: composedSummary,
        sourceMessageFromId: archivedMessages[0]?.id,
        sourceMessageToId: archivedMessages[archivedMessages.length - 1]?.id,
        tokensBefore: historyTokens,
        tokensAfter: estimatedAfter,
        compressionRatio,
        modelUsed: this.compactionModel,
        status: CompactionStatus.SUCCEEDED,
      });

      this.logger.log(
        `Conversation ${conversationId} compacted at ${historyTokens}/${maxHistoryTokens} history tokens`,
      );
      return { compactionApplied: true, activeSummary: composedSummary };
    } catch (error) {
      this.logger.error(
        `Failed to compact conversation ${conversationId}: ${(error as Error).message}`,
      );
      try {
        await this.recordFailedCompaction(conversationId, historyTokens, (error as Error).message);
      } catch (recordError) {
        this.logger.error(
          `Failed to record compaction failure for conversation ${conversationId}: ${(recordError as Error).message}`,
          (recordError as Error).stack,
        );
      }
      // Que fallara la compactación no invalida el resumen anterior: seguirlo usando es
      // mejor que mandar el historial completo sin resumir.
      return { compactionApplied: false, activeSummary: existingSummary };
    } finally {
      try {
        await this.conversationsService.releaseCompactionLock(conversationId);
      } catch (lockError) {
        this.logger.error(
          `Failed to release compaction lock for conversation ${conversationId}: ${(lockError as Error).message}`,
          (lockError as Error).stack,
        );
      }
    }
  }

  private estimateMessageHistoryTokens(messageHistory: { content?: string | null }[]): number {
    return messageHistory.reduce((acc, msg) => {
      const content = String(msg.content ?? '');
      return acc + Math.max(1, Math.ceil(content.length / 4));
    }, 0);
  }

  private calculateAdaptiveRecentMessages(
    historyForPayload: { role: string; content?: string | null }[],
    absoluteLimit: number,
  ): { role: string; content?: string | null }[] {
    const ratio = this.estimateMessageHistoryTokens(historyForPayload) / absoluteLimit;

    let keep: number;
    if (ratio < 1.1) keep = this.recentMessagesToKeepWithSummary;
    else if (ratio < 1.5) keep = Math.floor(this.recentMessagesToKeepWithSummary / 2);
    else keep = 2;

    keep = Math.max(2, keep);
    return historyForPayload.slice(-keep);
  }

  private async summarizeArchivedConversation(
    existingSummary: string | null,
    archivedMessages: { role: string; content: string }[],
  ): Promise<string> {
    if (!this.compactionApiKey) {
      throw new Error('COMPACTION_API_KEY is not configured');
    }

    const archivedText = archivedMessages
      .map((msg) => {
        const role = String(msg.role).toUpperCase();
        const content = String(msg.content ?? '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 600);
        return `${role}: ${content}`;
      })
      .join('\n');

    const response = await this.fetchWithCompactionTimeout(
      `${this.compactionApiBaseUrl}/chat/completions`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.compactionApiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          // Lo que haga falta ajustar del modelo (p.ej. reasoning_effort) va en
          // COMPACTION_EXTRA_PARAMS. Sin temperature: los modelos de razonamiento (gpt-5+)
          // rechazan cualquier valor distinto del default.
          ...this.compactionExtraParams,
          model: this.compactionModel,
          messages: [
            {
              role: 'system',
              content:
                'You are a conversation compression engine. Return only a concise Spanish summary preserving facts, decisions, pending tasks, entities, constraints, tone and language. Do not invent.',
            },
            {
              role: 'user',
              content: [
                existingSummary ? `Resumen previo:\n${existingSummary}` : '',
                `Mensajes a compactar:\n${archivedText}`,
                'Devuelve un unico resumen consolidado, legible y breve.',
              ]
                .filter(Boolean)
                .join('\n\n'),
            },
          ],
        }),
      },
    );

    if (!response.ok) {
      throw new Error(`Compaction model request failed with status ${response.status}`);
    }

    const payload = (await response.json()) as {
      choices?: { message?: { content?: string | { type?: string; text?: string }[] } }[];
    };

    const content = payload.choices?.[0]?.message?.content;
    let summary = '';

    if (typeof content === 'string') {
      summary = content.trim();
    } else if (Array.isArray(content)) {
      summary = content
        .filter((part) => part?.type === 'text' && part?.text)
        .map((part) => (part.text ?? '').trim())
        .filter(Boolean)
        .join('\n');
    }

    if (!summary) {
      throw new Error('Compaction model returned empty summary');
    }

    return summary.slice(0, this.maxCompactionSummaryChars);
  }

  private async recordFailedCompaction(
    conversationId: string,
    tokensBefore: number,
    errorMessage: string,
  ): Promise<void> {
    const latest = await this.prisma.conversationCompaction.findFirst({
      where: { conversationId },
      orderBy: { version: 'desc' },
      select: { version: true },
    });

    const nextVersion = (latest?.version ?? 0) + 1;

    await this.prisma.conversationCompaction.create({
      data: {
        conversationId,
        version: nextVersion,
        summary: null,
        tokensBefore,
        tokensAfter: tokensBefore,
        compressionRatio: 1,
        modelUsed: this.compactionModel,
        status: CompactionStatus.FAILED,
        error: errorMessage.slice(0, 2000),
      },
    });
  }

  private async fetchWithCompactionTimeout(url: string, init: RequestInit): Promise<Response> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.compactionTimeoutMs);

    try {
      return await fetch(url, {
        ...init,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeoutId);
    }
  }

  /**
   * Valida la estructura del config según su tipo
   */
  /** Catálogo de tipos de nodo del motor (proxy del RPC GetNodeCatalog). */
  async getNodeCatalog(): Promise<Record<string, unknown>> {
    return this.agentsService.getNodeCatalog();
  }

  private async validateConfig(config: unknown) {
    await this.configValidator.assert(config);
  }

  /**
   * Convierte el enum de Prisma al enum compartido de @tesseract/types.
   * Aunque tienen los mismos valores, TypeScript los trata como tipos distintos.
   */
  private mapDbWorkflowCategoryToShared(category: DbWorkflowCategory): SharedWorkflowCategory {
    switch (category) {
      case DbWorkflowCategory.LIGHT:
        return SharedWorkflowCategory.LIGHT;
      case DbWorkflowCategory.STANDARD:
        return SharedWorkflowCategory.STANDARD;
      case DbWorkflowCategory.ADVANCED:
        return SharedWorkflowCategory.ADVANCED;
      default:
        throw new InvalidWorkflowConfigException(
          `Categoría de workflow inválida: ${String(category)}`,
        );
    }
  }
}
