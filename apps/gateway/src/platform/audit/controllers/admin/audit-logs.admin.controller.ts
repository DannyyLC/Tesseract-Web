import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiResponse, ApiResponseBuilder, UserRole } from '@tesseract/types';
import { JwtAuthGuard } from '@/identity/auth/guards/jwt-auth.guard';
import { RolesGuard } from '@/identity/auth/guards/roles.guard';
import { Roles } from '@/identity/auth/decorators/roles.decorator';
import { AuditService } from '../../audit.service';
import { ListAuditLogsQueryDto } from '../../dto/list-audit-logs-query.dto';

/**
 * Consulta de la bitácora, solo para super admin. Consultarla también queda registrado (es una
 * ruta de `/admin`): quién revisó la bitácora es parte de la bitácora.
 */
@ApiTags('Admin - Audit logs')
@ApiBearerAuth('access-token')
@Controller('admin/audit-logs')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.SUPER_ADMIN)
export class AuditLogsAdminController {
  constructor(private readonly auditService: AuditService) {}

  @Get()
  @ApiOperation({ summary: 'Listar eventos de la bitácora (más recientes primero)' })
  async list(@Query() query: ListAuditLogsQueryDto): Promise<ApiResponse> {
    const result = await this.auditService.list(query);
    return new ApiResponseBuilder().setData(result).build();
  }
}
