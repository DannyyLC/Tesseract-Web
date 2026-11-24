import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { UserRole } from '@tesseract/types';
import { ROLES_KEY } from '../decorators/roles.decorator';
import { UserPayload } from '@/platform/common/types/jwt-payload.type';
import { AppException } from '@/platform/common/exceptions/base/app.exception';
import { ErrorCode } from '@/platform/common/exceptions/base/error-codes.enum';

/**
 * Guard que verifica si el usuario tiene el rol requerido
 *
 * Flujo:
 * 1. Obtiene los roles requeridos desde los metadatos del endpoint
 * 2. Si no hay roles requeridos, permite el acceso
 * 3. Obtiene el usuario del request (debe venir de JwtAuthGuard)
 * 4. Verifica si el usuario tiene uno de los roles requeridos
 */
@Injectable()
export class RolesGuard implements CanActivate {
  private readonly logger = new Logger(RolesGuard.name);

  constructor(private reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    // Obtener roles requeridos del decorador @Roles()
    const requiredRoles = this.reflector.getAllAndOverride<UserRole[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    // Si no hay roles requeridos, permitir acceso
    if (!requiredRoles || requiredRoles.length === 0) {
      return true;
    }

    // Obtener usuario del request (inyectado por JwtAuthGuard)
    const request = context.switchToHttp().getRequest();
    const user: UserPayload = request.user;

    if (!user) {
      this.logger.warn('Usuario no encontrado en request. ¿Falta JwtAuthGuard?');
      throw new ForbiddenException('Usuario no autenticado');
    }

    // Verificar si el usuario tiene uno de los roles requeridos
    const hasRole = requiredRoles.includes(user.role as UserRole);

    if (!hasRole) {
      this.logger.warn(
        `Usuario ${user.email} con rol ${user.role} intentó acceder a endpoint que requiere roles: ${requiredRoles.join(', ')}`,
      );
      throw new ForbiddenException(
        `Acceso denegado. Se requiere uno de los siguientes roles: ${requiredRoles.join(', ')}`,
      );
    }

    // El 2FA es obligatorio para operar como super admin: esa cuenta puede ver los datos de todas
    // las organizaciones, y una contraseña sola no basta. Se exige en el guard y no en el login
    // para que la persona pueda entrar y activarlo (las rutas de 2FA no son de super admin), pero
    // no pueda tocar nada del panel hasta hacerlo.
    if (
      (user.role as UserRole) === UserRole.SUPER_ADMIN &&
      requiredRoles.includes(UserRole.SUPER_ADMIN) &&
      user.twoFactorEnabled !== true
    ) {
      throw new AppException(
        ErrorCode.SUPER_ADMIN_2FA_REQUIRED,
        'Activa el segundo factor para usar el panel de administración',
        HttpStatus.FORBIDDEN,
      );
    }

    this.logger.debug(`Usuario userId=${user.sub} con rol ${user.role} autorizado para endpoint`);

    return true;
  }
}
