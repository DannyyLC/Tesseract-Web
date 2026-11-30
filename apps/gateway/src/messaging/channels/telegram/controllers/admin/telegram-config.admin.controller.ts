import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { ApiResponse, ApiResponseBuilder, UserRole } from '@tesseract/types';
import { TelegramConfig } from '@tesseract/database';
import { JwtAuthGuard } from '@/identity/auth/guards/jwt-auth.guard';
import { RolesGuard } from '@/identity/auth/guards/roles.guard';
import { Roles } from '@/identity/auth/decorators/roles.decorator';
import { WorkflowsService } from '@/automation/workflows/workflows.service';
import { TelegramConfigService } from '../../telegram-config.service';
import { toPublicTelegramConfig } from '../../telegram-config.presenter';
import { CreateTelegramConfigDto, SetTelegramActiveDto, UpdateTelegramConfigDto } from '../../dto';
import { Audit, IS_ACTIVE_TOGGLE } from '@/platform/audit/audit.decorator';

/**
 * Bots de Telegram de una organización, para el super admin — tab "Canales" en
 * /admin/organizaciones/:id. Mismo servicio que usa el panel del cliente
 * (`TelegramConfigService`), pero la organización viene del path, no del JWT de quien
 * llama. Mismo patrón que `WhatsappConfigAdminController`.
 */
@ApiTags('Admin - Telegram Config')
@ApiBearerAuth('access-token')
@Controller('admin/organizations/:id/telegram')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.SUPER_ADMIN)
export class TelegramConfigAdminController {
  constructor(
    private readonly telegramConfigService: TelegramConfigService,
    private readonly workflowsService: WorkflowsService,
  ) {}

  private async assertWorkflowBelongsToOrg(organizationId: string, workflowId?: string | null) {
    if (!workflowId) return;
    const workflow = await this.workflowsService.getRoutingState(organizationId, workflowId);
    if (!workflow) {
      throw new BadRequestException('Workflow not found in this organization');
    }
  }

  private async getOwnedConfigOrThrow(organizationId: string, configId: string) {
    const config = await this.telegramConfigService.getTelegramConfigById(configId);
    if (config?.organizationId !== organizationId) {
      throw new NotFoundException('Telegram config not found in this organization');
    }
    return config;
  }

  private async registerWebhookOrRecordError(config: TelegramConfig): Promise<void> {
    try {
      await this.telegramConfigService.registerWebhook(config);
    } catch (error) {
      await this.telegramConfigService.updateConnectionError(
        config.id,
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  @Get()
  @ApiOperation({ summary: 'Listar los bots de Telegram de la organización' })
  async list(@Param('id') organizationId: string): Promise<ApiResponse> {
    const records = await this.telegramConfigService.getConfigsByOrganization(organizationId);
    return new ApiResponseBuilder().setData(records.map(toPublicTelegramConfig)).build();
  }

  @Post()
  @Audit('create', 'organizations/telegram', { resourceIdParam: 'configId' })
  @ApiOperation({ summary: 'Dar de alta un bot ligado a un workflow' })
  async create(
    @Param('id') organizationId: string,
    @Body() dto: CreateTelegramConfigDto,
  ): Promise<ApiResponse> {
    await this.assertWorkflowBelongsToOrg(organizationId, dto.workflowId);

    try {
      // Lo da de alta un super admin, que ya sabe de quién es: nace aprobado.
      const record = await this.telegramConfigService.createRecord(
        organizationId,
        dto.workflowId,
        dto.botToken,
        { displayName: dto.displayName, description: dto.description },
        true,
      );
      // Nace aprobado, así que ya puede operar: se le registra el webhook en el acto, o
      // quedaría mudo sin que exista otra vía para conectarlo. Si falla, el alta sigue
      // en pie y el error queda en la fila para reintentar.
      await this.registerWebhookOrRecordError(record);
      const created = await this.telegramConfigService.getTelegramConfigById(record.id);
      return new ApiResponseBuilder().setData(toPublicTelegramConfig(created ?? record)).build();
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      throw new BadRequestException('Failed to create Telegram config');
    }
  }

  @Patch(':configId')
  @ApiOperation({ summary: 'Editar nombre/descripción, rotar el token o reasignar el workflow' })
  async update(
    @Param('id') organizationId: string,
    @Param('configId') configId: string,
    @Body() dto: UpdateTelegramConfigDto,
  ): Promise<ApiResponse> {
    await this.getOwnedConfigOrThrow(organizationId, configId);
    if (dto.workflowId) {
      await this.assertWorkflowBelongsToOrg(organizationId, dto.workflowId);
    }

    const success = await this.telegramConfigService.updateConfig(configId, dto);
    return new ApiResponseBuilder().setData(success).build();
  }

  @Delete(':configId')
  @ApiOperation({ summary: 'Eliminar un bot' })
  async remove(
    @Param('id') organizationId: string,
    @Param('configId') configId: string,
  ): Promise<ApiResponse> {
    const config = await this.getOwnedConfigOrThrow(organizationId, configId);
    const success = await this.telegramConfigService.deleteRecordAndWebhook(config);
    return new ApiResponseBuilder().setData(success).build();
  }

  @Patch(':configId/active')
  @Audit('update', 'organizations/telegram', { resourceIdParam: 'configId', toggle: IS_ACTIVE_TOGGLE })
  @ApiOperation({ summary: 'Activar/desactivar un bot' })
  async setActive(
    @Param('id') organizationId: string,
    @Param('configId') configId: string,
    @Body() { isActive }: SetTelegramActiveDto,
  ): Promise<ApiResponse> {
    await this.getOwnedConfigOrThrow(organizationId, configId);
    const success = await this.telegramConfigService.updateIsActive(configId, isActive);
    return new ApiResponseBuilder().setData(success).build();
  }

  @Patch(':configId/approve')
  @Audit('approve', 'organizations/telegram', { resourceIdParam: 'configId' })
  @ApiOperation({ summary: 'Aprobar un bot dado de alta por el cliente' })
  async approve(
    @Param('id') organizationId: string,
    @Param('configId') configId: string,
  ): Promise<ApiResponse> {
    await this.getOwnedConfigOrThrow(organizationId, configId);
    const success = await this.telegramConfigService.approve(configId);
    return new ApiResponseBuilder().setData(success).build();
  }

  // Cada llamada rota el secreto del webhook y consume la cuota de la Bot API.
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @Post(':configId/webhook/register')
  @Audit('register-webhook', 'organizations/telegram', { resourceIdParam: 'configId' })
  @ApiOperation({ summary: 'Registrar (o reintentar) el webhook de un bot ante Telegram' })
  async registerWebhook(
    @Param('id') organizationId: string,
    @Param('configId') configId: string,
  ): Promise<ApiResponse> {
    const config = await this.getOwnedConfigOrThrow(organizationId, configId);
    try {
      const result = await this.telegramConfigService.registerWebhook(config);
      return new ApiResponseBuilder().setData(result).build();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await this.telegramConfigService.updateConnectionError(configId, message);
      throw new BadRequestException(`No se pudo registrar el webhook: ${message}`);
    }
  }
}
