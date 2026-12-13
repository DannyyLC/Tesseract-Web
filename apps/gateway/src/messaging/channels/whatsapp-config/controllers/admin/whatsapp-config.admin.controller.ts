import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { ApiResponse, ApiResponseBuilder, UserRole } from '@tesseract/types';
import { JwtAuthGuard } from '@/identity/auth/guards/jwt-auth.guard';
import { RolesGuard } from '@/identity/auth/guards/roles.guard';
import { Roles } from '@/identity/auth/decorators/roles.decorator';
import { WorkflowsService } from '@/automation/workflows/workflows.service';
import { WhatsappConfigService } from '../../whatsapp-config.service';
import { WhatsappTemplateImportService } from '../../templates/whatsapp-template-import.service';
import { WhatsappTemplateAuthoringService } from '../../templates/whatsapp-template-authoring.service';
import { TemplateHeaderImageService } from '../../templates/template-header-image.service';
import { sendStoredImage, uploadedImageOf } from '@/automation/datasets/core/image-response';
import { toPublicConfig } from '../../whatsapp-config.presenter';
import {
  CreateAdminConfigDto,
  CreateRemoteTemplateDto,
  CreateTemplateDto,
  SetTemplateHeaderImageDto,
  toTemplateDraft,
  UpdateTemplateDto,
  UpdateAdminWhatsappConfigDto,
} from '../../dto';
import { RequireSecondFactor } from '@/identity/two-factor/second-factor.guard';
import { Audit, IS_ACTIVE_TOGGLE } from '@/platform/audit/audit.decorator';

/**
 * Canales de WhatsApp de una organización, para el super admin — tab "Canales" en
 * /admin/organizaciones/:id. Mismo servicio que usa el panel del cliente
 * (`WhatsappConfigService`), pero la organización viene del path, no del JWT de quien
 * llama: un super admin vive en la org "platform" y necesita administrar la de
 * cualquier cliente. Mismo patrón que `CreditsAdminController`/`SubscriptionAdminController`.
 */

/**
 * Credenciales de Meta del alta. El DTO ya las exige con `provider: 'meta'`; esto lo vuelve a
 * comprobar para que el tipo no dependa de un `!`.
 */
function metaSessionData(dto: CreateAdminConfigDto) {
  const { phoneNumberId, appSecret, accessToken } = dto;
  if (!phoneNumberId || !appSecret || !accessToken) {
    throw new BadRequestException('Meta requires phoneNumberId, appSecret and accessToken');
  }
  return { phoneNumberId, appSecret, accessToken };
}

@ApiTags('Admin - WhatsApp Config')
@ApiBearerAuth('access-token')
@Controller('admin/organizations/:id/whatsapp')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.SUPER_ADMIN)
export class WhatsappConfigAdminController {
  constructor(
    private readonly whatsappConfigService: WhatsappConfigService,
    private readonly workflowsService: WorkflowsService,
    private readonly templateImportService: WhatsappTemplateImportService,
    private readonly templateAuthoringService: WhatsappTemplateAuthoringService,
    private readonly templateHeaderImages: TemplateHeaderImageService,
  ) {}

  /** Valida que un workflowId, si viene, sea de esta misma organización. */
  private async assertWorkflowBelongsToOrg(organizationId: string, workflowId?: string | null) {
    if (!workflowId) return;
    const workflow = await this.workflowsService.getRoutingState(organizationId, workflowId);
    if (!workflow) {
      throw new BadRequestException('Workflow not found in this organization');
    }
  }

  /** Ownership: `configId` llega en la URL, hay que confirmar que es de esta organización. */
  private async getOwnedConfigOrThrow(organizationId: string, configId: string) {
    const config = await this.whatsappConfigService.getWhatsappConfigById(configId);
    if (config?.organizationId !== organizationId) {
      throw new NotFoundException('WhatsApp config not found in this organization');
    }
    return config;
  }

  @Get()
  @ApiOperation({ summary: 'Listar los números de WhatsApp de la organización' })
  async list(@Param('id') organizationId: string): Promise<ApiResponse> {
    const records = await this.whatsappConfigService.getConfigsByOrganization(organizationId);
    // Lo que /admin/wb-templates muestra por número (en revisión, rechazadas): una sola consulta
    // agrupada para todos, no una por número.
    const counts = await this.whatsappConfigService.getTemplateStatusCounts(
      records.map((record) => record.id),
    );
    const data = records.map((record) => ({
      ...toPublicConfig(record),
      templateStatusCounts: counts.get(record.id),
    }));
    return new ApiResponseBuilder().setData(data).build();
  }

  @Post()
  @Audit('create', 'organizations/whatsapp', { resourceIdParam: 'configId' })
  @ApiOperation({ summary: 'Dar de alta un número (YCloud o Meta) ligado a un workflow' })
  async create(
    @Param('id') organizationId: string,
    @Body() dto: CreateAdminConfigDto,
  ): Promise<ApiResponse> {
    const existing = await this.whatsappConfigService.getWhatsappConfigByPhoneNumber(
      dto.phoneNumber,
    );
    if (existing) {
      throw new BadRequestException('A WhatsApp config with this phone number already exists');
    }

    await this.assertWorkflowBelongsToOrg(organizationId, dto.workflowId);

    // Si esta misma organización lo tuvo y lo borró, se restaura esa fila (recupera plantillas e
    // historial). Una fila borrada de otra organización no se toca: aquí nace una nueva.
    const deleted = await this.whatsappConfigService.findDeletedInOrganization(
      organizationId,
      dto.phoneNumber,
    );
    if (deleted) {
      const restored = await this.whatsappConfigService.restoreRecord(deleted.id, {
        workflowId: dto.workflowId,
        approved: true,
        provider: dto.provider === 'meta' ? 'meta' : 'ycloud',
        presentation: { displayName: dto.displayName, description: dto.description },
      });
      if (dto.provider === 'meta' || dto.wabaId) {
        await this.whatsappConfigService.updateConfig(restored.id, {
          ...(dto.wabaId && { wabaId: dto.wabaId }),
          ...(dto.provider === 'meta' && {
            sessionData: {
              phoneNumberId: dto.phoneNumberId!,
              appSecret: dto.appSecret!,
              accessToken: dto.accessToken!,
            },
          }),
        });
        if (dto.wabaId) restored.wabaId = dto.wabaId;
      }
      return new ApiResponseBuilder().setData(toPublicConfig(restored)).build();
    }

    const record = await this.whatsappConfigService.createRecordAndgenerateWebhookSecret(
      organizationId,
      dto.workflowId,
      dto.phoneNumber,
      { displayName: dto.displayName, description: dto.description },
      dto.provider === 'meta'
        ? {
            provider: 'meta',
            sessionData: metaSessionData(dto),
          }
        : undefined,
      // Lo da de alta un super admin, que ya sabe de quién es: nace aprobado.
      true,
    );
    if (!record) {
      throw new BadRequestException('Failed to create WhatsApp config');
    }
    if (dto.wabaId) {
      await this.whatsappConfigService.updateConfig(record.id, { wabaId: dto.wabaId });
      record.wabaId = dto.wabaId;
    }
    return new ApiResponseBuilder().setData(toPublicConfig(record)).build();
  }

  @Patch(':configId')
  @Audit('update', 'organizations/whatsapp', { resourceIdParam: 'configId' })
  @ApiOperation({
    summary: 'Editar teléfono, nombre/descripción, WABA o credenciales, o reasignar el workflow',
  })
  async update(
    @Param('id') organizationId: string,
    @Param('configId') configId: string,
    @Body() dto: UpdateAdminWhatsappConfigDto,
  ): Promise<ApiResponse> {
    const config = await this.getOwnedConfigOrThrow(organizationId, configId);
    if (dto.workflowId) {
      await this.assertWorkflowBelongsToOrg(organizationId, dto.workflowId);
    }
    // Solo si cambia: reenviar el mismo número (la UI lo manda siempre) no es un cambio.
    if (dto.phoneNumber && dto.phoneNumber !== config.phoneNumber) {
      if (await this.whatsappConfigService.isPhoneNumberTaken(dto.phoneNumber, configId)) {
        throw new BadRequestException('A WhatsApp config with this phone number already exists');
      }
    }

    const { phoneNumberId, appSecret, accessToken, ...fields } = dto;
    const credentials = Object.fromEntries(
      Object.entries({ phoneNumberId, appSecret, accessToken }).filter(([, v]) => v !== undefined),
    );
    const hasCredentials = Object.keys(credentials).length > 0;
    if (hasCredentials && config.provider !== 'meta') {
      throw new BadRequestException('Credentials can only be set on a Meta WhatsApp config');
    }

    const success = await this.whatsappConfigService.updateConfig(configId, {
      ...fields,
      ...(hasCredentials && { sessionData: credentials }),
    });
    return new ApiResponseBuilder().setData(success).build();
  }

  @Delete(':configId')
  @RequireSecondFactor()
  @Audit('delete', 'organizations/whatsapp', { resourceIdParam: 'configId' })
  @ApiOperation({
    summary: 'Eliminar un número (soft delete: conserva plantillas e historial por si se restaura)',
  })
  async remove(
    @Param('id') organizationId: string,
    @Param('configId') configId: string,
  ): Promise<ApiResponse> {
    await this.getOwnedConfigOrThrow(organizationId, configId);
    const success = await this.whatsappConfigService.deleteRecord(configId);
    return new ApiResponseBuilder().setData(success).build();
  }

  @Patch(':configId/active')
  @Audit('update', 'organizations/whatsapp', { resourceIdParam: 'configId', toggle: IS_ACTIVE_TOGGLE })
  @ApiOperation({ summary: 'Activar/desactivar un número' })
  async setActive(
    @Param('id') organizationId: string,
    @Param('configId') configId: string,
    @Body('isActive') isActive: boolean,
  ): Promise<ApiResponse> {
    await this.getOwnedConfigOrThrow(organizationId, configId);
    const success = await this.whatsappConfigService.updateIsActive(configId, isActive);
    return new ApiResponseBuilder().setData(success).build();
  }

  @Patch(':configId/approve')
  @Audit('approve', 'organizations/whatsapp', { resourceIdParam: 'configId' })
  @ApiOperation({
    summary: 'Aprobar un número dado de alta por el cliente (tras integrarlo en YCloud)',
  })
  async approve(
    @Param('id') organizationId: string,
    @Param('configId') configId: string,
  ): Promise<ApiResponse> {
    await this.getOwnedConfigOrThrow(organizationId, configId);
    const success = await this.whatsappConfigService.approve(configId);
    return new ApiResponseBuilder().setData(success).build();
  }

  // ─── Templates ────────────────────────────────────────────────────────

  @Get(':configId/templates')
  @ApiOperation({ summary: 'Listar templates de un número' })
  async listTemplates(
    @Param('id') organizationId: string,
    @Param('configId') configId: string,
  ): Promise<ApiResponse> {
    await this.getOwnedConfigOrThrow(organizationId, configId);
    const templates = await this.whatsappConfigService.listTemplates(configId);
    return new ApiResponseBuilder().setData(templates).build();
  }

  /**
   * Trae las plantillas de la WABA del número (Meta o YCloud, según su proveedor) y las guarda.
   * Ruta más específica que `:configId/templates`, pero con verbo distinto: no chocan.
   */
  @Post(':configId/templates/import')
  @Audit('import', 'organizations/whatsapp/templates', { resourceIdParam: 'configId' })
  @ApiOperation({ summary: 'Importar las plantillas de la WABA del número' })
  async importTemplates(
    @Param('id') organizationId: string,
    @Param('configId') configId: string,
  ): Promise<ApiResponse> {
    await this.getOwnedConfigOrThrow(organizationId, configId);
    const summary = await this.templateImportService.importTemplates(configId);
    return new ApiResponseBuilder().setData(summary).build();
  }

  /**
   * Crea la plantilla en la WABA del número (siempre posicional) y la guarda en revisión. Recurso
   * de auditoría propio: crear en Meta sale de la plataforma, no es lo mismo que capturar a mano.
   */
  @Post(':configId/templates/remote')
  @Audit('create', 'organizations/whatsapp/templates/remote', { resourceIdParam: 'configId' })
  @ApiOperation({ summary: 'Crear una plantilla en la WABA del número y mandarla a revisión' })
  async createRemoteTemplate(
    @Param('id') organizationId: string,
    @Param('configId') configId: string,
    @Body() dto: CreateRemoteTemplateDto,
  ): Promise<ApiResponse> {
    await this.getOwnedConfigOrThrow(organizationId, configId);
    const template = await this.templateAuthoringService.create(configId, toTemplateDraft(dto));
    return new ApiResponseBuilder().setData(template).build();
  }

  /**
   * Sube la imagen del header de una plantilla, como cuerpo binario (`application/octet-stream`).
   * Solo la guarda: se usa al crear o editar la plantilla (`headerImageId`) o al asignársela a una
   * ya existente. Se valida por sus bytes y se vuelve a generar como JPEG.
   */
  @Put(':configId/templates/header-image')
  @ApiOperation({ summary: 'Subir la imagen del header de una plantilla' })
  async uploadTemplateHeaderImage(
    @Param('id') organizationId: string,
    @Param('configId') configId: string,
    @Req() req: Request,
  ): Promise<ApiResponse> {
    await this.getOwnedConfigOrThrow(organizationId, configId);
    const imageId = await this.templateHeaderImages.store(configId, uploadedImageOf(req));
    return new ApiResponseBuilder().setData({ imageId }).build();
  }

  /** La imagen de un header, para verla en el panel. */
  @Get(':configId/templates/header-image/:imageId')
  @ApiOperation({ summary: 'Ver la imagen del header de una plantilla' })
  async getTemplateHeaderImage(
    @Param('id') organizationId: string,
    @Param('configId') configId: string,
    @Param('imageId', ParseUUIDPipe) imageId: string,
    @Res() res: Response,
  ): Promise<void> {
    await this.getOwnedConfigOrThrow(organizationId, configId);
    sendStoredImage(res, this.templateHeaderImages.stream(configId, imageId));
  }

  /**
   * Consulta en la WABA el estado de las plantillas ya guardadas. Solo lee del proveedor y
   * actualiza estados; no crea ni desactiva nada, así que no se audita.
   */
  @Post(':configId/templates/refresh-status')
  @ApiOperation({ summary: 'Actualizar el estado de revisión de las plantillas del número' })
  async refreshTemplateStatuses(
    @Param('id') organizationId: string,
    @Param('configId') configId: string,
  ): Promise<ApiResponse> {
    await this.getOwnedConfigOrThrow(organizationId, configId);
    const result = await this.templateImportService.refreshStatuses(configId);
    return new ApiResponseBuilder().setData(result).build();
  }

  @Post(':configId/templates')
  @Audit('create', 'organizations/whatsapp/templates', { resourceIdParam: 'configId' })
  @ApiOperation({ summary: 'Crear un template en un número' })
  async createTemplate(
    @Param('id') organizationId: string,
    @Param('configId') configId: string,
    @Body() dto: CreateTemplateDto,
  ): Promise<ApiResponse> {
    await this.getOwnedConfigOrThrow(organizationId, configId);
    const template = await this.whatsappConfigService.createTemplate(configId, dto);
    return new ApiResponseBuilder().setData(template).build();
  }

  /**
   * Edita la plantilla en la WABA (reemplaza sus componentes) y la deja de nuevo en revisión.
   * Ruta más específica que `templates/:templateId`, con el mismo verbo: va antes.
   */
  @Patch('templates/:templateId/remote')
  @Audit('update', 'organizations/whatsapp/templates/remote', { resourceIdParam: 'templateId' })
  @ApiOperation({ summary: 'Editar una plantilla en la WABA y mandarla a revisión' })
  async editRemoteTemplate(
    @Param('id') organizationId: string,
    @Param('templateId') templateId: string,
    @Body() dto: CreateRemoteTemplateDto,
  ): Promise<ApiResponse> {
    await this.assertTemplateBelongsToOrg(organizationId, templateId);
    const template = await this.templateAuthoringService.edit(templateId, toTemplateDraft(dto));
    return new ApiResponseBuilder().setData(template).build();
  }

  /**
   * Asigna la imagen que se envía por defecto en una plantilla con header de imagen. No pasa por
   * Meta. Ruta más específica que `templates/:templateId`, con el mismo verbo: va antes.
   */
  @Patch('templates/:templateId/header-image')
  @Audit('update', 'organizations/whatsapp/templates', { resourceIdParam: 'templateId' })
  @ApiOperation({ summary: 'Asignar la imagen por defecto del header de una plantilla' })
  async setTemplateHeaderImage(
    @Param('id') organizationId: string,
    @Param('templateId') templateId: string,
    @Body() dto: SetTemplateHeaderImageDto,
  ): Promise<ApiResponse> {
    await this.assertTemplateBelongsToOrg(organizationId, templateId);
    const template = await this.templateAuthoringService.setHeaderImage(templateId, dto.imageId);
    return new ApiResponseBuilder().setData(template).build();
  }

  @Patch('templates/:templateId')
  @Audit('update', 'organizations/whatsapp/templates', { resourceIdParam: 'templateId' })
  @ApiOperation({ summary: 'Editar un template' })
  async updateTemplate(
    @Param('id') organizationId: string,
    @Param('templateId') templateId: string,
    @Body() dto: UpdateTemplateDto,
  ): Promise<ApiResponse> {
    await this.assertTemplateBelongsToOrg(organizationId, templateId);
    const template = await this.whatsappConfigService.updateTemplate(templateId, dto);
    return new ApiResponseBuilder().setData(template).build();
  }

  @Delete('templates/:templateId')
  @Audit('delete', 'organizations/whatsapp/templates', { resourceIdParam: 'templateId' })
  @ApiOperation({ summary: 'Borrar un template' })
  async deleteTemplate(
    @Param('id') organizationId: string,
    @Param('templateId') templateId: string,
  ): Promise<ApiResponse> {
    await this.assertTemplateBelongsToOrg(organizationId, templateId);
    const success = await this.whatsappConfigService.deleteTemplate(templateId);
    return new ApiResponseBuilder().setData(success).build();
  }

  private async assertTemplateBelongsToOrg(organizationId: string, templateId: string) {
    const template = await this.whatsappConfigService.getTemplate(templateId);
    if (!template) {
      throw new NotFoundException('Template not found');
    }
    await this.getOwnedConfigOrThrow(organizationId, template.whatsAppConfigId);
  }
}
