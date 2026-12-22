import { Injectable, NotFoundException, Logger } from '@nestjs/common';
import { PrismaService } from '@/platform/database/prisma.service';
import { DashboardExecutionDto } from './dto';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { CursorPaginatedResponseUtils } from '@/platform/common/responses/cursor-paginated-response';
import { DEFAULT_PAGE_SIZE, HourlyDistributionDto, PaginatedResponse } from '@tesseract/types';
import { ExecutionStatus, Prisma, TriggerType } from '@tesseract/database';
import { resolveTimezone } from '@/platform/common/utils/resolve-timezone';
import { addDaysInZone, startOfDayInZone, zonedDayKey } from '@/platform/common/utils/zoned-dates';

/**
 * Service que maneja el historial de ejecuciones
 *
 * Responsabilidades:
 * - Crear registros de Execution cuando se ejecuta un workflow
 * - Actualizar el estado de las ejecuciones (pending → running → completed/failed)
 * - Consultar historial de ejecuciones
 * - Calcular estadísticas de workflows
 */
/**
 * Lo que se guarda como `triggerData`: JSON libre, del que se leen estos tres ids. La
 * organización es obligatoria porque la columna de la ejecución lo es.
 */
export interface ExecutionTriggerData {
  organizationId: string;
  userId?: string;
  apiKeyId?: string;
  [key: string]: unknown;
}

@Injectable()
export class ExecutionsService {
  private readonly logger = new Logger(ExecutionsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  /**
   * Crear una nueva ejecución
   * Se llama cuando un workflow empieza a ejecutarse
   *
   * @param workflowId - ID del workflow que se ejecuta
   * @param trigger - Cómo se disparó (api, webhook, schedule, manual)
   * @param triggerData - Datos del trigger (IP, payload, metadata, organizationId, userId, apiKeyId, etc.)
   * @param id - Opcional: id explícito para la ejecución. Lo usa el flujo de test-execute
   *   asíncrono de super admin, que necesita devolver el id al llamador ANTES de encolar el
   *   trabajo real, para que pueda hacer polling. Sin este parámetro el comportamiento no
   *   cambia para ningún llamador existente (Prisma sigue generando el uuid por defecto).
   * @param isInternalWorkflow - Copia congelada de `Workflow.isInternal` en el momento de
   *   crear esta ejecución (la pasa `WorkflowsService`, que ya tiene el workflow cargado). No
   *   se recalcula nunca: si el workflow se publica después, esta fila no cambia — así las
   *   stats del cliente no "desentierran" retroactivamente ejecuciones de prueba.
   * @returns La ejecución creada con status="pending"
   */
  async create(
    workflowId: string,
    trigger: TriggerType,
    triggerData: ExecutionTriggerData,
    id?: string,
    isInternalWorkflow = false,
  ) {
    const execution = await this.prisma.execution.create({
      data: {
        ...(id ? { id } : {}),
        workflowId,
        status: ExecutionStatus.PENDING,
        trigger,
        triggerData: triggerData as Prisma.InputJsonObject,
        startedAt: new Date(),
        organizationId: triggerData.organizationId,
        userId: triggerData.userId,
        apiKeyId: triggerData.apiKeyId,
        isInternalWorkflow,
      },
      include: {
        workflow: {
          select: {
            id: true,
            name: true,
            organizationId: true,
          },
        },
      },
    });

    this.logger.log(
      `Ejecución creada: ${execution.id} para workflow ${workflowId} (trigger: ${trigger}, org: ${triggerData?.organizationId ?? 'N/A'}, userId: ${triggerData?.userId ?? 'N/A'}, apiKeyId: ${triggerData?.apiKeyId ?? 'N/A'})`,
    );

    // Emitir evento de creación
    this.eventEmitter.emit('execution.created', execution);

    return execution;
  }

  /**
   * Actualizar el estado de una ejecución
   * Se llama cuando la ejecución cambia de estado
   *
   * @param executionId - ID de la ejecución
   * @param status - Nuevo estado (running, completed, failed, cancelled, timeout)
   * @param data - Datos adicionales (result, error, logs, tokens, cost, etc.)
   */
  async updateStatus(
    executionId: string,
    status: ExecutionStatus,
    data?: {
      /** JSON libre (la respuesta del agente); se guarda tal cual. */
      result?: unknown;
      error?: string;
      errorStack?: string;
      logs?: string;
      stepResults?: unknown;
      cost?: number;
      credits?: number;
      tokensUsed?: number; // ← Agregado para consolidar updates
      /** El proveedor bloqueó una respuesta por seguridad (no es un error). */
      contentBlocked?: boolean;
      contentBlockReason?: string;
    },
  ) {
    const now = new Date();
    const execution = await this.prisma.execution.findUnique({
      where: { id: executionId },
      select: {
        startedAt: true,
        workflowId: true,
        // Columna propia, congelada al crear la ejecución — no un join a
        // `Workflow.isInternal` (que es mutable): un workflow interno no debe mover sus
        // estadísticas, ni siquiera si se "publica" después de que esta ejecución corrió.
        isInternalWorkflow: true,
      },
    });

    if (!execution) {
      throw new NotFoundException(`Ejecución ${executionId} no encontrada`);
    }

    // Calcular duración en segundos
    const duration = Math.floor((now.getTime() - execution.startedAt.getTime()) / 1000);

    // Actualizar la ejecución (TODOS los campos en 1 query)
    const updated = await this.prisma.execution.update({
      where: { id: executionId },
      data: {
        status,
        finishedAt: (
          [
            ExecutionStatus.COMPLETED,
            ExecutionStatus.FAILED,
            ExecutionStatus.CANCELLED,
            ExecutionStatus.TIMEOUT,
          ] as string[]
        ).includes(status as string) // Removed ExecutionStatus cast
          ? now
          : undefined,
        duration: (
          [
            ExecutionStatus.COMPLETED,
            ExecutionStatus.FAILED,
            ExecutionStatus.CANCELLED,
            ExecutionStatus.TIMEOUT,
          ] as string[]
        ).includes(status as string) // Removed ExecutionStatus cast
          ? duration
          : undefined,
        result: data?.result as Prisma.InputJsonValue | undefined,
        error: data?.error,
        errorStack: data?.errorStack,
        logs: data?.logs,
        stepResults: data?.stepResults as Prisma.InputJsonValue | undefined,
        cost: data?.cost,
        credits: data?.credits,
        tokensUsed: data?.tokensUsed, // ← Incluido en el mismo update
        contentBlocked: data?.contentBlocked,
        contentBlockReason: data?.contentBlockReason,
      },
      include: {
        // Incluir relaciones para que el evento tenga info completa
        workflow: {
          select: {
            id: true,
            name: true,
            organizationId: true,
          },
        },
        user: {
          select: {
            id: true,
            name: true,
            email: true,
          },
        },
        apiKey: {
          select: {
            id: true,
            name: true,
          },
        },
      },
    });

    // Si la ejecución terminó (completed o failed), actualizar estadísticas del workflow
    // (nunca para workflows internos: no deben mover contadores que ve el cliente).
    if (
      (status === ExecutionStatus.COMPLETED || status === ExecutionStatus.FAILED) &&
      !execution.isInternalWorkflow
    ) {
      await this.updateWorkflowStats(execution.workflowId, status, duration);
    }

    this.logger.log(
      `Ejecución ${executionId} actualizada a estado: ${status} ` +
        `(duración: ${duration}s, tokens: ${data?.tokensUsed ?? 0}, cost: $${data?.cost ?? 0})`,
    );

    // Emitir evento de actualización
    // Se puede diferenciar finished vs updated, pero updated cubre todo
    this.eventEmitter.emit('execution.updated', updated);

    return updated;
  }

  /**
   * Actualizar estadísticas del workflow
   * Incrementa contadores y calcula promedio de tiempo de ejecución
   *
   * @param workflowId - ID del workflow
   * @param status - Estado final de la ejecución (completed o failed)
   * @param duration - Duración de la ejecución en segundos
   */
  private async updateWorkflowStats(workflowId: string, status: ExecutionStatus, duration: number) {
    const workflow = await this.prisma.workflow.findUnique({
      where: { id: workflowId },
      select: {
        totalExecutions: true,
        successfulExecutions: true,
        failedExecutions: true,
        avgExecutionTime: true,
      },
    });

    if (!workflow) return;

    // Calcular nuevo promedio de tiempo de ejecución
    const totalExecs = workflow.totalExecutions;
    const currentAvg = workflow.avgExecutionTime ?? 0;
    const newAvg = Math.floor((currentAvg * totalExecs + duration) / (totalExecs + 1));

    // Actualizar workflow
    await this.prisma.workflow.update({
      where: { id: workflowId },
      data: {
        totalExecutions: { increment: 1 },
        successfulExecutions: status === ExecutionStatus.COMPLETED ? { increment: 1 } : undefined,
        failedExecutions: status === ExecutionStatus.FAILED ? { increment: 1 } : undefined,
        avgExecutionTime: newAvg,
        lastExecutedAt: new Date(),
      },
    });

    this.logger.log(
      `Estadísticas actualizadas para workflow ${workflowId}: total=${totalExecs + 1}, avg=${newAvg}s`,
    );
  }

  /**
   * Obtener una ejecución por ID (versión cliente)
   * Incluye información de créditos pero no costos internos
   *
   * @param executionId - ID de la ejecución
   * @param organizationId - ID de la organización (para verificar ownership)
   */
  async findOneForClient(executionId: string, organizationId: string) {
    const execution = await this.prisma.execution.findFirst({
      where: {
        id: executionId,
        deletedAt: null,
        isInternalWorkflow: false,
        workflow: {
          organizationId,
          deletedAt: null,
        },
      },
      select: {
        id: true,
        startedAt: true,
        finishedAt: true,
        duration: true,
        trigger: true,
        createdAt: true,
        updatedAt: true,
        credits: true,
        balanceBefore: true,
        balanceAfter: true,
        wasOverage: true,
        workflowId: true,
        organizationId: true,
        conversationId: true,
        userId: true,
        apiKey: {
          select: {
            name: true,
          },
        },
      },
    });

    if (!execution) {
      throw new NotFoundException('Ejecución no encontrada');
    }

    // Flatten apiKeyName
    const { apiKey, ...rest } = execution;
    return {
      ...rest,
      apiKeyName: apiKey?.name,
    };
  }

  /**
   * Obtener una ejecución con TODOS los detalles (Internal Use)
   */
  async getByIdFull(executionId: string, organizationId: string) {
    const execution = await this.prisma.execution.findFirst({
      where: {
        id: executionId,
        organizationId,
        deletedAt: null,
      },
      include: {
        workflow: {
          select: {
            id: true,
            name: true,
            category: true,
            organizationId: true,
          },
        },
        user: {
          select: {
            id: true,
            name: true,
            email: true,
          },
        },
        apiKey: { omit: { keyHash: true } },
      },
    });

    if (!execution) {
      throw new NotFoundException('Ejecución no encontrada');
    }

    return execution;
  }

  /**
   * Obtener una ejecución por ID (versión admin)
   * Incluye TODOS los campos técnicos: cost, tokensUsed, errorStack, creditTransaction
   *
   * @param executionId - ID de la ejecución
   * @param organizationId - ID de la organización (opcional para super admin)
   */
  async findOneForAdmin(executionId: string, organizationId?: string) {
    const where: Prisma.ExecutionWhereInput = {
      id: executionId,
    };

    // Si se proporciona organizationId, filtrar por él
    if (organizationId) {
      where.workflow = {
        organizationId,
        deletedAt: null,
      };
    }

    const execution = await this.prisma.execution.findFirst({
      where,
      include: {
        workflow: {
          select: {
            id: true,
            name: true,
            category: true,
            organizationId: true,
            organization: {
              select: {
                id: true,
                name: true,
                slug: true,
              },
            },
          },
        },
        user: {
          select: {
            id: true,
            name: true,
            email: true,
          },
        },
        apiKey: {
          select: {
            id: true,
            name: true,
          },
        },
        conversation: {
          select: {
            id: true,
            channel: true,
            messageCount: true,
            totalTokens: true,
            totalCost: true,
          },
        },
        creditTransaction: {
          select: {
            id: true,
            type: true,
            amount: true,
            balanceBefore: true,
            balanceAfter: true,
            workflowCategory: true,
            costUSD: true,
            description: true,
            metadata: true,
            createdAt: true,
          },
        },
      },
    });

    if (!execution) {
      throw new NotFoundException('Ejecución no encontrada');
    }

    return execution;
  }

  /**
   * Listar ejecuciones de un workflow
   *
   * @param workflowId - ID del workflow
   * @param organizationId - ID de la organización (para verificar ownership)
   * @param limit - Número máximo de resultados (default: 50)
   * @param status - Filtrar por estado (opcional)
   */
  async findByWorkflow(
    workflowId: string,
    organizationId: string,
    limit = 50,
    status?: ExecutionStatus,
  ) {
    // Verificar que el workflow pertenece a la organización (isInternal: false — versión
    // cliente, un workflow interno de super admin no es del cliente)
    const workflow = await this.prisma.workflow.findFirst({
      where: {
        id: workflowId,
        organizationId,
        deletedAt: null,
        isInternal: false,
      },
    });

    if (!workflow) {
      throw new NotFoundException('Workflow no encontrado');
    }

    // Buscar ejecuciones
    return this.prisma.execution.findMany({
      where: {
        workflowId,
        isInternalWorkflow: false,
        ...(status && { status }),
      },
      select: {
        id: true,
        status: true,
        startedAt: true,
        finishedAt: true,
        duration: true,
        trigger: true,
        error: true,
        retryCount: true,
        // Campos de créditos
        credits: true,
        balanceBefore: true,
        balanceAfter: true,
        wasOverage: true,
        // Relaciones
        workflowId: true,
        userId: true,
        apiKeyId: true,
        conversationId: true,
        user: {
          select: {
            id: true,
            name: true,
            email: true,
          },
        },
        apiKey: {
          select: {
            id: true,
            name: true,
          },
        },
      },
      orderBy: {
        startedAt: 'desc',
      },
      take: limit,
    });
  }

  /**
   * Listar todas las ejecuciones de la organización (versión cliente)
   * Con paginación cursor-based y filtros avanzados
   *
   * @param organizationId - ID de la organización
   * @param options - Opciones de filtrado y paginación
   */
  async findAll(
    organizationId: string,
    options: {
      limit?: number;
      cursor?: string;
      status?: ExecutionStatus;
      workflowId?: string;
      trigger?: TriggerType;
      startDate?: Date;
      endDate?: Date;
      wasOverage?: boolean;
      userId?: string;
      apiKeyId?: string;
    } = {},
  ) {
    const {
      limit = 50,
      cursor,
      status,
      workflowId,
      trigger,
      startDate,
      endDate,
      wasOverage,
      userId,
      apiKeyId,
    } = options;

    // Limitar máximo a 100 registros por página
    const take = Math.min(limit, 100);

    // Construir filtros dinámicos (isInternalWorkflow: false — versión cliente)
    const where: Prisma.ExecutionWhereInput = {
      isInternalWorkflow: false,
      workflow: {
        organizationId,
        deletedAt: null,
      },
    };

    if (status) where.status = status;
    if (workflowId) where.workflowId = workflowId;
    if (trigger) where.trigger = trigger;
    if (wasOverage !== undefined) where.wasOverage = wasOverage;
    if (userId) where.userId = userId;
    if (apiKeyId) where.apiKeyId = apiKeyId;

    // Filtro por rango de fechas
    if (startDate || endDate) {
      where.startedAt = {};
      if (startDate) where.startedAt.gte = startDate;
      if (endDate) where.startedAt.lte = endDate;
    }

    // Obtener total de registros que cumplen los criterios
    const total = await this.prisma.execution.count({ where });

    // Construir query con cursor si existe
    const queryOptions = {
      where,
      take: take + 1, // Tomar uno extra para saber si hay más
      orderBy: {
        startedAt: 'desc',
      },
      select: {
        id: true,
        status: true,
        startedAt: true,
        finishedAt: true,
        duration: true,
        trigger: true,
        error: true,
        retryCount: true,
        // Campos de créditos para clientes
        credits: true,
        balanceBefore: true,
        balanceAfter: true,
        wasOverage: true,
        // Relaciones
        workflowId: true,
        organizationId: true,
        conversationId: true,
        userId: true,
        apiKeyId: true,
        workflow: {
          select: {
            id: true,
            name: true,
            category: true,
          },
        },
        user: {
          select: {
            id: true,
            name: true,
            email: true,
          },
        },
        apiKey: {
          select: {
            id: true,
            name: true,
          },
        },
      },
    } satisfies Prisma.ExecutionFindManyArgs;

    // Obtener ejecuciones; con cursor se empieza desde ese punto, saltando el cursor mismo
    const results = await this.prisma.execution.findMany({
      ...queryOptions,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });

    // Determinar si hay más resultados
    const hasMore = results.length > take;
    const executions = hasMore ? results.slice(0, take) : results;

    // El siguiente cursor es el ID del último elemento
    const nextCursor = hasMore ? executions[executions.length - 1].id : null;

    return {
      data: executions,
      pagination: {
        total,
        limit: take,
        nextCursor,
        hasMore,
      },
    };
  }

  /**
   * Listar todas las ejecuciones (versión admin)
   * Incluye campos técnicos: cost, tokensUsed, creditTransaction
   *
   * @param organizationId - ID de la organización (opcional para super admin)
   * @param options - Opciones de filtrado y paginación
   */
  async findAllForAdmin(
    organizationId: string | undefined,
    options: {
      limit?: number;
      cursor?: string;
      status?: ExecutionStatus;
      workflowId?: string;
      trigger?: TriggerType;
      startDate?: Date;
      endDate?: Date;
      wasOverage?: boolean;
      userId?: string;
      apiKeyId?: string;
    } = {},
  ) {
    const {
      limit = 50,
      cursor,
      status,
      workflowId,
      trigger,
      startDate,
      endDate,
      wasOverage,
      userId,
      apiKeyId,
    } = options;

    // Limitar máximo a 100 registros por página
    const take = Math.min(limit, 100);

    // Construir filtros dinámicos
    const where: Prisma.ExecutionWhereInput = {};

    // Si se proporciona organizationId, filtrar por él
    if (organizationId) {
      where.workflow = {
        organizationId,
        deletedAt: null,
      };
    }

    if (status) where.status = status;
    if (workflowId) where.workflowId = workflowId;
    if (trigger) where.trigger = trigger;
    if (wasOverage !== undefined) where.wasOverage = wasOverage;
    if (userId) where.userId = userId;
    if (apiKeyId) where.apiKeyId = apiKeyId;

    // Filtro por rango de fechas
    if (startDate || endDate) {
      where.startedAt = {};
      if (startDate) where.startedAt.gte = startDate;
      if (endDate) where.startedAt.lte = endDate;
    }

    // Obtener total de registros que cumplen los criterios
    const total = await this.prisma.execution.count({ where });

    // Construir query con cursor si existe
    const queryOptions = {
      where,
      take: take + 1, // Tomar uno extra para saber si hay más
      orderBy: {
        startedAt: 'desc',
      },
      include: {
        workflow: {
          select: {
            id: true,
            name: true,
            category: true,
            organizationId: true,
            organization: {
              select: {
                id: true,
                name: true,
                slug: true,
              },
            },
          },
        },
        user: {
          select: {
            id: true,
            name: true,
            email: true,
          },
        },
        apiKey: {
          select: {
            id: true,
            name: true,
          },
        },
        conversation: {
          select: {
            id: true,
            channel: true,
            messageCount: true,
          },
        },
        creditTransaction: {
          select: {
            id: true,
            type: true,
            amount: true,
            balanceBefore: true,
            balanceAfter: true,
            workflowCategory: true,
            costUSD: true,
            description: true,
            createdAt: true,
          },
        },
      },
    } satisfies Prisma.ExecutionFindManyArgs;

    // Obtener ejecuciones; con cursor se empieza desde ese punto, saltando el cursor mismo
    const results = await this.prisma.execution.findMany({
      ...queryOptions,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });

    // Determinar si hay más resultados
    const hasMore = results.length > take;
    const executions = hasMore ? results.slice(0, take) : results;

    // El siguiente cursor es el ID del último elemento
    const nextCursor = hasMore ? executions[executions.length - 1].id : null;

    return {
      data: executions,
      pagination: {
        total,
        limit: take,
        nextCursor,
        hasMore,
      },
    };
  }

  /**
   * Zona horaria con la que se agrupan las series temporales de una organización.
   *
   * Siempre la de la organización, nunca la del workflow: las gráficas responden "¿a
   * qué hora recibe mensajes este negocio?", que es una pregunta del tenant. En la
   * página de detalle se puede pedir la del workflow explícitamente
   * (`getHourlyDistribution`), pero el default no cambia.
   */
  private async getOrganizationTimezone(organizationId: string): Promise<string> {
    const organization = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      select: { timezone: true },
    });
    return resolveTimezone(organization?.timezone);
  }

  /**
   * Instante desde el que arranca un periodo, alineado a medianoche local.
   *
   * Ojo con `24h`: antes era una ventana móvil de 24 horas, de modo que el KPI
   * "Ejecuciones Hoy" a las 10:00 contaba desde las 10:00 del día anterior. Ahora
   * corta a medianoche de la organización, que es lo que la etiqueta promete y lo
   * mismo que ya hacía `WorkflowsService.getMetrics` para ese periodo.
   */
  private periodStartDate(period: string, timezone: string): Date | undefined {
    const now = new Date();
    const days: Record<string, number> = { '24h': 0, '7d': 6, '30d': 29, '90d': 89 };
    if (period === 'all') return undefined;
    const back = days[period] ?? 6;
    return addDaysInZone(startOfDayInZone(now, timezone), -back, timezone);
  }

  /**
   * Tiempo de respuesta del bot: cuánto tarda en generar cada respuesta a una conversación.
   *
   * Se mide con la duración de las ejecuciones (`finishedAt − startedAt`), no con
   * `Message.latencyMs`, que ningún código actual llena. Solo cuentan las que responden a una
   * conversación con alguien esperando: completadas, con `conversationId` y que no vienen de un
   * cron. Cuando contesta un especialista humano no hay ejecución, así que no contamina el dato.
   *
   * No incluye la ventana en que el canal junta los mensajes del cliente antes de responder
   * (`WHATSAPP_WINDOW_SECONDS`): es el tiempo de generar la respuesta, no el total percibido.
   */
  async getResponseTime(organizationId: string, period: string) {
    const timezone = await this.getOrganizationTimezone(organizationId);
    const startDate = this.periodStartDate(period, timezone);
    const where = Prisma.sql`
      e."organizationId" = ${organizationId}
      AND e.status = 'COMPLETED' AND e."conversationId" IS NOT NULL
      AND e."finishedAt" IS NOT NULL AND e.trigger <> 'SCHEDULE'
      AND e."isInternalWorkflow" = false AND e."deletedAt" IS NULL
      ${startDate ? Prisma.sql`AND e."startedAt" >= ${startDate}` : Prisma.empty}
    `;
    const durationMs = Prisma.sql`EXTRACT(EPOCH FROM (e."finishedAt" - e."startedAt")) * 1000`;

    const [[summary], dayRows, workflowRows] = await Promise.all([
      this.prisma.$queryRaw<{ p50: number | null; p90: number | null; count: number }[]>`
        SELECT (percentile_cont(0.5) WITHIN GROUP (ORDER BY ${durationMs}))::float AS p50,
               (percentile_cont(0.9) WITHIN GROUP (ORDER BY ${durationMs}))::float AS p90,
               COUNT(*)::int AS count
        FROM executions e
        WHERE ${where}
      `,
      // Doble `AT TIME ZONE`: ver `getHourlyDistribution`.
      this.prisma.$queryRaw<{ day: Date; p50: number; count: number }[]>`
        SELECT (date_trunc('day', (e."startedAt" AT TIME ZONE 'UTC') AT TIME ZONE ${timezone}))::date AS day,
               (percentile_cont(0.5) WITHIN GROUP (ORDER BY ${durationMs}))::float AS p50,
               COUNT(*)::int AS count
        FROM executions e
        WHERE ${where}
        GROUP BY 1
        ORDER BY 1
      `,
      this.prisma.$queryRaw<{ workflowId: string; name: string; p50: number; count: number }[]>`
        SELECT e."workflowId" AS "workflowId", w.name AS name,
               (percentile_cont(0.5) WITHIN GROUP (ORDER BY ${durationMs}))::float AS p50,
               COUNT(*)::int AS count
        FROM executions e
        JOIN workflows w ON w.id = e."workflowId"
        WHERE ${where}
        GROUP BY e."workflowId", w.name
        ORDER BY count DESC
        LIMIT 5
      `,
    ]);

    // `::date` llega como medianoche UTC del día local: se lee el Y-M-D en UTC.
    const byDay = new Map(dayRows.map((row) => [row.day.toISOString().slice(0, 10), row]));
    const daily: { date: string; p50: number | null; count: number }[] = [];
    if (startDate) {
      const today = startOfDayInZone(new Date(), timezone);
      for (let cursor = startDate; cursor <= today; cursor = addDaysInZone(cursor, 1, timezone)) {
        const key = zonedDayKey(cursor, timezone);
        const row = byDay.get(key);
        daily.push({
          date: key,
          p50: row ? Math.round(Number(row.p50)) : null,
          count: row ? Number(row.count) : 0,
        });
      }
    } else {
      for (const [date, row] of byDay) {
        daily.push({ date, p50: Math.round(Number(row.p50)), count: Number(row.count) });
      }
    }

    return {
      period,
      timezone,
      p50: summary?.p50 != null ? Math.round(summary.p50) : null,
      p90: summary?.p90 != null ? Math.round(summary.p90) : null,
      count: Number(summary?.count ?? 0),
      daily,
      byWorkflow: workflowRows.map((row) => ({
        workflowId: row.workflowId,
        name: row.name,
        p50: Math.round(Number(row.p50)),
        count: Number(row.count),
      })),
    };
  }

  /**
   * Distribución de ejecuciones por hora del día.
   *
   * Responde "¿a qué hora recibo actividad?" agregando en Postgres, no en Node: la
   * tabla `executions` crece una fila por mensaje entrante y no tiene política de
   * retención, así que traerse el periodo a memoria no escala.
   *
   * La doble conversión `AT TIME ZONE` no es redundante. `startedAt` es
   * `timestamp(3)` sin zona: el primer `AT TIME ZONE 'UTC'` declara que lo almacenado
   * es UTC y produce un `timestamptz`; el segundo lo lleva a la zona pedida. Con uno
   * solo, Postgres interpretaría el valor como hora local y el histograma saldría
   * desplazado el offset completo (seis horas en México).
   *
   * @param workflowId - Si se indica, restringe al workflow y valida que sea de la organización.
   * @param useWorkflowTimezone - Solo para la página de detalle, cuando el workflow tiene override.
   */
  async getHourlyDistribution(
    organizationId: string,
    period = '30d',
    options: { workflowId?: string; useWorkflowTimezone?: boolean } = {},
  ): Promise<HourlyDistributionDto> {
    const { workflowId, useWorkflowTimezone = false } = options;

    const organization = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      select: { timezone: true },
    });

    let workflowTimezone: string | null = null;
    if (workflowId) {
      const workflow = await this.prisma.workflow.findFirst({
        // isInternal:false igual que getMetrics(): sin esto, un workflow interno no
        // lanza 404 aquí como sí hace en /metrics, y de paso filtra su timezone.
        where: { id: workflowId, organizationId, deletedAt: null, isInternal: false },
        select: { timezone: true },
      });
      if (!workflow) throw new NotFoundException('Workflow no encontrado');
      workflowTimezone = workflow.timezone;
    }

    const timezone = useWorkflowTimezone
      ? resolveTimezone(organization?.timezone, workflowTimezone)
      : resolveTimezone(organization?.timezone);

    const startDate = this.periodStartDate(period, timezone);

    const rows = await this.prisma.$queryRaw<{ hour: number; count: number }[]>`
      SELECT
        EXTRACT(HOUR FROM ("startedAt" AT TIME ZONE 'UTC') AT TIME ZONE ${timezone})::int AS hour,
        COUNT(*)::int AS count
      FROM executions
      WHERE "organizationId" = ${organizationId}
        AND "deletedAt" IS NULL
        AND "isInternalWorkflow" = false
        ${workflowId ? Prisma.sql`AND "workflowId" = ${workflowId}` : Prisma.empty}
        ${startDate ? Prisma.sql`AND "startedAt" >= ${startDate}` : Prisma.empty}
      GROUP BY 1
      ORDER BY 1
    `;

    // Las 24 franjas siempre presentes: las horas sin actividad son parte de la
    // respuesta, y omitirlas dejaría huecos en el eje justo donde está el dato útil.
    const counts = new Map(rows.map((row) => [Number(row.hour), Number(row.count)]));
    const buckets = Array.from({ length: 24 }, (_, hour) => ({
      hour,
      count: counts.get(hour) ?? 0,
    }));

    return {
      period,
      timezone,
      total: buckets.reduce((sum, bucket) => sum + bucket.count, 0),
      buckets,
    };
  }

  /**
   * Obtener estadísticas de ejecuciones de la organización
   * Incluye información de créditos y categorías de workflow
   *
   * @param organizationId - ID de la organización
   * @param period - Periodo de tiempo (24h, 7d, 30d, 90d, all)
   */
  async getStats(organizationId: string, period = '7d') {
    // Los días de `dailyStats` se cortan a medianoche de la organización, no del
    // servidor: agrupar por día UTC mientras el front etiqueta en zona del navegador
    // desplazaba al día siguiente todo lo ocurrido a partir de las 18:00 en México.
    const timezone = await this.getOrganizationTimezone(organizationId);
    const startDate = this.periodStartDate(period, timezone);

    const where: Prisma.ExecutionWhereInput = {
      deletedAt: null,
      isInternalWorkflow: false,
      workflow: {
        organizationId,
        deletedAt: null,
      },
      ...(startDate && { startedAt: { gte: startDate } }),
    };

    // Obtener todas las ejecuciones del periodo con info de créditos
    const executions = await this.prisma.execution.findMany({
      where,
      select: {
        id: true,
        startedAt: true,
        status: true,
        trigger: true,
        duration: true,
        workflowId: true,
        credits: true,
        wasOverage: true,
        workflow: {
          select: {
            id: true,
            name: true,
            category: true,
          },
        },
      },
    });

    // Calcular estadísticas
    const total = executions.length;
    const successful = executions.filter((e) => e.status === ExecutionStatus.COMPLETED).length;
    const failed = executions.filter((e) => e.status === ExecutionStatus.FAILED).length;
    const cancelled = executions.filter((e) => e.status === ExecutionStatus.CANCELLED).length;
    const timeout = executions.filter((e) => e.status === ExecutionStatus.TIMEOUT).length;

    const successRate = total > 0 ? (successful / total) * 100 : 0;

    // Calcular duración total y promedio
    const completedExecutions = executions.filter((e) => e.duration !== null);
    const totalDuration = completedExecutions.reduce((sum, e) => sum + (e.duration ?? 0), 0);
    const avgDuration =
      completedExecutions.length > 0 ? totalDuration / completedExecutions.length : 0;

    // Agrupar por estado
    const byStatus: Record<string, number> = {
      completed: successful,
      failed,
      cancelled,
      timeout,
      pending: executions.filter((e) => e.status === ExecutionStatus.PENDING).length,
      running: executions.filter((e) => e.status === ExecutionStatus.RUNNING).length,
    };

    // Agrupar por trigger
    const byTrigger: Record<string, number> = {};
    executions.forEach((e) => {
      byTrigger[e.trigger] = (byTrigger[e.trigger] ?? 0) + 1;
    });

    // Top workflows por número de ejecuciones
    const workflowStats = new Map<string, { name: string; total: number; successful: number }>();

    // Inicializar mapa de fechas para dailyStats
    const dailyStatsMap = new Map<string, number>();

    if (startDate) {
      // Si hay fecha de inicio definida (todos los casos menos 'all'), rellenar huecos.
      // Se avanza por días de calendario de la organización y no sumando 24 h, para que
      // los días de cambio de horario (de 23 o 25 h) no desplacen el resto de la serie.
      let currentDate = startDate;
      const endDateStats = new Date();

      while (currentDate <= endDateStats) {
        dailyStatsMap.set(zonedDayKey(currentDate, timezone), 0);
        currentDate = addDaysInZone(currentDate, 1, timezone);
      }
    }

    // Inicializar acumuladores de créditos y categorías
    let totalCreditsConsumed = 0;
    let executionsInOverage = 0;

    // Agrupar por categoría de workflow
    const byWorkflowCategory: Record<string, { count: number; credits: number }> = {
      LIGHT: { count: 0, credits: 0 },
      STANDARD: { count: 0, credits: 0 },
      ADVANCED: { count: 0, credits: 0 },
    };

    executions.forEach((e) => {
      // Stats por workflow
      const existing = workflowStats.get(e.workflowId) ?? {
        name: e.workflow.name,
        total: 0,
        successful: 0,
      };
      existing.total += 1;
      if (e.status === ExecutionStatus.COMPLETED) {
        existing.successful += 1;
      }
      workflowStats.set(e.workflowId, existing);

      // Stats por categoría
      const category = e.workflow?.category;
      if (category && byWorkflowCategory[category]) {
        byWorkflowCategory[category].count += 1;
        byWorkflowCategory[category].credits += e.credits ?? 0;
      }

      // Stats de créditos generales
      totalCreditsConsumed += e.credits ?? 0;
      if (e.wasOverage) {
        executionsInOverage++;
      }

      // Daily Stats
      if (e.startedAt) {
        const dateStr = zonedDayKey(new Date(e.startedAt), timezone);
        // Si el periodo es 'all', inicializamos dinámicamente. Si es fijo, ya está inicializado (o ignoramos si cae fuera por alguna razón rara)
        if (!dailyStatsMap.has(dateStr)) {
          if (period === 'all') {
            dailyStatsMap.set(dateStr, 0); // Inicializar si es 'all'
          }
        }

        if (dailyStatsMap.has(dateStr)) {
          dailyStatsMap.set(dateStr, (dailyStatsMap.get(dateStr) ?? 0) + 1);
        }
      }
    });

    const topWorkflows = Array.from(workflowStats.entries())
      .map(([workflowId, stats]) => ({
        workflowId,
        workflowName: stats.name,
        executions: stats.total,
        successRate:
          stats.total > 0 ? parseFloat(((stats.successful / stats.total) * 100).toFixed(2)) : 0,
      }))
      .sort((a, b) => b.executions - a.executions)
      .slice(0, 10);

    // Calcular tasas finales de créditos
    const overageRate = total > 0 ? (executionsInOverage / total) * 100 : 0;
    const avgCreditsPerExecution = total > 0 ? totalCreditsConsumed / total : 0;

    // Convertir dailyStatsMap a array
    // Si es 'all', ordenamos por fecha. Si es fijo, ya va en orden de inserción (pero ordenamos por seguridad)
    const dailyStats = Array.from(dailyStatsMap.entries())
      .map(([date, count]) => ({ date, count }))
      .sort((a, b) => a.date.localeCompare(b.date));

    return {
      period,
      total,
      successful,
      failed,
      cancelled,
      timeout,
      successRate: parseFloat(successRate.toFixed(2)),
      avgDuration: parseFloat(avgDuration.toFixed(2)),
      totalDuration,
      dailyStats, // [NUEVO]
      timezone, // Zona con la que se agruparon los días; el front etiqueta con ella.
      byStatus,
      byTrigger,
      topWorkflows, // [EXISTENTE] Confirmado formato
      // Estadísticas de créditos
      credits: {
        totalConsumed: totalCreditsConsumed,
        avgPerExecution: parseFloat(avgCreditsPerExecution.toFixed(2)),
        executionsInOverage,
        overageRate: parseFloat(overageRate.toFixed(2)),
        byCategory: byWorkflowCategory,
      },
      // ... otros campos o cierre de objeto
    };
  }

  /**
   * Cancelar una ejecución en progreso
   *
   * @param executionId - ID de la ejecución
   * @param organizationId - ID de la organización (para verificar ownership)
   */
  async cancel(executionId: string, organizationId: string) {
    const execution = await this.prisma.execution.findFirst({
      where: {
        id: executionId,
        organizationId,
        deletedAt: null,
        isInternalWorkflow: false,
      },
      select: { status: true },
    });

    if (!execution) {
      throw new NotFoundException('Ejecución no encontrada');
    }

    if (!['PENDING', 'RUNNING'].includes(execution.status)) {
      throw new Error(`No se puede cancelar una ejecución con estado: ${execution.status}`);
    }

    return this.updateStatus(executionId, 'CANCELLED', {
      error: 'Execution cancelled by user',
    });
  }

  /**
   * Eliminar una ejecución (Soft Delete)
   *
   * @param executionId - ID de la ejecución
   * @param organizationId - ID de la organización
   */
  async remove(executionId: string, organizationId: string) {
    const execution = await this.prisma.execution.findFirst({
      where: {
        id: executionId,
        organizationId,
        deletedAt: null,
        isInternalWorkflow: false,
      },
    });

    if (!execution) {
      throw new NotFoundException('Ejecución no encontrada');
    }

    await this.prisma.execution.update({
      where: { id: executionId },
      data: {
        deletedAt: new Date(),
      },
    });
  }

  /**
   * Obtener estadísticas de ejecuciones agrupadas por fuente (API key o usuario)
   *
   * @param workflowId - ID del workflow
   * @param organizationId - ID de la organización
   * @param period - Periodo de tiempo (24h, 7d, 30d, 90d, all)
   */
  async getAnalyticsBySource(workflowId: string, organizationId: string, period = '30d') {
    // Verificar que el workflow pertenece a la organización (isInternal: false — versión
    // cliente, un workflow interno de super admin no es del cliente)
    const workflow = await this.prisma.workflow.findFirst({
      where: {
        id: workflowId,
        organizationId,
        deletedAt: null,
        isInternal: false,
      },
    });

    if (!workflow) {
      throw new NotFoundException('Workflow no encontrado');
    }

    // Calcular fecha de inicio según el periodo
    const now = new Date();
    let startDate: Date | undefined;

    switch (period) {
      case '24h':
        startDate = new Date(now.getTime() - 24 * 60 * 60 * 1000);
        break;
      case '7d':
        startDate = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
        break;
      case '30d':
        startDate = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
        break;
      case '90d':
        startDate = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
        break;
      case 'all':
        startDate = undefined;
        break;
      default:
        startDate = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    }

    const where: Prisma.ExecutionWhereInput = {
      workflowId,
      isInternalWorkflow: false,
      ...(startDate && { startedAt: { gte: startDate } }),
    };

    // Obtener todas las ejecuciones del periodo
    const executions = await this.prisma.execution.findMany({
      where,
      select: {
        id: true,
        status: true,
        duration: true,
        apiKeyId: true,
        userId: true,
        apiKey: {
          select: {
            id: true,
            name: true,
          },
        },
        user: {
          select: {
            id: true,
            name: true,
            email: true,
          },
        },
      },
    });

    // Agrupar por API Key
    const byApiKey = new Map<
      string,
      {
        name: string;
        total: number;
        successful: number;
        failed: number;
        avgDuration: number;
      }
    >();

    // Agrupar por Usuario
    const byUser = new Map<
      string,
      {
        name: string;
        email: string;
        total: number;
        successful: number;
        failed: number;
        avgDuration: number;
      }
    >();

    executions.forEach((e) => {
      if (e.apiKeyId && e.apiKey) {
        const existing = byApiKey.get(e.apiKeyId) ?? {
          name: e.apiKey.name,
          total: 0,
          successful: 0,
          failed: 0,
          avgDuration: 0,
        };
        existing.total += 1;
        if (e.status === ExecutionStatus.COMPLETED) existing.successful += 1;
        if (e.status === ExecutionStatus.FAILED) existing.failed += 1;
        if (e.duration) {
          existing.avgDuration =
            (existing.avgDuration * (existing.total - 1) + e.duration) / existing.total;
        }
        byApiKey.set(e.apiKeyId, existing);
      }

      if (e.userId && e.user) {
        const existing = byUser.get(e.userId) ?? {
          name: e.user.name,
          email: e.user.email,
          total: 0,
          successful: 0,
          failed: 0,
          avgDuration: 0,
        };
        existing.total += 1;
        if (e.status === ExecutionStatus.COMPLETED) existing.successful += 1;
        if (e.status === ExecutionStatus.FAILED) existing.failed += 1;
        if (e.duration) {
          existing.avgDuration =
            (existing.avgDuration * (existing.total - 1) + e.duration) / existing.total;
        }
        byUser.set(e.userId, existing);
      }
    });

    return {
      workflowId,
      workflowName: workflow.name,
      period,
      totalExecutions: executions.length,
      byApiKey: Array.from(byApiKey.entries()).map(([apiKeyId, stats]) => ({
        apiKeyId,
        ...stats,
        successRate: stats.total > 0 ? (stats.successful / stats.total) * 100 : 0,
        avgDuration: parseFloat(stats.avgDuration.toFixed(2)),
      })),
      byUser: Array.from(byUser.entries()).map(([userId, stats]) => ({
        userId,
        ...stats,
        successRate: stats.total > 0 ? (stats.successful / stats.total) * 100 : 0,
        avgDuration: parseFloat(stats.avgDuration.toFixed(2)),
      })),
    };
  }

  /**
   * Asocia una ejecución a una conversación
   *
   * @param executionId - ID de la ejecución
   * @param conversationId - ID de la conversación
   */
  async linkToConversation(executionId: string, conversationId: string) {
    await this.prisma.execution.update({
      where: { id: executionId },
      data: { conversationId },
    });

    this.logger.debug(`Ejecución ${executionId} asociada a conversación ${conversationId}`);
  }

  /**
   * Actualiza las estadísticas de uso (tokens y costo) de una ejecución
   *
   * @param executionId - ID de la ejecución
   * @param tokensUsed - Tokens consumidos
   * @param cost - Costo en USD
   */
  async updateUsageStats(executionId: string, tokensUsed: number, cost: number) {
    await this.prisma.execution.update({
      where: { id: executionId },
      data: {
        tokensUsed,
        cost,
      },
    });

    this.logger.debug(
      `Estadísticas actualizadas para ejecución ${executionId}: ${tokensUsed} tokens, $${cost}`,
    );
  }

  async getDashboardData(
    organizationId: string,
    cursor: string | null = null,
    pageSize = DEFAULT_PAGE_SIZE,
    action: 'next' | 'prev' | null = null,
    filters: {
      workflowId?: string;
      userId?: string;
      startDate?: Date;
      endDate?: Date;
      status?: ExecutionStatus;
      trigger?: TriggerType;
    } = {},
  ): Promise<PaginatedResponse<DashboardExecutionDto>> {
    const { workflowId, userId, startDate, endDate, status, trigger } = filters;

    const where: Prisma.ExecutionWhereInput = {
      organizationId,
      deletedAt: null,
      isInternalWorkflow: false,
    };

    if (workflowId) where.workflowId = workflowId;
    if (userId) where.userId = userId;
    if (status) where.status = status;
    if (trigger) where.trigger = trigger;

    // When filtering by a specific workflow, clamp startDate to the workflow's
    // createdAt so executions inserted before the workflow record are excluded.
    let effectiveStartDate = startDate;
    if (workflowId) {
      const wf = await this.prisma.workflow.findFirst({
        where: { id: workflowId, organizationId },
        select: { createdAt: true },
      });
      if (wf) {
        const createdAt = new Date(wf.createdAt);
        createdAt.setHours(0, 0, 0, 0);
        if (!effectiveStartDate || createdAt > effectiveStartDate) {
          effectiveStartDate = createdAt;
        }
      }
    }

    if (effectiveStartDate || endDate) {
      where.startedAt = {};
      if (effectiveStartDate) where.startedAt.gte = effectiveStartDate;
      if (endDate) where.startedAt.lte = endDate;
    }

    const executions = await this.prisma.execution.findMany({
      where,
      take: action === 'next' || action === null ? pageSize + 1 : -(pageSize + 1),
      skip: cursor ? 1 : 0,
      cursor: cursor ? { id: cursor } : undefined,
      select: {
        id: true,
        status: true,
        startedAt: true,
        finishedAt: true,
        duration: true,
        trigger: true,
        credits: true,
        workflowId: true,
        userId: true,
        workflow: {
          select: {
            name: true,
          },
        },
        user: {
          select: {
            name: true,
          },
        },
      },
      orderBy: {
        startedAt: 'desc',
      },
    });

    const paginatedData = await CursorPaginatedResponseUtils.getInstance().build(
      executions,
      pageSize,
      action,
    );

    return paginatedData;
  }
}
