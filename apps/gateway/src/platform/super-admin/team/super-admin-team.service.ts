import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomBytes } from 'crypto';
import { UserRole } from '@tesseract/database';
import { PrismaService } from '@/platform/database/prisma.service';
import { UtilityService } from '@/platform/utility/utility.service';
import { EmailService } from '@/messaging/notifications/email/email.service';
import { normalizeEmail } from '@/platform/common/utils/normalize-email';
import { PLATFORM_ORG_SLUG } from '@/platform/common/constants/platform-org.constant';
import { DEFAULT_LOCALE, SupportedLocale } from '@/platform/common/types/locale.type';
import { ensurePlatformOrganization } from '../platform-organization';

/** Horas que vale el enlace de una invitación al equipo de soporte. */
export const SUPER_ADMIN_INVITATION_HOURS = 48;

export interface SuperAdminMember {
  id: string;
  name: string;
  email: string;
  isActive: boolean;
  twoFactorEnabled: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  /** La cuenta de las variables de entorno: de emergencia, no se puede quitar desde aquí. */
  isEmergencyAccount: boolean;
  isSelf: boolean;
}

export interface SuperAdminPendingInvitation {
  id: string;
  name: string;
  email: string;
  invitedByName: string | null;
  expiresAt: string;
  isExpired: boolean;
  createdAt: string;
}

export interface SuperAdminTeam {
  members: SuperAdminMember[];
  invitations: SuperAdminPendingInvitation[];
}

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

/**
 * Alta, baja y desactivación de las cuentas del equipo de soporte (super admin).
 *
 * Reglas que evitan quedarse fuera o abrir una puerta:
 * - Nadie se desactiva ni se quita a sí mismo.
 * - La cuenta de emergencia (variables de entorno) no se toca desde aquí: es la que permite
 *   entrar si todo lo demás falla. Se rota cambiando las variables.
 * - Siempre queda al menos un super admin activo.
 * - Desactivar o quitar revoca sus sesiones al momento (además, `JwtStrategy` rechaza en cada
 *   petición a un usuario inactivo).
 * - Las invitaciones son de un solo uso, caducan y en la base solo vive el hash del token.
 */
@Injectable()
export class SuperAdminTeamService {
  private readonly logger = new Logger(SuperAdminTeamService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly utility: UtilityService,
    private readonly emailService: EmailService,
  ) {}

  async getTeam(currentUserId: string): Promise<SuperAdminTeam> {
    const emergencyEmail = this.emergencyEmail();
    const [members, invitations] = await Promise.all([
      this.prisma.user.findMany({
        where: {
          role: UserRole.SUPER_ADMIN,
          deletedAt: null,
          organization: { slug: PLATFORM_ORG_SLUG },
        },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          name: true,
          email: true,
          isActive: true,
          twoFactorEnabled: true,
          lastLoginAt: true,
          createdAt: true,
        },
      }),
      this.prisma.superAdminInvitation.findMany({
        where: { acceptedAt: null },
        orderBy: { createdAt: 'desc' },
        include: { invitedBy: { select: { name: true } } },
      }),
    ]);

    const now = Date.now();
    return {
      members: members.map((member) => ({
        id: member.id,
        name: member.name,
        email: member.email,
        isActive: member.isActive,
        twoFactorEnabled: member.twoFactorEnabled,
        lastLoginAt: member.lastLoginAt?.toISOString() ?? null,
        createdAt: member.createdAt.toISOString(),
        isEmergencyAccount: member.email === emergencyEmail,
        isSelf: member.id === currentUserId,
      })),
      invitations: invitations.map((invitation) => ({
        id: invitation.id,
        name: invitation.name,
        email: invitation.email,
        invitedByName: invitation.invitedBy?.name ?? null,
        expiresAt: invitation.expiresAt.toISOString(),
        isExpired: invitation.expiresAt.getTime() <= now,
        createdAt: invitation.createdAt.toISOString(),
      })),
    };
  }

  async invite(
    inviter: { sub: string; name: string },
    input: { email: string; name: string },
    locale: SupportedLocale = DEFAULT_LOCALE,
  ): Promise<SuperAdminPendingInvitation> {
    const email = normalizeEmail(input.email);
    const name = input.name.trim();

    const existingUser = await this.prisma.user.findUnique({
      where: { email },
      select: { deletedAt: true, organization: { select: { slug: true } } },
    });
    // El correo es único en todo el sistema. Una cuenta viva (de soporte o de un cliente) no se
    // puede convertir en super admin por aquí; una de soporte que se quitó, sí se puede volver a
    // invitar.
    if (existingUser && (!existingUser.deletedAt || existingUser.organization.slug !== PLATFORM_ORG_SLUG)) {
      throw new ConflictException('Ya existe una cuenta con ese correo');
    }

    const pending = await this.prisma.superAdminInvitation.findUnique({ where: { email } });
    if (pending && !pending.acceptedAt && pending.expiresAt > new Date()) {
      throw new ConflictException('Ese correo ya tiene una invitación pendiente');
    }

    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + SUPER_ADMIN_INVITATION_HOURS * 60 * 60 * 1000);

    // Una invitación vencida o ya usada del mismo correo se reemplaza por la nueva.
    const invitation = await this.prisma.superAdminInvitation.upsert({
      where: { email },
      create: { email, name, tokenHash: hashToken(token), invitedById: inviter.sub, expiresAt },
      update: {
        name,
        tokenHash: hashToken(token),
        invitedById: inviter.sub,
        expiresAt,
        acceptedAt: null,
        createdAt: new Date(),
      },
    });

    const frontendUrl = this.config.get<string>('FRONTEND_URL') ?? 'http://localhost:3001';
    const sent = await this.emailService.sendSuperAdminInvitation(
      email,
      {
        name,
        inviterName: inviter.name,
        inviteUrl: `${frontendUrl}/${locale}/support-invitation?token=${token}`,
        expiresInHours: SUPER_ADMIN_INVITATION_HOURS,
      },
      locale,
    );
    if (!sent) {
      // Sin correo la invitación no sirve, y dejarla bloquearía volver a invitar ese correo.
      await this.prisma.superAdminInvitation.delete({ where: { id: invitation.id } });
      throw new ServiceUnavailableException('No se pudo enviar el correo de invitación');
    }

    return {
      id: invitation.id,
      name: invitation.name,
      email: invitation.email,
      invitedByName: inviter.name,
      expiresAt: invitation.expiresAt.toISOString(),
      isExpired: false,
      createdAt: invitation.createdAt.toISOString(),
    };
  }

  async cancelInvitation(invitationId: string): Promise<void> {
    const { count } = await this.prisma.superAdminInvitation.deleteMany({
      where: { id: invitationId, acceptedAt: null },
    });
    if (count === 0) throw new NotFoundException('Invitación no encontrada');
  }

  async deactivate(actorId: string, userId: string): Promise<void> {
    await this.assertCanRemoveAccess(actorId, userId);
    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id: userId }, data: { isActive: false } }),
      this.revokeSessions(userId),
    ]);
    this.logger.log(`Super admin desactivado: userId=${userId} por userId=${actorId}`);
  }

  async reactivate(actorId: string, userId: string): Promise<void> {
    const target = await this.findMember(userId);
    if (target.isActive) return;
    await this.prisma.user.update({ where: { id: userId }, data: { isActive: true } });
    this.logger.log(`Super admin reactivado: userId=${userId} por userId=${actorId}`);
  }

  async remove(actorId: string, userId: string): Promise<void> {
    await this.assertCanRemoveAccess(actorId, userId);
    // Borrado lógico: la fila se queda porque la bitácora la referencia.
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: userId },
        data: { isActive: false, deletedAt: new Date() },
      }),
      this.revokeSessions(userId),
    ]);
    this.logger.log(`Super admin quitado: userId=${userId} por userId=${actorId}`);
  }

  /** Lo que muestra la página de aceptar, antes de pedir la contraseña. */
  async previewInvitation(token: string): Promise<{ email: string; name: string }> {
    const invitation = await this.findValidInvitation(token);
    return { email: invitation.email, name: invitation.name };
  }

  async acceptInvitation(input: {
    token: string;
    email: string;
    password: string;
  }): Promise<{ email: string }> {
    const invitation = await this.findValidInvitation(input.token);
    if (normalizeEmail(input.email) !== invitation.email) {
      throw new BadRequestException('La invitación no es válida o ya caducó');
    }

    const hashedPassword = await this.utility.hashPassword(input.password);

    await this.prisma.$transaction(async (tx) => {
      // Marcar primero, condicionado a que siga sin usarse: dos aceptaciones simultáneas del mismo
      // enlace no pueden crear dos veces la cuenta.
      const claimed = await tx.superAdminInvitation.updateMany({
        where: { id: invitation.id, acceptedAt: null, expiresAt: { gt: new Date() } },
        data: { acceptedAt: new Date() },
      });
      if (claimed.count === 0) {
        throw new BadRequestException('La invitación no es válida o ya caducó');
      }

      const platform = await ensurePlatformOrganization(tx);
      const existing = await tx.user.findUnique({
        where: { email: invitation.email },
        select: { id: true, deletedAt: true, organizationId: true },
      });

      if (existing) {
        // Solo una cuenta de soporte que se quitó puede revivir así. Vuelve sin su 2FA anterior
        // ni sus códigos de respaldo: tendrá que darlo de alta de nuevo.
        if (!existing.deletedAt || existing.organizationId !== platform.id) {
          throw new ConflictException('Ya existe una cuenta con ese correo');
        }
        await tx.userBackupCode.deleteMany({ where: { userId: existing.id } });
        await tx.user.update({
          where: { id: existing.id },
          data: {
            name: invitation.name,
            password: hashedPassword,
            role: UserRole.SUPER_ADMIN,
            isActive: true,
            deletedAt: null,
            emailVerified: true,
            twoFactorEnabled: false,
            twoFactorSecret: null,
            twoFactorPendingSecret: null,
            twoFactorLastUsedStep: null,
          },
        });
        return;
      }

      await tx.user.create({
        data: {
          email: invitation.email,
          name: invitation.name,
          password: hashedPassword,
          role: UserRole.SUPER_ADMIN,
          organizationId: platform.id,
          isActive: true,
          emailVerified: true,
        },
      });
    });

    this.logger.log(`Invitación al equipo de soporte aceptada: invitationId=${invitation.id}`);
    return { email: invitation.email };
  }

  private async findValidInvitation(token: string) {
    const invitation = await this.prisma.superAdminInvitation.findUnique({
      where: { tokenHash: hashToken(token) },
    });
    // Un solo mensaje para "no existe", "ya se usó" y "caducó": no hay que darle pistas a quien
    // pruebe tokens.
    if (!invitation || invitation.acceptedAt || invitation.expiresAt <= new Date()) {
      throw new BadRequestException('La invitación no es válida o ya caducó');
    }
    return invitation;
  }

  private async findMember(userId: string) {
    const member = await this.prisma.user.findFirst({
      where: {
        id: userId,
        role: UserRole.SUPER_ADMIN,
        deletedAt: null,
        organization: { slug: PLATFORM_ORG_SLUG },
      },
      select: { id: true, email: true, isActive: true },
    });
    if (!member) throw new NotFoundException('Miembro del equipo no encontrado');
    return member;
  }

  private async assertCanRemoveAccess(actorId: string, userId: string): Promise<void> {
    if (actorId === userId) {
      throw new BadRequestException('No puedes quitarte el acceso a ti mismo');
    }
    const target = await this.findMember(userId);
    if (target.email === this.emergencyEmail()) {
      throw new BadRequestException(
        'La cuenta de emergencia no se puede desactivar ni quitar desde el panel',
      );
    }
    const othersActive = await this.prisma.user.count({
      where: {
        id: { not: userId },
        role: UserRole.SUPER_ADMIN,
        isActive: true,
        deletedAt: null,
        organization: { slug: PLATFORM_ORG_SLUG },
      },
    });
    if (othersActive === 0) {
      throw new BadRequestException('Debe quedar al menos un super admin activo');
    }
  }

  private revokeSessions(userId: string) {
    return this.prisma.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date(), revokedReason: 'super_admin_access_removed' },
    });
  }

  private emergencyEmail(): string | undefined {
    return normalizeEmail(this.config.get<string>('SUPER_ADMIN_EMAIL'));
  }
}
