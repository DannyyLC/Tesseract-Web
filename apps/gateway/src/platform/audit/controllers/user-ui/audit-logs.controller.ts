import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiResponse, ApiResponseBuilder, UserRole } from '@tesseract/types';
import { JwtAuthGuard } from '@/identity/auth/guards/jwt-auth.guard';
import { RolesGuard } from '@/identity/auth/guards/roles.guard';
import { Roles } from '@/identity/auth/decorators/roles.decorator';
import { CurrentUser } from '@/identity/auth/decorators/current-user.decorator';
import { UserPayload } from '@/platform/common/types/jwt-payload.type';
import { Audit } from '../../audit.decorator';
import { AuditService } from '../../audit.service';
import { ListOrganizationAuditLogsQueryDto } from '../../dto/list-audit-logs-query.dto';

/**
 * Bitácora de la organización del usuario, para OWNER y ADMIN. La organización sale del token:
 * no hay forma de pedir la de otra.
 */
@ApiTags('Audit logs')
@ApiBearerAuth('access-token')
@Controller('audit-logs')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.OWNER, UserRole.ADMIN)
export class AuditLogsController {
  constructor(private readonly auditService: AuditService) {}

  @Get()
  @Audit('list', 'audit-logs')
  @ApiOperation({ summary: 'Actividad de la organización (más reciente primero)' })
  async list(
    @CurrentUser() user: UserPayload,
    @Query() query: ListOrganizationAuditLogsQueryDto,
  ): Promise<ApiResponse> {
    const result = await this.auditService.listForOrganization(user.organizationId, query);
    return new ApiResponseBuilder().setData(result).build();
  }
}
