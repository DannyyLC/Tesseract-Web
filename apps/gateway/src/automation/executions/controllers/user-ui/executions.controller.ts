import { ParsePageSizePipe } from '@/platform/common/pipes/parse-page-size.pipe';
import {
  Controller,
  Get,
  Post,
  Param,
  Query,
  UseGuards,
  HttpCode,
  HttpStatus,
  Delete,
  Res,
  DefaultValuePipe,
  ParseEnumPipe,
} from '@nestjs/common';
import { ExecutionStatus, TriggerType } from '@tesseract/database';
import { ExecutionsService } from '../../executions.service';
import { JwtAuthGuard } from '@/identity/auth/guards/jwt-auth.guard';
import { CurrentUser } from '@/identity/auth/decorators/current-user.decorator';
import { UserPayload } from '@/platform/common/types/jwt-payload.type';
import { DashboardExecutionDto, ExecutionStatsQueryDto } from '../../dto';
import {
  ApiResponse,
  ApiResponseBuilder,
  HourlyDistributionDto,
  PaginatedResponse,
  UserRole,
} from '@tesseract/types';
import { Response } from 'express';
import { RolesGuard } from '@/identity/auth/guards/roles.guard';
import { Roles } from '@/identity/auth/decorators/roles.decorator';
import { Audit } from '@/platform/audit/audit.decorator';
/**
 * Controller de Executions
 * Maneja el historial y estado de las ejecuciones de workflows
 *
 * Base path: /executions
 * Todos los endpoints requieren autenticación JWT (solo para usuarios desde UI)
 *
 * Responsabilidades:
 * - Consultar historial de ejecuciones
 * - Ver detalles de una ejecución específica
 * - Cancelar ejecuciones en progreso
 * - Obtener estadísticas de ejecuciones
 */
@Controller('executions')
@UseGuards(JwtAuthGuard, RolesGuard)
export class ExecutionsController {
  constructor(private readonly executionsService: ExecutionsService) {}

  /**
   * GET /executions/dashboard
   * Obtener datos para el dashboard de ejecuciones (paginado)
   */
  @Get('dashboard')
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.VIEWER)
  async getDashboardData(
    @CurrentUser() user: UserPayload,
    @Query('cursor') cursor: string | null = null,
    @Query('pageSize', ParsePageSizePipe) pageSize: number,
    @Query('action') action: 'next' | 'prev' | null = null,
    @Query('workflowId') workflowId: string | undefined,
    @Query('userId') userId: string | undefined,
    @Query('startDate') startDate: Date | undefined,
    @Query('endDate') endDate: Date | undefined,
    // Validados contra el enum: un valor inválido es un 400, no un error de Prisma (500).
    @Query('status', new ParseEnumPipe(ExecutionStatus, { optional: true }))
    status: ExecutionStatus | undefined,
    @Query('trigger', new ParseEnumPipe(TriggerType, { optional: true }))
    trigger: TriggerType | undefined,
    @Res() res: Response,
  ): Promise<Response<ApiResponse<PaginatedResponse<DashboardExecutionDto>>>> {
    const apiResponse = new ApiResponseBuilder<PaginatedResponse<DashboardExecutionDto>>();
    const data = await this.executionsService.getDashboardData(
      user.organizationId,
      cursor,
      pageSize,
      action,
      {
        workflowId,
        userId,
        startDate,
        endDate,
        status,
        trigger,
      },
    );
    apiResponse
      .setData(data)
      .setMessage('Dashboard executions data retrieved successfully')
      .setSuccess(true);
    return res.status(200).json(apiResponse.build());
  }

  /**
   * GET /executions/hourly-distribution
   * Distribución de ejecuciones por hora del día, en la zona de la organización.
   *
   * Responde "¿a qué hora recibo mensajes?". Devuelve siempre las 24 franjas.
   */
  @Get('hourly-distribution')
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.VIEWER)
  async getHourlyDistribution(
    @CurrentUser() user: UserPayload,
    @Query('period', new DefaultValuePipe('30d')) period: string,
    @Res() res: Response,
  ) {
    const apiResponse = new ApiResponseBuilder<HourlyDistributionDto>();
    const data = await this.executionsService.getHourlyDistribution(user.organizationId, period);
    apiResponse
      .setData(data)
      .setMessage('Hourly distribution retrieved successfully')
      .setSuccess(true);
    return res.status(HttpStatus.OK).json(apiResponse.build());
  }

  /**
   * GET /executions/response-time
   * Tiempo que tarda el bot en generar sus respuestas (mediana, p90, por día y por workflow).
   */
  @Get('response-time')
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.VIEWER)
  async getResponseTime(
    @CurrentUser() user: UserPayload,
    @Query() query: ExecutionStatsQueryDto,
    @Res() res: Response,
  ) {
    const apiResponse = new ApiResponseBuilder<unknown>();
    const data = await this.executionsService.getResponseTime(
      user.organizationId,
      query.period ?? '30d',
    );
    apiResponse.setData(data).setMessage('Response time retrieved successfully').setSuccess(true);
    return res.status(HttpStatus.OK).json(apiResponse.build());
  }

  /**
   * GET /executions/stats
   * Obtiene estadísticas generales de ejecuciones de la organización
   */
  @Get('stats')
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.VIEWER)
  async getStats(
    @CurrentUser() user: UserPayload,
    @Query() query: ExecutionStatsQueryDto,
    @Res() res: Response,
  ) {
    const apiResponse = new ApiResponseBuilder<unknown>();
    const stats = await this.executionsService.getStats(user.organizationId, query.period);
    apiResponse
      .setData(stats)
      .setMessage('Execution stats retrieved successfully')
      .setSuccess(true);
    return res.status(HttpStatus.OK).json(apiResponse.build());
  }

  /**
   * GET /executions/:id
   * Obtiene detalles completos de una ejecución específica
   */
  @Get(':id')
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.VIEWER)
  async getById(@CurrentUser() user: UserPayload, @Param('id') id: string, @Res() res: Response) {
    const apiResponse = new ApiResponseBuilder<unknown>();
    const execution = await this.executionsService.findOneForClient(id, user.organizationId);
    apiResponse
      .setData(execution)
      .setMessage('Execution details retrieved successfully')
      .setSuccess(true);
    return res.status(HttpStatus.OK).json(apiResponse.build());
  }

  /**
   * POST /executions/:id/cancel
   * Cancela una ejecución en progreso
   */
  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async cancel(@CurrentUser() user: UserPayload, @Param('id') id: string, @Res() res: Response) {
    const apiResponse = new ApiResponseBuilder<unknown>();
    const execution = await this.executionsService.cancel(id, user.organizationId);
    apiResponse.setData(execution).setMessage('Ejecución cancelada exitosamente').setSuccess(true);
    return res.status(HttpStatus.OK).json(apiResponse.build());
  }

  /**
   * DELETE /executions/:id
   * Eliminar una ejecución (Soft Delete)
   */
  @Delete(':id')
  @Audit('delete', 'executions')
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async remove(@CurrentUser() user: UserPayload, @Param('id') id: string, @Res() res: Response) {
    const apiResponse = new ApiResponseBuilder<void>();
    await this.executionsService.remove(id, user.organizationId);
    apiResponse.setStatusCode(HttpStatus.OK).setMessage('Execution deleted successfully');
    return res.status(HttpStatus.OK).json(apiResponse.build());
  }
}
