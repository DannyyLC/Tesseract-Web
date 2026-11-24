import { Body, Controller, Delete, Get, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiResponse, ApiResponseBuilder, UserRole } from '@tesseract/types';
import { JwtAuthGuard } from '@/identity/auth/guards/jwt-auth.guard';
import { RolesGuard } from '@/identity/auth/guards/roles.guard';
import { Roles } from '@/identity/auth/decorators/roles.decorator';
import { CurrentUser } from '@/identity/auth/decorators/current-user.decorator';
import { RequireSecondFactor } from '@/identity/two-factor/second-factor.guard';
import { Locale } from '@/platform/common/decorators/locale.decorator';
import { SupportedLocale } from '@/platform/common/types/locale.type';
import { UserPayload } from '@/platform/common/types/jwt-payload.type';
import { InviteSuperAdminDto } from '../dto/super-admin-team.dto';
import { SuperAdminTeamService } from '../super-admin-team.service';

/**
 * Equipo de soporte: las cuentas de super admin. Todo lo que da o quita acceso pide confirmar con
 * el segundo factor. Como son rutas de `/admin`, todo queda en la bitácora con quién lo hizo.
 */
@ApiTags('Admin - Support team')
@ApiBearerAuth('access-token')
@Controller('admin/team')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.SUPER_ADMIN)
export class SuperAdminTeamAdminController {
  constructor(private readonly teamService: SuperAdminTeamService) {}

  @Get()
  @ApiOperation({ summary: 'Miembros del equipo de soporte e invitaciones pendientes' })
  async getTeam(@CurrentUser() user: UserPayload): Promise<ApiResponse> {
    return new ApiResponseBuilder().setData(await this.teamService.getTeam(user.sub)).build();
  }

  @Post('invitations')
  @RequireSecondFactor()
  @ApiOperation({ summary: 'Invitar a alguien al equipo de soporte' })
  async invite(
    @CurrentUser() user: UserPayload,
    @Body() body: InviteSuperAdminDto,
    @Locale() locale: SupportedLocale,
  ): Promise<ApiResponse> {
    const invitation = await this.teamService.invite(user, body, locale);
    return new ApiResponseBuilder().setData(invitation).build();
  }

  @Delete('invitations/:id')
  @HttpCode(200)
  @ApiOperation({ summary: 'Cancelar una invitación pendiente' })
  async cancelInvitation(@Param('id') id: string): Promise<ApiResponse> {
    await this.teamService.cancelInvitation(id);
    return new ApiResponseBuilder().setData(true).build();
  }

  @Post(':userId/deactivate')
  @HttpCode(200)
  @RequireSecondFactor()
  @ApiOperation({ summary: 'Desactivar a un miembro (revoca sus sesiones)' })
  async deactivate(
    @CurrentUser() user: UserPayload,
    @Param('userId') userId: string,
  ): Promise<ApiResponse> {
    await this.teamService.deactivate(user.sub, userId);
    return new ApiResponseBuilder().setData(true).build();
  }

  @Post(':userId/reactivate')
  @HttpCode(200)
  @RequireSecondFactor()
  @ApiOperation({ summary: 'Reactivar a un miembro desactivado' })
  async reactivate(
    @CurrentUser() user: UserPayload,
    @Param('userId') userId: string,
  ): Promise<ApiResponse> {
    await this.teamService.reactivate(user.sub, userId);
    return new ApiResponseBuilder().setData(true).build();
  }

  @Delete(':userId')
  @HttpCode(200)
  @RequireSecondFactor()
  @ApiOperation({ summary: 'Quitar a un miembro del equipo (revoca sus sesiones)' })
  async remove(
    @CurrentUser() user: UserPayload,
    @Param('userId') userId: string,
  ): Promise<ApiResponse> {
    await this.teamService.remove(user.sub, userId);
    return new ApiResponseBuilder().setData(true).build();
  }
}
