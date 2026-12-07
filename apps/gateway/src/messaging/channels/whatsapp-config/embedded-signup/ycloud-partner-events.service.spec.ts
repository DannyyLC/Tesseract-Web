import { HttpStatus } from '@nestjs/common';
import * as crypto from 'crypto';
import { YCloudPartnerEventsService } from './ycloud-partner-events.service';
import { YCloudBusinessAccountUpdatedEvent } from './ycloud-partner-events';

const SECRET = 'whsec_partner';

const sign = (raw: string) => {
  const t = Math.floor(Date.now() / 1000);
  const s = crypto.createHmac('sha256', SECRET).update(`${t}.${raw}`).digest('hex');
  return `t=${t},s=${s}`;
};

const PARTNER_CUSTOMER_ID = 'test-partner-customer-id';

const partnerAdded = (
  overrides: Partial<YCloudBusinessAccountUpdatedEvent['whatsappBusinessAccount']> = {},
  createTime: string = new Date().toISOString(),
) =>
  ({
    id: 'evt-1',
    type: 'whatsapp.business_account.updated',
    createTime,
    whatsappBusinessAccount: {
      id: 'waba-1',
      updateEvent: 'PARTNER_ADDED',
      partnerCustomerId: PARTNER_CUSTOMER_ID,
      ...overrides,
    },
  }) as YCloudBusinessAccountUpdatedEvent;

const session = {
  id: 'session-1',
  organizationId: 'org-1',
  workflowId: 'wf-1',
  requestedByUserId: 'user-1',
};
const number = (phoneNumber: string) => ({
  id: `pn-${phoneNumber}`,
  phoneNumber,
  wabaId: 'waba-1',
  verifiedName: 'Acme',
});

describe('YCloudPartnerEventsService', () => {
  const sessions = {
    resolveWabaClaim: jest.fn(),
    completeSession: jest.fn(),
    hasConnectedSession: jest.fn(),
    findReconcilableSession: jest.fn(),
    isWabaTiedToAnotherOrganization: jest.fn(),
  };
  const configs = {
    getWhatsappConfigByPhoneNumber: jest.fn(),
    createRecordAndgenerateWebhookSecret: jest.fn(),
    markLinkedToWaba: jest.fn(),
    markWabaDisconnected: jest.fn(),
    updateConfig: jest.fn(),
  };
  const ycloud = { listPhoneNumbers: jest.fn() };
  const dedup = { claim: jest.fn(), release: jest.fn() };
  const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  let service: YCloudPartnerEventsService;

  const originalSecret = process.env.Y_CLOUD_PARTNER_WEBHOOK_SECRET;
  const originalCustomerId = process.env.Y_CLOUD_PARTNER_CUSTOMER_ID;

  beforeEach(() => {
    jest.resetAllMocks();
    process.env.Y_CLOUD_PARTNER_WEBHOOK_SECRET = SECRET;
    process.env.Y_CLOUD_PARTNER_CUSTOMER_ID = PARTNER_CUSTOMER_ID;
    service = new YCloudPartnerEventsService(
      sessions as any,
      configs as any,
      ycloud as any,
      dedup as any,
      logger as any,
    );
    dedup.claim.mockResolvedValue(true);
    sessions.resolveWabaClaim.mockResolvedValue({ kind: 'claimed', session });
    configs.getWhatsappConfigByPhoneNumber.mockResolvedValue(null);
    configs.createRecordAndgenerateWebhookSecret.mockImplementation((_o, _w, phone) =>
      Promise.resolve({ id: `cfg-${phone}` }),
    );
  });

  afterAll(() => {
    process.env.Y_CLOUD_PARTNER_WEBHOOK_SECRET = originalSecret;
    process.env.Y_CLOUD_PARTNER_CUSTOMER_ID = originalCustomerId;
  });

  describe('processWebhook', () => {
    it('rechaza con 401 una firma inválida, sin deduplicar ni procesar', async () => {
      const event = partnerAdded();
      const outcome = await service.processWebhook(
        Buffer.from(JSON.stringify(event)),
        't=1,s=bad',
        event,
      );

      expect(outcome.status).toBe(HttpStatus.UNAUTHORIZED);
      expect(dedup.claim).not.toHaveBeenCalled();
    });

    it('contesta duplicate sin reprocesar un evento ya reclamado', async () => {
      dedup.claim.mockResolvedValue(false);
      const event = partnerAdded();
      const raw = JSON.stringify(event);

      const outcome = await service.processWebhook(Buffer.from(raw), sign(raw), event);

      expect(outcome).toEqual({ status: HttpStatus.OK, body: { received: true, duplicate: true } });
      expect(ycloud.listPhoneNumbers).not.toHaveBeenCalled();
    });

    it('si el procesamiento falla, libera el claim y pide reintento con 500', async () => {
      ycloud.listPhoneNumbers.mockRejectedValue(new Error('YCloud caído'));
      const event = partnerAdded();
      const raw = JSON.stringify(event);

      const outcome = await service.processWebhook(Buffer.from(raw), sign(raw), event);

      expect(outcome.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
      expect(dedup.release).toHaveBeenCalledWith('ycloud-partner', 'evt-1');
    });

    it('devuelve el resultado de la acción en un evento válido', async () => {
      ycloud.listPhoneNumbers.mockResolvedValue([number('+5215511111111')]);
      const event = partnerAdded();
      const raw = JSON.stringify(event);

      const outcome = await service.processWebhook(Buffer.from(raw), sign(raw), event);

      expect(outcome.status).toBe(HttpStatus.OK);
      expect(outcome.body).toMatchObject({
        action: 'linked',
        linkedPhoneNumbers: ['+5215511111111'],
      });
    });

    it('registra el payload completo de un evento ignorado, para poder reprocesarlo', async () => {
      const event = partnerAdded({ updateEvent: 'ACCOUNT_VIOLATION' });
      const raw = JSON.stringify(event);

      await service.processWebhook(Buffer.from(raw), sign(raw), event);

      expect(logger.warn).toHaveBeenCalledWith(
        'Evento de partner de YCloud ignorado',
        expect.objectContaining({
          eventId: 'evt-1',
          reason: 'unhandled-update-event:ACCOUNT_VIOLATION',
          payload: event,
        }),
      );
    });
  });

  describe('PARTNER_ADDED', () => {
    it('da de alta cada número de la WABA en el workflow de la sesión y la cierra como CONNECTED', async () => {
      ycloud.listPhoneNumbers.mockResolvedValue([
        number('+5215511111111'),
        number('+5215522222222'),
      ]);

      const result = await service.handle(partnerAdded());

      expect(configs.createRecordAndgenerateWebhookSecret).toHaveBeenCalledWith(
        'org-1',
        'wf-1',
        '+5215511111111',
        { displayName: 'Acme' },
        { provider: 'ycloud' },
      );
      expect(configs.markLinkedToWaba).toHaveBeenCalledWith('cfg-+5215511111111', 'waba-1');
      expect(configs.markLinkedToWaba).toHaveBeenCalledWith('cfg-+5215522222222', 'waba-1');
      expect(sessions.resolveWabaClaim).toHaveBeenCalledWith('waba-1');
      expect(sessions.completeSession).toHaveBeenCalledWith('session-1', {
        status: 'CONNECTED',
        wabaId: 'waba-1',
        linkedPhoneNumbers: ['+5215511111111', '+5215522222222'],
      });
      expect(result).toMatchObject({ action: 'linked', skippedPhoneNumbers: [] });
    });

    it('reconecta un número que ya era de la organización en vez de duplicarlo', async () => {
      ycloud.listPhoneNumbers.mockResolvedValue([number('+5215511111111')]);
      configs.getWhatsappConfigByPhoneNumber.mockResolvedValue({
        id: 'cfg-old',
        organizationId: 'org-1',
        defaultWorkflowId: null,
      });

      await service.handle(partnerAdded());

      expect(configs.createRecordAndgenerateWebhookSecret).not.toHaveBeenCalled();
      expect(configs.updateConfig).toHaveBeenCalledWith('cfg-old', { workflowId: 'wf-1' });
      expect(configs.markLinkedToWaba).toHaveBeenCalledWith('cfg-old', 'waba-1');
    });

    it('no le quita a otra organización un número que ya tiene; si no queda ninguno, la sesión falla', async () => {
      ycloud.listPhoneNumbers.mockResolvedValue([number('+5215511111111')]);
      configs.getWhatsappConfigByPhoneNumber.mockResolvedValue({
        id: 'cfg-x',
        organizationId: 'org-otra',
      });

      const result = await service.handle(partnerAdded());

      expect(configs.markLinkedToWaba).not.toHaveBeenCalled();
      expect(sessions.completeSession).toHaveBeenCalledWith('session-1', {
        status: 'FAILED',
        wabaId: 'waba-1',
        error: 'phone-number-owned-by-another-organization',
      });
      expect(result).toMatchObject({ action: 'failed' });
    });

    it('lanza para reintentar si la WABA todavía no tiene números', async () => {
      ycloud.listPhoneNumbers.mockResolvedValue([]);

      await expect(service.handle(partnerAdded())).rejects.toThrow('todavía no tiene números');
      expect(sessions.completeSession).not.toHaveBeenCalled();
    });

    it('ignora un partnerCustomerId distinto al de la plataforma, sin buscar sesión', async () => {
      const result = await service.handle(partnerAdded({ partnerCustomerId: 'otro_partner' }));

      expect(result).toEqual({
        received: true,
        action: 'ignored',
        reason: 'partner-customer-id-mismatch',
      });
      expect(sessions.resolveWabaClaim).not.toHaveBeenCalled();
    });

    it('ignora el evento sin partnerCustomerId', async () => {
      const result = await service.handle(partnerAdded({ partnerCustomerId: undefined }));

      expect(result).toMatchObject({ action: 'ignored', reason: 'partner-customer-id-mismatch' });
      expect(sessions.resolveWabaClaim).not.toHaveBeenCalled();
    });

    it('si nadie reclamó aún la WABA y el evento es reciente, pide reintento', async () => {
      sessions.resolveWabaClaim.mockResolvedValue({ kind: 'unclaimed' });

      await expect(service.handle(partnerAdded())).rejects.toThrow('todavía no tiene sesión');
      expect(ycloud.listPhoneNumbers).not.toHaveBeenCalled();
    });

    it('si nadie la reclama porque otra sesión ya la cerró como CONNECTED, no pide reintento', async () => {
      sessions.resolveWabaClaim.mockResolvedValue({ kind: 'unclaimed' });
      sessions.hasConnectedSession.mockResolvedValue(true);

      const result = await service.handle(partnerAdded());

      expect(result).toEqual({ received: true, action: 'ignored', reason: 'already-linked' });
      expect(sessions.hasConnectedSession).toHaveBeenCalledWith('waba-1');
    });

    it('si nadie la reclamó y el evento es viejo, la ignora en vez de reintentar por horas', async () => {
      sessions.resolveWabaClaim.mockResolvedValue({ kind: 'unclaimed' });
      const anHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();

      const result = await service.handle(partnerAdded({}, anHourAgo));

      expect(result).toEqual({ received: true, action: 'ignored', reason: 'unclaimed-waba' });
    });

    it('si varias sesiones reclaman la WABA no la asigna y las cierra como fallidas', async () => {
      sessions.resolveWabaClaim.mockResolvedValue({ kind: 'conflict', sessionIds: ['s1', 's2'] });

      const result = await service.handle(partnerAdded());

      expect(result).toMatchObject({
        action: 'ignored',
        reason: 'waba-claimed-by-several-sessions',
      });
      expect(sessions.completeSession).toHaveBeenCalledTimes(2);
      expect(ycloud.listPhoneNumbers).not.toHaveBeenCalled();
    });

    it('si quien abrió la sesión ya no está activo, falla sin dar de alta números', async () => {
      sessions.resolveWabaClaim.mockResolvedValue({ kind: 'inactive-user', session });

      const result = await service.handle(partnerAdded());

      expect(result).toMatchObject({ action: 'failed', reason: 'requester-no-longer-active' });
      expect(ycloud.listPhoneNumbers).not.toHaveBeenCalled();
    });
  });

  describe('PARTNER_APP_INSTALLED (coexistencia)', () => {
    const appInstalled = (
      overrides: Partial<YCloudBusinessAccountUpdatedEvent['whatsappBusinessAccount']> = {},
    ) => partnerAdded({ updateEvent: 'PARTNER_APP_INSTALLED', ...overrides });

    it('da de alta los números de la WABA igual que PARTNER_ADDED', async () => {
      ycloud.listPhoneNumbers.mockResolvedValue([number('+5215511111111')]);

      const result = await service.handle(appInstalled());

      expect(result).toMatchObject({
        action: 'linked',
        sessionId: 'session-1',
        linkedPhoneNumbers: ['+5215511111111'],
      });
      expect(sessions.completeSession).toHaveBeenCalledWith(
        'session-1',
        expect.objectContaining({ status: 'CONNECTED', wabaId: 'waba-1' }),
      );
    });

    it('acepta el evento sin partnerCustomerId: lo liga el reclamo del navegador', async () => {
      ycloud.listPhoneNumbers.mockResolvedValue([number('+5215511111111')]);

      const result = await service.handle(appInstalled({ partnerCustomerId: undefined }));

      expect(result).toMatchObject({ action: 'linked' });
    });

    it('si trae un partnerCustomerId distinto, lo ignora', async () => {
      const result = await service.handle(appInstalled({ partnerCustomerId: 'otro_partner' }));

      expect(result).toMatchObject({ action: 'ignored', reason: 'partner-customer-id-mismatch' });
      expect(sessions.resolveWabaClaim).not.toHaveBeenCalled();
    });
  });

  describe('reconcileSession', () => {
    const claimedSession = { ...session, status: 'PENDING', claimedWabaId: 'waba-1' };

    beforeEach(() => {
      sessions.findReconcilableSession.mockResolvedValue(claimedSession);
      sessions.isWabaTiedToAnotherOrganization.mockResolvedValue(false);
      sessions.resolveWabaClaim.mockResolvedValue({ kind: 'claimed', session: claimedSession });
    });

    it('cierra la sesión si YCloud ya lista números para la WABA reclamada', async () => {
      ycloud.listPhoneNumbers.mockResolvedValue([number('+5215511111111')]);

      const changed = await service.reconcileSession('org-1', 'session-1', { force: true });

      expect(changed).toBe(true);
      expect(ycloud.listPhoneNumbers).toHaveBeenCalledTimes(1);
      expect(configs.createRecordAndgenerateWebhookSecret).toHaveBeenCalledWith(
        'org-1',
        'wf-1',
        '+5215511111111',
        expect.anything(),
        expect.anything(),
      );
      expect(sessions.completeSession).toHaveBeenCalledWith(
        'session-1',
        expect.objectContaining({ status: 'CONNECTED' }),
      );
    });

    it('no hace nada si YCloud todavía no lista números', async () => {
      ycloud.listPhoneNumbers.mockResolvedValue([]);

      expect(await service.reconcileSession('org-1', 'session-1', { force: true })).toBe(false);
      expect(sessions.completeSession).not.toHaveBeenCalled();
    });

    it('no reconcilia una WABA ligada a otra organización, sin consultar YCloud', async () => {
      sessions.isWabaTiedToAnotherOrganization.mockResolvedValue(true);

      expect(await service.reconcileSession('org-1', 'session-1', { force: true })).toBe(false);
      expect(ycloud.listPhoneNumbers).not.toHaveBeenCalled();
    });

    it('deja al webhook un reclamo en conflicto', async () => {
      sessions.resolveWabaClaim.mockResolvedValue({ kind: 'conflict', sessionIds: ['s1', 's2'] });

      expect(await service.reconcileSession('org-1', 'session-1', { force: true })).toBe(false);
      expect(ycloud.listPhoneNumbers).not.toHaveBeenCalled();
      expect(sessions.completeSession).not.toHaveBeenCalled();
    });

    it('no hace nada con una sesión sin reclamo, cerrada o ajena', async () => {
      sessions.findReconcilableSession.mockResolvedValue(null);

      expect(await service.reconcileSession('org-1', 'session-1', { force: true })).toBe(false);
      expect(ycloud.listPhoneNumbers).not.toHaveBeenCalled();
    });

    it('sin force, consulta YCloud como mucho una vez por intervalo', async () => {
      ycloud.listPhoneNumbers.mockResolvedValue([]);

      await service.reconcileSession('org-1', 'session-1');
      await service.reconcileSession('org-1', 'session-1');

      expect(ycloud.listPhoneNumbers).toHaveBeenCalledTimes(1);
    });

    it('nunca lanza: si YCloud falla devuelve false', async () => {
      ycloud.listPhoneNumbers.mockRejectedValue(new Error('YCloud caído'));

      await expect(
        service.reconcileSession('org-1', 'session-1', { force: true }),
      ).resolves.toBe(false);
    });
  });

  describe('otros updateEvent', () => {
    it.each(['PARTNER_REMOVED', 'PARTNER_APP_UNINSTALLED'])(
      '%s marca desconectados los números de la WABA',
      async (updateEvent) => {
        configs.markWabaDisconnected.mockResolvedValue(2);

        const result = await service.handle(partnerAdded({ updateEvent }));

        expect(configs.markWabaDisconnected).toHaveBeenCalledWith(
          'waba-1',
          expect.stringContaining(updateEvent),
        );
        expect(result).toEqual({
          received: true,
          action: 'unlinked',
          wabaId: 'waba-1',
          affectedConfigs: 2,
        });
      },
    );

    it('acusa e ignora los que no atiende', async () => {
      const result = await service.handle(partnerAdded({ updateEvent: 'ACCOUNT_VIOLATION' }));

      expect(result).toEqual({
        received: true,
        action: 'ignored',
        reason: 'unhandled-update-event:ACCOUNT_VIOLATION',
      });
    });
  });
});
