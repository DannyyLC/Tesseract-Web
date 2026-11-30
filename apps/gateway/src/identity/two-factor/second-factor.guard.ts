import {
  applyDecorators,
  CanActivate,
  ExecutionContext,
  HttpStatus,
  Injectable,
  SetMetadata,
  UseGuards,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import type { Request } from 'express';
import { AppException } from '@/platform/common/exceptions/base/app.exception';
import { ErrorCode } from '@/platform/common/exceptions/base/error-codes.enum';
import { UserPayload } from '@/platform/common/types/jwt-payload.type';
import { TwoFactorService } from './two-factor.service';

export const SECOND_FACTOR_HEADER = 'x-second-factor';
const REQUIRE_SECOND_FACTOR_KEY = 'auth:require-second-factor';

/**
 * Pide confirmar la acción con el código del segundo factor (o uno de respaldo), en el header
 * `X-Second-Factor`. Para lo que no tiene vuelta atrás o abre la puerta a todo: desactivar una
 * organización, tocar su suscripción o créditos, borrar datos, sumar o quitar super admins.
 *
 * Así, una sesión robada o una pestaña olvidada abierta no alcanza para hacer daño serio: hace
 * falta además el teléfono. Sin header responde 403 `SECOND_FACTOR_REQUIRED`; el front pide el
 * código en un modal y reintenta la misma petición.
 *
 * Debe ir después de `JwtAuthGuard` (a nivel de controlador): necesita `req.user`.
 */
export const RequireSecondFactor = () =>
  applyDecorators(SetMetadata(REQUIRE_SECOND_FACTOR_KEY, true), UseGuards(SecondFactorGuard));

/**
 * Resuelve `TwoFactorService` con `ModuleRef` (no estricto) en vez de inyectarlo: un guard de
 * `@UseGuards` se instancia en el módulo del controlador, y así sirve en cualquier controlador de
 * admin sin que cada módulo tenga que importar `TwoFactorModule`.
 */
@Injectable()
export class SecondFactorGuard implements CanActivate {
  private twoFactorService?: TwoFactorService;

  constructor(private readonly moduleRef: ModuleRef) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request & { user?: UserPayload }>();
    const userId = request.user?.sub;
    const raw = request.headers[SECOND_FACTOR_HEADER];
    const code = (Array.isArray(raw) ? raw[0] : raw)?.trim();

    if (!userId || !code) {
      throw new AppException(
        ErrorCode.SECOND_FACTOR_REQUIRED,
        'Confirma esta acción con tu código de segundo factor',
        HttpStatus.FORBIDDEN,
      );
    }

    this.twoFactorService ??= this.moduleRef.get(TwoFactorService, { strict: false });
    const verified = await this.twoFactorService.verifySecondFactor(userId, code);
    if (!verified) {
      throw new AppException(
        ErrorCode.SECOND_FACTOR_INVALID,
        'El código de segundo factor no es válido',
        HttpStatus.FORBIDDEN,
      );
    }
    return true;
  }
}
