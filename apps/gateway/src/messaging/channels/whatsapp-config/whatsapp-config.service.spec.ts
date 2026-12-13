import { WhatsappConfigService } from './whatsapp-config.service';
import { TemplateNotSendableError } from './templates/template-sendability';
import * as crypto from 'crypto';

describe('WhatsappConfigService', () => {
  let service: WhatsappConfigService;

  const mockPrisma: any = {
    whatsAppConfig: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      delete: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
    },
    workflowCronTrigger: { updateMany: jest.fn() },
    organization: { findUnique: jest.fn() },
    $transaction: jest.fn((ops: unknown[]) => Promise.all(ops)),
    whatsAppTemplate: {
      create: jest.fn(),
      findMany: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
  };

  const mockTransporterResolver: any = { forProvider: jest.fn() };

  const mockLogger = { error: jest.fn(), warn: jest.fn(), info: jest.fn() } as any;

  const mockDriveService: any = { getFilesFromPublicFolder: jest.fn() };
  const mockConversationsService: any = { update: jest.fn() };
  const mockCipher: any = {
    encryptFields: jest.fn((data: object) => Promise.resolve({ ...data, encrypted: true })),
    decryptFields: jest.fn((data: object) => Promise.resolve(data)),
  };

  const mockHeaderImages: any = {
    signedUrl: jest.fn((configId: string, imageId: string) =>
      Promise.resolve(`https://signed/${configId}/${imageId}.jpg`),
    ),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    service = new WhatsappConfigService(
      mockPrisma,
      mockTransporterResolver,
      mockDriveService,
      mockConversationsService,
      mockCipher,
      mockHeaderImages,
      mockLogger,
    );
  });

  describe('getWhatsappConfigById', () => {
    it('returns record when found', async () => {
      const record = { id: 'r1' };
      mockPrisma.whatsAppConfig.findFirst.mockResolvedValue(record);
      const res = await service.getWhatsappConfigById('r1');
      // Un número borrado se contesta igual que uno inexistente.
      expect(mockPrisma.whatsAppConfig.findFirst).toHaveBeenCalledWith({
        where: { id: 'r1', deletedAt: null },
      });
      expect(res).toEqual(record);
    });

    it('returns null and logs on error', async () => {
      mockPrisma.whatsAppConfig.findFirst.mockRejectedValue(new Error('db'));
      const res = await service.getWhatsappConfigById('r1');
      expect(mockLogger.error).toHaveBeenCalled();
      expect(res).toBeNull();
    });
  });

  describe('getWhatsappConfigByPhoneNumber', () => {
    it('returns record when found', async () => {
      const record = { id: 'r2' };
      mockPrisma.whatsAppConfig.findFirst.mockResolvedValue(record);
      const res = await service.getWhatsappConfigByPhoneNumber('+123');
      // Solo números vivos: uno borrado no recibe ni envía.
      expect(mockPrisma.whatsAppConfig.findFirst).toHaveBeenCalledWith({
        where: { phoneNumber: '+123', deletedAt: null },
      });
      expect(res).toEqual(record);
    });

    it('no consulta variantes cuando el match exacto acierta', async () => {
      mockPrisma.whatsAppConfig.findFirst.mockResolvedValue({ id: 'r2' });
      await service.getWhatsappConfigByPhoneNumber('+525512345678');
      expect(mockPrisma.whatsAppConfig.findFirst).toHaveBeenCalledTimes(1);
      expect(mockLogger.warn).not.toHaveBeenCalled();
    });

    it('resuelve por variante cuando el formato guardado no es el que manda YCloud', async () => {
      // Guardado a mano sin el `1` de móvil; YCloud lo manda con él.
      const record = { id: 'r2', phoneNumber: '+525512345678' };
      mockPrisma.whatsAppConfig.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(record);

      const res = await service.getWhatsappConfigByPhoneNumber('+5215512345678');

      expect(res).toEqual(record);
      const [, segundaLlamada] = mockPrisma.whatsAppConfig.findFirst.mock.calls;
      expect(segundaLlamada[0].where.phoneNumber.in).toContain('+525512345678');
      expect(segundaLlamada[0].where.deletedAt).toBeNull();
      // El warn es lo que permite encontrar la fila con el formato torcido.
      expect(mockLogger.warn).toHaveBeenCalled();
    });

    it('devuelve null cuando no hay match ni por variante', async () => {
      mockPrisma.whatsAppConfig.findFirst.mockResolvedValue(null);
      const res = await service.getWhatsappConfigByPhoneNumber('+5215512345678');
      expect(res).toBeNull();
      expect(mockLogger.warn).not.toHaveBeenCalled();
    });

    it('no consulta variantes cuando el número no tiene dígitos', async () => {
      mockPrisma.whatsAppConfig.findFirst.mockResolvedValue(null);
      const res = await service.getWhatsappConfigByPhoneNumber('unknown');
      expect(res).toBeNull();
      expect(mockPrisma.whatsAppConfig.findFirst).toHaveBeenCalledTimes(1);
    });

    it('returns null and logs on error', async () => {
      mockPrisma.whatsAppConfig.findFirst.mockRejectedValue(new Error('boom'));
      const res = await service.getWhatsappConfigByPhoneNumber('+123');
      expect(mockLogger.error).toHaveBeenCalled();
      expect(res).toBeNull();
    });
  });

  describe('createRecordAndgenerateWebhookSecret', () => {
    const origDomain = process.env.DOMAIN_BASE_URL;
    beforeEach(() => {
      process.env.DOMAIN_BASE_URL = 'https://example.com';
    });
    afterEach(() => {
      process.env.DOMAIN_BASE_URL = origDomain;
    });

    it('creates a new record and returns it', async () => {
      const created = { id: 'n1', phoneNumber: '+1' };
      mockPrisma.whatsAppConfig.create.mockResolvedValue(created);
      const res = await service.createRecordAndgenerateWebhookSecret('org-1', 'wf-1', '+1');
      expect(mockPrisma.whatsAppConfig.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ phoneNumber: '+1', provider: 'ycloud' }),
        }),
      );
      expect(res).toEqual(created);
    });

    it('returns null on create error and logs', async () => {
      mockPrisma.whatsAppConfig.create.mockRejectedValue(new Error('nope'));
      const res = await service.createRecordAndgenerateWebhookSecret('org-1', 'wf-1', '+1');
      expect(mockLogger.error).toHaveBeenCalled();
      expect(res).toBeNull();
    });

    it('guarda displayName/description cuando se mandan al crear', async () => {
      mockPrisma.whatsAppConfig.create.mockResolvedValue({ id: 'n1' });

      await service.createRecordAndgenerateWebhookSecret('org-1', 'wf-1', '+1', {
        displayName: '  WhatsApp Ventas  ',
        description: '  Línea de ventas  ',
      });

      expect(mockPrisma.whatsAppConfig.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            displayName: 'WhatsApp Ventas',
            description: 'Línea de ventas',
          }),
        }),
      );
    });

    it('sin displayName/description, no los manda (quedan NULL por default de Prisma)', async () => {
      mockPrisma.whatsAppConfig.create.mockResolvedValue({ id: 'n1' });

      await service.createRecordAndgenerateWebhookSecret('org-1', 'wf-1', '+1');

      const data = mockPrisma.whatsAppConfig.create.mock.calls.at(-1)?.[0].data;
      expect(data.displayName).toBeUndefined();
      expect(data.description).toBeUndefined();
    });

    it('con canal Meta guarda provider y sessionData cifrado, atado al id de la fila', async () => {
      mockPrisma.whatsAppConfig.create.mockResolvedValue({ id: 'n1' });
      const sessionData = { phoneNumberId: '123', appSecret: 'sec', accessToken: 'tok' };

      await service.createRecordAndgenerateWebhookSecret('org-1', 'wf-1', '+1', undefined, {
        provider: 'meta',
        sessionData,
      });

      const data = mockPrisma.whatsAppConfig.create.mock.calls.at(-1)?.[0].data;
      expect(mockCipher.encryptFields).toHaveBeenCalledWith(
        sessionData,
        ['appSecret', 'accessToken'],
        `whatsapp-config:${data.id}`,
      );
      expect(data.provider).toBe('meta');
      // Lo que llega a la base es lo que devolvió el cifrado, nunca el objeto en claro.
      expect(data.sessionData).toEqual({ ...sessionData, encrypted: true });
    });

    it('sin canal no escribe sessionData', async () => {
      mockPrisma.whatsAppConfig.create.mockResolvedValue({ id: 'n1' });

      await service.createRecordAndgenerateWebhookSecret('org-1', 'wf-1', '+1');

      const data = mockPrisma.whatsAppConfig.create.mock.calls.at(-1)?.[0].data;
      expect(data.sessionData).toBeUndefined();
      expect(mockCipher.encryptFields).not.toHaveBeenCalled();
    });

    it('si el cifrado falla no crea la fila', async () => {
      mockCipher.encryptFields.mockRejectedValueOnce(new Error('kms down'));

      const res = await service.createRecordAndgenerateWebhookSecret('org-1', 'wf-1', '+1', undefined, {
        provider: 'meta',
        sessionData: { phoneNumberId: '1', appSecret: 's', accessToken: 't' },
      });

      expect(res).toBeNull();
      expect(mockPrisma.whatsAppConfig.create).not.toHaveBeenCalled();
    });
  });

  describe('decryptSessionData', () => {
    it('descifra con el contexto de la fila', async () => {
      const config = { id: 'c-1', sessionData: { accessToken: 'kms:v1:x' } } as any;

      await service.decryptSessionData(config);

      expect(mockCipher.decryptFields).toHaveBeenCalledWith(
        config.sessionData,
        ['appSecret', 'accessToken'],
        'whatsapp-config:c-1',
      );
    });
  });

  describe('updatePhoneNumber', () => {
    it('calls update and resolves', async () => {
      mockPrisma.whatsAppConfig.update.mockResolvedValue({});
      await expect(service.updatePhoneNumber('c1', '+2')).resolves.toBeUndefined();
      expect(mockPrisma.whatsAppConfig.update).toHaveBeenCalledWith({
        where: { id: 'c1' },
        data: { phoneNumber: '+2' },
      });
    });

    it('logs on error and does not throw', async () => {
      mockPrisma.whatsAppConfig.update.mockRejectedValue(new Error('err'));
      await expect(service.updatePhoneNumber('c1', '+2')).resolves.toBeUndefined();
      expect(mockLogger.error).toHaveBeenCalled();
    });
  });

  describe('deleteRecord', () => {
    it('es soft delete: marca deletedAt, quita la marca de remitente y suelta los cron triggers', async () => {
      mockPrisma.whatsAppConfig.update.mockResolvedValue({});
      mockPrisma.workflowCronTrigger.updateMany.mockResolvedValue({ count: 1 });

      const res = await service.deleteRecord('c1');

      expect(res).toBe(true);
      expect(mockPrisma.whatsAppConfig.delete).not.toHaveBeenCalled();
      expect(mockPrisma.whatsAppConfig.update).toHaveBeenCalledWith({
        where: { id: 'c1' },
        data: { deletedAt: expect.any(Date), isDefaultForOutbound: false },
      });
      expect(mockPrisma.workflowCronTrigger.updateMany).toHaveBeenCalledWith({
        where: { whatsAppConfigId: 'c1' },
        data: { whatsAppConfigId: null },
      });
    });

    it('returns false on error and logs', async () => {
      mockPrisma.$transaction.mockRejectedValueOnce(new Error('err'));
      const res = await service.deleteRecord('c1');
      expect(res).toBe(false);
      expect(mockLogger.error).toHaveBeenCalled();
    });
  });

  describe('findDeletedInOrganization', () => {
    it('busca solo filas borradas de esa organización, la más reciente', async () => {
      mockPrisma.whatsAppConfig.findFirst.mockResolvedValue({ id: 'viejo' });

      const res = await service.findDeletedInOrganization('org-1', '+5215512345678');

      expect(res).toEqual({ id: 'viejo' });
      const { where, orderBy } = mockPrisma.whatsAppConfig.findFirst.mock.calls[0][0];
      expect(where.organizationId).toBe('org-1');
      expect(where.deletedAt).toEqual({ not: null });
      expect(where.phoneNumber.in).toContain('+5215512345678');
      expect(orderBy).toEqual({ deletedAt: 'desc' });
    });
  });

  describe('restoreRecord', () => {
    it('quita el borrado, lo reactiva y lo liga al workflow nuevo', async () => {
      mockPrisma.whatsAppConfig.update.mockResolvedValue({ id: 'c1', approvedAt: new Date() });

      await service.restoreRecord('c1', { workflowId: 'wf-2', approved: true });

      expect(mockPrisma.whatsAppConfig.update).toHaveBeenCalledTimes(1);
      expect(mockPrisma.whatsAppConfig.update).toHaveBeenCalledWith({
        where: { id: 'c1' },
        data: { deletedAt: null, isActive: true, defaultWorkflowId: 'wf-2' },
      });
    });

    it('aprueba una fila que nunca se aprobó, sin pisar una aprobación previa', async () => {
      mockPrisma.whatsAppConfig.update
        .mockResolvedValueOnce({ id: 'c1', approvedAt: null })
        .mockResolvedValueOnce({ id: 'c1', approvedAt: new Date() });

      await service.restoreRecord('c1', { workflowId: 'wf-2', approved: true });

      expect(mockPrisma.whatsAppConfig.update).toHaveBeenLastCalledWith({
        where: { id: 'c1' },
        data: { approvedAt: expect.any(Date) },
      });
    });
  });

  describe('getNumberQuota', () => {
    it('cuenta los números vivos y usa el override de la organización antes que el plan', async () => {
      mockPrisma.organization.findUnique.mockResolvedValue({
        plan: 'FREE',
        customMaxWhatsappNumbers: 3,
      });
      mockPrisma.whatsAppConfig.count.mockResolvedValueOnce(2).mockResolvedValueOnce(1);

      expect(await service.getNumberQuota('org-1')).toEqual({ used: 2, limit: 3, disconnected: 1 });
      expect(mockPrisma.whatsAppConfig.count).toHaveBeenCalledWith({
        where: { organizationId: 'org-1', deletedAt: null },
      });
    });

    it('sin override usa el del plan: FREE no puede conectar números', async () => {
      mockPrisma.organization.findUnique.mockResolvedValue({
        plan: 'FREE',
        customMaxWhatsappNumbers: null,
      });
      mockPrisma.whatsAppConfig.count.mockResolvedValue(0);

      expect(await service.getNumberQuota('org-1')).toMatchObject({ limit: 0 });
    });
  });

  describe('markWabaDisconnected', () => {
    it('solo desconecta números vivos de YCloud de esa WABA', async () => {
      const configs = [{ id: 'c1', organizationId: 'org-1', phoneNumber: '+5215555555555' }];
      mockPrisma.whatsAppConfig.findMany.mockResolvedValue(configs);

      const res = await service.markWabaDisconnected('waba-1', 'PARTNER_REMOVED');

      // Un número `meta` de la misma WABA no depende de la cuenta de partner de YCloud.
      const where = { wabaId: 'waba-1', provider: 'ycloud', deletedAt: null };
      expect(mockPrisma.whatsAppConfig.findMany).toHaveBeenCalledWith({
        where,
        select: { id: true, organizationId: true, phoneNumber: true },
      });
      expect(mockPrisma.whatsAppConfig.updateMany).toHaveBeenCalledWith({
        where: { ...where, id: { in: ['c1'] } },
        data: { connectionStatus: 'DISCONNECTED', connectionError: 'PARTNER_REMOVED' },
      });
      expect(res).toEqual(configs);
    });

    it('no escribe nada si la WABA no tiene números de YCloud', async () => {
      mockPrisma.whatsAppConfig.findMany.mockResolvedValue([]);

      const res = await service.markWabaDisconnected('waba-1', 'PARTNER_REMOVED');

      expect(mockPrisma.whatsAppConfig.updateMany).not.toHaveBeenCalled();
      expect(res).toEqual([]);
    });
  });

  describe('getConfigsByOrganizationAndWorkflow', () => {
    it('returns list of configs', async () => {
      const list = [{ id: 'a' }];
      mockPrisma.whatsAppConfig.findMany.mockResolvedValue(list);
      const res = await service.getConfigsByOrganizationAndWorkflow('org', 'wf');
      expect(mockPrisma.whatsAppConfig.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { organizationId: 'org', defaultWorkflowId: 'wf', deletedAt: null },
        }),
      );
      expect(res).toEqual(list);
    });

    it('returns empty array on error and logs', async () => {
      mockPrisma.whatsAppConfig.findMany.mockRejectedValue(new Error('boom'));
      const res = await service.getConfigsByOrganizationAndWorkflow('org', 'wf');
      expect(res).toEqual([]);
      expect(mockLogger.error).toHaveBeenCalled();
    });
  });

  describe('getConfigsByOrganization', () => {
    it('lista todos los números de la organización, sin filtrar por workflow', async () => {
      const list = [{ id: 'a' }, { id: 'b' }];
      mockPrisma.whatsAppConfig.findMany.mockResolvedValue(list);

      const res = await service.getConfigsByOrganization('org-1');

      expect(mockPrisma.whatsAppConfig.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { organizationId: 'org-1', deletedAt: null } }),
      );
      expect(res).toEqual(list);
    });

    it('returns empty array on error and logs', async () => {
      mockPrisma.whatsAppConfig.findMany.mockRejectedValue(new Error('boom'));
      const res = await service.getConfigsByOrganization('org-1');
      expect(res).toEqual([]);
      expect(mockLogger.error).toHaveBeenCalled();
    });
  });

  describe('updateIsActive', () => {
    it('returns true when update succeeds', async () => {
      mockPrisma.whatsAppConfig.update.mockResolvedValue({});
      const res = await service.updateIsActive('c1', true);
      expect(res).toBe(true);
    });

    it('returns false and logs when update fails', async () => {
      mockPrisma.whatsAppConfig.update.mockRejectedValue(new Error('err'));
      const res = await service.updateIsActive('c1', false);
      expect(res).toBe(false);
      expect(mockLogger.error).toHaveBeenCalled();
    });
  });

  describe('isPhoneNumberTaken', () => {
    it('busca otra fila con el número o sus variantes, excluyendo la propia', async () => {
      mockPrisma.whatsAppConfig.findFirst.mockResolvedValue({ id: 'otra' });

      expect(await service.isPhoneNumberTaken('+525522222222', 'c1')).toBe(true);

      const where = mockPrisma.whatsAppConfig.findFirst.mock.calls.at(-1)?.[0].where;
      expect(where.id).toEqual({ not: 'c1' });
      // Variante con el `1` de móvil mexicano: es la misma persona que llega por el webhook.
      expect(where.phoneNumber.in).toEqual(expect.arrayContaining(['+525522222222', '+5215522222222']));
    });

    it('libre cuando no hay otra fila', async () => {
      mockPrisma.whatsAppConfig.findFirst.mockResolvedValue(null);
      expect(await service.isPhoneNumberTaken('+525522222222', 'c1')).toBe(false);
    });
  });

  describe('updateConfig', () => {
    it('limpia los espacios y guarda como NULL lo que queda vacío', async () => {
      mockPrisma.whatsAppConfig.update.mockResolvedValue({});

      const res = await service.updateConfig('c1', {
        displayName: '  Soporte  ',
        description: '   ',
      });

      expect(res).toBe(true);
      expect(mockPrisma.whatsAppConfig.update).toHaveBeenCalledWith({
        where: { id: 'c1' },
        data: { displayName: 'Soporte', description: null },
      });
    });

    it('guarda el teléfono canónico', async () => {
      mockPrisma.whatsAppConfig.update.mockResolvedValue({});

      await service.updateConfig('c1', { phoneNumber: '+52 55 2222 2222' });

      expect(mockPrisma.whatsAppConfig.update).toHaveBeenCalledWith({
        where: { id: 'c1' },
        data: { phoneNumber: '+525522222222' },
      });
    });

    describe('sessionData', () => {
      it('mezcla el parche con lo guardado y cifra el resultado completo', async () => {
        mockPrisma.whatsAppConfig.findUnique.mockResolvedValue({
          sessionData: { phoneNumberId: '1', appSecret: 'kms:v1:viejo', accessToken: 'kms:v1:tok' },
        });
        mockPrisma.whatsAppConfig.update.mockResolvedValue({});

        await service.updateConfig('c1', { sessionData: { accessToken: 'nuevo' } });

        expect(mockCipher.encryptFields).toHaveBeenCalledWith(
          { phoneNumberId: '1', appSecret: 'kms:v1:viejo', accessToken: 'nuevo' },
          ['appSecret', 'accessToken'],
          'whatsapp-config:c1',
        );
        const data = mockPrisma.whatsAppConfig.update.mock.calls.at(-1)?.[0].data;
        expect(data.sessionData).toEqual(expect.objectContaining({ encrypted: true, phoneNumberId: '1' }));
      });

      it('funciona cuando la fila aún no tenía sessionData', async () => {
        mockPrisma.whatsAppConfig.findUnique.mockResolvedValue({ sessionData: null });
        mockPrisma.whatsAppConfig.update.mockResolvedValue({});

        await service.updateConfig('c1', { sessionData: { phoneNumberId: '9' } });

        expect(mockCipher.encryptFields).toHaveBeenCalledWith(
          { phoneNumberId: '9' },
          expect.anything(),
          'whatsapp-config:c1',
        );
      });

      it('si el cifrado falla no escribe y devuelve false', async () => {
        mockPrisma.whatsAppConfig.findUnique.mockResolvedValue({ sessionData: {} });
        mockCipher.encryptFields.mockRejectedValueOnce(new Error('kms down'));

        expect(await service.updateConfig('c1', { sessionData: { accessToken: 'x' } })).toBe(false);
        expect(mockPrisma.whatsAppConfig.update).not.toHaveBeenCalled();
      });
    });

    it('no toca la base cuando no llega ningún campo', async () => {
      expect(await service.updateConfig('c1', {})).toBe(true);
      expect(mockPrisma.whatsAppConfig.update).not.toHaveBeenCalled();
    });

    it('returns false and logs when update fails', async () => {
      mockPrisma.whatsAppConfig.update.mockRejectedValue(new Error('err'));
      expect(await service.updateConfig('c1', { displayName: 'Soporte' })).toBe(false);
      expect(mockLogger.error).toHaveBeenCalled();
    });

    it('reasigna defaultWorkflowId cuando llega un workflowId', async () => {
      mockPrisma.whatsAppConfig.update.mockResolvedValue({});

      await service.updateConfig('c1', { workflowId: 'wf-2' });

      expect(mockPrisma.whatsAppConfig.update).toHaveBeenCalledWith({
        where: { id: 'c1' },
        data: { defaultWorkflowId: 'wf-2' },
      });
    });

    it('desasigna el workflow cuando workflowId llega null explícito', async () => {
      mockPrisma.whatsAppConfig.update.mockResolvedValue({});

      await service.updateConfig('c1', { workflowId: null });

      expect(mockPrisma.whatsAppConfig.update).toHaveBeenCalledWith({
        where: { id: 'c1' },
        data: { defaultWorkflowId: null },
      });
    });

    it('isDefaultForOutbound: false no necesita transacción, es una asignación directa', async () => {
      mockPrisma.whatsAppConfig.update.mockResolvedValue({});

      await service.updateConfig('c1', { isDefaultForOutbound: false });

      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
      expect(mockPrisma.whatsAppConfig.update).toHaveBeenCalledWith({
        where: { id: 'c1' },
        data: { isDefaultForOutbound: false },
      });
    });

    it('isDefaultForOutbound: true le quita la marca a los demás números del mismo workflow', async () => {
      mockPrisma.whatsAppConfig.findUnique.mockResolvedValue({ defaultWorkflowId: 'wf-1' });
      mockPrisma.whatsAppConfig.update.mockResolvedValue({});
      mockPrisma.whatsAppConfig.updateMany.mockResolvedValue({ count: 1 });

      await service.updateConfig('c1', { isDefaultForOutbound: true });

      expect(mockPrisma.whatsAppConfig.updateMany).toHaveBeenCalledWith({
        where: { defaultWorkflowId: 'wf-1', isDefaultForOutbound: true, id: { not: 'c1' } },
        data: { isDefaultForOutbound: false },
      });
      expect(mockPrisma.whatsAppConfig.update).toHaveBeenCalledWith({
        where: { id: 'c1' },
        data: { isDefaultForOutbound: true },
      });
    });

    it('con workflowId y isDefaultForOutbound juntos, usa el workflow NUEVO para desmarcar a los demás', async () => {
      // El propio findUnique nunca se consulta: el workflowId que llega en la misma llamada
      // ya resuelve a qué grupo de números aplica, no hace falta leer el que tenía antes.
      mockPrisma.whatsAppConfig.update.mockResolvedValue({});
      mockPrisma.whatsAppConfig.updateMany.mockResolvedValue({ count: 0 });

      await service.updateConfig('c1', { workflowId: 'wf-2', isDefaultForOutbound: true });

      expect(mockPrisma.whatsAppConfig.findUnique).not.toHaveBeenCalled();
      expect(mockPrisma.whatsAppConfig.updateMany).toHaveBeenCalledWith({
        where: { defaultWorkflowId: 'wf-2', isDefaultForOutbound: true, id: { not: 'c1' } },
        data: { isDefaultForOutbound: false },
      });
    });
  });

  describe('updateConnectionStatus', () => {
    it('returns true when update succeeds', async () => {
      mockPrisma.whatsAppConfig.update.mockResolvedValue({});
      const res = await service.updateConnectionStatus('c1', 'CONNECTED');
      expect(res).toBe(true);
    });

    it('returns false and logs when update fails', async () => {
      mockPrisma.whatsAppConfig.update.mockRejectedValue(new Error('err'));
      const res = await service.updateConnectionStatus('c1', 'DISCONNECTED');
      expect(res).toBe(false);
      expect(mockLogger.error).toHaveBeenCalled();
    });
  });

  describe('verifySignature', () => {
    const origSecret = process.env.Y_CLOUD_WEBHOOK_SECRET;
    beforeEach(() => {
      process.env.Y_CLOUD_WEBHOOK_SECRET = 'test-secret';
    });
    afterEach(() => {
      process.env.Y_CLOUD_WEBHOOK_SECRET = origSecret;
    });

    /** Construye un header de firma válido para el payload dado. */
    const signHeader = (payload: string, timestamp: string, key: 's' | 'v1' = 's') => {
      const signature = crypto
        .createHmac('sha256', process.env.Y_CLOUD_WEBHOOK_SECRET || '')
        .update(`${timestamp}.${payload}`)
        .digest('hex');
      return `t=${timestamp},${key}=${signature}`;
    };

    it('returns true for valid signature', () => {
      const payload = JSON.stringify({ hello: 'world' });
      const timestamp = `${Date.now()}`;

      expect(service.verifySignature(payload, signHeader(payload, timestamp))).toBe(true);
    });

    it('returns false for invalid signature', () => {
      expect(service.verifySignature('x', 't=123,s=invalid')).toBe(false);
    });

    // La llave de la firma no está confirmada del lado de YCloud: el código
    // anterior tomaba parts[1] sin mirar el nombre. Se aceptan ambas.
    it('acepta la firma tanto en v1= como en s=', () => {
      const payload = '{"a":1}';
      const timestamp = `${Date.now()}`;

      expect(service.verifySignature(payload, signHeader(payload, timestamp, 's'))).toBe(true);
      expect(service.verifySignature(payload, signHeader(payload, timestamp, 'v1'))).toBe(true);
    });

    // Idem con la unidad del timestamp: se detecta sola.
    it('acepta timestamps en segundos y en milisegundos', () => {
      const payload = '{"a":1}';
      const seconds = `${Math.floor(Date.now() / 1000)}`;
      const millis = `${Date.now()}`;

      expect(service.verifySignature(payload, signHeader(payload, seconds))).toBe(true);
      expect(service.verifySignature(payload, signHeader(payload, millis))).toBe(true);
    });

    it('rechaza firmas viejas para cerrar la ventana de replay', () => {
      const payload = '{"a":1}';
      const oldTimestamp = `${Math.floor(Date.now() / 1000) - 3600}`;

      expect(service.verifySignature(payload, signHeader(payload, oldTimestamp))).toBe(false);
    });

    // Antes, un header vacío o malformado lanzaba TypeError.
    it.each([
      ['header vacío', ''],
      ['sin separadores', 'garbage'],
      ['solo timestamp', 't=123'],
      ['solo firma', 's=abc'],
      ['timestamp no numérico', 't=abc,s=def'],
    ])('devuelve false sin lanzar con %s', (_label, header) => {
      expect(() => service.verifySignature('x', header)).not.toThrow();
      expect(service.verifySignature('x', header)).toBe(false);
    });

    it('devuelve false si no hay secreto configurado', () => {
      delete process.env.Y_CLOUD_WEBHOOK_SECRET;
      expect(service.verifySignature('x', 't=123,s=abc')).toBe(false);
    });
  });

  describe('createTemplate', () => {
    it('crea el template con los defaults esperados', async () => {
      const created = { id: 't1', whatsAppConfigId: 'c1', name: 'saludo' };
      mockPrisma.whatsAppTemplate.create.mockResolvedValue(created);

      const res = await service.createTemplate('c1', { name: 'saludo' });

      expect(mockPrisma.whatsAppTemplate.create).toHaveBeenCalledWith({
        data: {
          whatsAppConfigId: 'c1',
          name: 'saludo',
          displayName: undefined,
          language: 'es_MX',
          variables: {},
        },
      });
      expect(res).toEqual(created);
    });

    it('respeta displayName/language/variables cuando llegan', async () => {
      mockPrisma.whatsAppTemplate.create.mockResolvedValue({});

      await service.createTemplate('c1', {
        name: 'saludo',
        displayName: 'Saludo',
        language: 'en_US',
        variables: { body: ['nombre'] },
      });

      expect(mockPrisma.whatsAppTemplate.create).toHaveBeenCalledWith({
        data: {
          whatsAppConfigId: 'c1',
          name: 'saludo',
          displayName: 'Saludo',
          language: 'en_US',
          variables: { body: ['nombre'] },
        },
      });
    });
  });

  describe('listTemplates', () => {
    it('lista los templates de un número, más recientes primero', async () => {
      const list = [{ id: 't1' }, { id: 't2' }];
      mockPrisma.whatsAppTemplate.findMany.mockResolvedValue(list);

      const res = await service.listTemplates('c1');

      expect(mockPrisma.whatsAppTemplate.findMany).toHaveBeenCalledWith({
        where: { whatsAppConfigId: 'c1' },
        orderBy: { createdAt: 'desc' },
      });
      expect(res).toEqual(list);
    });
  });

  describe('getTemplate', () => {
    it('devuelve el template cuando existe', async () => {
      const template = { id: 't1' };
      mockPrisma.whatsAppTemplate.findUnique.mockResolvedValue(template);

      const res = await service.getTemplate('t1');

      expect(mockPrisma.whatsAppTemplate.findUnique).toHaveBeenCalledWith({ where: { id: 't1' } });
      expect(res).toEqual(template);
    });

    it('devuelve null cuando no existe', async () => {
      mockPrisma.whatsAppTemplate.findUnique.mockResolvedValue(null);
      const res = await service.getTemplate('missing');
      expect(res).toBeNull();
    });
  });

  describe('updateTemplate', () => {
    it('actualiza solo los campos que llegan', async () => {
      const updated = { id: 't1', isActive: false };
      mockPrisma.whatsAppTemplate.update.mockResolvedValue(updated);

      const res = await service.updateTemplate('t1', { isActive: false });

      expect(mockPrisma.whatsAppTemplate.update).toHaveBeenCalledWith({
        where: { id: 't1' },
        data: { isActive: false },
      });
      expect(res).toEqual(updated);
      expect(mockPrisma.whatsAppTemplate.findUnique).not.toHaveBeenCalled();
    });

    const stored = {
      body: 'Hola {{1}}, tenemos la {{2}}',
      variables: { body: ['variable_1', 'variable_2'] },
      parameterFormat: 'POSITIONAL',
    };

    it('deja renombrar las variables de una plantilla', async () => {
      mockPrisma.whatsAppTemplate.findUnique.mockResolvedValue(stored);
      mockPrisma.whatsAppTemplate.update.mockResolvedValue({});
      const variables = { body: ['nombre_cliente', 'modelo'] };

      await service.updateTemplate('t1', { variables });

      expect(mockPrisma.whatsAppTemplate.update).toHaveBeenCalledWith({
        where: { id: 't1' },
        data: { variables },
      });
    });

    it.each([
      ['un nombre de menos', { variables: { body: ['nombre'] } }, 'variable_count_mismatch'],
      ['nombres repetidos', { variables: { body: ['dato', 'dato'] } }, 'variable_name_duplicate'],
      ['un texto con más huecos', { body: '{{1}} y {{2}} y {{3}}' }, 'variable_count_mismatch'],
    ])('no guarda %s', async (_, data, code) => {
      mockPrisma.whatsAppTemplate.findUnique.mockResolvedValue(stored);

      await expect(service.updateTemplate('t1', data)).rejects.toThrow(code);
      expect(mockPrisma.whatsAppTemplate.update).not.toHaveBeenCalled();
    });
  });

  describe('deleteTemplate', () => {
    it('returns true on successful delete', async () => {
      mockPrisma.whatsAppTemplate.delete.mockResolvedValue({});
      const res = await service.deleteTemplate('t1');
      expect(mockPrisma.whatsAppTemplate.delete).toHaveBeenCalledWith({ where: { id: 't1' } });
      expect(res).toBe(true);
    });

    it('returns false on delete error and logs', async () => {
      mockPrisma.whatsAppTemplate.delete.mockRejectedValue(new Error('err'));
      const res = await service.deleteTemplate('t1');
      expect(res).toBe(false);
      expect(mockLogger.error).toHaveBeenCalled();
    });
  });

  describe('sendTemplateMessage', () => {
    const transporter = { sendTemplate: jest.fn() };
    const template = (overrides: Record<string, unknown> = {}) => ({
      name: 'promo',
      language: 'es_MX',
      variables: { body: ['nombre'] },
      status: 'APPROVED',
      parameterFormat: 'POSITIONAL',
      unsupportedReason: null,
      headerFormat: null,
      headerImageId: null,
      whatsAppConfigId: 'cfg-1',
      ...overrides,
    });

    beforeEach(() => {
      mockPrisma.whatsAppConfig.findFirst.mockResolvedValue({
        id: 'cfg-1',
        provider: 'ycloud',
        phoneNumber: '+5215500000000',
        sessionData: null,
      });
      mockTransporterResolver.forProvider.mockReturnValue(transporter);
    });

    const sentVariables = () => transporter.sendTemplate.mock.calls[0][2].variables;

    it('sends the saved image, signed, on an IMAGE template', async () => {
      await service.sendTemplateMessage(
        '+5215500000000',
        '+5215511111111',
        template({ headerFormat: 'IMAGE', headerImageId: 'img-1' }),
        { body: ['Ana'] },
      );

      expect(mockHeaderImages.signedUrl).toHaveBeenCalledWith('cfg-1', 'img-1', 3600);
      expect(sentVariables()).toEqual({
        body: ['Ana'],
        headerImage: { link: 'https://signed/cfg-1/img-1.jpg' },
      });
    });

    it('prefers the image of the send over the saved one', async () => {
      await service.sendTemplateMessage(
        '+5215500000000',
        '+5215511111111',
        template({ headerFormat: 'IMAGE', headerImageId: 'img-1' }),
        { body: ['Ana'], headerImage: { link: 'https://cdn.example.com/a.jpg' } },
      );

      expect(mockHeaderImages.signedUrl).not.toHaveBeenCalled();
      expect(sentVariables().headerImage).toEqual({ link: 'https://cdn.example.com/a.jpg' });
    });

    it('refuses an IMAGE template with no image anywhere, before calling the provider', async () => {
      await expect(
        service.sendTemplateMessage(
          '+5215500000000',
          '+5215511111111',
          template({ headerFormat: 'IMAGE' }) as any,
          { body: ['Ana'] },
        ),
      ).rejects.toThrow(TemplateNotSendableError);
      expect(transporter.sendTemplate).not.toHaveBeenCalled();
    });

    it('drops a headerImage on a template without an image header', async () => {
      await service.sendTemplateMessage(
        '+5215500000000',
        '+5215511111111',
        template(),
        { body: ['Ana'], headerImage: { link: 'https://cdn.example.com/a.jpg' } },
      );

      expect(sentVariables()).toEqual({ body: ['Ana'] });
    });
  });
});
