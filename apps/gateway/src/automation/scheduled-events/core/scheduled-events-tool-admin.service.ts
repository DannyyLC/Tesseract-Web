import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { ToolConnectionStatus } from '@tesseract/database';
import { PrismaService } from '@/platform/database/prisma.service';
import { SCHEDULED_EVENTS_TOOL_NAME } from './scheduled-events.constants';
import { SENDABLE_TEMPLATE_WHERE } from '@/messaging/channels/whatsapp-config/templates/template-sendability';

/**
 * Alta de la tool `scheduled_events` en un workflow y su plantilla por canal. Es trabajo del super
 * admin, igual que vincular un catálogo: después hay que agregar el id de la tool al `tools` del
 * agente que la debe tener (es opcional por agente) y ajustar su prompt.
 */
@Injectable()
export class ScheduledEventsToolAdminService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Estado de la tool de eventos de un workflow y las plantillas que se le pueden asignar: las
   * activas de los números de WhatsApp aprobados cuyo workflow por defecto es este.
   */
  async getForWorkflow(organizationId: string, workflowId: string) {
    const workflow = await this.prisma.workflow.findFirst({
      where: { id: workflowId, organizationId, deletedAt: null },
      select: {
        id: true,
        tenantTools: {
          where: { deletedAt: null, toolCatalog: { toolName: SCHEDULED_EVENTS_TOOL_NAME } },
          select: { id: true, displayName: true, config: true },
        },
      },
    });
    if (!workflow) throw new NotFoundException('Workflow no encontrado');

    const templates = await this.prisma.whatsAppTemplate.findMany({
      where: {
        isActive: true,
        ...SENDABLE_TEMPLATE_WHERE,
        whatsAppConfig: {
          organizationId,
          deletedAt: null,
          approvedAt: { not: null },
          defaultWorkflowId: workflowId,
        },
      },
      select: {
        id: true,
        name: true,
        displayName: true,
        language: true,
        body: true,
        variables: true,
        whatsAppConfig: { select: { phoneNumber: true } },
      },
      orderBy: { name: 'asc' },
    });

    return {
      tool: workflow.tenantTools[0] ?? null,
      templates: templates.map(({ whatsAppConfig, ...template }) => ({
        ...template,
        phoneNumber: whatsAppConfig.phoneNumber,
      })),
    };
  }

  /**
   * Devuelve la tool de eventos del workflow, creándola y vinculándola si no existe. Una por
   * workflow: su `config` guarda la plantilla de cada canal, y la plantilla depende del número de
   * WhatsApp del workflow.
   */
  async ensureForWorkflow(organizationId: string, workflowId: string) {
    const workflow = await this.prisma.workflow.findFirst({
      where: { id: workflowId, organizationId, deletedAt: null },
      select: {
        id: true,
        name: true,
        tenantTools: {
          where: { deletedAt: null, toolCatalog: { toolName: SCHEDULED_EVENTS_TOOL_NAME } },
          select: { id: true, displayName: true, config: true },
        },
      },
    });

    if (!workflow) throw new NotFoundException('Workflow no encontrado');
    if (workflow.tenantTools[0]) return { ...workflow.tenantTools[0], created: false };

    const catalog = await this.prisma.toolCatalog.findUnique({
      where: { toolName: SCHEDULED_EVENTS_TOOL_NAME },
      select: { id: true, functions: { select: { functionName: true } } },
    });
    if (!catalog) {
      throw new BadRequestException(
        'La tool scheduled_events no está en el catálogo. Aplica la migración o corre el seed.',
      );
    }

    const displayName = await this.uniqueDisplayName(organizationId, `Eventos: ${workflow.name}`);
    const tool = await this.prisma.tenantTool.create({
      data: {
        organizationId,
        toolCatalogId: catalog.id,
        displayName,
        config: { templates: {} },
        allowedFunctions: catalog.functions.map((fn) => fn.functionName),
        // Sin OAuth: el token lo firma el gateway en cada ejecución.
        isConnected: true,
        status: ToolConnectionStatus.CONNECTED,
        connectedAt: new Date(),
        workflows: { connect: { id: workflow.id } },
      },
      select: { id: true, displayName: true, config: true },
    });

    return { ...tool, created: true };
  }

  /**
   * Fija la plantilla de eventos por canal. La de WhatsApp tiene que ser una plantilla activa de un
   * número aprobado cuyo workflow por defecto sea uno de los de esta tool: es la que se manda por
   * ese número cuando la ventana de 24 h está cerrada.
   */
  async setTemplates(
    organizationId: string,
    toolId: string,
    templates: { whatsapp?: string | null; messenger?: string | null },
  ) {
    const tool = await this.prisma.tenantTool.findFirst({
      where: {
        id: toolId,
        organizationId,
        deletedAt: null,
        toolCatalog: { toolName: SCHEDULED_EVENTS_TOOL_NAME },
      },
      select: { id: true, config: true, workflows: { select: { id: true } } },
    });
    if (!tool) throw new NotFoundException('Tool de eventos no encontrada');

    if (templates.messenger) {
      throw new BadRequestException(
        'Messenger todavía no tiene plantillas de utilidad en la plataforma',
      );
    }

    if (templates.whatsapp) {
      const template = await this.prisma.whatsAppTemplate.findFirst({
        where: {
          id: templates.whatsapp,
          isActive: true,
          ...SENDABLE_TEMPLATE_WHERE,
          whatsAppConfig: {
            organizationId,
            deletedAt: null,
            approvedAt: { not: null },
            defaultWorkflowId: { in: tool.workflows.map((workflow) => workflow.id) },
          },
        },
        select: { id: true, body: true },
      });

      if (!template) {
        throw new BadRequestException(
          'La plantilla no existe, está inactiva, no está aprobada en Meta o no es de un número de WhatsApp de este workflow',
        );
      }
      if (!template.body) {
        throw new BadRequestException(
          'La plantilla no tiene su texto (body): el agente lo necesita para saber qué llena',
        );
      }
    }

    const current = ((tool.config ?? {}) as { templates?: Record<string, string | null> }) ?? {};
    const nextTemplates = { ...(current.templates ?? {}) };
    for (const key of ['whatsapp', 'messenger'] as const) {
      if (templates[key] !== undefined) {
        if (templates[key] === null) delete nextTemplates[key];
        else nextTemplates[key] = templates[key];
      }
    }

    return this.prisma.tenantTool.update({
      where: { id: tool.id },
      data: {
        config: { ...current, templates: nextTemplates },
      },
      select: { id: true, displayName: true, config: true },
    });
  }

  private async uniqueDisplayName(organizationId: string, name: string): Promise<string> {
    const base = name.slice(0, 80);
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const candidate = attempt === 0 ? base : `${base} (${attempt + 1})`;
      const clash = await this.prisma.tenantTool.findFirst({
        where: { organizationId, displayName: candidate, deletedAt: null },
        select: { id: true },
      });
      if (!clash) return candidate;
    }
    return `${base} ${Date.now()}`;
  }
}
