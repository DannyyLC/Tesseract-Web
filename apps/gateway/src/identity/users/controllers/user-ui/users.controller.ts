import { ParsePageSizePipe } from '@/platform/common/pipes/parse-page-size.pipe';
import { UsersService } from '../../users.service';
import {
  Controller,
  Get,
  Query,
  Res,
  UseGuards,
  Param,
  Patch,
  Delete,
  Body,
  Post,
} from '@nestjs/common';
import { Response } from 'express';
import {
  DashboardUserDataDto,
  LeaveOrganizationDto,
  PendingInvitationDto,
  UpdateUserDto,
  UserDetailDto,
} from '../../dto';
import { ApiResponse, ApiResponseBuilder, PaginatedResponse, UserRole } from '@tesseract/types';
import { HttpStatusCode } from 'axios';
import { JwtAuthGuard } from '@/identity/auth/guards/jwt-auth.guard';
import { CurrentUser } from '@/identity/auth/decorators/current-user.decorator';
import { UserPayload } from '@/platform/common/types/jwt-payload.type';
import { NotificationEventDto } from '../../dto/notification.dto';
import { UpdateProfileDto } from '../../dto';
import { ServiceInfoRequestDto } from '@/identity/users/dto/service-info-request.dto';
import { Throttle } from '@nestjs/throttler';
import { RolesGuard } from '@/identity/auth/guards/roles.guard';
import { Roles } from '@/identity/auth/decorators/roles.decorator';
import { Locale } from '@/platform/common/decorators/locale.decorator';
import { SupportedLocale } from '@/platform/common/types/locale.type';
import { Audit } from '@/platform/audit/audit.decorator';

@Controller('users')
@UseGuards(JwtAuthGuard, RolesGuard)
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Get('dashboard')
  async getDashboardData(
    @CurrentUser() user: UserPayload,
    @Res() res: Response,
    @Query('cursor') cursor: string | null = null,
    @Query('pageSize', ParsePageSizePipe) pageSize: number,
    @Query('action') action: 'next' | 'prev' | null = null,
    @Query('search') search?: string,
    @Query('role') role?: string,
    @Query('isActive') isActive?: string,
  ): Promise<Response<ApiResponse<PaginatedResponse<DashboardUserDataDto>>>> {
    const apiResponse = new ApiResponseBuilder<PaginatedResponse<DashboardUserDataDto>>();
    const result = await this.usersService.getDashboardData(
      user.organizationId,
      cursor,
      pageSize,
      action,
      {
        search,
        role,
        isActive: isActive === 'true' ? true : isActive === 'false' ? false : undefined,
      },
    );
    // Una página vacía es un resultado, no un error: pasa al filtrar sin coincidencias y al
    // paginar. Devolver 404 hacía que el cliente lo tratara como fallo —los hooks van con
    // `retry: false`— y el estado vacío de la pantalla nunca llegaba a verse.
    apiResponse
      .setStatusCode(HttpStatusCode.Ok)
      .setMessage('User dashboard data retrieved successfully')
      .setData(result);

    return res.status(HttpStatusCode.Ok).json(apiResponse.build());
  }

  @Get('notifications')
  async getAppNotifications(
    @CurrentUser() user: UserPayload,
    @Res() res: Response,
    @Query('cursor') cursor: string | null = null,
    @Query('pageSize', ParsePageSizePipe) pageSize: number,
    // El front manda el idioma en `X-Locale`, no en la query: con `@Query('locale')` siempre
    // llegaba el default y las notificaciones salían en español aunque la app estuviera en inglés.
    @Locale() locale: SupportedLocale,
  ): Promise<Response<ApiResponse<PaginatedResponse<NotificationEventDto>>>> {
    const apiResponse = new ApiResponseBuilder<PaginatedResponse<NotificationEventDto>>();
    // Cast to any if needed or ensure service returns strict match
    const notifications = await this.usersService.getNotificationsForUser(
      user.sub,
      user.organizationId,
      cursor,
      pageSize,
      locale,
    );
    apiResponse
      .setStatusCode(HttpStatusCode.Ok)
      .setMessage('User notifications retrieved successfully')
      .setData(notifications);
    return res.status(HttpStatusCode.Ok).json(apiResponse.build());
  }

  @Get('notifications/unread-count')
  async getUnreadNotificationsCount(
    @CurrentUser() user: UserPayload,
    @Res() res: Response,
  ): Promise<Response<ApiResponse<number>>> {
    const apiResponse = new ApiResponseBuilder<number>();
    const count = await this.usersService.getUnreadNotificationsCount(
      user.sub,
      user.organizationId,
    );
    apiResponse
      .setStatusCode(HttpStatusCode.Ok)
      .setMessage('User unread notifications count retrieved successfully')
      .setData(count);
    return res.status(HttpStatusCode.Ok).json(apiResponse.build());
  }

  @Get('stats')
  async getStats(@CurrentUser() user: UserPayload, @Res() res: Response): Promise<Response> {
    const apiResponse = new ApiResponseBuilder<unknown>();
    const stats = await this.usersService.getStats(user.organizationId);
    apiResponse
      .setStatusCode(HttpStatusCode.Ok)
      .setMessage('User statistics retrieved successfully')
      .setData(stats);
    return res.status(HttpStatusCode.Ok).json(apiResponse.build());
  }

  @Get('pending-invitations')
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async getPendingInvitations(
    @CurrentUser() user: UserPayload,
    @Res() res: Response,
  ): Promise<Response<ApiResponse<PendingInvitationDto[]>>> {
    const apiResponse = new ApiResponseBuilder<PendingInvitationDto[]>();
    const pendingInvitations = await this.usersService.getPendingInvitations(user.organizationId);

    apiResponse
      .setStatusCode(HttpStatusCode.Ok)
      .setMessage('Pending invitations retrieved successfully')
      .setData(pendingInvitations);

    return res.status(HttpStatusCode.Ok).json(apiResponse.build());
  }

  @Get(':id')
  async getById(
    @CurrentUser() user: UserPayload,
    @Param('id') id: string,
    @Res() res: Response,
  ): Promise<Response> {
    const apiResponse = new ApiResponseBuilder<UserDetailDto>();
    const foundUser = await this.usersService.findOne(id, user.organizationId);

    const userDetail = new UserDetailDto({
      id: foundUser.id,
      name: foundUser.name,
      email: foundUser.email,
      role: foundUser.role,
      isActive: foundUser.isActive,
      avatar: foundUser.avatar,
      lastLoginAt: foundUser.lastLoginAt,
      createdAt: foundUser.createdAt,
      emailVerified: foundUser.emailVerified,
    });

    apiResponse
      .setStatusCode(HttpStatusCode.Ok)
      .setMessage('User details retrieved successfully')
      .setData(userDetail);
    return res.status(HttpStatusCode.Ok).json(apiResponse.build());
  }

  @Patch(':id/update-status-or-role')
  @Audit('update-status-or-role', 'users')
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async update(
    @CurrentUser() user: UserPayload,
    @Param('id') id: string,
    @Body() updateUserDto: UpdateUserDto,
    @Res() res: Response,
  ): Promise<Response> {
    const apiResponse = new ApiResponseBuilder<unknown>();
    let updatedUser;

    // 1. Update Role if provided
    if (updateUserDto.role) {
      updatedUser = await this.usersService.updateRole(
        id,
        user.organizationId,
        updateUserDto.role,
        user.sub,
      );
    }

    // 2. Update Status if provided
    if (updateUserDto.isActive !== undefined) {
      if (updateUserDto.isActive) {
        updatedUser = await this.usersService.activate(id, user.organizationId, user.sub);
      } else {
        updatedUser = await this.usersService.deactivate(id, user.organizationId, user.sub);
      }
    }

    // If nothing updated (e.g. empty body), just fetch the user to return current state
    updatedUser ??= await this.usersService.findOne(id, user.organizationId);

    apiResponse
      .setStatusCode(HttpStatusCode.Ok)
      .setMessage('User updated successfully')
      .setData(updatedUser);
    return res.status(HttpStatusCode.Ok).json(apiResponse.build());
  }

  @Patch(':id/update-profile')
  async updateProfile(
    @CurrentUser() user: UserPayload,
    @Param('id') id: string,
    @Body() updateProfileDto: UpdateProfileDto,
    @Res() res: Response,
  ): Promise<Response> {
    const apiResponse = new ApiResponseBuilder<unknown>();

    // Solo permitir que el usuario edite su propio perfil
    if (id !== user.sub) {
      apiResponse
        .setMessage('You can only update your own profile')
        .setSuccess(false)
        .setStatusCode(HttpStatusCode.Forbidden);
      return res.status(HttpStatusCode.Forbidden).json(apiResponse.build());
    }

    const updatedUser = await this.usersService.updateProfile(
      id,
      user.organizationId,
      updateProfileDto,
    );
    if (!updatedUser) {
      apiResponse
        .setMessage('User not found or profile update failed')
        .setSuccess(false)
        .setStatusCode(HttpStatusCode.NotFound);
      return res.status(HttpStatusCode.NotFound).json(apiResponse.build());
    }

    apiResponse
      .setStatusCode(HttpStatusCode.Ok)
      .setMessage('User profile updated successfully')
      .setData(updatedUser);
    return res.status(HttpStatusCode.Ok).json(apiResponse.build());
  }

  @Patch(':id/transfer-ownership')
  @Audit('transfer-ownership', 'users')
  @Roles(UserRole.OWNER)
  async transferOwnership(
    @CurrentUser() user: UserPayload,
    @Param('id') id: string,
    @Res() res: Response,
  ): Promise<Response> {
    const apiResponse = new ApiResponseBuilder<void>();
    await this.usersService.transferOwnership(user.sub, id, user.organizationId);
    apiResponse
      .setStatusCode(HttpStatusCode.Ok)
      .setMessage('User ownership transferred successfully');
    return res.status(HttpStatusCode.Ok).json(apiResponse.build());
  }

  @Delete(':id')
  @Audit('delete', 'users')
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async remove(
    @CurrentUser() user: UserPayload,
    @Param('id') id: string,
    @Res() res: Response,
  ): Promise<Response> {
    const apiResponse = new ApiResponseBuilder<void>();
    await this.usersService.remove(id, user.organizationId, user.sub);
    apiResponse.setStatusCode(HttpStatusCode.Ok).setMessage('User deleted successfully');
    return res.status(HttpStatusCode.Ok).json(apiResponse.build());
  }

  @Delete('me/organization')
  @Audit('leave-organization', 'organizations')
  async leaveOrganization(
    @CurrentUser() user: UserPayload,
    @Body() dto: LeaveOrganizationDto,
    @Res() res: Response,
  ): Promise<Response> {
    const apiResponse = new ApiResponseBuilder<{ message: string }>();

    const result = await this.usersService.leaveOrganization(
      user.sub,
      user.organizationId,
      dto.confirmationText,
      dto.code2FA,
    );

    // El usuario ya no tiene sesión válida en esta organización: limpiar sus cookies con las
    // mismas opciones con las que se crearon (mismo patrón que AuthController.logout()).
    const isProduction = process.env.NODE_ENV === 'production';
    res.clearCookie('accessToken', {
      path: '/',
      httpOnly: true,
      secure: isProduction,
      sameSite: 'lax',
    });
    res.clearCookie('refreshToken', {
      path: '/api/auth',
      httpOnly: true,
      secure: isProduction,
      sameSite: 'lax',
    });
    res.clearCookie('temp2FAToken', {
      path: '/api/auth',
      httpOnly: true,
      secure: isProduction,
      sameSite: 'lax',
    });

    apiResponse.setStatusCode(HttpStatusCode.Ok).setMessage(result.message).setData(result);

    return res.status(HttpStatusCode.Ok).json(apiResponse.build());
  }

  @Patch('notifications/:id/read')
  async markNotificationAsRead(
    @CurrentUser() user: UserPayload,
    @Param('id') id: string,
    @Res() res: Response,
  ): Promise<Response> {
    const apiResponse = new ApiResponseBuilder<void>();
    await this.usersService.markNotificationAsRead(user.sub, user.organizationId, id);
    apiResponse.setStatusCode(HttpStatusCode.Ok).setMessage('Notification marked as read');
    return res.status(HttpStatusCode.Ok).json(apiResponse.build());
  }

  @Patch('notifications/read-all')
  async markAllNotificationsAsRead(
    @CurrentUser() user: UserPayload,
    @Res() res: Response,
  ): Promise<Response> {
    const apiResponse = new ApiResponseBuilder<void>();
    await this.usersService.markAllNotificationsAsRead(user.sub, user.organizationId);
    apiResponse.setStatusCode(HttpStatusCode.Ok).setMessage('All notifications marked as read');
    return res.status(HttpStatusCode.Ok).json(apiResponse.build());
  }

  @Delete('notifications/:id')
  async deleteNotification(
    @CurrentUser() user: UserPayload,
    @Param('id') id: string,
    @Res() res: Response,
  ): Promise<Response> {
    const apiResponse = new ApiResponseBuilder<void>();
    await this.usersService.deleteNotification(user.sub, user.organizationId, id);
    apiResponse.setStatusCode(HttpStatusCode.Ok).setMessage('Notification deleted successfully');
    return res.status(HttpStatusCode.Ok).json(apiResponse.build());
  }

  @Post('request-service-info-by-email')
  @Throttle({ default: { limit: 1, ttl: 60000 } })
  async requestServiceInfoByEmail(
    @CurrentUser() user: UserPayload,
    @Body() message: ServiceInfoRequestDto,
    @Res() res: Response,
  ): Promise<Response<ApiResponse<boolean>>> {
    const apiResponse = new ApiResponseBuilder<boolean>();
    const userMsg = message.userMsg ?? 'El usuario no proporcionó ningún mensaje adicional.';
    const emailResult = await this.usersService.requestServiceInfoByEmail(
      user.name,
      user.email,
      message.subject,
      userMsg,
      user.organizationId,
    );
    if (!emailResult) {
      apiResponse
        .setMessage('Failed to send service information request email')
        .setSuccess(false)
        .setStatusCode(HttpStatusCode.InternalServerError);
      return res.status(HttpStatusCode.InternalServerError).json(apiResponse.build());
    }

    apiResponse
      .setMessage('Service information request email sent successfully')
      .setSuccess(true)
      .setStatusCode(HttpStatusCode.Ok);
    return res.status(HttpStatusCode.Ok).json(apiResponse.build());
  }
}
