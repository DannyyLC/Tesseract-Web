import { ParsePageSizePipe } from '@/platform/common/pipes/parse-page-size.pipe';
import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Locale } from '@/platform/common/decorators/locale.decorator';
import { SupportedLocale } from '@/platform/common/types/locale.type';
import {
  ApiResponseBuilder,
  PaginatedResponse,
  UserRole,
  WhatsappOutboundStatusDto,
} from '@tesseract/types';
import { HttpStatusCode } from 'axios';
import { Response } from 'express';
import { CurrentUser } from '@/identity/auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '@/identity/auth/guards/jwt-auth.guard';
import { UserPayload } from '@/platform/common/types/jwt-payload.type';
import { DashboardTenantToolDto } from '@tesseract/types';
import { WorkflowIdsDto } from '../../dto/workflow-ids.dto';
import { TenantToolService } from '../../tenant-tool.service';
import { CreateTenantToolDto } from '../../dto/create-tenant-tool.dto';
import { UpdateTenantToolDto } from '../../dto/update-tenant-tool.dto';
import { SetToolCalendarDto } from '../../dto/set-tool-calendar.dto';
import { RolesGuard } from '@/identity/auth/guards/roles.guard';
import { Roles } from '@/identity/auth/decorators/roles.decorator';
import { errorMessage } from '@/platform/common/utils/error-message';
import { TenantTool } from '@tesseract/database';
import { Audit } from '@/platform/audit/audit.decorator';

@Controller('tenant-tool')
@UseGuards(JwtAuthGuard, RolesGuard)
export class TenantToolController {
  constructor(private readonly tenantToolService: TenantToolService) {}

  @Get('dashboard')
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.VIEWER)
  async getDashboardData(
    @CurrentUser() user: UserPayload,
    @Query('cursor') cursor: string | null = null,
    @Query('pageSize', ParsePageSizePipe) pageSize: number,
    @Query('action') action: 'next' | 'prev' | null = null,
    @Res() res: Response,
    @Locale() locale: SupportedLocale,
  ): Promise<Response<PaginatedResponse<DashboardTenantToolDto>>> {
    const apiResponse = new ApiResponseBuilder<PaginatedResponse<DashboardTenantToolDto>>();
    const result = await this.tenantToolService.getDashboardData(
      user.organizationId,
      cursor,
      pageSize,
      action,
      locale,
    );
    if (!result) {
      apiResponse
        .setMessage('No tenant tools found for dashboard')
        .setSuccess(false)
        .setStatusCode(HttpStatusCode.NotFound);
      return res.status(HttpStatusCode.NotFound).json(apiResponse.build());
    }

    apiResponse
      .setData(result)
      .setMessage('Dashboard tenant tool data retrieved successfully')
      .setSuccess(true);
    return res.status(200).json(apiResponse.build());
  }

  @Post('create')
  @Audit('create', 'tenant-tools')
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async createTenantTool(
    @CurrentUser() user: UserPayload,
    @Body() body: CreateTenantToolDto,
    @Res() res: Response,
  ) {
    const apiResponse = new ApiResponseBuilder<TenantTool | null>();
    const created = await this.tenantToolService.createTenantTool(
      body,
      user.organizationId,
      user.sub,
    );
    if (!created) {
      apiResponse.setSuccess(false).setMessage('Error creating tenant tool');
      return res.status(HttpStatusCode.BadRequest).json(apiResponse.build());
    }
    apiResponse.setSuccess(true).setData(created).setMessage('Tenant tool created successfully');
    return res.status(HttpStatusCode.Created).json(apiResponse.build());
  }

  @Put('calendar/:id')
  @Audit('update', 'tenant-tools')
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async setCalendar(
    @Param('id') id: string,
    @Body() body: SetToolCalendarDto,
    @CurrentUser() user: UserPayload,
  ) {
    const result = await this.tenantToolService.setGoogleCalendar(
      id,
      user.organizationId,
      user.sub,
      user.role,
      body.calendarId,
    );
    return new ApiResponseBuilder<{ calendarId: string | null }>()
      .setSuccess(true)
      .setData(result)
      .setMessage('Calendar updated')
      .build();
  }

  @Put('update/:id')
  @Audit('update', 'tenant-tools')
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async updateTenantTool(
    @Param('id') id: string,
    @Body() body: UpdateTenantToolDto,
    @CurrentUser() user: UserPayload,
    @Res() res: Response,
  ) {
    const apiResponse = new ApiResponseBuilder<UpdateTenantToolDto | null>();
    const updated = await this.tenantToolService.updateTenantTool(
      id,
      user.organizationId,
      user.sub,
      user.role,
      body,
    );
    if (!updated) {
      apiResponse.setSuccess(false).setMessage('Error updating tenant tool');
      return res.status(HttpStatusCode.BadRequest).json(apiResponse.build());
    }
    apiResponse.setSuccess(true).setData(updated).setMessage('Tenant tool updated successfully');
    return res.status(HttpStatusCode.Ok).json(apiResponse.build());
  }

  @Post('add-workflows/:id')
  @Audit('link', 'tenant-tools/workflows')
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async addWorkflowsToTenantTool(
    @Param('id') id: string,
    @Body() body: WorkflowIdsDto,
    @CurrentUser() user: UserPayload,
    @Res() res: Response,
  ) {
    const apiResponse = new ApiResponseBuilder<UpdateTenantToolDto | null>();
    const updated = await this.tenantToolService.addWorkflowToTenantTool(
      id,
      user.organizationId,
      user.sub,
      user.role,
      body.workflowIds,
    );
    if (!updated) {
      apiResponse.setSuccess(false).setMessage('Error adding workflows to tenant tool');
      return res.status(HttpStatusCode.BadRequest).json(apiResponse.build());
    }
    apiResponse
      .setSuccess(true)
      .setData(updated)
      .setMessage('Workflows added to tenant tool successfully');
    return res.status(HttpStatusCode.Ok).json(apiResponse.build());
  }

  @Post('remove-workflows/:id')
  @Audit('unlink', 'tenant-tools/workflows')
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async removeWorkflowsFromTenantTool(
    @Param('id') id: string,
    @Body() body: WorkflowIdsDto,
    @CurrentUser() user: UserPayload,
    @Res() res: Response,
  ) {
    const apiResponse = new ApiResponseBuilder<UpdateTenantToolDto | null>();
    const updated = await this.tenantToolService.removeWorkflowFromTenantTool(
      id,
      user.organizationId,
      user.sub,
      user.role,
      body.workflowIds,
    );
    if (!updated) {
      apiResponse.setSuccess(false).setMessage('Error removing workflows from tenant tool');
      return res.status(HttpStatusCode.BadRequest).json(apiResponse.build());
    }
    apiResponse
      .setSuccess(true)
      .setData(updated)
      .setMessage('Workflows removed from tenant tool successfully');
    return res.status(HttpStatusCode.Ok).json(apiResponse.build());
  }

  @Get('whatsapp-outbound-status')
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.VIEWER)
  async getWhatsappOutboundStatus(@CurrentUser() user: UserPayload, @Res() res: Response) {
    const apiResponse = new ApiResponseBuilder<WhatsappOutboundStatusDto>();
    const status = await this.tenantToolService.getWhatsappOutboundStatus(user.organizationId);
    apiResponse
      .setSuccess(true)
      .setData(status)
      .setMessage('WhatsApp Outbound status retrieved successfully');
    return res.status(HttpStatusCode.Ok).json(apiResponse.build());
  }

  @Post('whatsapp-outbound-link')
  @Audit('link-whatsapp-outbound', 'tenant-tools')
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async linkWhatsappOutboundWorkflows(
    @Body() body: WorkflowIdsDto,
    @CurrentUser() user: UserPayload,
    @Res() res: Response,
  ) {
    const apiResponse = new ApiResponseBuilder<unknown>();
    try {
      const updated = await this.tenantToolService.linkWhatsappOutboundWorkflows(
        user.organizationId,
        user.sub,
        body.workflowIds,
      );
      apiResponse
        .setSuccess(true)
        .setData(updated)
        .setMessage('Workflows linked to WhatsApp Outbound successfully');
      return res.status(HttpStatusCode.Ok).json(apiResponse.build());
    } catch (error) {
      apiResponse.setSuccess(false).setMessage(errorMessage(error, 'Error linking workflows'));
      return res.status(HttpStatusCode.BadRequest).json(apiResponse.build());
    }
  }

  @Get(':id')
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.VIEWER)
  async getTenantToolById(
    @CurrentUser() user: UserPayload,
    @Param('id') id: string,
    @Res() res: Response,
    @Locale() locale: SupportedLocale,
  ) {
    const apiResponse = new ApiResponseBuilder<unknown>();
    const tenantTool = await this.tenantToolService.getTenantToolById(
      id,
      user.organizationId,
      locale,
    );
    if (!tenantTool) {
      apiResponse.setSuccess(false).setMessage('Tenant tool not found');
      return res.status(HttpStatusCode.NotFound).json(apiResponse.build());
    }

    apiResponse
      .setSuccess(true)
      .setData(tenantTool)
      .setMessage('Tenant tool retrieved successfully');
    return res.status(HttpStatusCode.Ok).json(apiResponse.build());
  }

  @Delete('disconnect/:toolId')
  @Audit('disconnect', 'tenant-tools', { resourceIdParam: 'toolId' })
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async disconnectTool(
    @Param('toolId') toolId: string,
    @CurrentUser() user: UserPayload,
    @Res() res: Response,
  ) {
    const apiResponse = new ApiResponseBuilder<boolean>();
    try {
      await this.tenantToolService.disconnectTool(toolId, user.organizationId, user.sub, user.role);
      apiResponse.setSuccess(true).setData(true).setMessage('Tool disconnected successfully');
      return res.status(HttpStatusCode.Ok).json(apiResponse.build());
    } catch (error) {
      apiResponse.setSuccess(false).setMessage(errorMessage(error, 'Error disconnecting tool'));
      return res.status(HttpStatusCode.BadRequest).json(apiResponse.build());
    }
  }

  @Delete(':toolId')
  @Audit('delete', 'tenant-tools', { resourceIdParam: 'toolId' })
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async deleteTool(
    @Param('toolId') toolId: string,
    @CurrentUser() user: UserPayload,
    @Res() res: Response,
  ) {
    const apiResponse = new ApiResponseBuilder<boolean>();
    try {
      await this.tenantToolService.deleteTool(toolId, user.organizationId, user.sub, user.role);
      apiResponse.setSuccess(true).setData(true).setMessage('Tool soft-deleted and secrets wiped');
      return res.status(HttpStatusCode.Ok).json(apiResponse.build());
    } catch (error) {
      apiResponse.setSuccess(false).setMessage(errorMessage(error, 'Error deleting tool'));
      return res.status(HttpStatusCode.BadRequest).json(apiResponse.build());
    }
  }
}
