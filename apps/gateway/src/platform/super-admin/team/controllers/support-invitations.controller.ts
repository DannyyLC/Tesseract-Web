import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { ApiResponse, ApiResponseBuilder } from '@tesseract/types';
import { Audit } from '@/platform/audit/audit.decorator';
import {
  AcceptSuperAdminInvitationDto,
  PreviewSuperAdminInvitationDto,
} from '../dto/super-admin-team.dto';
import { SuperAdminTeamService } from '../super-admin-team.service';

/**
 * Aceptar una invitación al equipo de soporte. Público: quien la abre todavía no tiene cuenta.
 * El token va en el body y no en la URL de la API, para que no quede en logs de acceso.
 */
@ApiTags('Support team invitations')
@Controller('support-invitations')
export class SupportInvitationsController {
  constructor(private readonly teamService: SuperAdminTeamService) {}

  @Post('preview')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @ApiOperation({ summary: 'Datos de una invitación válida (correo y nombre)' })
  async preview(@Body() body: PreviewSuperAdminInvitationDto): Promise<ApiResponse> {
    return new ApiResponseBuilder()
      .setData(await this.teamService.previewInvitation(body.token))
      .build();
  }

  @Post('accept')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @Audit('accept-invitation', 'support-team')
  @ApiOperation({ summary: 'Aceptar la invitación y definir la contraseña' })
  async accept(@Body() body: AcceptSuperAdminInvitationDto): Promise<ApiResponse> {
    return new ApiResponseBuilder().setData(await this.teamService.acceptInvitation(body)).build();
  }
}
