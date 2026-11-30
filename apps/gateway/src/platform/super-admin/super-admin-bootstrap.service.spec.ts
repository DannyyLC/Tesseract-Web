import { UserRole } from '@tesseract/database';
import { SuperAdminBootstrapService } from './super-admin-bootstrap.service';
import { ensurePlatformOrganization } from './platform-organization';

jest.mock('./platform-organization', () => ({
  ensurePlatformOrganization: jest.fn(),
}));

describe('SuperAdminBootstrapService', () => {
  const env: Record<string, string | undefined> = {};
  const config = { get: jest.fn((key: string) => env[key]) };
  const utility = { hashPassword: jest.fn().mockResolvedValue('hash-del-secreto') };
  const prisma = {
    user: {
      upsert: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
  };

  const service = new SuperAdminBootstrapService(
    prisma as never,
    config as never,
    utility as never,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    env.SUPER_ADMIN_EMAIL = ' Root@Example.com ';
    env.SUPER_ADMIN_PASSWORD = 'secreto';
    (ensurePlatformOrganization as jest.Mock).mockResolvedValue({
      id: 'org-plataforma',
      slug: 'platform',
    });
  });

  it('si la cuenta ya existe no le toca la contraseña ni el nombre', async () => {
    await service.onApplicationBootstrap();

    const { update, create } = prisma.user.upsert.mock.calls[0][0];
    expect(update).not.toHaveProperty('password');
    expect(update).not.toHaveProperty('name');
    expect(update).toMatchObject({
      role: UserRole.SUPER_ADMIN,
      organizationId: 'org-plataforma',
      isActive: true,
      deletedAt: null,
    });
    // La contraseña del secreto solo se usa al crearla…
    expect(create).toMatchObject({ email: 'root@example.com', password: 'hash-del-secreto' });
  });

  it('…o si la cuenta existente no tiene contraseña (condicionado en el UPDATE)', async () => {
    await service.onApplicationBootstrap();

    expect(prisma.user.updateMany).toHaveBeenCalledWith({
      where: { email: 'root@example.com', password: null },
      data: { password: 'hash-del-secreto' },
    });
  });

  it('sin las variables no hace nada', async () => {
    env.SUPER_ADMIN_PASSWORD = undefined;

    await service.onApplicationBootstrap();

    expect(prisma.user.upsert).not.toHaveBeenCalled();
    expect(prisma.user.updateMany).not.toHaveBeenCalled();
  });
});
