import { BadRequestException, ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { createHash } from 'crypto';
import { UserRole } from '@tesseract/database';
import { SuperAdminTeamService } from './super-admin-team.service';

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

describe('SuperAdminTeamService', () => {
  const tx = {
    superAdminInvitation: { updateMany: jest.fn() },
    organization: { upsert: jest.fn() },
    user: { findUnique: jest.fn(), create: jest.fn(), update: jest.fn() },
    userBackupCode: { deleteMany: jest.fn() },
  };
  const prisma = {
    user: { findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(), count: jest.fn(), update: jest.fn() },
    superAdminInvitation: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
      upsert: jest.fn(),
      delete: jest.fn(),
      deleteMany: jest.fn(),
    },
    refreshToken: { updateMany: jest.fn() },
    $transaction: jest.fn((arg: unknown) =>
      typeof arg === 'function' ? (arg as (t: typeof tx) => unknown)(tx) : Promise.all(arg as unknown[]),
    ),
  };
  const config = {
    get: (key: string) =>
      ({ SUPER_ADMIN_EMAIL: 'Root@Tesseract.mx', FRONTEND_URL: 'https://app.example' })[key],
  };
  const utility = { hashPassword: jest.fn().mockResolvedValue('hashed') };
  const email = { sendSuperAdminInvitation: jest.fn() };
  const service = new SuperAdminTeamService(
    prisma as never,
    config as never,
    utility as never,
    email as never,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.$transaction.mockImplementation((arg: unknown) =>
      typeof arg === 'function' ? (arg as (t: typeof tx) => unknown)(tx) : Promise.all(arg as unknown[]),
    );
    tx.organization.upsert.mockResolvedValue({ id: 'platform', slug: 'platform' });
  });

  describe('getTeam', () => {
    it('marca la cuenta de emergencia y la propia', async () => {
      prisma.user.findMany.mockResolvedValue([
        {
          id: 'root',
          name: 'Root',
          email: 'root@tesseract.mx',
          isActive: true,
          twoFactorEnabled: false,
          lastLoginAt: null,
          createdAt: new Date('2026-01-01'),
        },
        {
          id: 'ana',
          name: 'Ana',
          email: 'ana@tesseract.mx',
          isActive: true,
          twoFactorEnabled: true,
          lastLoginAt: new Date('2026-11-20'),
          createdAt: new Date('2026-11-01'),
        },
      ]);
      prisma.superAdminInvitation.findMany.mockResolvedValue([]);

      const { members } = await service.getTeam('ana');

      expect(members[0]).toEqual(expect.objectContaining({ isEmergencyAccount: true, isSelf: false }));
      expect(members[1]).toEqual(expect.objectContaining({ isEmergencyAccount: false, isSelf: true }));
    });
  });

  describe('invite', () => {
    const inviter = { sub: 'ana', name: 'Ana' };

    it('guarda solo el hash del token y manda el enlace con el token en claro', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      prisma.superAdminInvitation.findUnique.mockResolvedValue(null);
      prisma.superAdminInvitation.upsert.mockImplementation(({ create }: { create: Record<string, unknown> }) =>
        Promise.resolve({ id: 'inv-1', createdAt: new Date(), ...create }),
      );
      email.sendSuperAdminInvitation.mockResolvedValue(true);

      await service.invite(inviter, { email: ' Luis@Tesseract.MX ', name: 'Luis' }, 'es');

      const { create } = prisma.superAdminInvitation.upsert.mock.calls[0][0] as {
        create: { email: string; tokenHash: string; invitedById: string; expiresAt: Date };
      };
      expect(create.email).toBe('luis@tesseract.mx');
      expect(create.invitedById).toBe('ana');
      const hours = (create.expiresAt.getTime() - Date.now()) / 3_600_000;
      expect(hours).toBeGreaterThan(47.9);
      expect(hours).toBeLessThanOrEqual(48);

      const [, params] = email.sendSuperAdminInvitation.mock.calls[0] as [string, { inviteUrl: string }];
      const token = new URL(params.inviteUrl).searchParams.get('token') ?? '';
      expect(params.inviteUrl.startsWith('https://app.example/es/support-invitation?token=')).toBe(true);
      expect(token.length).toBeGreaterThan(30);
      expect(create.tokenHash).toBe(sha256(token));
      expect(create.tokenHash).not.toBe(token);
    });

    it('no convierte en super admin una cuenta que ya existe', async () => {
      prisma.user.findUnique.mockResolvedValue({ deletedAt: null, organization: { slug: 'cliente' } });
      await expect(service.invite(inviter, { email: 'x@y.mx', name: 'X' })).rejects.toThrow(
        ConflictException,
      );
      expect(prisma.superAdminInvitation.upsert).not.toHaveBeenCalled();
    });

    it('sí permite volver a invitar a alguien de soporte que se quitó', async () => {
      prisma.user.findUnique.mockResolvedValue({
        deletedAt: new Date(),
        organization: { slug: 'platform' },
      });
      prisma.superAdminInvitation.findUnique.mockResolvedValue(null);
      prisma.superAdminInvitation.upsert.mockResolvedValue({
        id: 'inv',
        name: 'X',
        email: 'x@y.mx',
        expiresAt: new Date(Date.now() + 1000),
        createdAt: new Date(),
      });
      email.sendSuperAdminInvitation.mockResolvedValue(true);
      await expect(service.invite(inviter, { email: 'x@y.mx', name: 'X' })).resolves.toBeDefined();
    });

    it('rechaza una segunda invitación pendiente para el mismo correo', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      prisma.superAdminInvitation.findUnique.mockResolvedValue({
        acceptedAt: null,
        expiresAt: new Date(Date.now() + 60_000),
      });
      await expect(service.invite(inviter, { email: 'x@y.mx', name: 'X' })).rejects.toThrow(
        ConflictException,
      );
    });

    it('si el correo no sale, borra la invitación para no bloquear el correo', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      prisma.superAdminInvitation.findUnique.mockResolvedValue(null);
      prisma.superAdminInvitation.upsert.mockResolvedValue({ id: 'inv-9', createdAt: new Date() });
      email.sendSuperAdminInvitation.mockResolvedValue(false);

      await expect(service.invite(inviter, { email: 'x@y.mx', name: 'X' })).rejects.toThrow(
        ServiceUnavailableException,
      );
      expect(prisma.superAdminInvitation.delete).toHaveBeenCalledWith({ where: { id: 'inv-9' } });
    });
  });

  describe('desactivar y quitar', () => {
    const member = (overrides: Record<string, unknown> = {}) => ({
      id: 'luis',
      email: 'luis@tesseract.mx',
      isActive: true,
      ...overrides,
    });

    it('nadie se quita el acceso a sí mismo', async () => {
      await expect(service.deactivate('ana', 'ana')).rejects.toThrow(BadRequestException);
      await expect(service.remove('ana', 'ana')).rejects.toThrow(BadRequestException);
    });

    it('la cuenta de emergencia no se toca', async () => {
      prisma.user.findFirst.mockResolvedValue(member({ id: 'root', email: 'root@tesseract.mx' }));
      await expect(service.deactivate('ana', 'root')).rejects.toThrow(/emergencia/);
    });

    it('siempre queda al menos un super admin activo', async () => {
      prisma.user.findFirst.mockResolvedValue(member());
      prisma.user.count.mockResolvedValue(0);
      await expect(service.deactivate('ana', 'luis')).rejects.toThrow(/al menos un super admin/);
    });

    it('desactivar revoca sus sesiones', async () => {
      prisma.user.findFirst.mockResolvedValue(member());
      prisma.user.count.mockResolvedValue(2);

      await service.deactivate('ana', 'luis');

      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'luis' },
        data: { isActive: false },
      });
      expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { userId: 'luis', revokedAt: null } }),
      );
    });

    it('quitar es borrado lógico y también revoca sesiones', async () => {
      prisma.user.findFirst.mockResolvedValue(member());
      prisma.user.count.mockResolvedValue(1);

      await service.remove('ana', 'luis');

      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'luis' },
        data: { isActive: false, deletedAt: expect.any(Date) },
      });
      expect(prisma.refreshToken.updateMany).toHaveBeenCalled();
    });
  });

  describe('aceptar una invitación', () => {
    const invitation = {
      id: 'inv-1',
      email: 'luis@tesseract.mx',
      name: 'Luis',
      acceptedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
    };

    it('busca por el hash del token, nunca por el token', async () => {
      prisma.superAdminInvitation.findUnique.mockResolvedValue(invitation);
      await service.previewInvitation('token-en-claro');
      expect(prisma.superAdminInvitation.findUnique).toHaveBeenCalledWith({
        where: { tokenHash: sha256('token-en-claro') },
      });
    });

    it('un token usado o vencido da el mismo error genérico', async () => {
      prisma.superAdminInvitation.findUnique.mockResolvedValue({ ...invitation, acceptedAt: new Date() });
      await expect(service.previewInvitation('t')).rejects.toThrow('La invitación no es válida o ya caducó');
      prisma.superAdminInvitation.findUnique.mockResolvedValue({
        ...invitation,
        expiresAt: new Date(Date.now() - 1),
      });
      await expect(service.previewInvitation('t')).rejects.toThrow('La invitación no es válida o ya caducó');
    });

    it('crea la cuenta como SUPER_ADMIN en Platform, sin 2FA (lo activa al entrar)', async () => {
      prisma.superAdminInvitation.findUnique.mockResolvedValue(invitation);
      tx.superAdminInvitation.updateMany.mockResolvedValue({ count: 1 });
      tx.user.findUnique.mockResolvedValue(null);

      await service.acceptInvitation({ token: 't', email: 'Luis@Tesseract.mx', password: 'una-clave-larga' });

      expect(tx.user.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          email: 'luis@tesseract.mx',
          role: UserRole.SUPER_ADMIN,
          organizationId: 'platform',
          password: 'hashed',
        }),
      });
    });

    it('si el correo no coincide con la invitación, no crea nada', async () => {
      prisma.superAdminInvitation.findUnique.mockResolvedValue(invitation);
      await expect(
        service.acceptInvitation({ token: 't', email: 'otro@x.mx', password: 'una-clave-larga' }),
      ).rejects.toThrow(BadRequestException);
      expect(tx.user.create).not.toHaveBeenCalled();
    });

    it('dos aceptaciones simultáneas: la segunda no crea otra cuenta', async () => {
      prisma.superAdminInvitation.findUnique.mockResolvedValue(invitation);
      tx.superAdminInvitation.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        service.acceptInvitation({ token: 't', email: 'luis@tesseract.mx', password: 'una-clave-larga' }),
      ).rejects.toThrow(BadRequestException);
      expect(tx.user.create).not.toHaveBeenCalled();
    });

    it('al revivir a alguien de soporte que se quitó, vuelve sin su 2FA ni códigos anteriores', async () => {
      prisma.superAdminInvitation.findUnique.mockResolvedValue(invitation);
      tx.superAdminInvitation.updateMany.mockResolvedValue({ count: 1 });
      tx.user.findUnique.mockResolvedValue({ id: 'luis', deletedAt: new Date(), organizationId: 'platform' });

      await service.acceptInvitation({ token: 't', email: 'luis@tesseract.mx', password: 'una-clave-larga' });

      expect(tx.userBackupCode.deleteMany).toHaveBeenCalledWith({ where: { userId: 'luis' } });
      expect(tx.user.update).toHaveBeenCalledWith({
        where: { id: 'luis' },
        data: expect.objectContaining({
          deletedAt: null,
          isActive: true,
          twoFactorEnabled: false,
          twoFactorSecret: null,
        }),
      });
    });
  });
});
