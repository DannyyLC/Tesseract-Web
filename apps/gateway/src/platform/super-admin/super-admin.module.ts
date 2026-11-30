import { Module } from '@nestjs/common';
import { UtilityModule } from '../utility/utility.module';
import { NotificationsModule } from '@/messaging/notifications/notifications.module';
import { SuperAdminBootstrapService } from './super-admin-bootstrap.service';
import { SuperAdminTeamService } from './team/super-admin-team.service';
import { SuperAdminTeamAdminController } from './team/controllers/super-admin-team.admin.controller';
import { SupportInvitationsController } from './team/controllers/support-invitations.controller';

/**
 * Cuentas de super admin: el bootstrap de la cuenta de emergencia (variables de entorno) y el
 * equipo de soporte que se administra desde el panel.
 * PrismaService está disponible globalmente (DatabaseModule @Global); UtilityModule aporta el
 * hasheo de contraseña y NotificationsModule el correo de invitación.
 */
@Module({
  imports: [UtilityModule, NotificationsModule],
  controllers: [SuperAdminTeamAdminController, SupportInvitationsController],
  providers: [SuperAdminBootstrapService, SuperAdminTeamService],
})
export class SuperAdminModule {}
