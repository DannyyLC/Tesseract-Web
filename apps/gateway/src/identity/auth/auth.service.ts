import {
  BadRequestException,
  ForbiddenException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { SubscriptionPlan } from '@tesseract/types';
import * as bcrypt from 'bcrypt';
import * as crypto from 'crypto';
import { WINSTON_MODULE_PROVIDER } from 'nest-winston';
import * as qrcode from 'qrcode';
import { Logger } from 'winston';
import { UserPayload } from '@/platform/common/types/user-payload.type';
import { PrismaService } from '@/platform/database/prisma.service';
import { EmailService } from '@/messaging/notifications/email/email.service';
import { OrganizationsService } from '../organizations/organizations.service';
import { CreateUserDto } from '@/identity/users/dto';
import { UtilityService } from '@/platform/utility/utility.service';
import {
  ChangePasswordDto,
  ForgotPassErrors,
  LoginDto,
  StartVerificationFlowDto,
  StepOneErrors,
  StepThreeErrors,
  VerificationCodeDto,
} from './dto';
import { Prisma, UserRole } from '@tesseract/database';
import { maskEmail } from '@/platform/common/utils/mask-email';
import { normalizeEmail } from '@/platform/common/utils/normalize-email';
import { checkVerificationCode } from './utils/verification-code.util';
import { DEFAULT_LOCALE, SupportedLocale } from '@/platform/common/types/locale.type';
import { TwoFactorService } from '@/identity/two-factor/two-factor.service';
import { errorMessage } from '@/platform/common/utils/error-message';
import { AppException } from '@/platform/common/exceptions/base/app.exception';
import { ErrorCode } from '@/platform/common/exceptions/base/error-codes.enum';


/**
 * Horas que dura la sesión de un super admin sin renovarse. Cada renovación la extiende, así que
 * una sesión en uso no se corta; una olvidada abierta caduca en este plazo.
 */
export const SUPER_ADMIN_SESSION_HOURS = 8;
/**
 * AuthService maneja toda la lógica de autenticación JWT
 */
@Injectable()
export class AuthService {
  static readonly SALT_ROUNDS = 10;

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    @Inject(WINSTON_MODULE_PROVIDER) private readonly logger: Logger,
    private readonly emailService: EmailService,
    private readonly utilityService: UtilityService,
    private readonly twoFactorService: TwoFactorService,
  ) {}

  //==============================================================
  // AUTHENTICATION METHODS
  //==============================================================
  /**
   * Login de usuario existente
   *
   * @param dto - Credenciales (email, password)
   * @returns qrCode, tempToken
   */
  async login(dto: LoginDto) {
    // Enmascarado: esto se escribe ANTES de validar credenciales, así que también
    // registra emails tecleados por quien no tiene cuenta.
    this.logger.info(`Intentando login: ${maskEmail(dto.email)}`);

    // 1. Validar credenciales y obtener usuario con organización
    const { user, organization } = await this.validateUser(dto.email, dto.password);
    // Un super admin nunca se queda recordado: ver `SUPER_ADMIN_SESSION_HOURS`.
    const rememberMe = user.role === UserRole.SUPER_ADMIN ? false : dto.rememberMe;
    const payload: UserPayload = {
      sub: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      organizationId: organization.id,
      rememberMe,
    };
    // 2. Si 2FA no está habilitado, login directo
    if (!user.twoFactorEnabled) {
      // Generar tokens finales
      const tokens = await this.generateTokens(
        user.id,
        user.email,
        user.name,
        user.role,
        organization.id,
        rememberMe,
      );
      // Actualizar lastLoginAt
      await this.prisma.user.update({
        where: { id: user.id },
        data: { lastLoginAt: new Date() },
      });

      // Ya hay usuario validado: el id identifica la cuenta sin exponer el email.
      this.logger.info(`Login directo exitoso: userId=${user.id}`);
      return {
        status: 'complete' as const,
        // El controlador decide con esto si la cookie de refresh dura 30 días o la sesión.
        // Antes no se devolvía y en el login directo "Recordarme" nunca surtía efecto.
        rememberMe: rememberMe ?? false,
        user: {
          id: user.id,
          name: user.name,
          email: user.email,
          role: user.role,
          organizationId: organization.id,
        },
        ...tokens,
      };
    }

    // 3. Si 2FA está habilitado, generar temp token
    const tempToken = this.generateTempToken(payload);

    return {
      status: '2fa_required' as const,
      tempToken,
    };
  }

  /**
   * Genera un token temporal para el flujo de 2FA
   * @param payload - Payload del usuario
   * @returns Token temporal válido por 15 minutos
   */
  generateTempToken(payload: UserPayload): string {
    return this.jwtService.sign(payload, {
      secret: this.configService.getOrThrow<string>('TEMP_TOKEN_SECRET'),
      expiresIn: '15m',
    });
  }

  /**
   * Cierra sesión del usuario invalidando su refresh token
   *
   * @param refreshToken - Refresh token a invalidar
   */
  async logout(refreshToken: string) {
    try {
      // 1. Verificar firma del token (ignoreExpiration permite logout con tokens ya expirados)
      const payload = this.jwtService.verify(refreshToken, {
        secret: this.configService.get<string>('JWT_REFRESH_SECRET'),
        ignoreExpiration: true,
      });

      if (!payload) {
        throw new UnauthorizedException('Token inválido');
      }

      // 2. Buscar todos los refresh tokens del usuario
      const storedTokens = await this.prisma.refreshToken.findMany({
        where: {
          userId: payload.sub,
          revokedAt: null,
        },
      });

      // 3. Encontrar y revocar el token específico
      for (const stored of storedTokens) {
        const isMatch = await bcrypt.compare(refreshToken, stored.tokenHash);
        if (isMatch) {
          await this.prisma.refreshToken.update({
            where: { id: stored.id },
            data: {
              revokedAt: new Date(),
              revokedReason: 'logout',
            },
          });

          this.logger.info(`Sesión cerrada para: userId=${payload.sub}`);
          return { message: 'Sesión cerrada exitosamente' };
        }
      }

      return { message: 'Token no encontrado' };
    } catch (error) {
      this.logger.error('Error al cerrar sesión', error);
      throw new UnauthorizedException('Error al cerrar sesión');
    }
  }

  /**
   * Invalida todos los refresh tokens de un usuario
   * Útil para "cerrar sesión en todos los dispositivos"
   *
   * @param userId - ID del usuario
   */
  async logoutAll(userId: string) {
    await this.prisma.refreshToken.updateMany({
      where: {
        userId,
        revokedAt: null,
      },
      data: {
        revokedAt: new Date(),
        revokedReason: 'logout_all',
      },
    });

    this.logger.info(`Todas las sesiones cerradas para usuario: ${userId}`);
    return { message: 'Sesión cerrada en todos los dispositivos' };
  }

  //==============================================================
  // VALIDATIONS
  //==============================================================

  /**
   * Valida o crea un usuario de Google
   */
  async validateGoogleUser(details: {
    email: string;
    firstName: string;
    lastName: string;
    googleId: string;
    avatar?: string;
  }) {
    // Google entrega el email en minúsculas. Sin normalizar, quien se registró a mano
    // con mayúsculas no se encontraría aquí y acabaría con una segunda cuenta.
    const email = normalizeEmail(details.email);

    // 1. Buscar usuario por email
    let user = await this.prisma.user.findUnique({
      where: { email },
      include: { organization: true },
    });

    // 2. Si el usuario existe
    if (user) {
      // 2a. Si está eliminado (Soft Delete), lo reactivamos/reciclamos
      if (user.deletedAt) {
        // Generar nueva organización para este usuario "renacido"
        const orgName = `${details.firstName}'s Organization`;
        const userId = user.id; // Capture ID to avoid TS null error inside transaction

        const { user: reactivatedUser, organization: reactivatedOrg } =
          await this.prisma.$transaction(async (tx) => {
            // Crear nueva Org
            const slug = await OrganizationsService.generateUniqueSlug(orgName, tx);
            const newOrganization = await tx.organization.create({
              data: {
                name: orgName,
                slug: slug,
                plan: SubscriptionPlan.FREE,
                isActive: true,
                allowOverages: false,
              },
            });

            // Crear Balance
            await tx.creditBalance.create({
              data: {
                organizationId: newOrganization.id,
                balance: 0,
                lifetimeEarned: 0,
                lifetimeSpent: 0,
                currentMonthSpent: 0,
                currentMonthCostUSD: 0,
              },
            });

            await this.discardPendingInvitations(tx, email);

            // Actualizar Usuario (Reciclar ID)
            const updatedUser = await tx.user.update({
              where: { id: userId },
              data: {
                deletedAt: null, // Reactivar
                email, // Confirmar email
                name: `${details.firstName} ${details.lastName}`,
                googleId: details.googleId,
                avatar: details.avatar,
                role: UserRole.OWNER, // Vuelve a ser Owner de su nueva org
                organizationId: newOrganization.id, // Movemos al usuario a la nueva org
                isActive: true,
                emailVerified: true,
                lastLoginAt: new Date(),
              },
              include: { organization: true },
            });

            return { user: updatedUser, organization: newOrganization };
          });

        return { user: reactivatedUser, organization: reactivatedOrg, isNewUser: false };
      }

      // 2b. Si NO está eliminado, flujo normal de vinculación
      const { googleId: linkedGoogleId } = await this.prisma.user.findUniqueOrThrow({
        where: { id: user.id },
        select: { googleId: true },
      });
      user = await this.prisma.user.update({
        where: { id: user.id },
        data: {
          ...(!linkedGoogleId && {
            googleId: details.googleId,
            avatar: user.avatar ?? details.avatar,
          }),
          lastLoginAt: new Date(),
        },
        include: { organization: true },
      });
      return { user, organization: user.organization, isNewUser: false };
    }

    // 3. Si no existe, crear usuario y organización ("Magic Creation")

    // Generar nombre de organización basado en el nombre del usuario
    const orgName = `${details.firstName}'s Organization`;

    // Iniciar transacción para crear todo junto
    const newUserResult = await this.prisma.$transaction(async (tx) => {
      // 3.1 Crear Organización
      const slug = await OrganizationsService.generateUniqueSlug(orgName, tx);

      const newOrganization = await tx.organization.create({
        data: {
          name: orgName,
          slug: slug,
          plan: SubscriptionPlan.FREE,
          isActive: true,
          allowOverages: false,
        },
      });

      // 3.2 Crear Balance
      await tx.creditBalance.create({
        data: {
          organizationId: newOrganization.id,
          balance: 0,
          lifetimeEarned: 0,
          lifetimeSpent: 0,
          currentMonthSpent: 0,
          currentMonthCostUSD: 0,
        },
      });

      await this.discardPendingInvitations(tx, email);

      // 3.3 Crear Usuario
      const newUser = await tx.user.create({
        data: {
          email,
          name: `${details.firstName} ${details.lastName}`,
          googleId: details.googleId,
          avatar: details.avatar,
          role: UserRole.OWNER,
          organizationId: newOrganization.id,
          isActive: true,
          emailVerified: true, // Google emails are verified
          lastLoginAt: new Date(),
        },
      });

      return { user: newUser, organization: newOrganization, isNewUser: true };
    });

    return newUserResult;
  }

  /**
   * Borra las invitaciones pendientes de un correo que se registra (o se reactiva) por su cuenta,
   * como ya hace `signupStepOne`. Sin esto, la invitación sobrevivía al registro con Google y al
   * aceptarla el usuario se mudaba a esa organización como OWNER.
   */
  private async discardPendingInvitations(tx: Prisma.TransactionClient, email: string) {
    await tx.userVerification.deleteMany({ where: { email, isFromInvitation: true } });
  }

  /**
   * Valida las credenciales del usuario
   *
   * @param email - Email del usuario
   * @param password - Password en texto plano
   * @returns User + Organization si las credenciales son válidas
   * @throws UnauthorizedException si las credenciales son inválidas
   */
  async validateUser(email: string, password: string) {
    // 1. Buscar usuario por email con su organización
    const found = await this.prisma.user.findUnique({
      where: { email },
      include: { organization: true },
      omit: { password: false },
    });
    const { password: passwordHash, ...user } = found ?? { password: null };

    if (!found || !('id' in user)) {
      this.logger.warn(`Usuario no encontrado: ${maskEmail(email)}`);
      throw new UnauthorizedException('Credenciales inválidas');
    }

    // 2. Verificar que tenga organización
    if (!user.organization) {
      this.logger.warn(`Usuario sin organización: userId=${user.id}`);
      throw new UnauthorizedException('Usuario sin organización asignada');
    }

    // 3. Verificar contraseña
    if (!passwordHash) {
      this.logger.warn(`Usuario sin contraseña intentando login con password: userId=${user.id}`);
      throw new UnauthorizedException('Debe iniciar sesión con Google');
    }
    const isPasswordValid = await bcrypt.compare(password, passwordHash);
    if (!isPasswordValid) {
      this.logger.warn(`Contraseña inválida para: userId=${user.id}`);
      throw new UnauthorizedException('Credenciales inválidas');
    }

    // 4. Verificar que el usuario esté activo
    if (!user.isActive) {
      this.logger.warn(`Usuario inactivo: userId=${user.id}`);
      throw new UnauthorizedException('Cuenta inactiva');
    }

    // 5. Verificar que no esté eliminado
    if (user.deletedAt) {
      this.logger.warn(`Usuario eliminado: userId=${user.id}`);
      throw new UnauthorizedException('Cuenta eliminada');
    }

    // 6. Verificar que la organización esté activa
    if (!user.organization.isActive) {
      this.logger.warn(`Organización inactiva: ${user.organization.name}`);
      throw new UnauthorizedException('Organización inactiva');
    }

    return { user, organization: user.organization };
  }

  /**
   * Validar que el email es único (global)
   */

  //==============================================================
  // TOKENS
  //==============================================================
  /**
   * Genera access token y refresh token
   *
   * @param userId - ID del usuario
   * @param email - Email del usuario
   * @param name - Nombre del usuario
   * @param role - Rol del usuario
   * @param organizationId - ID de la organización
   * @returns Access token y refresh token
   */
  async generateTokens(
    userId: string,
    email: string,
    name: string,
    role: UserRole,
    organizationId: string,
    rememberMe?: boolean,
    prismaClient?: Prisma.TransactionClient, // Optional transaction client
  ) {
    const prisma = prismaClient ?? this.prisma;
    // La cuenta de super admin ve los datos de todas las organizaciones: su sesión no se recuerda
    // y caduca tras unas horas sin renovarse, en vez de los 7/30 días de un usuario normal.
    const isSuperAdmin = role === UserRole.SUPER_ADMIN;
    if (isSuperAdmin) rememberMe = false;
    // 1. Crear payload para el JWT
    const payload: UserPayload = {
      sub: userId,
      email,
      name,
      role,
      organizationId,
      rememberMe,
      lastLoginDate: new Date().toISOString().split('T')[0],
    };

    // 2. Generar access token (corta duración)
    const accessToken = this.jwtService.sign(payload, {
      secret: this.configService.getOrThrow<string>('JWT_SECRET'),
      expiresIn: this.configService.get('JWT_EXPIRES_IN') ?? '5m',
    });

    // 3. Generar refresh token (larga duración)
    const refreshExpiresIn = isSuperAdmin
      ? `${SUPER_ADMIN_SESSION_HOURS}h`
      : rememberMe
        ? '30d'
        : (this.configService.get('JWT_REFRESH_EXPIRES_IN') ?? '7d');
    const refreshToken = this.jwtService.sign(payload, {
      secret: this.configService.getOrThrow<string>('JWT_REFRESH_SECRET'),
      expiresIn: refreshExpiresIn,
    });

    // 4. Generar hash del refresh token
    const refreshTokenHash = await this.utilityService.hashPassword(refreshToken);

    // 5. Generar familyId para token rotation
    const familyId = crypto.randomUUID();

    // 6. Guardar refresh token en la base de datos
    const expiresAtDate = new Date();
    if (isSuperAdmin) {
      expiresAtDate.setHours(expiresAtDate.getHours() + SUPER_ADMIN_SESSION_HOURS);
    } else {
      expiresAtDate.setDate(expiresAtDate.getDate() + (rememberMe ? 30 : 7));
    }

    await prisma.refreshToken.create({
      data: {
        tokenHash: refreshTokenHash,
        familyId,
        userId,
        expiresAt: expiresAtDate,
      },
    });

    return {
      accessToken,
      refreshToken,
    };
  }

  /**
   * Refresca el access token usando un refresh token válido
   *
   * @param refreshToken - Refresh token en texto plano
   * @returns Nuevos access token y refresh token
   */
  async refreshTokens(refreshToken: string) {
    try {
      // 1. Verificar y decodificar el refresh token
      const payload = this.jwtService.verify<UserPayload>(refreshToken, {
        secret: this.configService.getOrThrow<string>('JWT_REFRESH_SECRET'),
      });

      // 2. Buscar refresh tokens en la DB que coincidan
      const storedTokens = await this.prisma.refreshToken.findMany({
        where: {
          userId: payload.sub,
          revokedAt: null,
          expiresAt: { gte: new Date() },
        },
      });

      if (storedTokens.length === 0) {
        throw new UnauthorizedException('Refresh token inválido o expirado');
      }

      // 3. Comparar el refresh token con los hashes almacenados
      let matchedToken = null;
      for (const stored of storedTokens) {
        const isMatch = await bcrypt.compare(refreshToken, stored.tokenHash);
        if (isMatch) {
          matchedToken = stored;
          break;
        }
      }

      if (!matchedToken) {
        this.logger.warn(`Refresh token no encontrado para usuario: ${payload.sub}`);
        throw new UnauthorizedException('Refresh token inválido');
      }

      // 4. Revocar el refresh token usado (token rotation)
      await this.prisma.refreshToken.update({
        where: { id: matchedToken.id },
        data: {
          revokedAt: new Date(),
          revokedReason: 'token_rotated',
        },
      });

      // 5. Actualizar lastLoginAt si cambió el día (máximo 1 write/día por usuario)
      const today = new Date().toISOString().split('T')[0];
      if (payload.lastLoginDate !== today) {
        await this.prisma.user.update({
          where: { id: payload.sub },
          data: { lastLoginAt: new Date() },
        });
      }

      // 6. Generar nuevos tokens
      const tokens = await this.generateTokens(
        payload.sub,
        payload.email,
        payload.name,
        payload.role,
        payload.organizationId,
        payload.rememberMe,
      );

      this.logger.info(`Tokens refrescados para: userId=${payload.sub}`);

      return {
        ...tokens,
        rememberMe: payload.rememberMe,
      };
    } catch (error) {
      this.logger.error('Error al refrescar tokens', error);
      throw new UnauthorizedException('Refresh token inválido o expirado');
    }
  }
  // ==================== VERIFICATION TOKEN UTILITIES ====================
  /**
   * Genera un token de verificación aleatorio
   *
   * @returns Token hexadecimal de 32 bytes (64 caracteres)
   */
  generateVerificationToken(): string {
    return crypto.randomBytes(32).toString('hex');
  }

  /**
   * Genera un token de verificación con fecha de expiración
   *
   * @param expiresInHours - Horas hasta que expire el token (default: 24)
   * @returns Objeto con token y fecha de expiración
   */
  generateTokenWithExpiry(expiresInHours = 24): {
    token: string;
    expiresAt: Date;
  } {
    const token = this.generateVerificationToken();
    const expiresAt = new Date(Date.now() + expiresInHours * 60 * 60 * 1000);

    return { token, expiresAt };
  }

  /**
   * Valida si un token de verificación ha expirado
   *
   * @param expiresAt - Fecha de expiración del token
   * @returns true si ha expirado, false si aún es válido
   */
  isTokenExpired(expiresAt: Date | null): boolean {
    if (!expiresAt) return true;
    return expiresAt < new Date();
  }

  /**
   * Regenerar token de verificación cuando ha expirado
   * Se puede usar por email o userId
   *
   * @param emailOrUserId - Email o ID del usuario
   * @param organizationId - ID de la organización (opcional)
   * @returns Token generado y fecha de expiración
   */
  async regenerateVerificationToken(
    emailOrUserId: string,
    organizationId?: string,
  ): Promise<{ message: string; token: string; expiresAt: Date }> {
    // Buscar usuario por email o ID
    const user = await this.prisma.user.findFirst({
      where: {
        OR: [{ email: emailOrUserId }, { id: emailOrUserId }],
        ...(organizationId && { organizationId }),
        deletedAt: null,
      },
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    // Validar que el email NO esté verificado
    if (user.emailVerified) {
      throw new BadRequestException('Email is already verified');
    }

    // Generar nuevo token y expiración
    const { token: newToken, expiresAt } = this.generateTokenWithExpiry(24);

    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        emailVerificationToken: newToken,
        emailVerificationTokenExpires: expiresAt,
      },
    });

    // TODO: Enviar email con nuevo token
    // await this.notificationsService.sendVerificationEmail(user.email, newToken);

    return {
      message: 'Verification token regenerated successfully',
      token: newToken,
      expiresAt,
    };
  }

  //==============================================================
  // TOKENS
  //==============================================================
  /**
   * Inicia el alta de 2FA: emite un secreto nuevo y su QR.
   *
   * El secreto se guarda en `twoFactorPendingSecret` y no se activa hasta que el
   * usuario confirma un código en `enable2FA`. Eso deja el 2FA vigente intacto
   * mientras dure el proceso: un alta abandonada ya no puede desproteger la cuenta.
   *
   * @param userId - Usuario que da de alta el 2FA
   * @param code2FA - Obligatorio si ya tiene 2FA activo, para poder re-emitir el secreto
   */
  async setup2FA(userId: string, code2FA?: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, twoFactorEnabled: true },
    });
    if (!user) {
      throw new NotFoundException('User not found');
    }

    // Rearmar un 2FA ya activo equivale a sustituirlo: exige el factor vigente.
    if (user.twoFactorEnabled) {
      if (!code2FA) {
        throw new ForbiddenException('2FA_REQUIRED');
      }
      const verified = await this.twoFactorService.verifySecondFactor(userId, code2FA);
      if (!verified) {
        throw new UnauthorizedException('Invalid 2FA code');
      }
    }

    // La etiqueta lleva el email para que la app autenticadora muestre algo legible.
    const { otpauthUrl, base32Secret } = this.twoFactorService.generateSetup(user.email);

    // Se guarda cifrado; el QR y el secreto en claro solo viajan en esta respuesta.
    await this.prisma.user.update({
      where: { id: userId },
      data: { twoFactorPendingSecret: await this.twoFactorService.sealSecret(userId, base32Secret) },
    });

    const qr = await qrcode.toDataURL(otpauthUrl);
    return { qr, secret: base32Secret };
  }

  /**
   * Confirma el alta de 2FA promoviendo el secreto en pruebas al secreto activo.
   *
   * @param userId - User ID
   * @param authCode - Código de 6 dígitos de la app autenticadora
   * @returns Los códigos de respaldo recién emitidos, o `null` si el código no es válido
   */
  async enable2FA(userId: string, authCode: string): Promise<{ backupCodes: string[] } | null> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { twoFactorPendingSecret: true },
    });

    if (!user?.twoFactorPendingSecret) {
      return null;
    }

    // Se valida contra el secreto en pruebas: el activo todavía no existe, y un
    // código de respaldo no puede dar de alta un autenticador nuevo.
    const pendingSecret = await this.twoFactorService.openSecret(
      userId,
      user.twoFactorPendingSecret,
    );
    const delta = this.twoFactorService.verifyTotp(pendingSecret, authCode);
    if (delta === null) {
      return null;
    }

    await this.prisma.user.update({
      where: { id: userId },
      data: {
        // Se vuelve a cifrar en vez de copiar el valor: cubre un alta iniciada antes del
        // cifrado, cuyo secreto en pruebas sigue en claro.
        twoFactorSecret: await this.twoFactorService.sealSecret(userId, pendingSecret),
        twoFactorEnabled: true,
        twoFactorPendingSecret: null,
        // El código del alta queda gastado: no vale para volver a entrar.
        twoFactorLastUsedStep: Math.floor(Date.now() / 1000 / 30) + delta,
      },
    });

    const backupCodes = await this.twoFactorService.generateBackupCodes(userId);
    this.logger.info(`2FA activado para userId=${userId}`);

    return { backupCodes };
  }

  /**
   * Emite un juego nuevo de códigos de respaldo e invalida los anteriores.
   *
   * @param userId - Usuario dueño de los códigos
   * @param code2FA - Código TOTP o de respaldo vigente
   */
  async regenerateBackupCodes(userId: string, code2FA: string): Promise<string[] | null> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { twoFactorEnabled: true, role: true },
    });

    // Antes de verificar el código, para no gastar un código de respaldo en una petición que se
    // va a rechazar de todos modos.
    this.assertSecondFactorNotLocked(user?.role);

    if (!user?.twoFactorEnabled) {
      throw new BadRequestException('El usuario no tiene 2FA activo');
    }

    const verified = await this.twoFactorService.verifySecondFactor(userId, code2FA);
    if (!verified) {
      return null;
    }

    return this.twoFactorService.generateBackupCodes(userId);
  }

  async verify2FACode(userPayload: UserPayload, authCode: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userPayload.sub },
      select: { twoFactorSecret: true },
    });
    const organization = await this.prisma.organization.findUnique({
      where: { id: userPayload.organizationId },
    });
    if (!user?.twoFactorSecret) return null;
    if (!organization) return null;
    const verified = await this.twoFactorService.verifySecondFactor(userPayload.sub, authCode);
    if (verified) {
      // 2. Generar tokens
      const tokens = await this.generateTokens(
        userPayload.sub,
        userPayload.email,
        userPayload.name,
        userPayload.role,
        userPayload.organizationId,
        userPayload.rememberMe,
      );

      // 3. Actualizar lastLoginAt
      await this.prisma.user.update({
        where: { id: userPayload.sub },
        data: { lastLoginAt: new Date() },
      });

      // Fetch organization for response
      const organization = await this.prisma.organization.findUnique({
        where: { id: userPayload.organizationId },
        select: { name: true, slug: true, plan: true },
      });

      this.logger.info(`Login exitoso: userId=${userPayload.sub} (${organization?.name})`);
      return {
        user: {
          id: userPayload.sub,
          email: userPayload.email,
          name: userPayload.name,
          role: userPayload.role,
        },
        organization: {
          id: userPayload.organizationId,
          name: organization?.name ?? '',
          slug: organization?.slug ?? '',
          plan: organization?.plan ?? 'free',
        },
        ...tokens,
        rememberMe: userPayload.rememberMe,
      };
    } else {
      return null;
    }
  }

  async signupStepOne(
    payload: StartVerificationFlowDto,
    locale: SupportedLocale = DEFAULT_LOCALE,
  ): Promise<StepOneErrors | true> {
    const emailExists = await this.prisma.user.findUnique({
      where: { email: payload.email },
    });

    // Responder "ya existe" dejaría a cualquiera averiguar quién tiene cuenta. La respuesta
    // es la misma que en un alta nueva; lo único que cambia es el correo que llega.
    if (emailExists && !emailExists.deletedAt) {
      const sent = await this.emailService.sendAccountExistsEmail(payload.email, locale);
      if (!sent) {
        this.logger.error(
          `authService >> signupStepOne >> Aviso de cuenta existente no enviado a ${maskEmail(payload.email)}`,
        );
        return StepOneErrors.TRANSPORTER_ERROR;
      }
      return true;
    }

    try {
      await this.prisma.userVerification.deleteMany({
        where: { email: payload.email },
      });
    } catch (error) {
      this.logger.error(
        `signupStepOne >> Error eliminando filas de verificación para email ${payload.email}: ${errorMessage(error)}`,
      );
      return StepOneErrors.SERVER_INTERNAL_ERROR;
    }

    const { sentMessageInfo, verificationCode } =
      await this.emailService.sendVerificationCodeByEmail(payload, locale);

    if (!sentMessageInfo || sentMessageInfo.success === false) {
      this.logger.error(
        `authService >> signupStepOne >> Email no aceptado para ${maskEmail(payload.email)}`,
      );
      return StepOneErrors.TRANSPORTER_ERROR;
    }

    try {
      const verificationCodeRow = await this.prisma.userVerification.create({
        data: {
          email: payload.email,
          organizationName: payload.organizationName,
          userName: payload.userName,
          verificationCode: verificationCode,
          isEmailVerified: false,
          expiresAt: new Date(Date.now() + 15 * 60 * 1000), // Expira en 15 minutos
        },
      });
      if (!verificationCodeRow) {
        this.logger.error(
          `signupStepOne >> Error creando fila de verificación para email ${payload.email}`,
        );
        return StepOneErrors.SERVER_INTERNAL_ERROR;
      }
    } catch (error) {
      this.logger.error(
        `signupStepOne >> Error creando fila de verificación para email ${payload.email}: ${errorMessage(error)}`,
      );
      return StepOneErrors.SERVER_INTERNAL_ERROR;
    }

    // `true` y no el `sentMessageInfo` de nodemailer: los datos del transporte no son
    // para el cliente y harían distinguible esta respuesta de la de una cuenta existente.
    return true;
  }

  async signupStepTwo(data: VerificationCodeDto): Promise<boolean> {
    const userVerificationRow = await checkVerificationCode(
      this.prisma,
      { email: data.email, isFromInvitation: false },
      data.verificationCode,
    );
    if (!userVerificationRow) {
      return false;
    }
    const isUpdated = await this.prisma.userVerification.updateMany({
      where: { email: data.email },
      data: { isEmailVerified: true },
    });
    if (isUpdated.count === 0) {
      this.logger.error(
        `AuthService >>  SignupStep2 -> Error actualizando el estado de verificación para email ${data.email}`,
      );
      return false;
    }
    return true;
  }

  async signupStepThree(user: CreateUserDto): Promise<
    | StepThreeErrors
    | {
        user: { id: string; email: string; name: string; role: string; [key: string]: unknown };
        accessToken: string;
        refreshToken: string;
        rememberMe: boolean;
      }
  > {
    const userVerificationRow = await this.prisma.userVerification.findFirst({
      where: {
        email: user.email,
        isEmailVerified: true,
      },
    });
    let createdResult: {
      user: { id: string; email: string; name: string; role: string; [key: string]: unknown };
      accessToken: string;
      refreshToken: string;
      rememberMe: boolean;
    } | null = null;
    // Hashear password
    const hashedPassword = await this.utilityService.hashPassword(user.password);
    if (userVerificationRow) {
      try {
        // Iniciar transacción para asegurar atomicidad
        createdResult = await this.prisma.$transaction(async (tx) => {
          // 1. Crear Organización
          const slug = await OrganizationsService.generateUniqueSlug(
            userVerificationRow.organizationName,
            tx,
          );

          const newOrganization = await tx.organization.create({
            data: {
              name: userVerificationRow.organizationName,
              slug: slug,
              plan: SubscriptionPlan.FREE,
              isActive: true,
              allowOverages: false,
            },
          });

          // Crear balance inicial (siempre necesario al crear org)
          await tx.creditBalance.create({
            data: {
              organizationId: newOrganization.id,
              balance: 0,
              lifetimeEarned: 0,
              lifetimeSpent: 0,
              currentMonthSpent: 0,
              currentMonthCostUSD: 0,
            },
          });

          // 2. Crear o Reactivar Usuario
          // Verificar si ya existe (para reactivación)
          const existingUser = await tx.user.findUnique({
            where: { email: userVerificationRow.email },
          });

          let newUser;

          if (existingUser?.deletedAt) {
            // REACTIVACIÓN
            newUser = await tx.user.update({
              where: { id: existingUser.id },
              data: {
                deletedAt: null, // Reactivar
                name: userVerificationRow.userName,
                password: hashedPassword,
                role: UserRole.OWNER,
                organizationId: newOrganization.id,
                isActive: true,
                emailVerified: true,
                emailVerificationToken: null,
                emailVerificationTokenExpires: null,
                lastLoginAt: new Date(),
              },
            });
          } else if (existingUser && !existingUser.deletedAt) {
            // Esto no debería pasar, pero por seguridad lanzamos error
            throw new Error('El usuario ya existe y está activo');
          } else {
            // CREACIÓN NUEVA
            newUser = await tx.user.create({
              data: {
                email: userVerificationRow.email,
                name: userVerificationRow.userName,
                password: hashedPassword,
                role: UserRole.OWNER,
                organizationId: newOrganization.id,
                isActive: true,
                emailVerified: true,
                lastLoginAt: new Date(),
              },
            });
          }

          // 3. Borrar verificación
          await tx.userVerification.deleteMany({
            where: { email: user.email },
          });

          // 4. Generate Tokens
          const tokens = await this.generateTokens(
            newUser.id,
            newUser.email,
            newUser.name,
            newUser.role,
            newOrganization.id,
            false, // rememberMe default false
            tx, // Pass transaction client
          );

          // 5. Update lastLogin
          await tx.user.update({
            where: { id: newUser.id },
            data: { lastLoginAt: new Date() },
          });

          return {
            user: newUser,
            ...tokens,
            rememberMe: false,
          };
        });
      } catch (error) {
        this.logger.error(
          `AuthService -> signupStep3 method >> Error en transacción de creación: ${errorMessage(error)}`,
        );
        return StepThreeErrors.SERVER_INTERNAL_ERROR;
      }
    } else {
      this.logger.error(
        `AuthService -> signupStep3 method >> No se encontró verificación de email para el usuario ${user.email}`,
      );
      return StepThreeErrors.EMAIL_NOT_VERIFIED;
    }

    return createdResult;
  }

  async disable2FA(userId: string, codeVerification: string): Promise<boolean> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { role: true },
    });
    this.assertSecondFactorNotLocked(user?.role);

    const verified = await this.twoFactorService.verifySecondFactor(userId, codeVerification);
    if (!verified) {
      return false;
    }

    await this.prisma.user.update({
      where: { id: userId },
      data: {
        twoFactorEnabled: false,
        twoFactorSecret: null,
        twoFactorPendingSecret: null,
        twoFactorLastUsedStep: null,
      },
    });
    // Sin 2FA no hay nada que respaldar: los códigos sobrantes solo serían
    // credenciales vivas olvidadas en la base de datos.
    await this.twoFactorService.deleteBackupCodes(userId);

    this.logger.info(`2FA desactivado para userId=${userId}`);
    return true;
  }

  async resetPasswordStepOne(
    email: string,
    locale: SupportedLocale = DEFAULT_LOCALE,
  ): Promise<ForgotPassErrors | object> {
    const user = await this.prisma.user.findUnique({
      where: { email },
      include: { organization: true },
    });
    if (!user) {
      return ForgotPassErrors.EMAIL_NOT_REGISTERED;
    }

    const existingVerification = await this.prisma.userVerification.findFirst({
      where: {
        email,
        expiresAt: { gt: new Date() },
      },
    });

    if (existingVerification) {
      return ForgotPassErrors.ALREADY_IN_PROGRESS;
    }

    // Usar EmailService para generar y enviar el código
    const emailResult = await this.emailService.sendPasswordResetCodeByEmail(email, locale);

    if (
      !emailResult?.sentMessageInfo ||
      (emailResult.sentMessageInfo as Record<string, unknown>).success === false
    ) {
      return ForgotPassErrors.SEND_EMAIL_ERROR;
    }

    // Guardar código en la base de datos
    await this.prisma.userVerification.create({
      data: {
        email,
        organizationName: user.organization.name,
        userName: user.name,
        verificationCode: emailResult.verificationCode,
        isEmailVerified: false,
        expiresAt: new Date(Date.now() + 15 * 60 * 1000), // 15 minutos
      },
    });

    return emailResult.sentMessageInfo;
  }

  async resetPasswordStepTwo(
    email: string,
    verificationCode: string,
    newPassword: string,
  ): Promise<boolean | ForgotPassErrors> {
    // El código solo vale junto con su correo y con intentos acotados: antes se buscaba solo por
    // código, así que cada intento se probaba contra todos los resets vivos de la tabla.
    const verification = await checkVerificationCode(
      this.prisma,
      { email, isFromInvitation: false },
      verificationCode,
    );

    if (!verification) {
      return ForgotPassErrors.VERIFICATION_CODE_INVALID;
    }

    // Una fila de alta en curso (sin usuario todavía) comparte tabla con los resets.
    const user = await this.prisma.user.findUnique({ where: { email: verification.email } });
    if (!user) {
      return ForgotPassErrors.VERIFICATION_CODE_INVALID;
    }

    // Hashear nueva contraseña
    const hashedPassword = await this.utilityService.hashPassword(newPassword);

    // Actualizar contraseña del usuario
    await this.prisma.user.update({
      where: { id: user.id },
      data: { password: hashedPassword },
    });

    // Revocar todos los refresh tokens (seguridad)
    await this.logoutAll(user.id);

    // Eliminar registro de verificación
    await this.prisma.userVerification.deleteMany({
      where: { email: verification.email },
    });

    return true;
  }

  //==============================================================
  // CHANGE PASSWORD (LOGGED IN)
  //==============================================================
  async changePassword(userId: string, dto: ChangePasswordDto) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      omit: { password: false, twoFactorSecret: false },
    });
    if (!user) throw new NotFoundException('User not found');

    // 1. Verify current password logic
    if (user.password) {
      // If user has a password, currentPassword is REQUIRED
      if (!dto.currentPassword) {
        throw new BadRequestException('Current password is required');
      }

      // Validate new password is not same as old
      if (dto.currentPassword === dto.newPassword) {
        throw new BadRequestException('New password cannot be the same as current password');
      }

      const isMatch = await bcrypt.compare(dto.currentPassword, user.password);
      if (!isMatch) {
        throw new UnauthorizedException('Invalid current password');
      }
    }
    // If user.password is null (e.g. Google User), allow setting password without currentPassword check

    // 2. 2FA Check
    if (user.twoFactorEnabled) {
      if (!dto.code2FA) {
        throw new ForbiddenException('2FA_REQUIRED');
      }

      if (!user.twoFactorSecret) {
        throw new BadRequestException('El usuario no tiene un secreto 2FA configurado');
      }

      const verified = await this.twoFactorService.verifySecondFactor(userId, dto.code2FA);

      if (!verified) {
        throw new UnauthorizedException('Invalid 2FA code');
      }
    }

    // 3. Update Password
    const hashedPassword = await this.utilityService.hashPassword(dto.newPassword);

    await this.prisma.user.update({
      where: { id: userId },
      data: {
        password: hashedPassword,
      },
    });

    await this.logoutAll(userId);

    return { message: 'Password changed successfully. Please login again.' };
  }

  /**
   * Un super admin no puede desactivar su 2FA (es obligatorio para el rol) ni regenerar sus
   * códigos de respaldo por su cuenta: eso pasa por el administrador de la plataforma, para que
   * nadie invalide los códigos vigentes por accidente. El panel no ofrece esas acciones; esto
   * cierra la API.
   */
  private assertSecondFactorNotLocked(role: UserRole | undefined): void {
    if (role === UserRole.SUPER_ADMIN) {
      throw new AppException(
        ErrorCode.SUPER_ADMIN_2FA_LOCKED,
        'Un super admin no puede desactivar su segundo factor ni regenerar sus códigos de respaldo',
        HttpStatus.FORBIDDEN,
      );
    }
  }

  async getUserSecurityStatus(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { password: true, twoFactorEnabled: true },
    });
    const twoFactorEnabled = user?.twoFactorEnabled ?? false;

    return {
      hasPassword: !!user?.password,
      twoFactorEnabled,
      backupCodesRemaining: twoFactorEnabled
        ? await this.twoFactorService.countRemainingBackupCodes(userId)
        : 0,
    };
  }
}
