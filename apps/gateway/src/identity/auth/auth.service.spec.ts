import { Test, TestingModule } from '@nestjs/testing';
import { AuthService } from './auth.service';
import { PrismaService } from '@/platform/database/prisma.service';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { EmailService } from '@/messaging/notifications/email/email.service';
import { UtilityService } from '@/platform/utility/utility.service';
import { OrganizationsService } from '../organizations/organizations.service';
import { WINSTON_MODULE_PROVIDER } from 'nest-winston';
import { UnauthorizedException, BadRequestException, ForbiddenException } from '@nestjs/common';
import { StepOneErrors, StepThreeErrors, ForgotPassErrors } from './dto';
import { UserRole } from '@tesseract/database';
import * as bcrypt from 'bcrypt';
import { TwoFactorService } from '@/identity/two-factor/two-factor.service';

jest.mock('bcrypt');
jest.mock('qrcode', () => ({
  toDataURL: jest.fn().mockResolvedValue('mock-qr-code-url'),
}));

describe('AuthService', () => {
  let service: AuthService;
  let prisma: PrismaService;

  const mockPrismaService = {
    user: {
      findUnique: jest.fn(),
      findUniqueOrThrow: jest.fn(),
      findFirst: jest.fn(),
      update: jest.fn(),
      create: jest.fn(),
      deleteMany: jest.fn(),
    },
    organization: {
      create: jest.fn(),
    },
    userVerification: {
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      deleteMany: jest.fn(),
    },
    refreshToken: {
      findMany: jest.fn(),
      updateMany: jest.fn(),
      update: jest.fn(),
      create: jest.fn(),
    },
    $transaction: jest.fn(),
  };

  const mockJwtService = {
    sign: jest.fn().mockReturnValue('mock-jwt-token'),
    verify: jest.fn(),
    decode: jest.fn(),
  };

  const configValues: Record<string, string> = {
    JWT_SECRET: 'secret',
    JWT_REFRESH_SECRET: 'refresh_secret',
    TEMP_TOKEN_SECRET: 'temp_secret',
    JWT_EXPIRATION_TIME: '15m',
    JWT_REFRESH_EXPIRATION_TIME: '7d',
    FRONTEND_URL: 'http://localhost:3000',
  };
  const mockConfigService = {
    get: jest.fn().mockImplementation((key: string) => configValues[key] ?? null),
    getOrThrow: jest.fn().mockImplementation((key: string) => {
      if (!(key in configValues)) throw new Error(`Missing ${key}`);
      return configValues[key];
    }),
  };

  const mockEmailService = {
    sendTemplateEmail: jest.fn().mockResolvedValue(true),
    sendVerificationCodeByEmail: jest.fn(),
    sendPasswordResetCodeByEmail: jest.fn(),
    sendAccountExistsEmail: jest.fn(),
  };

  const mockUtilityService = {
    generateRandomString: jest.fn().mockReturnValue('random-string'),
    hashPassword: jest.fn(),
  };

  const mockLogger = {
    log: jest.fn(),
    error: jest.fn(),
    warn: jest.fn(),
    debug: jest.fn(),
    info: jest.fn(),
  };

  const mockTwoFactorService = {
    generateSetup: jest.fn(),
    verifyTotp: jest.fn(),
    verifySecondFactor: jest.fn(),
    generateBackupCodes: jest.fn(),
    countRemainingBackupCodes: jest.fn().mockResolvedValue(0),
    deleteBackupCodes: jest.fn(),
    // Cifrado simulado: deja ver en las aserciones qué se guarda cifrado y qué se descifra.
    sealSecret: jest.fn((_userId: string, secret: string) => Promise.resolve(`sealed(${secret})`)),
    openSecret: jest.fn((_userId: string, stored: string) =>
      Promise.resolve(stored.replace(/^sealed\((.*)\)$/, '$1')),
    ),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: JwtService, useValue: mockJwtService },
        { provide: ConfigService, useValue: mockConfigService },
        { provide: EmailService, useValue: mockEmailService },
        { provide: UtilityService, useValue: mockUtilityService },
        { provide: WINSTON_MODULE_PROVIDER, useValue: mockLogger },
        { provide: TwoFactorService, useValue: mockTwoFactorService },
      ],
    }).compile();

    service = module.get<AuthService>(AuthService);
    prisma = module.get<PrismaService>(PrismaService);

    jest.clearAllMocks();
  });

  describe('Authentication (login, logout, logoutAll)', () => {
    const mockUser = {
      id: 'u1',
      email: 'test@test.com',
      name: 'Test',
      role: 'admin',
      twoFactorEnabled: false,
    };
    const mockOrg = { id: 'org1', name: 'Org 1' };

    describe('login', () => {
      it('should return complete status and tokens if 2FA is disabled', async () => {
        jest
          .spyOn(service, 'validateUser')
          .mockResolvedValue({ user: mockUser as any, organization: mockOrg as any });
        jest
          .spyOn(service, 'generateTokens')
          .mockResolvedValue({ accessToken: 'acc', refreshToken: 'ref' });

        const result = await service.login({
          email: 'test@test.com',
          password: 'pwd',
          rememberMe: false,
        });

        expect(service.validateUser).toHaveBeenCalledWith('test@test.com', 'pwd');
        expect(service.generateTokens).toHaveBeenCalledWith(
          'u1',
          'test@test.com',
          'Test',
          'admin',
          'org1',
          false,
        );
        expect(prisma.user.update).toHaveBeenCalledWith({
          where: { id: 'u1' },
          data: { lastLoginAt: expect.any(Date) },
        });
        expect(result).toEqual({
          status: 'complete',
          rememberMe: false,
          user: expect.objectContaining({ id: 'u1', email: 'test@test.com' }),
          accessToken: 'acc',
          refreshToken: 'ref',
        });
      });

      // El controlador decide con esto la duración de la cookie de refresh; antes no se
      // devolvía y "Recordarme" nunca surtía efecto en el login sin 2FA.
      it('devuelve rememberMe para que el controlador alargue la cookie', async () => {
        jest
          .spyOn(service, 'validateUser')
          .mockResolvedValue({ user: mockUser as any, organization: mockOrg as any });
        jest
          .spyOn(service, 'generateTokens')
          .mockResolvedValue({ accessToken: 'acc', refreshToken: 'ref' });

        const result = await service.login({
          email: 'test@test.com',
          password: 'pwd',
          rememberMe: true,
        });

        expect(result).toEqual(expect.objectContaining({ status: 'complete', rememberMe: true }));
      });

      it('should return 2fa_required and tempToken if 2FA is enabled', async () => {
        const user2fa = { ...mockUser, twoFactorEnabled: true };
        jest
          .spyOn(service, 'validateUser')
          .mockResolvedValue({ user: user2fa as any, organization: mockOrg as any });
        jest.spyOn(service, 'generateTempToken').mockReturnValue('temp-jwt-token');

        const result = await service.login({ email: 'test@test.com', password: 'pwd' });

        expect(result).toEqual({ status: '2fa_required', tempToken: 'temp-jwt-token' });
        expect(service.generateTempToken).toHaveBeenCalled();
      });
    });

    describe('logout and logoutAll', () => {
      it('should logout by revoking the specific refresh token', async () => {
        mockJwtService.verify.mockReturnValue({ sub: 'u1', email: 'test@test.com' });
        // Mock token in DB
        prisma.refreshToken.findMany = jest
          .fn()
          .mockResolvedValue([{ id: 'rt1', tokenHash: 'hash1' }]);
        (bcrypt.compare as jest.Mock).mockResolvedValue(true);

        const result = await service.logout('raw-refresh-token');

        expect(bcrypt.compare).toHaveBeenCalledWith('raw-refresh-token', 'hash1');
        expect(prisma.refreshToken.update).toHaveBeenCalledWith({
          where: { id: 'rt1' },
          data: { revokedAt: expect.any(Date), revokedReason: 'logout' },
        });
        expect(result).toEqual({ message: 'Sesión cerrada exitosamente' });
      });

      it('should throw Unauthorized on logout if jwt verify fails', async () => {
        mockJwtService.verify.mockReturnValue(null);
        await expect(service.logout('invalid')).rejects.toThrow(UnauthorizedException);
      });

      it('should invalidate all refresh tokens on logoutAll', async () => {
        await service.logoutAll('u1');
        expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
          where: { userId: 'u1', revokedAt: null },
          data: { revokedAt: expect.any(Date), revokedReason: 'logout_all' },
        });
      });
    });
  });

  describe('Validations (validateUser, validateGoogleUser)', () => {
    const validOrg = { id: 'org1', name: 'Org 1', isActive: true };
    const validUser = {
      id: 'u1',
      email: 'test@example.com',
      password: 'hashedpassword',
      isActive: true,
      deletedAt: null,
      organization: validOrg,
    };

    describe('validateUser', () => {
      it('should throw UnauthorizedException if user not found', async () => {
        prisma.user.findUnique = jest.fn().mockResolvedValue(null);
        await expect(service.validateUser('test@example.com', 'pwd')).rejects.toThrow(
          UnauthorizedException,
        );
      });

      it('should throw UnauthorizedException if user has no organization', async () => {
        prisma.user.findUnique = jest.fn().mockResolvedValue({ ...validUser, organization: null });
        await expect(service.validateUser('test@example.com', 'pwd')).rejects.toThrow(
          UnauthorizedException,
        );
      });

      it('should throw UnauthorizedException if user has no password', async () => {
        prisma.user.findUnique = jest.fn().mockResolvedValue({ ...validUser, password: null });
        await expect(service.validateUser('test@example.com', 'pwd')).rejects.toThrow(
          UnauthorizedException,
        );
      });

      it('should throw UnauthorizedException if password does not match', async () => {
        prisma.user.findUnique = jest.fn().mockResolvedValue(validUser);
        (bcrypt.compare as jest.Mock).mockResolvedValue(false);
        await expect(service.validateUser('test@example.com', 'pwd')).rejects.toThrow(
          UnauthorizedException,
        );
      });

      it('should throw UnauthorizedException if user is inactive', async () => {
        prisma.user.findUnique = jest.fn().mockResolvedValue({ ...validUser, isActive: false });
        (bcrypt.compare as jest.Mock).mockResolvedValue(true);
        await expect(service.validateUser('test@example.com', 'pwd')).rejects.toThrow(
          UnauthorizedException,
        );
      });

      it('should throw UnauthorizedException if organization is inactive', async () => {
        const inactiveOrgUser = { ...validUser, organization: { ...validOrg, isActive: false } };
        prisma.user.findUnique = jest.fn().mockResolvedValue(inactiveOrgUser);
        (bcrypt.compare as jest.Mock).mockResolvedValue(true);
        await expect(service.validateUser('test@example.com', 'pwd')).rejects.toThrow(
          UnauthorizedException,
        );
      });

      it('should return user and organization if valid', async () => {
        prisma.user.findUnique = jest.fn().mockResolvedValue(validUser);
        (bcrypt.compare as jest.Mock).mockResolvedValue(true);
        const result = await service.validateUser('test@example.com', 'pwd');
        const { password: _hash, ...safeUser } = validUser;
        expect(result).toEqual({ user: safeUser, organization: validOrg });
      });

      it('never returns the password hash, which it has to ask for explicitly', async () => {
        prisma.user.findUnique = jest.fn().mockResolvedValue(validUser);
        (bcrypt.compare as jest.Mock).mockResolvedValue(true);
        const result = await service.validateUser('test@example.com', 'pwd');
        expect(result.user).not.toHaveProperty('password');
        expect(prisma.user.findUnique).toHaveBeenCalledWith(
          expect.objectContaining({ omit: { password: false } }),
        );
      });
    });

    describe('validateGoogleUser', () => {
      const googleDetails = {
        email: 'google@example.com',
        firstName: 'John',
        lastName: 'Doe',
        googleId: 'g123',
        avatar: 'avatar.png',
      };

      it('should update user with googleId if user exists but has no googleId', async () => {
        prisma.user.findUnique = jest.fn().mockResolvedValue({
          id: 'u-google',
          email: 'google@example.com',
          googleId: null,
          deletedAt: null,
          organization: validOrg,
        });
        prisma.user.findUniqueOrThrow = jest.fn().mockResolvedValue({ googleId: null });
        prisma.user.update = jest.fn().mockResolvedValue({
          id: 'u-google',
          organization: validOrg,
        });

        await service.validateGoogleUser(googleDetails);
        expect(prisma.user.update).toHaveBeenCalledWith(
          expect.objectContaining({ data: expect.objectContaining({ googleId: 'g123' }) }),
        );
      });

      it('should reactivate user and create new org if user is soft deleted', async () => {
        prisma.user.findUnique = jest.fn().mockResolvedValue({
          id: 'u-deleted',
          email: 'google@example.com',
          deletedAt: new Date(),
          organization: validOrg,
        });

        const deleteInvitations = jest.fn().mockResolvedValue({ count: 1 });
        // Mock transaction
        prisma.$transaction = jest.fn().mockImplementation(async (cb) => {
          // Providing a stub transaction object
          const mockTx = {
            userVerification: { deleteMany: deleteInvitations },
            organization: {
              create: jest
                .fn()
                .mockResolvedValue({ id: 'new-org-id', name: "John's Organization" }),
            },
            creditBalance: { create: jest.fn().mockResolvedValue(true) },
            user: {
              update: jest
                .fn()
                .mockResolvedValue({ id: 'u-deleted', organization: { id: 'new-org-id' } }),
            },
          };
          jest
            .spyOn(OrganizationsService, 'generateUniqueSlug')
            .mockResolvedValue('john-s-organization');
          return await cb(mockTx);
        });

        const result = await service.validateGoogleUser(googleDetails);
        expect(prisma.$transaction).toHaveBeenCalled();
        expect(result.user.id).toBe('u-deleted');
        // Queda como OWNER de su organización nueva: una invitación pendiente no puede sobrevivir.
        expect(deleteInvitations).toHaveBeenCalledWith({
          where: { email: 'google@example.com', isFromInvitation: true },
        });
      });

      it('should magically create user, org, and balance if user does not exist', async () => {
        prisma.user.findUnique = jest.fn().mockResolvedValue(null);
        const deleteInvitations = jest.fn().mockResolvedValue({ count: 1 });

        prisma.$transaction = jest.fn().mockImplementation(async (cb) => {
          const mockTx = {
            userVerification: { deleteMany: deleteInvitations },
            organization: {
              create: jest
                .fn()
                .mockResolvedValue({ id: 'new-org-id', name: "John's Organization" }),
            },
            creditBalance: { create: jest.fn().mockResolvedValue(true) },
            user: { create: jest.fn().mockResolvedValue({ id: 'new-user', googleId: 'g123' }) },
          };
          jest
            .spyOn(OrganizationsService, 'generateUniqueSlug')
            .mockResolvedValue('john-s-organization');
          return await cb(mockTx);
        });

        const result = await service.validateGoogleUser(googleDetails);
        expect(prisma.$transaction).toHaveBeenCalled();
        expect(result.user.id).toBe('new-user');
        // Sin esto, aceptar después una invitación mudaba a este OWNER a la organización que invitó.
        expect(deleteInvitations).toHaveBeenCalledWith({
          where: { email: 'google@example.com', isFromInvitation: true },
        });
      });
    });
  });

  describe('Token Management (generateTokens, refreshTokens)', () => {
    it('should generate both tokens and save refresh token to db', async () => {
      mockUtilityService.hashPassword.mockResolvedValue('hashed-refresh-token');
      const result = await service.generateTokens(
        'u1',
        'test@test.com',
        'Test',
        UserRole.ADMIN,
        'org1',
      );

      expect(mockJwtService.sign).toHaveBeenCalledTimes(2); // Access and refresh
      expect(mockUtilityService.hashPassword).toHaveBeenCalledWith('mock-jwt-token');
      expect(prisma.refreshToken.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            userId: 'u1',
            tokenHash: 'hashed-refresh-token',
          }),
        }),
      );
      expect(result).toHaveProperty('accessToken');
      expect(result).toHaveProperty('refreshToken');
    });

    it('un super admin no se recuerda: su sesión dura 8 horas aunque pida "recordarme"', async () => {
      mockUtilityService.hashPassword.mockResolvedValue('hashed-refresh-token');
      mockJwtService.sign.mockClear();

      await service.generateTokens('sa', 'sa@x.mx', 'SA', UserRole.SUPER_ADMIN, 'platform', true);

      const [refreshPayload, refreshOptions] = mockJwtService.sign.mock.calls[1] as [
        { rememberMe?: boolean },
        { expiresIn: string },
      ];
      expect(refreshPayload.rememberMe).toBe(false);
      expect(refreshOptions.expiresIn).toBe('8h');
      const { data } = (prisma.refreshToken.create as jest.Mock).mock.calls.at(-1)[0] as {
        data: { expiresAt: Date };
      };
      const hours = (data.expiresAt.getTime() - Date.now()) / 3_600_000;
      expect(hours).toBeGreaterThan(7.9);
      expect(hours).toBeLessThanOrEqual(8);
    });

    it('un usuario normal con "recordarme" sigue con 30 días', async () => {
      mockJwtService.sign.mockClear();
      await service.generateTokens('u1', 'a@x.mx', 'A', UserRole.ADMIN, 'org1', true);
      const [, refreshOptions] = mockJwtService.sign.mock.calls[1] as [unknown, { expiresIn: string }];
      expect(refreshOptions.expiresIn).toBe('30d');
    });

    describe('refreshTokens', () => {
      it('should refresh tokens if token is valid and found', async () => {
        const mockPayload = {
          sub: 'u1',
          email: 'test@test.com',
          name: 'Test',
          role: 'admin',
          organizationId: 'org1',
          rememberMe: false,
        };
        mockJwtService.verify.mockReturnValue(mockPayload);
        prisma.refreshToken.findMany = jest
          .fn()
          .mockResolvedValue([{ id: 'rt1', tokenHash: 'hash1' }]);
        (bcrypt.compare as jest.Mock).mockResolvedValue(true);
        jest
          .spyOn(service, 'generateTokens')
          .mockResolvedValue({ accessToken: 'new-acc', refreshToken: 'new-ref' });

        const result = await service.refreshTokens('valid-refresh');

        expect(service.generateTokens).toHaveBeenCalledWith(
          'u1',
          'test@test.com',
          'Test',
          'admin',
          'org1',
          false,
        );
        expect(prisma.refreshToken.update).toHaveBeenCalledWith({
          where: { id: 'rt1' },
          data: { revokedAt: expect.any(Date), revokedReason: 'token_rotated' },
        });
        expect(result).toEqual({
          accessToken: 'new-acc',
          refreshToken: 'new-ref',
          rememberMe: false,
        });
      });

      it('should throw Unauthorized if token verification fails', async () => {
        mockJwtService.verify.mockImplementation(() => {
          throw new Error('Invalid');
        });
        await expect(service.refreshTokens('invalid')).rejects.toThrow(UnauthorizedException);
      });

      it('should throw Unauthorized if no matching token found in DB', async () => {
        mockJwtService.verify.mockReturnValue({ sub: 'u1' });
        prisma.refreshToken.findMany = jest.fn().mockResolvedValue([]);
        await expect(service.refreshTokens('valid')).rejects.toThrow(UnauthorizedException);
      });

      it('should throw Unauthorized if hash compare fails', async () => {
        mockJwtService.verify.mockReturnValue({ sub: 'u1' });
        prisma.refreshToken.findMany = jest
          .fn()
          .mockResolvedValue([{ id: 'rt1', tokenHash: 'hash1' }]);
        (bcrypt.compare as jest.Mock).mockResolvedValue(false);
        await expect(service.refreshTokens('valid')).rejects.toThrow(UnauthorizedException);
      });
    });
  });

  describe('2FA Flows (setup2FA, enable2FA, verify2FACode)', () => {
    it('should setup 2FA by generating secret and QR', async () => {
      prisma.user.findUnique = jest
        .fn()
        .mockResolvedValue({ email: 'test@test.com', twoFactorEnabled: false });
      mockTwoFactorService.generateSetup.mockReturnValue({
        otpauthUrl: 'otpurl',
        base32Secret: 'secret32',
      });

      const result = await service.setup2FA('u1');

      // La etiqueta del QR se construye con el email, no con el userId
      expect(mockTwoFactorService.generateSetup).toHaveBeenCalledWith('test@test.com');
      // El secreto queda en pruebas, y cifrado: no toca el 2FA vigente hasta que se confirme
      expect(mockTwoFactorService.sealSecret).toHaveBeenCalledWith('u1', 'secret32');
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'u1' },
        data: { twoFactorPendingSecret: 'sealed(secret32)' },
      });
      // El secreto vuelve al front para quien no pueda escanear el QR
      expect(result).toEqual({ qr: 'mock-qr-code-url', secret: 'secret32' });
    });

    it('should require a valid code to re-arm 2FA when already enabled', async () => {
      prisma.user.findUnique = jest
        .fn()
        .mockResolvedValue({ email: 'test@test.com', twoFactorEnabled: true });

      // Sin código: no se puede rearmar
      await expect(service.setup2FA('u1')).rejects.toThrow(ForbiddenException);

      // Con código inválido: tampoco
      mockTwoFactorService.verifySecondFactor.mockResolvedValue(false);
      await expect(service.setup2FA('u1', '000000')).rejects.toThrow(UnauthorizedException);

      // En ninguno de los dos casos se tocó el secreto activo
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('should enable 2FA promoting the pending secret and return backup codes', async () => {
      prisma.user.findUnique = jest
        .fn()
        .mockResolvedValue({ twoFactorPendingSecret: 'sealed(pending32)' });
      mockTwoFactorService.verifyTotp.mockReturnValue(0);
      mockTwoFactorService.generateBackupCodes.mockResolvedValue(['AAAAA-BBBBB', 'CCCCC-DDDDD']);

      const result = await service.enable2FA('u1', '123456');

      // Se valida contra el secreto en pruebas ya descifrado, no contra el activo
      expect(mockTwoFactorService.verifyTotp).toHaveBeenCalledWith('pending32', '123456');
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'u1' },
        data: {
          twoFactorSecret: 'sealed(pending32)',
          twoFactorEnabled: true,
          twoFactorPendingSecret: null,
          twoFactorLastUsedStep: expect.any(Number),
        },
      });
      expect(result).toEqual({ backupCodes: ['AAAAA-BBBBB', 'CCCCC-DDDDD'] });
    });

    it('un alta iniciada antes del cifrado (secreto en pruebas en claro) se activa cifrada', async () => {
      prisma.user.findUnique = jest.fn().mockResolvedValue({ twoFactorPendingSecret: 'legacy32' });
      mockTwoFactorService.verifyTotp.mockReturnValue(0);
      mockTwoFactorService.generateBackupCodes.mockResolvedValue([]);

      await service.enable2FA('u1', '123456');

      expect(prisma.user.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ twoFactorSecret: 'sealed(legacy32)' }),
        }),
      );
    });

    it('should fail to enable 2FA if code is invalid', async () => {
      prisma.user.findUnique = jest.fn().mockResolvedValue({ twoFactorPendingSecret: 'pending32' });
      mockTwoFactorService.verifyTotp.mockReturnValue(null);

      const result = await service.enable2FA('u1', '000000');
      expect(result).toBeNull();
      expect(prisma.user.update).not.toHaveBeenCalled();
      expect(mockTwoFactorService.generateBackupCodes).not.toHaveBeenCalled();
    });

    it('should fail to enable 2FA if there is no pending setup', async () => {
      prisma.user.findUnique = jest.fn().mockResolvedValue({ twoFactorPendingSecret: null });

      const result = await service.enable2FA('u1', '123456');
      expect(result).toBeNull();
      expect(mockTwoFactorService.verifyTotp).not.toHaveBeenCalled();
    });

    describe('verify2FACode', () => {
      const mockPayload = {
        sub: 'u1',
        email: 'test@test.com',
        name: 'Test',
        role: 'admin',
        organizationId: 'org1',
      };

      it('should verify code, update user, and return tokens', async () => {
        prisma.user.findUnique = jest
          .fn()
          .mockResolvedValue({ id: 'u1', email: 'test@test.com', twoFactorSecret: 'secret32' });
        prisma.organization.findUnique = jest
          .fn()
          .mockResolvedValue({ id: 'org1', name: 'Org 1', plan: 'free' });
        mockTwoFactorService.verifySecondFactor.mockResolvedValue(true);
        jest
          .spyOn(service, 'generateTokens')
          .mockResolvedValue({ accessToken: 'acc2fa', refreshToken: 'ref2fa' });

        const result = await service.verify2FACode(mockPayload as any, '123456');

        expect(prisma.user.update).toHaveBeenCalledWith({
          where: { id: 'u1' },
          data: { lastLoginAt: expect.any(Date) },
        });
        expect(result).toMatchObject({
          user: { id: 'u1', email: 'test@test.com' },
          organization: { id: 'org1', name: 'Org 1' },
          accessToken: 'acc2fa',
          refreshToken: 'ref2fa',
        });
      });

      it('should return null if code is invalid', async () => {
        prisma.user.findUnique = jest
          .fn()
          .mockResolvedValue({ id: 'u1', twoFactorSecret: 'secret32' });
        prisma.organization.findUnique = jest.fn().mockResolvedValue({ id: 'org1' });
        mockTwoFactorService.verifySecondFactor.mockResolvedValue(false);

        const result = await service.verify2FACode(mockPayload as any, '000000');
        expect(result).toBeNull();
      });
    });

    describe('super admin: 2FA bloqueado', () => {
      it('no deja que un super admin desactive su 2FA y no gasta el código', async () => {
        prisma.user.findUnique = jest.fn().mockResolvedValue({ role: 'SUPER_ADMIN' });

        await expect(service.disable2FA('u1', '123456')).rejects.toMatchObject({
          errorCode: 'AUTH_1014',
        });
        expect(mockTwoFactorService.verifySecondFactor).not.toHaveBeenCalled();
        expect(prisma.user.update).not.toHaveBeenCalled();
      });

      it('no deja que un super admin regenere sus códigos de respaldo', async () => {
        prisma.user.findUnique = jest
          .fn()
          .mockResolvedValue({ role: 'SUPER_ADMIN', twoFactorEnabled: true });

        await expect(service.regenerateBackupCodes('u1', '123456')).rejects.toMatchObject({
          errorCode: 'AUTH_1014',
        });
        expect(mockTwoFactorService.verifySecondFactor).not.toHaveBeenCalled();
        expect(mockTwoFactorService.generateBackupCodes).not.toHaveBeenCalled();
      });

      it('a cualquier otro rol le sigue permitiendo desactivar su 2FA', async () => {
        prisma.user.findUnique = jest.fn().mockResolvedValue({ role: 'OWNER' });
        mockTwoFactorService.verifySecondFactor.mockResolvedValue(true);

        await expect(service.disable2FA('u1', '123456')).resolves.toBe(true);
        expect(mockTwoFactorService.deleteBackupCodes).toHaveBeenCalledWith('u1');
      });
    });
  });

  describe('Signup Flows (signupStepOne, Two, Three)', () => {
    describe('signupStepOne', () => {
      const payload = {
        email: 'new@test.com',
        organizationName: 'Org',
        userName: 'New',
        password: 'pwd',
      };

      describe('when the email already has an account', () => {
        beforeEach(() => {
          prisma.user.findUnique = jest.fn().mockResolvedValue({ id: 'u1', deletedAt: null });
          prisma.userVerification.create = jest.fn();
        });

        it('answers exactly like a new signup and sends the notice instead of a code', async () => {
          mockEmailService.sendAccountExistsEmail.mockResolvedValue({ messageId: 'x' });

          const result = await service.signupStepOne(payload, 'en');

          expect(result).toBe(true);
          expect(mockEmailService.sendAccountExistsEmail).toHaveBeenCalledWith(
            'new@test.com',
            'en',
          );
          expect(mockEmailService.sendVerificationCodeByEmail).not.toHaveBeenCalled();
          expect(prisma.userVerification.create).not.toHaveBeenCalled();
        });

        it('reports TRANSPORTER_ERROR when the notice cannot be sent, like a failed code', async () => {
          mockEmailService.sendAccountExistsEmail.mockResolvedValue(null);

          const result = await service.signupStepOne(payload);

          expect(result).toBe(StepOneErrors.TRANSPORTER_ERROR);
        });
      });

      it('should delete existing verification and resend when one is active', async () => {
        prisma.user.findUnique = jest.fn().mockResolvedValue(null);
        prisma.userVerification.deleteMany = jest.fn().mockResolvedValue({ count: 1 });
        const mockSentInfo = { success: true, messageId: 'resend-123' };
        mockEmailService.sendVerificationCodeByEmail.mockResolvedValue({
          sentMessageInfo: mockSentInfo,
          verificationCode: '654321',
        });
        prisma.userVerification.create = jest.fn().mockResolvedValue({ id: 'v2' });

        const result = await service.signupStepOne(payload);

        expect(prisma.userVerification.deleteMany).toHaveBeenCalledWith({
          where: { email: 'new@test.com' },
        });
        expect(result).toBe(true);
      });

      it('should return TRANSPORTER_ERROR if email fails', async () => {
        prisma.user.findUnique = jest.fn().mockResolvedValue(null);
        prisma.userVerification.deleteMany = jest.fn().mockResolvedValue({ count: 0 });
        mockEmailService.sendVerificationCodeByEmail.mockResolvedValue({
          sentMessageInfo: { success: false },
        });

        const result = await service.signupStepOne(payload);
        expect(result).toBe(StepOneErrors.TRANSPORTER_ERROR);
      });

      it('should create verification row and return sentMessageInfo', async () => {
        prisma.user.findUnique = jest.fn().mockResolvedValue(null);
        prisma.userVerification.deleteMany = jest.fn().mockResolvedValue({ count: 0 });
        const mockSentInfo = { success: true, messageId: '123' };
        mockEmailService.sendVerificationCodeByEmail.mockResolvedValue({
          sentMessageInfo: mockSentInfo,
          verificationCode: '123456',
        });
        prisma.userVerification.create = jest.fn().mockResolvedValue({ id: 'v1' });

        const result = await service.signupStepOne(payload);

        expect(prisma.userVerification.create).toHaveBeenCalledWith({
          data: expect.objectContaining({ email: 'new@test.com', verificationCode: '123456' }),
        });
        // Los datos del transporte no salen al cliente.
        expect(result).toBe(true);
      });
    });

    describe('signupStepTwo', () => {
      it('should return true if code verified', async () => {
        prisma.userVerification.findFirst = jest
          .fn()
          .mockResolvedValue({ id: 'v1', verificationCode: '123456', failedAttempts: 0 });
        prisma.userVerification.updateMany = jest.fn().mockResolvedValue({ count: 1 });
        const result = await service.signupStepTwo({
          email: 'new@test.com',
          verificationCode: '123456',
        });
        expect(result).toBe(true);
      });

      it('should return false if code incorrect or expired', async () => {
        prisma.userVerification.findFirst = jest.fn().mockResolvedValue(null);
        const result = await service.signupStepTwo({
          email: 'new@test.com',
          verificationCode: '000000',
        });
        expect(result).toBe(false);
      });
    });

    describe('signupStepThree', () => {
      const payload = { email: 'new@test.com', name: 'New', password: 'pwd', companyName: 'Org' };

      it('should return EMAIL_NOT_VERIFIED if not verified', async () => {
        prisma.userVerification.findFirst = jest.fn().mockResolvedValue(null);
        const result = await service.signupStepThree(payload);
        expect(result).toBe(StepThreeErrors.EMAIL_NOT_VERIFIED);
      });

      it('should create organization, balance, and user via transaction', async () => {
        prisma.userVerification.findFirst = jest.fn().mockResolvedValue({
          email: 'new@test.com',
          isEmailVerified: true,
          organizationName: 'Org',
          userName: 'New',
        });
        mockUtilityService.hashPassword.mockResolvedValue('hashed');

        prisma.$transaction = jest.fn().mockImplementation(async (cb) => {
          const mockTx = {
            organization: { create: jest.fn().mockResolvedValue({ id: 'org2', name: 'Org' }) },
            creditBalance: { create: jest.fn().mockResolvedValue(true) },
            user: {
              findUnique: jest.fn().mockResolvedValue(null),
              create: jest
                .fn()
                .mockResolvedValue({ id: 'u2', email: 'new@test.com', name: 'New', role: 'owner' }),
              update: jest.fn().mockResolvedValue(true),
            },
            userVerification: { deleteMany: jest.fn() },
          };
          jest.spyOn(OrganizationsService, 'generateUniqueSlug').mockResolvedValue('org');
          return await cb(mockTx);
        });
        jest
          .spyOn(service, 'generateTokens')
          .mockResolvedValue({ accessToken: 'a', refreshToken: 'r' });

        const result = await service.signupStepThree(payload);
        expect(prisma.$transaction).toHaveBeenCalled();
        expect(result).toHaveProperty('user');
        expect(result).toHaveProperty('accessToken');
      });
    });
  });

  describe('Password Management (resetPassword, changePassword)', () => {
    describe('resetPasswordStepOne', () => {
      it('should return EMAIL_NOT_REGISTERED if user missing', async () => {
        prisma.user.findUnique = jest.fn().mockResolvedValue(null);
        const result = await service.resetPasswordStepOne('test@test.com');
        expect(result).toBe(ForgotPassErrors.EMAIL_NOT_REGISTERED);
      });

      it('should store verification and return sent info', async () => {
        prisma.user.findUnique = jest
          .fn()
          .mockResolvedValue({ id: 'u1', name: 'Test', organization: { name: 'Org' } });
        prisma.userVerification.findFirst = jest.fn().mockResolvedValue(null);
        mockEmailService.sendPasswordResetCodeByEmail.mockResolvedValue({
          sentMessageInfo: { success: true },
          verificationCode: '123',
        });
        prisma.userVerification.create = jest.fn().mockResolvedValue(true);

        const result = await service.resetPasswordStepOne('test@test.com');
        expect(prisma.userVerification.create).toHaveBeenCalled();
        expect(result).toEqual({ success: true });
      });
    });

    describe('resetPasswordStepTwo', () => {
      it('should return VERIFICATION_CODE_INVALID if not found', async () => {
        prisma.userVerification.findFirst = jest.fn().mockResolvedValue(null);
        const result = await service.resetPasswordStepTwo('test@test.com', '123', 'newpwd');
        expect(result).toBe(ForgotPassErrors.VERIFICATION_CODE_INVALID);
      });

      it('busca el código del correo dado, no el de cualquiera', async () => {
        prisma.userVerification.findFirst = jest.fn().mockResolvedValue(null);
        await service.resetPasswordStepTwo('test@test.com', '123456', 'newpwd');
        expect(prisma.userVerification.findFirst).toHaveBeenCalledWith({
          where: expect.objectContaining({ email: 'test@test.com', isFromInvitation: false }),
        });
      });

      it('no toca contraseñas si el correo no tiene usuario (alta en curso)', async () => {
        prisma.userVerification.findFirst = jest.fn().mockResolvedValue({
          id: 'v1',
          email: 'nuevo@test.com',
          verificationCode: '123456',
          failedAttempts: 0,
        });
        prisma.userVerification.updateMany = jest.fn().mockResolvedValue({ count: 1 });
        prisma.user.findUnique = jest.fn().mockResolvedValue(null);
        prisma.user.update = jest.fn();

        const result = await service.resetPasswordStepTwo('nuevo@test.com', '123456', 'newpwd');

        expect(result).toBe(ForgotPassErrors.VERIFICATION_CODE_INVALID);
        expect(prisma.user.update).not.toHaveBeenCalled();
      });

      it('should update password and revoke tokens', async () => {
        prisma.userVerification.findFirst = jest.fn().mockResolvedValue({
          id: 'v1',
          email: 'test@test.com',
          verificationCode: '123456',
          failedAttempts: 0,
        });
        prisma.userVerification.updateMany = jest.fn().mockResolvedValue({ count: 1 });
        mockUtilityService.hashPassword.mockResolvedValue('hashed2');
        prisma.user.findUnique = jest.fn().mockResolvedValue({ id: 'u1' });
        jest.spyOn(service, 'logoutAll').mockResolvedValue({} as any);

        const result = await service.resetPasswordStepTwo('test@test.com', '123456', 'newpwd');

        expect(prisma.user.update).toHaveBeenCalledWith({
          where: { id: 'u1' },
          data: { password: 'hashed2' },
        });
        expect(service.logoutAll).toHaveBeenCalledWith('u1');
        expect(result).toBe(true);
      });
    });

    describe('changePassword', () => {
      it('should require current password if user has one', async () => {
        prisma.user.findUnique = jest
          .fn()
          .mockResolvedValue({ id: 'u1', password: 'old', twoFactorEnabled: false });
        await expect(service.changePassword('u1', { newPassword: 'new' })).rejects.toThrow(
          BadRequestException,
        );
      });

      it('should reject if current password is wrong', async () => {
        prisma.user.findUnique = jest
          .fn()
          .mockResolvedValue({ id: 'u1', password: 'old', twoFactorEnabled: false });
        (bcrypt.compare as jest.Mock).mockResolvedValue(false);
        await expect(
          service.changePassword('u1', { currentPassword: 'wrong', newPassword: 'new' }),
        ).rejects.toThrow(UnauthorizedException);
      });

      it('should reject if 2FA code is missing when 2fa enabled', async () => {
        prisma.user.findUnique = jest.fn().mockResolvedValue({
          id: 'u1',
          password: 'old',
          twoFactorEnabled: true,
          twoFactorSecret: 'abc',
        });
        (bcrypt.compare as jest.Mock).mockResolvedValue(true);
        await expect(
          service.changePassword('u1', { currentPassword: 'old', newPassword: 'new' }),
        ).rejects.toThrow(ForbiddenException);
      });

      it('should reject if 2FA code is invalid when 2fa enabled', async () => {
        prisma.user.findUnique = jest.fn().mockResolvedValue({
          id: 'u1',
          password: 'old',
          twoFactorEnabled: true,
          twoFactorSecret: 'abc',
        });
        (bcrypt.compare as jest.Mock).mockResolvedValue(true);
        mockTwoFactorService.verifySecondFactor.mockResolvedValue(false);

        await expect(
          service.changePassword('u1', {
            currentPassword: 'old',
            newPassword: 'new',
            code2FA: '000000',
          }),
        ).rejects.toThrow(UnauthorizedException);
        expect(prisma.user.update).not.toHaveBeenCalled();
      });

      it('should change password successfully', async () => {
        prisma.user.findUnique = jest
          .fn()
          .mockResolvedValue({ id: 'u1', password: 'old', twoFactorEnabled: false });
        (bcrypt.compare as jest.Mock).mockResolvedValue(true);
        mockUtilityService.hashPassword.mockResolvedValue('newhashed');
        jest.spyOn(service, 'logoutAll').mockResolvedValue({} as any);

        const result = await service.changePassword('u1', {
          currentPassword: 'old',
          newPassword: 'new',
        });

        expect(prisma.user.update).toHaveBeenCalledWith({
          where: { id: 'u1' },
          data: { password: 'newhashed' },
        });
        expect(service.logoutAll).toHaveBeenCalledWith('u1');
        expect(result).toHaveProperty('message');
      });
    });
  });
});
