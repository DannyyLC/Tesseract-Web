import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { UserRole } from '@tesseract/types';
import { AppException } from '@/platform/common/exceptions/base/app.exception';
import { ErrorCode } from '@/platform/common/exceptions/base/error-codes.enum';
import { RolesGuard } from './roles.guard';

describe('RolesGuard', () => {
  let requiredRoles: UserRole[] | undefined;
  const reflector = { getAllAndOverride: () => requiredRoles } as unknown as Reflector;
  const guard = new RolesGuard(reflector);

  const contextFor = (user: Record<string, unknown> | undefined) =>
    ({
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
    }) as unknown as ExecutionContext;

  const superAdmin = (twoFactorEnabled: boolean) => ({
    sub: 'sa',
    email: 'sa@x.mx',
    role: UserRole.SUPER_ADMIN,
    twoFactorEnabled,
  });

  it('un super admin sin 2FA no entra a rutas de super admin', () => {
    requiredRoles = [UserRole.SUPER_ADMIN];
    try {
      guard.canActivate(contextFor(superAdmin(false)));
      fail('debió lanzar');
    } catch (error) {
      expect(error).toBeInstanceOf(AppException);
      expect((error as AppException).errorCode).toBe(ErrorCode.SUPER_ADMIN_2FA_REQUIRED);
    }
  });

  it('con 2FA activo sí entra', () => {
    requiredRoles = [UserRole.SUPER_ADMIN];
    expect(guard.canActivate(contextFor(superAdmin(true)))).toBe(true);
  });

  it('las rutas de inquilino no exigen 2FA', () => {
    requiredRoles = [UserRole.OWNER, UserRole.ADMIN];
    expect(
      guard.canActivate(contextFor({ sub: 'u', email: 'o@x.mx', role: UserRole.OWNER, twoFactorEnabled: false })),
    ).toBe(true);
  });

  it('un rol que no corresponde sigue siendo 403 normal', () => {
    requiredRoles = [UserRole.SUPER_ADMIN];
    expect(() =>
      guard.canActivate(contextFor({ sub: 'u', email: 'o@x.mx', role: UserRole.OWNER, twoFactorEnabled: true })),
    ).toThrow(ForbiddenException);
  });
});
