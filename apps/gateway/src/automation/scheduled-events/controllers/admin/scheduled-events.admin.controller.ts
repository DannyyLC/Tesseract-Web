import { Body, Controller, Get, Param, Patch, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiResponse, ApiResponseBuilder, UserRole } from '@tesseract/types';
import { Roles } from '@/identity/auth/decorators/roles.decorator';
import { JwtAuthGuard } from '@/identity/auth/guards/jwt-auth.guard';
import { RolesGuard } from '@/identity/auth/guards/roles.guard';
import { ScheduledEventsDispatcherService } from '../../core/scheduled-events-dispatcher.service';
import { ScheduledEventsPlatformService } from '../../core/scheduled-events-platform.service';
import { ScheduledEventsToolAdminService } from '../../core/scheduled-events-tool-admin.service';
import { ScheduledEventsService, toEventView } from '../../core/scheduled-events.service';
import {
  AdminListScheduledEventsQueryDto,
  SetEventTemplatesDto,
  UpdatePlatformEventScheduleDto,
} from '../../dto/scheduled-event.dto';

/**
 * Eventos programados para el super admin: ve todos los niveles (incluidos los internos de
 * plataforma) de todas las organizaciones, da de alta la tool de eventos en un workflow y fija su
 * plantilla. Las rutas de `/admin` se registran solas en la bitácora.
 */
@ApiTags('Admin - Scheduled events')
@ApiBearerAuth('access-token')
@Controller('admin')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.SUPER_ADMIN)
export class ScheduledEventsAdminController {
  constructor(
    private readonly scheduledEventsService: ScheduledEventsService,
    private readonly toolAdmin: ScheduledEventsToolAdminService,
    private readonly dispatcher: ScheduledEventsDispatcherService,
    private readonly platformEvents: ScheduledEventsPlatformService,
  ) {}

  @Get('scheduled-events/platform')
  @ApiOperation({
    summary: 'Eventos de plataforma (acciones fijas) y estado del cierre obligatorio',
  })
  async listPlatform(): Promise<ApiResponse> {
    return new ApiResponseBuilder().setData(await this.platformEvents.list()).build();
  }

  @Patch('scheduled-events/platform/:id/schedule')
  @ApiOperation({ summary: 'Cambiar el horario de un evento de plataforma' })
  async updatePlatformSchedule(
    @Param('id') id: string,
    @Body() body: UpdatePlatformEventScheduleDto,
  ): Promise<ApiResponse> {
    const event = await this.platformEvents.updateSchedule(id, body);
    return new ApiResponseBuilder()
      .setData(toEventView(event))
      .setMessage('Horario actualizado')
      .build();
  }

  @Post('scheduled-events/platform/:id/pause')
  @ApiOperation({ summary: 'Pausar un evento de plataforma' })
  async pausePlatform(@Param('id') id: string): Promise<ApiResponse> {
    const event = await this.platformEvents.pause(id);
    return new ApiResponseBuilder()
      .setData(toEventView(event))
      .setMessage('Evento pausado')
      .build();
  }

  @Post('scheduled-events/platform/:id/resume')
  @ApiOperation({ summary: 'Reanudar un evento de plataforma desde su siguiente ocurrencia' })
  async resumePlatform(@Param('id') id: string): Promise<ApiResponse> {
    const event = await this.platformEvents.resume(id);
    return new ApiResponseBuilder()
      .setData(toEventView(event))
      .setMessage('Evento reanudado')
      .build();
  }

  @Get('scheduled-events')
  @ApiOperation({ summary: 'Listar eventos de todas las organizaciones, con filtros' })
  async list(@Query() query: AdminListScheduledEventsQueryDto): Promise<ApiResponse> {
    const events = await this.scheduledEventsService.listForAdmin(query);
    return new ApiResponseBuilder().setData(events.map(toEventView)).build();
  }

  @Post('scheduled-events/dispatch')
  @ApiOperation({
    summary: 'Correr el despachador ahora (lo mismo que hace Cloud Scheduler cada hora)',
  })
  async dispatchNow(): Promise<ApiResponse> {
    const summary = await this.dispatcher.dispatch();
    return new ApiResponseBuilder().setData(summary).build();
  }

  @Get('organizations/:organizationId/workflows/:workflowId/scheduled-events-tool')
  @ApiOperation({ summary: 'Tool de eventos de un workflow y plantillas que se le pueden asignar' })
  async getTool(
    @Param('organizationId') organizationId: string,
    @Param('workflowId') workflowId: string,
  ): Promise<ApiResponse> {
    const status = await this.toolAdmin.getForWorkflow(organizationId, workflowId);
    return new ApiResponseBuilder().setData(status).build();
  }

  @Post('organizations/:organizationId/workflows/:workflowId/scheduled-events-tool')
  @ApiOperation({
    summary:
      'Dar de alta la tool de eventos en un workflow (después: agregar su id al `tools` del agente)',
  })
  async enableTool(
    @Param('organizationId') organizationId: string,
    @Param('workflowId') workflowId: string,
  ): Promise<ApiResponse> {
    const tool = await this.toolAdmin.ensureForWorkflow(organizationId, workflowId);
    return new ApiResponseBuilder()
      .setData(tool)
      .setMessage(
        tool.created ? 'Tool de eventos creada' : 'El workflow ya tenía la tool de eventos',
      )
      .build();
  }

  @Put('organizations/:organizationId/scheduled-events-tool/:toolId/templates')
  @ApiOperation({ summary: 'Fijar la plantilla de eventos por canal de una tool de eventos' })
  async setTemplates(
    @Param('organizationId') organizationId: string,
    @Param('toolId') toolId: string,
    @Body() body: SetEventTemplatesDto,
  ): Promise<ApiResponse> {
    const tool = await this.toolAdmin.setTemplates(organizationId, toolId, body);
    return new ApiResponseBuilder().setData(tool).setMessage('Plantillas actualizadas').build();
  }
}
