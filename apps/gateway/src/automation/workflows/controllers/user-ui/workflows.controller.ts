import { ParsePageSizePipe } from '@/platform/common/pipes/parse-page-size.pipe';
import { TriggerType } from '@tesseract/database';
import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  HttpCode,
  HttpStatus,
  DefaultValuePipe,
  Header,
  StreamableFile,
  Res,
} from '@nestjs/common';
import { WorkflowsService } from '../../workflows.service';
import { ExecutionsService } from '@/automation/executions/executions.service';
import { UpdateWorkflowDto, ExecuteWorkflowDto } from '../../dto';
import { JwtAuthGuard } from '@/identity/auth/guards/jwt-auth.guard';
import { CurrentUser } from '@/identity/auth/decorators/current-user.decorator';
import { UserPayload } from '@/platform/common/types/jwt-payload.type';
import {
  ApiResponseBuilder,
  DashboardWorkflowDto,
  PaginatedResponse,
  UserRole,
  WorkflowCategory,
  WorkflowStatsDto,
} from '@tesseract/types';
import { Response } from 'express';
import { RolesGuard } from '@/identity/auth/guards/roles.guard';
import { Roles } from '@/identity/auth/decorators/roles.decorator';
import { readExecutionResult } from '@/automation/executions/execution-result';
import { Audit } from '@/platform/audit/audit.decorator';

/**
 * Controller de Workflows
 * Maneja todas las peticiones HTTP relacionadas con workflows
 */
@Controller('workflows')
@UseGuards(JwtAuthGuard, RolesGuard)
export class WorkflowsController {
  constructor(
    private readonly workflowsService: WorkflowsService,
    private readonly executionsService: ExecutionsService,
  ) {}

  /**
   * GET /workflows/node-catalog
   * Catálogo autodescriptivo de tipos de nodo del motor (JSON Schema por tipo,
   * puertos, contrato de templates). El futuro editor visual consume esto para
   * renderizar la paleta de nodos y los formularios de config.
   */
  @Get('node-catalog')
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.VIEWER)
  async getNodeCatalog(@Query('graphType', new DefaultValuePipe('pipeline')) graphType: string) {
    const apiResponse = new ApiResponseBuilder<Record<string, unknown>>();
    const catalog = await this.workflowsService.getNodeCatalog(graphType);
    apiResponse.setData(catalog).setMessage('Node catalog retrieved successfully').setSuccess(true);
    return apiResponse.build();
  }

  /**
   * GET /workflows/dashboard
   * Obtener datos para el dashboard de workflows (paginado)
   */
  @Get('dashboard')
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.VIEWER)
  async getDashboardData(
    @CurrentUser() user: UserPayload,
    @Res() res: Response,
    @Query('cursor') cursor: string | null = null,
    @Query('pageSize', ParsePageSizePipe) pageSize: number,
    @Query('action') action: 'next' | 'prev' | null = null,
    @Query('search') search?: string,
    @Query('isActive') isActive?: string,
    @Query('category') category?: WorkflowCategory,
  ): Promise<Response<ApiResponseBuilder<PaginatedResponse<DashboardWorkflowDto>>>> {
    const apiResponse = new ApiResponseBuilder<PaginatedResponse<DashboardWorkflowDto>>();

    // Parse boolean filter (query params come as strings)
    const isActiveBool = isActive === 'true' ? true : isActive === 'false' ? false : undefined;

    const result = await this.workflowsService.getDashboardData(
      user.organizationId,
      cursor,
      pageSize,
      action,
      {
        search,
        isActive: isActiveBool,
        category,
      },
    );

    if (result.items.length === 0) {
      apiResponse
        .setStatusCode(HttpStatus.OK)
        .setMessage('No workflows found with current filters')
        .setData(result);
      return res.status(HttpStatus.OK).json(apiResponse.build());
    }

    apiResponse
      .setData(result)
      .setMessage('Dashboard workflows data retrieved successfully')
      .setSuccess(true);
    return res.status(HttpStatus.OK).json(apiResponse.build());
  }

  /**
   * GET /workflows/stats
   * Obtener estadísticas globales de la organización
   */
  @Get('stats')
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.VIEWER)
  async getStats(
    @CurrentUser() user: UserPayload,
    @Res() res: Response,
  ): Promise<Response<ApiResponseBuilder<WorkflowStatsDto>>> {
    const apiResponse = new ApiResponseBuilder<WorkflowStatsDto>();
    const stats = await this.workflowsService.getStats(user.organizationId);
    apiResponse.setData(stats).setMessage('Workflow stats retrieved successfully').setSuccess(true);
    return res.status(HttpStatus.OK).json(apiResponse.build());
  }

  /**
   * GET /workflows/:id
   * Obtener un workflow específico
   */
  @Get(':id')
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.VIEWER)
  async getById(@CurrentUser() user: UserPayload, @Param('id') id: string) {
    return this.workflowsService.findOne(user.organizationId, id);
  }

  /**
   * PUT /workflows/:id
   * Actualizar un workflow
   */
  @Put(':id')
  @Audit('update', 'workflows')
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async update(
    @CurrentUser() user: UserPayload,
    @Param('id') id: string,
    @Body() updateDto: UpdateWorkflowDto,
  ) {
    return this.workflowsService.update(user.organizationId, id, updateDto);
  }

  /**
   * DELETE /workflows/:id
   * Eliminar un workflow (soft delete)
   */
  @Delete(':id')
  @Audit('delete', 'workflows')
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async remove(@CurrentUser() user: UserPayload, @Param('id') id: string) {
    return this.workflowsService.remove(user.organizationId, id);
  }

  /**
   * POST /workflows/:id/execute
   * Ejecutar un workflow
   */
  @Post(':id/execute')
  @HttpCode(HttpStatus.CREATED)
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.VIEWER)
  async execute(
    @CurrentUser() user: UserPayload,
    @Param('id') id: string,
    @Body() executeDto: ExecuteWorkflowDto,
  ) {
    const execution = await this.workflowsService.execute(
      user.organizationId,
      id,
      executeDto.input,
      { ...executeDto.metadata, channel: 'dashboard' },
      user.sub,
      undefined, // whatsappData (execute lo lleva; executeStream no)
      undefined, // apiKeyId
      TriggerType.MANUAL, // trigger: UI executions are manual
    );

    // Transformar respuesta para ocultar metadata interna (DTO simplificado)
    const result = readExecutionResult(execution.result);
    const messages = result?.messages ?? [];
    const lastMessage = messages.length > 0 ? messages[messages.length - 1] : null;
    const assistantContent = lastMessage?.role === 'assistant' ? lastMessage.content : null;

    return {
      conversationId: result?.conversationId,
      content: assistantContent,
      metadata: {
        execution_time_ms: result?.metadata?.execution_time_ms,
      },
    };
  }

  /**
   * POST /workflows/:id/execute/stream
   * Ejecutar un workflow en modo streaming
   * Retorna: Content-Type: text/event-stream
   */
  @Post(':id/execute/stream')
  @Header('Content-Type', 'text/event-stream')
  @Header('Cache-Control', 'no-cache')
  @Header('Connection', 'keep-alive')
  @Header('X-Accel-Buffering', 'no')
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.VIEWER)
  async executeStream(
    @CurrentUser() user: UserPayload,
    @Param('id') id: string,
    @Body() executeDto: ExecuteWorkflowDto,
  ): Promise<StreamableFile> {
    const stream = await this.workflowsService.executeStream(
      user.organizationId,
      id,
      executeDto.input,
      { ...executeDto.metadata, channel: 'dashboard' },
      user.sub,
      undefined, // apiKeyId
      TriggerType.MANUAL, // trigger: UI executions are manual
    );

    return new StreamableFile(stream);
  }

  /**
   * GET /workflows/:id/metrics
   * Obtiene métricas detalladas de un workflow (Charts, KPIs)
   *
   * `tz` elige la zona de las series: por defecto la de la organización, que es la que
   * usan todas las gráficas del producto. `workflow` solo tiene sentido cuando ese
   * workflow define una zona propia distinta.
   */
  @Get(':id/metrics')
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.VIEWER)
  async getMetrics(
    @CurrentUser() user: UserPayload,
    @Param('id') id: string,
    @Query('period', new DefaultValuePipe('30d')) period?: string,
    @Query('tz', new DefaultValuePipe('organization')) tz?: string,
  ) {
    return this.workflowsService.getMetrics(user.organizationId, id, period, tz === 'workflow');
  }

  /**
   * GET /workflows/:id/hourly-distribution
   * Distribución de ejecuciones del workflow por hora del día. Devuelve las 24 franjas.
   */
  @Get(':id/hourly-distribution')
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.VIEWER)
  async getHourlyDistribution(
    @CurrentUser() user: UserPayload,
    @Param('id') id: string,
    @Query('period', new DefaultValuePipe('30d')) period?: string,
    @Query('tz', new DefaultValuePipe('organization')) tz?: string,
  ) {
    return this.executionsService.getHourlyDistribution(user.organizationId, period, {
      workflowId: id,
      useWorkflowTimezone: tz === 'workflow',
    });
  }
}
