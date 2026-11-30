import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DEFAULT_LOCALE, SupportedLocale } from '@/platform/common/types/locale.type';
import {
  DEFAULT_PAGE_SIZE,
  DashboardTenantToolDto,
  PaginatedResponse,
  WhatsappOutboundStatusDto,
  toolRequiresCredentials,
  withRequiredFunctions,
} from '@tesseract/types';
import { CursorPaginatedResponseUtils } from '../../../platform/common/responses/cursor-paginated-response';
import { PrismaService } from '../../../platform/database/prisma.service';
import { CreateTenantToolDto } from './dto/create-tenant-tool.dto';
import { UpdateTenantToolDto } from './dto/update-tenant-tool.dto';
import { WINSTON_MODULE_PROVIDER } from 'nest-winston';
import { Logger } from 'winston';
import { Prisma, ToolConnectionStatus, UserRole } from '@tesseract/database';
import {
  LIVE_TENANT_TOOL_WHERE,
  tenantToolSegmentWhere,
  type AdminTenantToolSegment,
} from './admin-tenant-tool-segments';
import { ToolHealthService } from '../core/tool-health.service';
import { ToolsService } from '../core/tools.service';
import { errorMessage } from '@/platform/common/utils/error-message';
import axios from 'axios';

/** `toolName` del catálogo de la integración de Google Calendar. */
const GOOGLE_CALENDAR_TOOL = 'google_calendar';

/** Lee un campo de texto de un `config` JSON libre. */
function configString(config: Prisma.JsonValue | null, key: string): string | null {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return null;
  const value = (config as Record<string, unknown>)[key];
  return typeof value === 'string' && value ? value : null;
}

/**
 * Campos extra que necesita el cálculo de salud de la credencial. Se piden en el
 * select pero no se devuelven al front: `scopes` y los scopes del catálogo son
 * ruido para la UI, que solo necesita saber qué funciones quedaron bloqueadas.
 */
const HEALTH_SELECT = {
  credential: { select: { scopes: true } },
  toolCatalog: {
    select: {
      toolName: true,
      displayName: true,
      displayNameEn: true,
      icon: true,
      category: true,
      provider: true,
      functions: {
        select: {
          functionName: true,
          displayName: true,
          displayNameEn: true,
          oauthScopes: true,
        },
      },
    },
  },
} as const;

/** Lo que el dashboard muestra de cada tool, más lo que hace falta para calcular su salud. */
const DASHBOARD_TOOL_SELECT = {
  id: true,
  displayName: true,
  status: true,
  isConnected: true,
  createdAt: true,
  createdByUserId: true,
  user: { select: { name: true } },
  // Solo para sacar el calendario y la cuenta conectada; no se devuelve completo.
  config: true,
  allowedFunctions: true,
  ...HEALTH_SELECT,
} satisfies Prisma.TenantToolSelect;

@Injectable()
export class TenantToolService {
  constructor(
    private readonly prismaService: PrismaService,
    @Inject(WINSTON_MODULE_PROVIDER) private readonly logger: Logger,
    private readonly toolHealthService: ToolHealthService,
    private readonly toolsService: ToolsService,
  ) {}

  /** Quita del payload lo que solo servía para calcular la salud. */
  private toDashboardDto(
    tool: Prisma.TenantToolGetPayload<{ select: typeof DASHBOARD_TOOL_SELECT }>,
    locale: SupportedLocale = DEFAULT_LOCALE,
  ): DashboardTenantToolDto {
    const { credential, toolCatalog, user, config, ...rest } = tool;
    const profile =
      config && typeof config === 'object' && !Array.isArray(config)
        ? ((config as Record<string, unknown>).profile as Prisma.JsonValue | undefined)
        : undefined;
    const { functions: rawFunctions, displayNameEn, ...catalogRest } = toolCatalog;
    // Inglés opcional: si falta (NULL) se conserva el texto base en español.
    const pick = (en: string | null | undefined, es: string) => (locale === 'en' && en ? en : es);
    const catalog = { ...catalogRest, displayName: pick(displayNameEn, catalogRest.displayName) };
    const functions = rawFunctions.map(({ displayNameEn: fnEn, ...fn }) => ({
      ...fn,
      displayName: pick(fnEn, fn.displayName),
    }));

    return {
      ...rest,
      createdByName: user?.name ?? null,
      calendarId: configString(config, 'calendar_id'),
      connectedAccount: configString(profile ?? null, 'email'),
      toolCatalog: catalog,
      blockedFunctions: this.toolHealthService.findScopeGap({
        allowedFunctions: tool.allowedFunctions,
        credential,
        toolCatalog: { functions },
      }).blockedFunctions,
    };
  }

  async getDashboardData(
    organizationId: string,
    cursor: string | null = null,
    pageSize = DEFAULT_PAGE_SIZE,
    paginationAction: 'next' | 'prev' | null = null,
    locale: SupportedLocale = DEFAULT_LOCALE,
  ): Promise<PaginatedResponse<DashboardTenantToolDto> | null> {
    try {
      const tenantTools = await this.prismaService.tenantTool.findMany({
        where: {
          organizationId,
          deletedAt: null,
        },
        cursor: cursor ? { id: cursor } : undefined,
        skip: cursor ? 1 : 0,
        take:
          paginationAction === 'next' || paginationAction === null
            ? (pageSize ?? 10) + 1
            : -((pageSize ?? 10) + 1),
        select: DASHBOARD_TOOL_SELECT,
        orderBy: { createdAt: 'desc' },
      });
      return await CursorPaginatedResponseUtils.getInstance().build(
        tenantTools.map((tool) => this.toDashboardDto(tool, locale)),
        pageSize,
        paginationAction,
      );
    } catch (error) {
      this.logger.error(`Error fetching dashboard data: ${errorMessage(error)}`);
      return null;
    }
  }

  // ============================================
  // ADMIN (super admin, cross-organización)
  // ============================================
  /**
   * Todas las tenant tools de todas las organizaciones, para ubicar a qué organización
   * (y qué workflows) pertenece un id — no hay forma de saberlo desde `/integrations`,
   * que resuelve la organización desde el JWT de quien llama. Búsqueda simple por
   * nombre o id, paginado con página/límite (no cursor): es una pantalla de consulta,
   * no una lista que cambie mientras la estás viendo.
   */
  async findAllForAdmin(query: {
    search?: string;
    organizationId?: string;
    segment?: AdminTenantToolSegment;
    page?: number;
    limit?: number;
  }) {
    const { search, organizationId, segment, page = 1, limit = DEFAULT_PAGE_SIZE } = query;
    const skip = (page - 1) * limit;

    const where: Prisma.TenantToolWhereInput = {
      deletedAt: null,
      ...(organizationId && { organizationId }),
      ...(search && {
        OR: [
          { displayName: { contains: search, mode: 'insensitive' as const } },
          { id: { contains: search, mode: 'insensitive' as const } },
        ],
      }),
      ...(segment && { AND: [tenantToolSegmentWhere(segment)] }),
    };

    const [data, total] = await Promise.all([
      this.prismaService.tenantTool.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          displayName: true,
          status: true,
          isConnected: true,
          createdAt: true,
          organization: { select: { id: true, name: true, slug: true } },
          toolCatalog: {
            select: { id: true, toolName: true, displayName: true, provider: true, icon: true },
          },
          _count: { select: { workflows: true } },
        },
      }),
      this.prismaService.tenantTool.count({ where }),
    ]);

    return {
      data,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  /**
   * Números de arriba del listado de integraciones. Los segmentos salen de
   * `admin-tenant-tool-segments.ts`, el mismo filtro del listado.
   */
  async getAdminOverview() {
    const count = (where: Prisma.TenantToolWhereInput) =>
      this.prismaService.tenantTool.count({ where });

    const [total, connected, problem, expiredAuth, unattached, connectedOrgs, byCatalog] =
      await Promise.all([
        count(LIVE_TENANT_TOOL_WHERE),
        count(tenantToolSegmentWhere('connected')),
        count(tenantToolSegmentWhere('problem')),
        count({ ...LIVE_TENANT_TOOL_WHERE, status: 'EXPIRED_AUTH' }),
        count(tenantToolSegmentWhere('unattached')),
        this.prismaService.tenantTool.groupBy({
          by: ['organizationId'],
          where: tenantToolSegmentWhere('connected'),
        }),
        this.prismaService.tenantTool.groupBy({
          by: ['toolCatalogId'],
          where: LIVE_TENANT_TOOL_WHERE,
          _count: { _all: true },
          orderBy: { _count: { toolCatalogId: 'desc' } },
        }),
      ]);

    const top = byCatalog[0];
    const topCatalog = top
      ? await this.prismaService.toolCatalog.findUnique({
          where: { id: top.toolCatalogId },
          select: { displayName: true },
        })
      : null;

    return {
      total,
      connected,
      connectedOrganizations: connectedOrgs.length,
      problem,
      expiredAuth,
      error: problem - expiredAuth,
      unattached,
      catalogsInUse: byCatalog.length,
      mostUsed: top && topCatalog ? { name: topCatalog.displayName, count: top._count._all } : null,
    };
  }

  async getTenantToolById(
    id: string,
    organizationId: string,
    locale: SupportedLocale = DEFAULT_LOCALE,
  ): Promise<DashboardTenantToolDto | null> {
    try {
      const tenantTool = await this.prismaService.tenantTool.findFirst({
        where: { id, organizationId },
        select: DASHBOARD_TOOL_SELECT,
      });
      return tenantTool ? this.toDashboardDto(tenantTool, locale) : null;
    } catch (error) {
      this.logger.error(`Error fetching tenant tool with ID ${id}: ${errorMessage(error)}`);
      return null;
    }
  }

  async createTenantTool(data: CreateTenantToolDto, organizationId: string, userId: string) {
    try {
      const requestedDisplayName = data.displayName.trim();

      // Fetch tool catalog to check provider
      const catalog = await this.prismaService.toolCatalog.findUnique({
        where: { id: data.toolCatalogId },
        select: {
          provider: true,
          toolName: true,
          functions: { select: { functionName: true, isRequired: true } },
        },
      });

      if (!catalog) {
        throw new NotFoundException('Tool catalog entry not found');
      }

      if (catalog.toolName === 'http_request') {
        this.assertValidHttpRequestConfig(data.config);
      }

      // Only ACTIVE tools (deletedAt = null) block name reuse.
      const activeToolWithSameName = await this.prismaService.tenantTool.findFirst({
        where: {
          organizationId,
          displayName: requestedDisplayName,
          deletedAt: null,
        },
        select: { id: true },
      });

      if (activeToolWithSameName) {
        throw new ConflictException('Ya existe una herramienta activa con ese nombre.');
      }

      if (data.workflowId) {
        await this.assertWorkflowsBelongToOrg([data.workflowId], organizationId);
      }

      // Sin credenciales del cliente (none, custom, platform) nace conectada; las demás esperan
      // al OAuth. Misma regla que el panel: `toolRequiresCredentials` (packages/types).
      const noAuthRequired = !toolRequiresCredentials(catalog.provider);

      const tenantTool = await this.prismaService.tenantTool.create({
        data: {
          displayName: requestedDisplayName,
          organizationId,
          toolCatalogId: data.toolCatalogId,
          // Json de Prisma: null no se acepta tal cual (sería Prisma.JsonNull); ausente o null
          // significa "sin restricción de funciones" y se deja la columna en su default. Una
          // lista explícita siempre lleva las funciones obligatorias de la tool.
          allowedFunctions: data.allowedFunctions
            ? withRequiredFunctions(catalog.functions, data.allowedFunctions)
            : undefined,
          config: data.config as Prisma.InputJsonObject | undefined,
          createdByUserId: userId,
          isConnected: noAuthRequired,
          status: noAuthRequired
            ? ToolConnectionStatus.CONNECTED
            : ToolConnectionStatus.DISCONNECTED,
          workflows: {
            connect: data.workflowId ? [{ id: data.workflowId }] : [],
          },
        },
      });
      return tenantTool;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('Ya existe una herramienta activa con ese nombre.');
      }

      this.logger.error(`Error creating tenant tool: ${errorMessage(error)}`);
      throw error;
    }
  }

  async updateTenantTool(
    id: string,
    orgId: string,
    userId: string,
    role: string,
    data: UpdateTenantToolDto,
  ) {
    const tool = await this.prismaService.tenantTool.findFirst({
      where: { id, organizationId: orgId },
    });

    if (!tool) {
      throw new NotFoundException('Tool not found');
    }

    if (tool.createdByUserId && tool.createdByUserId !== userId && role !== UserRole.OWNER) {
      throw new ForbiddenException('No tienes permisos para modificar esta herramienta');
    }

    try {
      return await this.prismaService.tenantTool.update({
        where: { id },
        data: {
          displayName: data.displayName,
        },
      });
    } catch (error) {
      this.logger.error(`Error updating tenant tool with ID ${id}: ${errorMessage(error)}`);
      return null;
    }
  }

  /**
   * Elige el calendario en el que trabaja una integración de Google Calendar
   * (`config.calendar_id`; sin él, la tool usa el principal de la cuenta conectada).
   *
   * Antes de guardarlo se comprueba con Google que la cuenta conectada lo puede leer: un ID mal
   * copiado o un calendario que no se compartió fallaría después a media conversación con un
   * cliente. `null`, vacío o "primary" vuelven al calendario principal.
   *
   * Mismo permiso que editar la integración: quien la conectó o el OWNER.
   */
  async setGoogleCalendar(
    id: string,
    orgId: string,
    userId: string,
    role: string,
    calendarId: string | null | undefined,
  ): Promise<{ calendarId: string | null }> {
    const tool = await this.prismaService.tenantTool.findFirst({
      where: { id, organizationId: orgId, deletedAt: null },
      include: { toolCatalog: { select: { toolName: true } }, credential: true },
    });
    if (!tool) {
      throw new NotFoundException('Tool not found');
    }
    if (tool.createdByUserId && tool.createdByUserId !== userId && role !== UserRole.OWNER) {
      throw new ForbiddenException('No tienes permisos para modificar esta herramienta');
    }
    if (tool.toolCatalog.toolName !== GOOGLE_CALENDAR_TOOL) {
      throw new BadRequestException('Esta integración no es de Google Calendar');
    }

    const wanted = calendarId?.trim();
    const config: Record<string, unknown> =
      tool.config && typeof tool.config === 'object' && !Array.isArray(tool.config)
        ? { ...(tool.config as Record<string, unknown>) }
        : {};

    if (!wanted || wanted === 'primary') {
      delete config.calendar_id;
    } else {
      if (!tool.credential) {
        throw new BadRequestException('Conecta la integración antes de elegir un calendario');
      }
      await this.assertCalendarAccess(tool, wanted);
      config.calendar_id = wanted;
    }

    await this.prismaService.tenantTool.update({
      where: { id },
      data: { config: config as Prisma.InputJsonObject },
    });
    return { calendarId: (config.calendar_id as string | undefined) ?? null };
  }

  /**
   * Pide a Google un evento del calendario con la credencial de la integración. `events.list`
   * lo autorizan los dos scopes que pide la integración (`calendar.events` y `.readonly`), así que
   * no hace falta ningún permiso nuevo. Solo prueba lectura: si lo compartieron sin permiso para
   * hacer cambios, crear citas fallará; el mensaje lo advierte.
   */
  private async assertCalendarAccess(
    tool: Parameters<ToolsService['populateDecryptedCredentials']>[0][number],
    calendarId: string,
  ): Promise<void> {
    const credentials = await this.toolsService.populateDecryptedCredentials([tool]);
    const accessToken = credentials[tool.id]?.accessToken;
    if (typeof accessToken !== 'string' || !accessToken) {
      throw new BadRequestException('La integración no tiene acceso vigente; reconéctala primero');
    }

    try {
      await axios.get(
        `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`,
        {
          params: { maxResults: 1 },
          headers: { Authorization: `Bearer ${accessToken}` },
          timeout: 10_000,
        },
      );
    } catch (error) {
      const status = axios.isAxiosError(error) ? error.response?.status : undefined;
      if (status === 404) {
        throw new BadRequestException(
          'No encontramos ese calendario. Copia el ID desde la configuración del calendario en Google Calendar.',
        );
      }
      if (status === 401 || status === 403) {
        throw new BadRequestException(
          'La cuenta de Google conectada no tiene acceso a ese calendario. Compártelo con ella con permiso para hacer cambios en eventos.',
        );
      }
      this.logger.error(
        `No se pudo verificar el calendario de la tool ${tool.id} con Google: ${errorMessage(error)}`,
      );
      throw new BadGatewayException('No se pudo verificar el calendario con Google. Intenta de nuevo.');
    }
  }

  async addWorkflowToTenantTool(
    tenantToolId: string,
    orgId: string,
    userId: string,
    role: string,
    workflowIds: string[],
  ) {
    const tool = await this.prismaService.tenantTool.findFirst({
      where: { id: tenantToolId, organizationId: orgId },
    });

    if (!tool) {
      throw new NotFoundException('Tool not found');
    }

    if (tool.createdByUserId && tool.createdByUserId !== userId && role !== UserRole.OWNER) {
      throw new ForbiddenException('No tienes permisos para modificar esta herramienta');
    }

    await this.assertWorkflowsBelongToOrg(workflowIds, orgId);

    try {
      return await this.prismaService.tenantTool.update({
        where: { id: tenantToolId },
        data: {
          workflows: {
            connect: workflowIds.map((id) => ({ id })),
          },
        },
      });
    } catch (error) {
      this.logger.error(
        `Error adding workflows to tenant tool with ID ${tenantToolId}: ${errorMessage(error)}`,
      );
      return null;
    }
  }

  async removeWorkflowFromTenantTool(
    tenantToolId: string,
    orgId: string,
    userId: string,
    role: string,
    workflowIds: string[],
  ) {
    const tool = await this.prismaService.tenantTool.findFirst({
      where: { id: tenantToolId, organizationId: orgId },
    });

    if (!tool) {
      throw new NotFoundException('Tool not found');
    }

    if (tool.createdByUserId && tool.createdByUserId !== userId && role !== UserRole.OWNER) {
      throw new ForbiddenException('No tienes permisos para modificar esta herramienta');
    }

    await this.assertWorkflowsBelongToOrg(workflowIds, orgId);

    try {
      return await this.prismaService.tenantTool.update({
        where: { id: tenantToolId },
        data: {
          workflows: {
            disconnect: workflowIds.map((id) => ({ id })),
          },
        },
      });
    } catch (error) {
      this.logger.error(
        `Error removing workflows from tenant tool with ID ${tenantToolId}: ${errorMessage(error)}`,
      );
      return null;
    }
  }

  /**
   * Estado del catálogo de "WhatsApp Outbound" para una organización: si hay al menos un
   * número configurado (para pintar la tarjeta activa o gris) y qué workflows ya tienen un
   * WhatsAppConfig activo con `defaultWorkflowId` propio pero todavía no están enganchados
   * a la tenant tool (para ofrecer el enlace en el diálogo de selección).
   */
  async getWhatsappOutboundStatus(organizationId: string): Promise<WhatsappOutboundStatusDto> {
    const [whatsappConfigCount, tenantTool, configsWithDefaultWorkflow] = await Promise.all([
      this.prismaService.whatsAppConfig.count({
        where: { organizationId, deletedAt: null },
      }),
      this.prismaService.tenantTool.findFirst({
        where: {
          organizationId,
          deletedAt: null,
          toolCatalog: { toolName: 'send_bulk_whatsapp' },
        },
        select: { id: true, workflows: { select: { id: true } } },
      }),
      this.prismaService.whatsAppConfig.findMany({
        where: {
          organizationId,
          deletedAt: null,
          isActive: true,
          defaultWorkflowId: { not: null },
        },
        select: {
          id: true,
          phoneNumber: true,
          displayName: true,
          defaultWorkflowId: true,
          defaultWorkflow: { select: { id: true, name: true } },
        },
      }),
    ]);

    const linkedWorkflowIds = new Set(tenantTool?.workflows.map((w) => w.id) ?? []);
    const byWorkflowId = new Map<string, WhatsappOutboundStatusDto['unlinkedWorkflows'][number]>();

    for (const wac of configsWithDefaultWorkflow) {
      const workflowId = wac.defaultWorkflowId;
      if (!workflowId || linkedWorkflowIds.has(workflowId)) {
        continue;
      }
      const entry = byWorkflowId.get(workflowId) ?? {
        workflowId,
        workflowName: wac.defaultWorkflow?.name ?? '',
        whatsappNumbers: [],
      };
      entry.whatsappNumbers.push({
        whatsappConfigId: wac.id,
        phoneNumber: wac.phoneNumber,
        displayName: wac.displayName,
      });
      byWorkflowId.set(workflowId, entry);
    }

    const unlinkedWorkflows = Array.from(byWorkflowId.values());

    return {
      hasWhatsappConfig: whatsappConfigCount > 0,
      tenantToolId: tenantTool?.id ?? null,
      unlinkedWorkflows,
    };
  }

  /**
   * Engancha los workflows seleccionados a la tenant tool "WhatsApp Outbound" de la
   * organización, creándola si todavía no existe. Sin gate de `createdByUserId`: a
   * diferencia de editar una tool ya conectada, esto es un flujo de setup guiado que
   * cualquier OWNER/ADMIN puede completar (el controller ya restringe el rol).
   */
  async linkWhatsappOutboundWorkflows(
    organizationId: string,
    userId: string,
    workflowIds: string[],
  ) {
    if (workflowIds.length === 0) {
      throw new NotFoundException('No workflow IDs provided');
    }

    const validWorkflows = await this.prismaService.workflow.findMany({
      where: { id: { in: workflowIds }, organizationId },
      select: { id: true },
    });

    if (validWorkflows.length !== workflowIds.length) {
      throw new NotFoundException('One or more workflows do not belong to this organization');
    }

    const catalogEntry = await this.prismaService.toolCatalog.findFirst({
      where: { toolName: 'send_bulk_whatsapp' },
      select: { id: true, displayName: true },
    });

    if (!catalogEntry) {
      throw new NotFoundException('WhatsApp Outbound tool catalog entry not found');
    }

    const existing = await this.prismaService.tenantTool.findFirst({
      where: { organizationId, deletedAt: null, toolCatalogId: catalogEntry.id },
    });

    try {
      if (existing) {
        return await this.prismaService.tenantTool.update({
          where: { id: existing.id },
          data: {
            workflows: { connect: workflowIds.map((id) => ({ id })) },
          },
        });
      }

      const linkedConfigs = await this.prismaService.whatsAppConfig.findMany({
        where: {
          organizationId,
          deletedAt: null,
          isActive: true,
          defaultWorkflowId: { in: workflowIds },
        },
        select: { id: true },
      });
      const configIds = linkedConfigs.map((c) => c.id);
      const config =
        configIds.length > 1
          ? { whatsapp_config_id: configIds }
          : configIds.length === 1
            ? { whatsapp_config_id: configIds[0] }
            : undefined;

      return await this.prismaService.tenantTool.create({
        data: {
          displayName: catalogEntry.displayName,
          organizationId,
          toolCatalogId: catalogEntry.id,
          allowedFunctions: ['send_bulk_whatsapp'],
          config,
          createdByUserId: userId,
          connectedAt: new Date(),
          isConnected: true,
          status: ToolConnectionStatus.CONNECTED,
          workflows: { connect: workflowIds.map((id) => ({ id })) },
        },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('Ya existe una herramienta activa con ese nombre.');
      }
      this.logger.error(
        `Error linking workflows to WhatsApp Outbound tenant tool: ${errorMessage(error)}`,
      );
      throw error;
    }
  }

  /**
   * Executes a strict Hard-Delete on the OAuth credentials and a Soft-Delete on the tool instance.
   */
  async deleteTool(tenantToolId: string, orgId: string, userId: string, role: string) {
    const tool = await this.prismaService.tenantTool.findFirst({
      where: { id: tenantToolId, organizationId: orgId },
    });

    if (!tool) {
      throw new NotFoundException('Tool not found');
    }

    if (tool.createdByUserId && tool.createdByUserId !== userId && role !== UserRole.OWNER) {
      throw new Error('No tienes permisos para desconectar esta herramienta');
    }

    await this.prismaService.$transaction(async (tx) => {
      // HARD DELETE of PII Secrets Bóveda
      await tx.tenantToolCredential.deleteMany({
        where: { tenantToolId },
      });

      // Desconectar de todos los workflows para que no aparezca en la UI
      await tx.tenantTool.update({
        where: { id: tenantToolId },
        data: {
          workflows: { set: [] },
        },
      });

      // SOFT DELETE of shell (to keep execution history) y status update
      await tx.tenantTool.update({
        where: { id: tenantToolId },
        data: {
          status: ToolConnectionStatus.DISCONNECTED,
          isConnected: false,
          deletedAt: new Date(),
        },
      });
    });
  }

  /**
   * Wipes sensitive credentials and configuration data, resetting the tool to a
   * 'pending' state. This allows for reconnection while ensuring no PII persists.
   */
  async disconnectTool(tenantToolId: string, orgId: string, userId: string, role: string) {
    const tool = await this.prismaService.tenantTool.findFirst({
      where: { id: tenantToolId, organizationId: orgId },
    });

    if (!tool) {
      throw new NotFoundException('Tool not found');
    }

    if (tool.createdByUserId && tool.createdByUserId !== userId && role !== UserRole.OWNER) {
      throw new Error('No tienes permisos para desconectar esta herramienta');
    }

    await this.prismaService.$transaction(async (tx) => {
      // HARD DELETE of PII Secrets Bóveda
      await tx.tenantToolCredential.deleteMany({
        where: { tenantToolId },
      });

      // SOFT DELETE of shell (to keep execution history) y status update
      await tx.tenantTool.update({
        where: { id: tenantToolId },
        data: {
          status: ToolConnectionStatus.DISCONNECTED,
          isConnected: false,
          config: Prisma.DbNull,
        },
      });
    });
  }

  /**
   * Los ids de workflow llegan en el body. La tool ya está acotada a la organización, pero
   * sin esto se podía colgar de un workflow ajeno (y aparecer en su ejecución).
   */
  private async assertWorkflowsBelongToOrg(workflowIds: string[], organizationId: string) {
    const uniqueIds = [...new Set(workflowIds)];
    const count = await this.prismaService.workflow.count({
      where: { id: { in: uniqueIds }, organizationId },
    });
    if (count !== uniqueIds.length) {
      throw new NotFoundException('One or more workflows do not belong to this organization');
    }
  }

  /**
   * `http_request` llama a la URL que diga su config desde dentro de Google Cloud. El filtro
   * que de verdad importa (IPs internas, metadata) vive en el servicio de agentes, que es quien
   * resuelve y conecta; esto solo evita guardar una config que allá se va a rechazar siempre,
   * para que el error salga al crear la tool y no a media conversación.
   */
  private assertValidHttpRequestConfig(config: unknown) {
    const cfg = (config ?? {}) as Record<string, unknown>;

    if (cfg.base_url !== undefined && cfg.base_url !== '') {
      let url: URL | null = null;
      try {
        url = typeof cfg.base_url === 'string' ? new URL(cfg.base_url) : null;
      } catch {
        url = null;
      }
      if (url?.protocol !== 'https:' || url.username || url.password) {
        throw new BadRequestException('base_url debe ser una URL https sin usuario ni contraseña');
      }
    }

    const headers = cfg.default_headers;
    if (headers !== undefined) {
      if (typeof headers !== 'object' || headers === null || Array.isArray(headers)) {
        throw new BadRequestException('default_headers debe ser un objeto');
      }
      const forbidden = Object.keys(headers).find((name) =>
        ['host', 'metadata-flavor', 'x-google-metadata-request'].includes(
          name.trim().toLowerCase(),
        ),
      );
      if (forbidden) {
        throw new BadRequestException(`El header ${forbidden} no se puede configurar`);
      }
    }
  }
}
