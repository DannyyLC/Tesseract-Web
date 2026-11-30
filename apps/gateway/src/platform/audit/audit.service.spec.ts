import { UserRole } from '@tesseract/database';
import { AuditActorScope, OrganizationAuditActorKind } from '@tesseract/types';
import { AuditEvent, AuditService } from './audit.service';

describe('AuditService', () => {
  const prisma = {
    auditLog: {
      create: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
      deleteMany: jest.fn(),
    },
    user: { findUnique: jest.fn() },
    organization: { findUnique: jest.fn() },
    workflow: { findUnique: jest.fn() },
    conversation: { findUnique: jest.fn() },
    execution: { findUnique: jest.fn() },
  };
  const service = new AuditService(prisma as never);

  const event = (overrides: Partial<AuditEvent> = {}): AuditEvent => ({
    target: { action: 'view', resource: 'conversations', resourceIdParam: 'id' },
    method: 'GET',
    endpoint: '/api/admin/conversations/:id',
    params: { id: 'conv-1' },
    query: {},
    body: {},
    actor: {
      sub: 'sa-1',
      email: 'sa@fractal.mx',
      name: 'Super',
      role: 'SUPER_ADMIN',
      organizationId: 'org-fractal',
    },
    statusCode: 200,
    durationMs: 12.4,
    ipAddress: '1.2.3.4',
    userAgent: 'jest',
    ...overrides,
  });

  const saved = () =>
    (prisma.auditLog.create.mock.calls[0][0] as { data: Record<string, unknown> }).data;

  beforeEach(() => jest.clearAllMocks());

  describe('record', () => {
    it('super admin: registra la organización del recurso, no la suya', async () => {
      prisma.conversation.findUnique.mockResolvedValue({ organizationId: 'org-cliente' });

      await service.record(event());

      expect(saved()).toEqual(
        expect.objectContaining({
          userId: 'sa-1',
          userEmail: 'sa@fractal.mx',
          actorRole: UserRole.SUPER_ADMIN,
          action: 'view',
          resource: 'conversations',
          resourceId: 'conv-1',
          endpoint: '/api/admin/conversations/:id',
          organizationId: 'org-cliente',
          success: true,
          duration: 12,
        }),
      );
    });

    it('super admin: la organización de la query gana si existe', async () => {
      prisma.organization.findUnique.mockResolvedValue({ id: 'org-q' });

      await service.record(
        event({
          target: { action: 'list', resource: 'conversations' },
          params: {},
          query: { organizationId: 'org-q', search: '+5215512345678' },
        }),
      );

      expect(saved().organizationId).toBe('org-q');
      expect(prisma.conversation.findUnique).not.toHaveBeenCalled();
    });

    it('super admin: una organización inventada queda en null en vez de perder el evento', async () => {
      prisma.organization.findUnique.mockResolvedValue(null);

      await service.record(event({ query: { organizationId: 'no-existe' } }));

      expect(saved().organizationId).toBeNull();
    });

    it('usuario de la organización: registra su organización y solo los nombres de los campos', async () => {
      await service.record(
        event({
          target: { action: 'update', resource: 'end-users', resourceIdParam: 'id' },
          method: 'PATCH',
          endpoint: '/api/end-users/:id',
          params: { id: 'eu-1' },
          body: { name: 'Juan Pérez' },
          actor: { sub: 'u1', email: 'owner@cliente.mx', name: 'Owner', role: 'OWNER', organizationId: 'org-1' },
        }),
      );

      const data = saved();
      expect(data.organizationId).toBe('org-1');
      expect(data.changes).toEqual({ fields: ['name'] });
      expect(JSON.stringify(data)).not.toContain('Juan Pérez');
    });

    it('login fallido sobre una cuenta real: queda ligado a esa cuenta', async () => {
      prisma.user.findUnique.mockResolvedValue({
        id: 'u9',
        name: 'Ana',
        role: UserRole.ADMIN,
        organizationId: 'org-9',
      });

      await service.record(
        event({
          target: { action: 'login', resource: 'auth', resourceIdParam: 'id' },
          method: 'POST',
          endpoint: '/api/auth/login',
          params: {},
          body: { email: '  Ana@Cliente.MX ', password: 'secreta' },
          actor: undefined,
          statusCode: 401,
        }),
      );

      expect(prisma.user.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { email: 'ana@cliente.mx' } }),
      );
      const data = saved();
      expect(data).toEqual(
        expect.objectContaining({
          userId: 'u9',
          userEmail: 'ana@cliente.mx',
          organizationId: 'org-9',
          success: false,
          statusCode: 401,
        }),
      );
      expect(JSON.stringify(data)).not.toContain('secreta');
    });

    describe('dedupeMinutes', () => {
      const viewEvent = () =>
        event({
          target: {
            action: 'view',
            resource: 'conversations',
            resourceIdParam: 'id',
            dedupeMinutes: 10,
          },
          endpoint: '/api/conversations/:id',
          actor: { sub: 'u1', email: 'ana@cliente.mx', name: 'Ana', role: 'ADMIN', organizationId: 'org-1' },
        });

      it('no repite el evento si el mismo usuario ya lo registró dentro de la ventana', async () => {
        prisma.auditLog.findFirst.mockResolvedValue({ id: 'previo' });

        await service.record(viewEvent());

        expect(prisma.auditLog.create).not.toHaveBeenCalled();
        const { where } = prisma.auditLog.findFirst.mock.calls[0][0] as {
          where: { timestamp: { gte: Date } } & Record<string, unknown>;
        };
        expect(where).toEqual(
          expect.objectContaining({
            userId: 'u1',
            action: 'view',
            resource: 'conversations',
            resourceId: 'conv-1',
            success: true,
          }),
        );
        expect(Date.now() - where.timestamp.gte.getTime()).toBeGreaterThanOrEqual(10 * 60 * 1000 - 50);
      });

      it('lo registra si no hay uno reciente', async () => {
        prisma.auditLog.findFirst.mockResolvedValue(null);
        await service.record(viewEvent());
        expect(prisma.auditLog.create).toHaveBeenCalled();
      });

      it('sin ventana no consulta nada antes de escribir', async () => {
        prisma.conversation.findUnique.mockResolvedValue({ organizationId: 'org-cliente' });
        await service.record(event());
        expect(prisma.auditLog.findFirst).not.toHaveBeenCalled();
        expect(prisma.auditLog.create).toHaveBeenCalled();
      });

      it('un intento fallido siempre se registra, aunque haya uno reciente', async () => {
        prisma.auditLog.findFirst.mockResolvedValue({ id: 'previo' });
        await service.record({ ...viewEvent(), statusCode: 404 });
        expect(prisma.auditLog.create).toHaveBeenCalled();
      });
    });

    it('nunca lanza: si la base falla, solo lo deja en el log', async () => {
      prisma.conversation.findUnique.mockResolvedValue(null);
      prisma.auditLog.create.mockRejectedValueOnce(new Error('db down'));

      await expect(service.record(event())).resolves.toBeUndefined();
    });
  });

  describe('list', () => {
    it('filtra por super admin y devuelve la organización por nombre', async () => {
      prisma.auditLog.findMany.mockResolvedValue([
        {
          id: 'a1',
          timestamp: new Date('2026-11-20T10:00:00Z'),
          userId: 'sa-1',
          userEmail: 'sa@fractal.mx',
          userName: 'Super',
          actorRole: UserRole.SUPER_ADMIN,
          action: 'view',
          resource: 'conversations',
          resourceId: 'conv-1',
          method: 'GET',
          endpoint: '/api/admin/conversations/:id',
          statusCode: 200,
          success: true,
          errorMessage: null,
          duration: 10,
          ipAddress: '1.2.3.4',
          userAgent: null,
          organizationId: 'org-1',
          organization: { name: 'Cliente' },
          changes: { fields: ['status'] },
        },
      ]);
      prisma.auditLog.count.mockResolvedValue(41);

      const result = await service.list({ scope: AuditActorScope.SUPER_ADMIN, limit: 20 });

      expect(prisma.auditLog.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { AND: expect.arrayContaining([{ actorRole: UserRole.SUPER_ADMIN }]) },
          orderBy: { timestamp: 'desc' },
        }),
      );
      expect(result.meta).toEqual({ total: 41, page: 1, limit: 20, totalPages: 3 });
      expect(result.data[0]).toEqual(
        expect.objectContaining({
          organizationName: 'Cliente',
          changedFields: ['status'],
          timestamp: '2026-11-20T10:00:00.000Z',
        }),
      );
    });
  });

  describe('listForOrganization', () => {
    const row = (overrides: Record<string, unknown>) => ({
      id: 'a1',
      timestamp: new Date('2026-11-20T10:00:00Z'),
      userId: 'u1',
      userEmail: 'ana@cliente.mx',
      userName: 'Ana',
      actorRole: UserRole.ADMIN,
      action: 'block',
      resource: 'end-users',
      resourceId: 'eu-1',
      method: 'POST',
      endpoint: '/api/end-users/:id/block',
      statusCode: 201,
      success: true,
      errorMessage: null,
      duration: 8,
      ipAddress: '1.2.3.4',
      userAgent: 'x',
      organizationId: 'org-1',
      organization: { name: 'Cliente' },
      changes: null,
      ...overrides,
    });

    const where = () =>
      (prisma.auditLog.findMany.mock.calls[0][0] as { where: { AND: unknown[] } }).where;

    it('siempre filtra por la organización recibida, venga lo que venga en la query', async () => {
      prisma.auditLog.findMany.mockResolvedValue([]);
      prisma.auditLog.count.mockResolvedValue(0);

      await service.listForOrganization('org-1', {
        organizationId: 'org-ajena',
      } as never);

      expect(where().AND[0]).toEqual({ organizationId: 'org-1' });
      expect(JSON.stringify(where())).not.toContain('org-ajena');
    });

    it('un acceso de soporte sale como SUPPORT, sin nombre, correo ni IP', async () => {
      prisma.auditLog.findMany.mockResolvedValue([
        row({
          userId: 'sa-1',
          userEmail: 'sa@fractal.mx',
          userName: 'Super',
          actorRole: UserRole.SUPER_ADMIN,
          action: 'view',
          resource: 'conversations',
        }),
        row({}),
        row({ id: 'a3', userId: null, userEmail: 'nadie@x.mx', actorRole: null, success: false }),
      ]);
      prisma.auditLog.count.mockResolvedValue(3);

      const { data } = await service.listForOrganization('org-1', {});

      expect(data[0]).toEqual(
        expect.objectContaining({
          actorKind: OrganizationAuditActorKind.SUPPORT,
          userId: null,
          userName: '',
          userEmail: '',
          ipAddress: null,
        }),
      );
      expect(JSON.stringify(data[0])).not.toContain('fractal');
      expect(data[1]).toEqual(
        expect.objectContaining({ actorKind: OrganizationAuditActorKind.MEMBER, userEmail: 'ana@cliente.mx' }),
      );
      expect(data[2].actorKind).toBe(OrganizationAuditActorKind.UNKNOWN);
      // Lo técnico no viaja a la organización: ni ruta, ni código, ni nombres de campos.
      expect(data[1]).not.toHaveProperty('endpoint');
      expect(data[1]).not.toHaveProperty('statusCode');
      expect(data[1]).not.toHaveProperty('changedFields');
    });

    it('filtra por rango de fechas (desde/hasta incluidos)', async () => {
      prisma.auditLog.findMany.mockResolvedValue([]);
      prisma.auditLog.count.mockResolvedValue(0);

      await service.listForOrganization('org-1', {
        from: '2026-11-01T06:00:00.000Z',
        to: '2026-11-24T05:59:59.999Z',
      });

      expect(where().AND[2]).toEqual({
        timestamp: {
          gte: new Date('2026-11-01T06:00:00.000Z'),
          lte: new Date('2026-11-24T05:59:59.999Z'),
        },
      });
    });

    it('buscar por nombre o correo no mira las filas de soporte', async () => {
      prisma.auditLog.findMany.mockResolvedValue([]);
      prisma.auditLog.count.mockResolvedValue(0);

      await service.listForOrganization('org-1', { search: 'fractal' });

      const searchClause = where().AND[4] as { OR: Record<string, unknown>[] };
      const byPerson = searchClause.OR[0] as { AND: Record<string, unknown>[] };
      expect(byPerson.AND[0]).toEqual({
        OR: [{ actorRole: null }, { actorRole: { not: UserRole.SUPER_ADMIN } }],
      });
    });
  });

  describe('purgeExpired', () => {
    const original = process.env.AUDIT_LOG_RETENTION_DAYS;
    afterEach(() => {
      if (original === undefined) delete process.env.AUDIT_LOG_RETENTION_DAYS;
      else process.env.AUDIT_LOG_RETENTION_DAYS = original;
    });

    it('sin AUDIT_LOG_RETENTION_DAYS no borra nada', async () => {
      delete process.env.AUDIT_LOG_RETENTION_DAYS;
      expect(await service.purgeExpired()).toBe(0);
      expect(prisma.auditLog.deleteMany).not.toHaveBeenCalled();
    });

    it('con un valor inválido tampoco', async () => {
      process.env.AUDIT_LOG_RETENTION_DAYS = 'un año';
      expect(await service.purgeExpired()).toBe(0);
      expect(prisma.auditLog.deleteMany).not.toHaveBeenCalled();
    });

    it('con días válidos borra lo anterior al corte', async () => {
      process.env.AUDIT_LOG_RETENTION_DAYS = '30';
      prisma.auditLog.deleteMany.mockResolvedValue({ count: 5 });

      expect(await service.purgeExpired()).toBe(5);
      const { where } = prisma.auditLog.deleteMany.mock.calls[0][0] as {
        where: { timestamp: { lt: Date } };
      };
      const expected = Date.now() - 30 * 24 * 60 * 60 * 1000;
      expect(Math.abs(where.timestamp.lt.getTime() - expected)).toBeLessThan(5000);
    });
  });
});
