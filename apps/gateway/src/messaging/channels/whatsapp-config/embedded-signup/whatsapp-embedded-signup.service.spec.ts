import { WhatsappEmbeddedSignupService } from './whatsapp-embedded-signup.service';

/** Valor ficticio: el test fija la variable de entorno, no lee el .env. */
const PARTNER_CUSTOMER_ID = 'test-partner-customer-id';

describe('WhatsappEmbeddedSignupService', () => {
  const prisma = {
    whatsAppOnboardingSession: {
      create: jest.fn(),
      findMany: jest.fn(),
      findFirst: jest.fn(),
      update: jest.fn(),
      count: jest.fn(),
    },
    user: { findFirst: jest.fn() },
    whatsAppConfig: { count: jest.fn(), findFirst: jest.fn() },
  };
  const ycloud = { createOnboardingLink: jest.fn() };
  const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  let service: WhatsappEmbeddedSignupService;
  const originalCustomerId = process.env.Y_CLOUD_PARTNER_CUSTOMER_ID;

  const session = (overrides: Record<string, unknown> = {}) => ({
    id: 's1',
    requestedByUserId: 'user-1',
    organizationId: 'org-1',
    workflowId: 'wf-1',
    onboardingType: 'WHATSAPP_BUSINESS_PLATFORM',
    status: 'PENDING',
    claimedWabaId: null,
    wabaId: null,
    linkedPhoneNumbers: [] as string[],
    error: null as string | null,
    completedAt: null,
    ...overrides,
  });

  beforeEach(() => {
    jest.resetAllMocks();
    process.env.Y_CLOUD_PARTNER_CUSTOMER_ID = PARTNER_CUSTOMER_ID;
    service = new WhatsappEmbeddedSignupService(prisma as any, ycloud as any, logger as any);
  });

  afterAll(() => {
    process.env.Y_CLOUD_PARTNER_CUSTOMER_ID = originalCustomerId;
  });

  describe('createLink', () => {
    const params = {
      organizationId: 'org-1',
      workflowId: 'wf-1',
      requestedByUserId: 'user-1',
      onboardingType: 'WHATSAPP_BUSINESS_APP' as const,
      locale: 'es_ES' as const,
    };

    it('pide un link nuevo con el partnerCustomerId configurado de la plataforma', async () => {
      const expiresAt = Date.UTC(2026, 11, 4, 20, 0, 0);
      ycloud.createOnboardingLink.mockResolvedValue({
        onboardingUrl: 'https://connect/x#token=t',
        expiresAt,
      });
      prisma.whatsAppOnboardingSession.create.mockResolvedValue({ id: 'session-1' });

      const link = await service.createLink(params);

      expect(ycloud.createOnboardingLink).toHaveBeenCalledWith({
        partnerCustomerId: PARTNER_CUSTOMER_ID,
        onboardingType: 'WHATSAPP_BUSINESS_APP',
        locale: 'es_ES',
      });
      expect(prisma.whatsAppOnboardingSession.create).toHaveBeenCalledWith({
        data: {
          organizationId: 'org-1',
          workflowId: 'wf-1',
          requestedByUserId: 'user-1',
          onboardingType: 'WHATSAPP_BUSINESS_APP',
          linkExpiresAt: new Date(expiresAt),
        },
      });
      expect(link).toEqual({
        sessionId: 'session-1',
        onboardingUrl: 'https://connect/x#token=t',
        expiresAt: new Date(expiresAt).toISOString(),
      });
    });

    it('sin Y_CLOUD_PARTNER_CUSTOMER_ID no llama a YCloud', async () => {
      delete process.env.Y_CLOUD_PARTNER_CUSTOMER_ID;

      await expect(service.createLink(params)).rejects.toThrow('Y_CLOUD_PARTNER_CUSTOMER_ID');
      expect(ycloud.createOnboardingLink).not.toHaveBeenCalled();
    });

    it('si YCloud falla no deja una sesión sin link', async () => {
      ycloud.createOnboardingLink.mockRejectedValue(new Error('400'));

      await expect(service.createLink(params)).rejects.toThrow('400');
      expect(prisma.whatsAppOnboardingSession.create).not.toHaveBeenCalled();
    });
  });

  describe('claimWaba', () => {
    it('guarda la WABA reportada por el navegador en una sesión pendiente de la organización', async () => {
      prisma.whatsAppOnboardingSession.findFirst.mockResolvedValue(session());
      prisma.whatsAppOnboardingSession.update.mockResolvedValue(
        session({ claimedWabaId: 'waba-1' }),
      );

      const result = await service.claimWaba('org-1', 's1', {
        wabaId: 'waba-1',
        phoneNumberId: 'pn-1',
      });

      expect(prisma.whatsAppOnboardingSession.findFirst).toHaveBeenCalledWith({
        where: { id: 's1', organizationId: 'org-1' },
      });
      expect(prisma.whatsAppOnboardingSession.update).toHaveBeenCalledWith({
        where: { id: 's1' },
        data: expect.objectContaining({ claimedWabaId: 'waba-1', claimedPhoneNumberId: 'pn-1' }),
      });
      expect(result.ok).toBe(true);
    });

    it('una sesión de otra organización se contesta como inexistente', async () => {
      prisma.whatsAppOnboardingSession.findFirst.mockResolvedValue(null);

      expect(await service.claimWaba('org-1', 's1', { wabaId: 'waba-1', phoneNumberId: 'pn-1' })).toEqual({
        ok: false,
        reason: 'not-found',
      });
    });

    it('no deja reasignar una sesión a una segunda WABA', async () => {
      prisma.whatsAppOnboardingSession.findFirst.mockResolvedValue(
        session({ claimedWabaId: 'waba-1' }),
      );

      expect(await service.claimWaba('org-1', 's1', { wabaId: 'waba-2', phoneNumberId: 'pn-1' })).toEqual({
        ok: false,
        reason: 'already-claimed',
      });
      expect(prisma.whatsAppOnboardingSession.update).not.toHaveBeenCalled();
    });

    it('es idempotente con la misma WABA', async () => {
      prisma.whatsAppOnboardingSession.findFirst.mockResolvedValue(
        session({ claimedWabaId: 'waba-1' }),
      );

      const result = await service.claimWaba('org-1', 's1', { wabaId: 'waba-1', phoneNumberId: 'pn-1' });

      expect(result.ok).toBe(true);
      expect(prisma.whatsAppOnboardingSession.update).not.toHaveBeenCalled();
    });
  });

  describe('resolveWabaClaim', () => {
    it('sin reclamos devuelve unclaimed', async () => {
      prisma.whatsAppOnboardingSession.findMany.mockResolvedValue([]);

      expect(await service.resolveWabaClaim('waba-1')).toEqual({ kind: 'unclaimed' });
      expect(prisma.whatsAppOnboardingSession.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ claimedWabaId: 'waba-1', status: 'PENDING' }),
        }),
      );
    });

    it('con un único reclamo de un usuario activo devuelve la sesión', async () => {
      prisma.whatsAppOnboardingSession.findMany.mockResolvedValue([session()]);
      prisma.user.findFirst.mockResolvedValue({ id: 'user-1' });

      const resolution = await service.resolveWabaClaim('waba-1');

      expect(resolution).toMatchObject({ kind: 'claimed', session: { id: 's1' } });
      expect(prisma.user.findFirst).toHaveBeenCalledWith({
        where: { id: 'user-1', organizationId: 'org-1', isActive: true, deletedAt: null },
        select: { id: true },
      });
    });

    it('con varios reclamos no decide: conflict', async () => {
      prisma.whatsAppOnboardingSession.findMany.mockResolvedValue([
        session(),
        session({ id: 's2' }),
      ]);

      expect(await service.resolveWabaClaim('waba-1')).toMatchObject({
        kind: 'conflict',
        sessions: [{ id: 's1' }, { id: 's2' }],
      });
      expect(prisma.user.findFirst).not.toHaveBeenCalled();
    });

    it('si quien abrió la sesión ya no está activo, inactive-user', async () => {
      prisma.whatsAppOnboardingSession.findMany.mockResolvedValue([session()]);
      prisma.user.findFirst.mockResolvedValue(null);

      expect(await service.resolveWabaClaim('waba-1')).toMatchObject({ kind: 'inactive-user' });
    });
  });

  describe('isWabaKnownToOrganization', () => {
    beforeEach(() => {
      prisma.whatsAppConfig.count.mockResolvedValue(0);
      prisma.whatsAppOnboardingSession.count.mockResolvedValue(0);
    });

    it('una WABA sin nada de esta organización no es suya', async () => {
      expect(await service.isWabaKnownToOrganization('waba-1', 'org-1', ['+5215511111111'])).toBe(
        false,
      );
    });

    it('es suya si alguno de sus números ya está registrado aquí (alta manual previa)', async () => {
      prisma.whatsAppConfig.count.mockImplementation(({ where }) =>
        Promise.resolve(where.phoneNumber ? 1 : 0),
      );

      expect(await service.isWabaKnownToOrganization('waba-1', 'org-1', ['+5215511111111'])).toBe(
        true,
      );
      expect(prisma.whatsAppConfig.count).toHaveBeenCalledWith({
        where: { organizationId: 'org-1', phoneNumber: { in: expect.any(Array) } },
      });
    });

    it('es suya si una sesión de aquí ya la cerró como CONNECTED', async () => {
      prisma.whatsAppOnboardingSession.count.mockResolvedValue(1);

      expect(await service.isWabaKnownToOrganization('waba-1', 'org-1', [])).toBe(true);
    });
  });

  describe('vista de la sesión', () => {
    it('no expone el motivo interno de un fallo', async () => {
      prisma.whatsAppOnboardingSession.findFirst.mockResolvedValue(
        session({ status: 'FAILED', error: 'phone-number-owned-by-another-organization' }),
      );

      const view = await service.getSession('org-1', 's1');

      expect(view).toMatchObject({ status: 'FAILED', failureReason: null });
      expect(view).not.toHaveProperty('error');
    });

    it('sí expone el tope de números, que el cliente puede resolver', async () => {
      prisma.whatsAppOnboardingSession.findFirst.mockResolvedValue(
        session({ status: 'FAILED', error: 'number-limit-reached' }),
      );

      expect(await service.getSession('org-1', 's1')).toMatchObject({
        failureReason: 'number-limit-reached',
      });
    });

    it('avisa si el número conectado vive en otro workflow', async () => {
      prisma.whatsAppOnboardingSession.findFirst.mockResolvedValue(
        session({ status: 'CONNECTED', linkedPhoneNumbers: ['+5215511111111'] }),
      );
      prisma.whatsAppConfig.findFirst.mockResolvedValue({
        defaultWorkflow: { id: 'wf-otro', name: 'Ventas' },
      });

      expect(await service.getSession('org-1', 's1')).toMatchObject({
        assignedWorkflow: { id: 'wf-otro', name: 'Ventas' },
      });
    });

    it('no avisa si el número quedó en el workflow de la sesión', async () => {
      prisma.whatsAppOnboardingSession.findFirst.mockResolvedValue(
        session({ status: 'CONNECTED', linkedPhoneNumbers: ['+5215511111111'] }),
      );
      prisma.whatsAppConfig.findFirst.mockResolvedValue({
        defaultWorkflow: { id: 'wf-1', name: 'Este' },
      });

      expect(await service.getSession('org-1', 's1')).toMatchObject({ assignedWorkflow: null });
    });
  });

  it('getSession filtra por organización', async () => {
    prisma.whatsAppOnboardingSession.findFirst.mockResolvedValue(null);

    expect(await service.getSession('org-1', 's1')).toBeNull();
    expect(prisma.whatsAppOnboardingSession.findFirst).toHaveBeenCalledWith({
      where: { id: 's1', organizationId: 'org-1' },
    });
  });
});
