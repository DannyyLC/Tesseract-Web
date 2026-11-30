import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { UserRole } from '@tesseract/database';
import { PrismaService } from '@/platform/database/prisma.service';
import { UtilityService } from '@/platform/utility/utility.service';
import { maskEmail } from '@/platform/common/utils/mask-email';
import { normalizeEmail } from '@/platform/common/utils/normalize-email';
import { ensurePlatformOrganization } from './platform-organization';

/**
 * Crea (o actualiza de forma idempotente) la cuenta super admin a partir de
 * variables de entorno al arrancar la aplicación.
 *
 * El super admin es un operador de plataforma, no un inquilino: vive en una
 * organización dedicada y vacía ("platform"). Nunca se crea desde la UI —
 * `UsersService.updateRole` rechaza asignar SUPER_ADMIN vía API a propósito.
 *
 * `SUPER_ADMIN_PASSWORD` solo se usa la primera vez: si la cuenta ya tiene
 * contraseña, se respeta. La persona la cambia desde su perfil en el panel, y
 * reiniciar el gateway no se la regresa al valor del secreto. Lo que sí se
 * reafirma en cada arranque es que la cuenta siga siendo super admin, activa y
 * en la organización de plataforma: es la cuenta de emergencia. Si
 * `SUPER_ADMIN_EMAIL`/`SUPER_ADMIN_PASSWORD` no están definidas, no se hace nada.
 */
@Injectable()
export class SuperAdminBootstrapService implements OnApplicationBootstrap {
  private readonly logger = new Logger(SuperAdminBootstrapService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly utility: UtilityService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    const email = normalizeEmail(this.config.get<string>('SUPER_ADMIN_EMAIL'));
    const password = this.config.get<string>('SUPER_ADMIN_PASSWORD');
    const name = this.config.get<string>('SUPER_ADMIN_NAME')?.trim() || 'Super Admin';

    if (!email || !password) {
      this.logger.log(
        'SUPER_ADMIN_EMAIL/SUPER_ADMIN_PASSWORD no configuradas — se omite el bootstrap del super admin.',
      );
      return;
    }

    try {
      const hashedPassword = await this.utility.hashPassword(password);

      // 1. Organización de plataforma (dedicada y vacía).
      const platformOrg = await ensurePlatformOrganization(this.prisma);

      // 2. Usuario super admin (idempotente por email). Al actualizar no se tocan ni la
      //    contraseña ni el nombre: la cuenta ya existe y son de la persona.
      await this.prisma.user.upsert({
        where: { email },
        update: {
          role: UserRole.SUPER_ADMIN,
          organizationId: platformOrg.id,
          isActive: true,
          emailVerified: true,
          deletedAt: null,
        },
        create: {
          email,
          name,
          password: hashedPassword,
          role: UserRole.SUPER_ADMIN,
          organizationId: platformOrg.id,
          isActive: true,
          emailVerified: true,
        },
      });

      // 3. Una cuenta que ya existía sin contraseña (por ejemplo, creada con Google) recibe la del
      //    secreto. Condicionado en el propio UPDATE: si ya tiene una, no se escribe nada.
      await this.prisma.user.updateMany({
        where: { email, password: null },
        data: { password: hashedPassword },
      });

      this.logger.log(
        `Super admin listo: ${maskEmail(email)} (organización de plataforma "${platformOrg.slug}").`,
      );
    } catch (error) {
      // No abortamos el arranque de la app por un fallo aquí; solo lo registramos.
      this.logger.error(
        `Error al hacer bootstrap del super admin: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
