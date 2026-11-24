import { ExecutionContext } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { AppException } from '@/platform/common/exceptions/base/app.exception';
import { ErrorCode } from '@/platform/common/exceptions/base/error-codes.enum';
import { SecondFactorGuard } from './second-factor.guard';

describe('SecondFactorGuard', () => {
  const verifySecondFactor = jest.fn();
  const moduleRef = { get: () => ({ verifySecondFactor }) } as unknown as ModuleRef;

  const contextFor = (headers: Record<string, string>, user = { sub: 'sa-1' }) =>
    ({
      switchToHttp: () => ({ getRequest: () => ({ headers, user }) }),
    }) as unknown as ExecutionContext;

  const errorCodeOf = async (promise: Promise<unknown>) => {
    try {
      await promise;
    } catch (error) {
      return (error as AppException).errorCode;
    }
    return undefined;
  };

  beforeEach(() => verifySecondFactor.mockReset());

  it('sin código pide confirmar (SECOND_FACTOR_REQUIRED) y no consulta nada', async () => {
    const guard = new SecondFactorGuard(moduleRef);
    expect(await errorCodeOf(guard.canActivate(contextFor({})))).toBe(ErrorCode.SECOND_FACTOR_REQUIRED);
    expect(verifySecondFactor).not.toHaveBeenCalled();
  });

  it('con un código inválido responde SECOND_FACTOR_INVALID', async () => {
    verifySecondFactor.mockResolvedValue(false);
    const guard = new SecondFactorGuard(moduleRef);
    expect(
      await errorCodeOf(guard.canActivate(contextFor({ 'x-second-factor': '000000' }))),
    ).toBe(ErrorCode.SECOND_FACTOR_INVALID);
  });

  it('con un código válido deja pasar, verificado contra el usuario de la sesión', async () => {
    verifySecondFactor.mockResolvedValue(true);
    const guard = new SecondFactorGuard(moduleRef);
    await expect(guard.canActivate(contextFor({ 'x-second-factor': ' 123456 ' }))).resolves.toBe(true);
    expect(verifySecondFactor).toHaveBeenCalledWith('sa-1', '123456');
  });
});
