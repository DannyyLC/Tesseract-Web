import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ScheduledEventActorType } from '@tesseract/database';
import { ApiResponse, ApiResponseBuilder, UserRole } from '@tesseract/types';
import { CurrentUser } from '@/identity/auth/decorators/current-user.decorator';
import { Roles } from '@/identity/auth/decorators/roles.decorator';
import { JwtAuthGuard } from '@/identity/auth/guards/jwt-auth.guard';
import { RolesGuard } from '@/identity/auth/guards/roles.guard';
import { Audit } from '@/platform/audit/audit.decorator';
import { UserPayload } from '@/platform/common/types/jwt-payload.type';
import { ScheduledEventsService, toEventView } from '../../core/scheduled-events.service';
import {
  CreateScheduledEventDto,
  ListScheduledEventsQueryDto,
  UpdateScheduledEventDto,
} from '../../dto/scheduled-event.dto';

/**
 * Eventos programados desde el panel de la organización.
 *
 * Permisos: `OWNER` y `ADMIN` ven, crean, editan y borran; `VIEWER` solo ve (igual que ve las
 * conversaciones). No hay distinción entre lo que creó una persona y lo que creó el agente. Los
 * eventos internos de plataforma no salen nunca: el filtro está en la consulta.
 */
@ApiTags('Scheduled events')
@ApiBearerAuth('access-token')
@Controller('scheduled-events')
@UseGuards(JwtAuthGuard, RolesGuard)
export class ScheduledEventsController {
  constructor(private readonly scheduledEventsService: ScheduledEventsService) {}

  @Get()
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.VIEWER)
  @ApiOperation({ summary: 'Listar eventos de la organización (por conversación o workflow)' })
  async list(
    @CurrentUser() user: UserPayload,
    @Query() query: ListScheduledEventsQueryDto,
  ): Promise<ApiResponse> {
    const events = await this.scheduledEventsService.listForOrganization(
      user.organizationId,
      query,
    );
    return new ApiResponseBuilder().setData(events.map(toEventView)).build();
  }

  @Get('limits')
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.VIEWER)
  @ApiOperation({ summary: 'Límites de eventos de la organización' })
  async limits(@CurrentUser() user: UserPayload): Promise<ApiResponse> {
    const limits = await this.scheduledEventsService.getLimits(user.organizationId);
    const { settings } = this.scheduledEventsService;
    return new ApiResponseBuilder()
      .setData({
        ...limits,
        toleranceMinMinutes: settings.toleranceMinMinutes,
        toleranceMaxMinutes: settings.toleranceMaxMinutes,
        toleranceDefaultMinutes: settings.toleranceDefaultMinutes,
        minSeparationMinutes: settings.minSeparationMinutes,
        maxNoteLength: settings.maxNoteLength,
      })
      .build();
  }

  @Post()
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  @Audit('create', 'scheduled-events')
  @ApiOperation({ summary: 'Programar un evento en una conversación' })
  async create(
    @CurrentUser() user: UserPayload,
    @Body() body: CreateScheduledEventDto,
  ): Promise<ApiResponse> {
    const dueAt = await this.scheduledEventsService.resolveLocalDueAt(
      user.organizationId,
      { conversationId: body.conversationId },
      body.dueAtLocal,
    );
    const event = await this.scheduledEventsService.createConversationEvent({
      organizationId: user.organizationId,
      conversationId: body.conversationId,
      dueAt,
      notes: body.notes,
      toleranceMinutes: body.toleranceMinutes,
      actor: { type: ScheduledEventActorType.USER, id: user.sub },
    });
    return new ApiResponseBuilder()
      .setData(toEventView(event))
      .setMessage('Evento programado')
      .build();
  }

  @Patch(':id')
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  @Audit('update', 'scheduled-events')
  @ApiOperation({ summary: 'Editar fecha, nota o tolerancia de un evento pendiente' })
  async update(
    @CurrentUser() user: UserPayload,
    @Param('id') id: string,
    @Body() body: UpdateScheduledEventDto,
  ): Promise<ApiResponse> {
    const dueAt = body.dueAtLocal
      ? await this.scheduledEventsService.resolveLocalDueAt(
          user.organizationId,
          { eventId: id },
          body.dueAtLocal,
        )
      : undefined;
    const event = await this.scheduledEventsService.updateEvent(user.organizationId, id, {
      ...(dueAt && { dueAt }),
      ...(body.notes !== undefined && { notes: body.notes }),
      ...(body.toleranceMinutes !== undefined && { toleranceMinutes: body.toleranceMinutes }),
      actor: { type: ScheduledEventActorType.USER, id: user.sub },
    });
    return new ApiResponseBuilder()
      .setData(toEventView(event))
      .setMessage('Evento actualizado')
      .build();
  }

  @Delete(':id')
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  @Audit('delete', 'scheduled-events')
  @ApiOperation({ summary: 'Eliminar un evento pendiente' })
  async remove(@CurrentUser() user: UserPayload, @Param('id') id: string): Promise<ApiResponse> {
    await this.scheduledEventsService.deleteEvent(user.organizationId, id);
    return new ApiResponseBuilder().setData({ id }).setMessage('Evento eliminado').build();
  }
}
