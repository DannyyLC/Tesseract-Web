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

const SELECTED = '+5215511111111';
const OTHER = '+5215522222222';

const session = {
  id: 'session-1',
  organizationId: 'org-1',
  workflowId: 'wf-1',
  requestedByUserId: 'user-1',
  // El número que el cliente eligió en la ventana de Meta.
  claimedPhoneNumberId: `pn-${SELECTED}`,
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
    isWabaKnownToOrganization: jest.fn(),
  };
  const configs = {
    getWhatsappConfigByPhoneNumber: jest.fn(),
    createRecordAndgenerateWebhookSecret: jest.fn(),
    markLinkedToWaba: jest.fn(),
    markWabaDisconnected: jest.fn(),
    updateConfig: jest.fn(),
    getNumberQuota: jest.fn(),
    findDeletedInOrganization: jest.fn(),
    restoreRecord: jest.fn(),
  };
  const ycloud = { listPhoneNumbers: jest.fn() };
  const dedup = { claim: jest.fn(), release: jest.fn() };
  const audit = { recordSystem: jest.fn() };
  const templateEvents = { processYCloudEvent: jest.fn() };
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
      audit as any,
      templateEvents as any,
      logger as any,
    );
    dedup.claim.mockResolvedValue(true);
    sessions.resolveWabaClaim.mockResolvedValue({ kind: 'claimed', session });
    configs.getWhatsappConfigByPhoneNumber.mockResolvedValue(null);
    configs.getNumberQuota.mockResolvedValue({ used: 0, limit: 1, disconnected: 0 });
    configs.findDeletedInOrganization.mockResolvedValue(null);
    configs.createRecordAndgenerateWebhookSecret.mockImplementation((_o, _w, phone) =>
      Promise.resolve({ id: `cfg-${phone}` }),
    );
  });

  afterAll(() => {
    process.env.Y_CLOUD_PARTNER_WEBHOOK_SECRET = originalSecret;
    process.env.Y_CLOUD_PARTNER_CUSTOMER_ID = originalCustomerId;
  });

  describe('eventos de plantilla', () => {
    const reviewed = {
      id: 'evt-tpl-1',
      type: 'whatsapp.template.reviewed',
      whatsappTemplate: { wabaId: '123456789', name: 'recordatorio', language: 'es', status: 'APPROVED' },
    };

    it('con firma válida los deduplica por id y los manda al servicio de plantillas', async () => {
      dedup.claim.mockResolvedValue(true);
      templateEvents.processYCloudEvent.mockResolvedValue({ action: 'updated', templates: 1, changed: 1 });
      const raw = JSON.stringify(reviewed);

      const outcome = await service.processWebhook(Buffer.from(raw), sign(raw), reviewed);

      expect(dedup.claim).toHaveBeenCalledWith('ycloud-partner', 'evt-tpl-1', 'whatsapp.template.reviewed');
      expect(templateEvents.processYCloudEvent).toHaveBeenCalledWith(reviewed);
      expect(outcome.status).toBe(HttpStatus.OK);
    });

    it('sin firma válida no se procesan', async () => {
      const outcome = await service.processWebhook(Buffer.from('{}'), 't=1,s=bad', reviewed);

      expect(outcome.status).toBe(HttpStatus.UNAUTHORIZED);
      expect(templateEvents.processYCloudEvent).not.toHaveBeenCalled();
    });

    it('si falla, libera el claim y pide reintento', async () => {
      dedup.claim.mockResolvedValue(true);
      templateEvents.processYCloudEvent.mockRejectedValue(new Error('db'));
      const raw = JSON.stringify(reviewed);

      const outcome = await service.processWebhook(Buffer.from(raw), sign(raw), reviewed);

      expect(outcome.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
      expect(dedup.release).toHaveBeenCalledWith('ycloud-partner', 'evt-tpl-1');
    });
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
      ycloud.listPhoneNumbers.mockResolvedValue([number(SELECTED)]);
      const event = partnerAdded();
      const raw = JSON.stringify(event);

      const outcome = await service.processWebhook(Buffer.from(raw), sign(raw), event);

      expect(outcome.status).toBe(HttpStatus.OK);
      expect(outcome.body).toMatchObject({ action: 'linked', phoneNumber: SELECTED });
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
    it('da de alta solo el número elegido, aprobado, en el workflow de la sesión', async () => {
      ycloud.listPhoneNumbers.mockResolvedValue([number(OTHER), number(SELECTED)]);

      const result = await service.handle(partnerAdded());

      expect(configs.createRecordAndgenerateWebhookSecret).toHaveBeenCalledTimes(1);
      expect(configs.createRecordAndgenerateWebhookSecret).toHaveBeenCalledWith(
        'org-1',
        'wf-1',
        SELECTED,
        { displayName: 'Acme' },
        { provider: 'ycloud' },
        true,
      );
      expect(configs.markLinkedToWaba).toHaveBeenCalledWith(`cfg-${SELECTED}`, 'waba-1');
      expect(sessions.completeSession).toHaveBeenCalledWith('session-1', {
        status: 'CONNECTED',
        wabaId: 'waba-1',
        linkedPhoneNumbers: [SELECTED],
      });
      expect(result).toMatchObject({ action: 'linked', link: 'created' });
    });

    it('lo registra en la bitácora como acción del sistema', async () => {
      ycloud.listPhoneNumbers.mockResolvedValue([number(SELECTED)]);

      await service.handle(partnerAdded());

      expect(audit.recordSystem).toHaveBeenCalledWith({
        organizationId: 'org-1',
        action: 'create',
        resource: 'whatsapp-config',
        resourceId: `cfg-${SELECTED}`,
        success: true,
        metadata: expect.objectContaining({
          sessionId: 'session-1',
          requestedByUserId: 'user-1',
          wabaId: 'waba-1',
        }),
      });
    });

    it('lanza para reintentar si YCloud todavía no lista el número elegido', async () => {
      ycloud.listPhoneNumbers.mockResolvedValue([number(OTHER)]);

      await expect(service.handle(partnerAdded())).rejects.toThrow('número elegido');
      expect(configs.createRecordAndgenerateWebhookSecret).not.toHaveBeenCalled();
      expect(sessions.completeSession).not.toHaveBeenCalled();
    });

    it('falla una sesión sin número elegido', async () => {
      sessions.resolveWabaClaim.mockResolvedValue({
        kind: 'claimed',
        session: { ...session, claimedPhoneNumberId: null },
      });

      const result = await service.handle(partnerAdded());

      expect(result).toMatchObject({ action: 'failed', reason: 'missing-phone-number-id' });
      expect(ycloud.listPhoneNumbers).not.toHaveBeenCalled();
    });

    it('reconecta un número que ya era de la organización sin moverlo de workflow ni ocupar lugar', async () => {
      ycloud.listPhoneNumbers.mockResolvedValue([number(SELECTED)]);
      configs.getWhatsappConfigByPhoneNumber.mockResolvedValue({
        id: 'cfg-old',
        organizationId: 'org-1',
        defaultWorkflowId: 'wf-otro',
      });
      configs.getNumberQuota.mockResolvedValue({ used: 1, limit: 1, disconnected: 1 });

      const result = await service.handle(partnerAdded());

      expect(configs.createRecordAndgenerateWebhookSecret).not.toHaveBeenCalled();
      expect(configs.updateConfig).not.toHaveBeenCalled();
      expect(configs.markLinkedToWaba).toHaveBeenCalledWith('cfg-old', 'waba-1');
      expect(result).toMatchObject({ action: 'linked', link: 'reconnected' });
    });

    it('a un número de la organización sin workflow le asigna el de la sesión', async () => {
      ycloud.listPhoneNumbers.mockResolvedValue([number(SELECTED)]);
      configs.getWhatsappConfigByPhoneNumber.mockResolvedValue({
        id: 'cfg-old',
        organizationId: 'org-1',
        defaultWorkflowId: null,
      });

      await service.handle(partnerAdded());

      expect(configs.updateConfig).toHaveBeenCalledWith('cfg-old', { workflowId: 'wf-1' });
    });

    it('restaura el número si la misma organización lo había borrado', async () => {
      ycloud.listPhoneNumbers.mockResolvedValue([number(SELECTED)]);
      configs.findDeletedInOrganization.mockResolvedValue({ id: 'cfg-borrado' });

      const result = await service.handle(partnerAdded());

      expect(configs.findDeletedInOrganization).toHaveBeenCalledWith('org-1', SELECTED);
      expect(configs.restoreRecord).toHaveBeenCalledWith('cfg-borrado', {
        workflowId: 'wf-1',
        approved: true,
        presentation: { displayName: 'Acme' },
      });
      expect(configs.createRecordAndgenerateWebhookSecret).not.toHaveBeenCalled();
      expect(configs.markLinkedToWaba).toHaveBeenCalledWith('cfg-borrado', 'waba-1');
      expect(result).toMatchObject({ action: 'linked', link: 'restored' });
    });

    it('con el tope de números lleno no crea ni restaura, y la sesión falla con motivo público', async () => {
      ycloud.listPhoneNumbers.mockResolvedValue([number(SELECTED)]);
      configs.getNumberQuota.mockResolvedValue({ used: 1, limit: 1, disconnected: 0 });

      const result = await service.handle(partnerAdded());

      expect(configs.createRecordAndgenerateWebhookSecret).not.toHaveBeenCalled();
      expect(configs.restoreRecord).not.toHaveBeenCalled();
      expect(sessions.completeSession).toHaveBeenCalledWith('session-1', {
        status: 'FAILED',
        wabaId: 'waba-1',
        error: 'number-limit-reached',
      });
      expect(result).toMatchObject({ action: 'failed', reason: 'number-limit-reached' });
    });

    it('sin tope (-1) da de alta aunque haya muchos números', async () => {
      ycloud.listPhoneNumbers.mockResolvedValue([number(SELECTED)]);
      configs.getNumberQuota.mockResolvedValue({ used: 50, limit: -1, disconnected: 0 });

      expect(await service.handle(partnerAdded())).toMatchObject({ action: 'linked' });
    });

    it('no le quita a otra organización un número que ya tiene, y lo deja en la bitácora', async () => {
      ycloud.listPhoneNumbers.mockResolvedValue([number(SELECTED)]);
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
      expect(audit.recordSystem).toHaveBeenCalledWith(
        expect.objectContaining({
          organizationId: 'org-1',
          success: false,
          errorMessage: 'phone-number-owned-by-another-organization',
        }),
      );
      expect(result).toMatchObject({ action: 'failed' });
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
      sessions.resolveWabaClaim.mockResolvedValue({
        kind: 'conflict',
        sessions: [
          { ...session, id: 's1' },
          { ...session, id: 's2', organizationId: 'org-2' },
        ],
      });

      const result = await service.handle(partnerAdded());

      expect(result).toMatchObject({
        action: 'ignored',
        reason: 'waba-claimed-by-several-sessions',
      });
      expect(sessions.completeSession).toHaveBeenCalledTimes(2);
      expect(audit.recordSystem).toHaveBeenCalledWith(
        expect.objectContaining({ organizationId: 'org-2', success: false }),
      );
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

    it('da de alta el número elegido igual que PARTNER_ADDED', async () => {
      ycloud.listPhoneNumbers.mockResolvedValue([number(SELECTED)]);

      const result = await service.handle(appInstalled());

      expect(result).toMatchObject({
        action: 'linked',
        sessionId: 'session-1',
        phoneNumber: SELECTED,
      });
      expect(sessions.completeSession).toHaveBeenCalledWith(
        'session-1',
        expect.objectContaining({ status: 'CONNECTED', wabaId: 'waba-1' }),
      );
    });

    it('acepta el evento sin partnerCustomerId: lo liga el reclamo del navegador', async () => {
      ycloud.listPhoneNumbers.mockResolvedValue([number(SELECTED)]);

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
      sessions.isWabaKnownToOrganization.mockResolvedValue(true);
      sessions.resolveWabaClaim.mockResolvedValue({ kind: 'claimed', session: claimedSession });
    });

    it('cierra la sesión si la WABA ya es de la organización y YCloud lista el número', async () => {
      ycloud.listPhoneNumbers.mockResolvedValue([number(SELECTED)]);
      configs.getWhatsappConfigByPhoneNumber.mockResolvedValue({
        id: 'cfg-old',
        organizationId: 'org-1',
        defaultWorkflowId: 'wf-1',
      });

      const changed = await service.reconcileSession('org-1', 'session-1', { force: true });

      expect(changed).toBe(true);
      expect(ycloud.listPhoneNumbers).toHaveBeenCalledTimes(1);
      expect(sessions.isWabaKnownToOrganization).toHaveBeenCalledWith('waba-1', 'org-1', [
        SELECTED,
      ]);
      expect(configs.markLinkedToWaba).toHaveBeenCalledWith('cfg-old', 'waba-1');
      expect(sessions.completeSession).toHaveBeenCalledWith(
        'session-1',
        expect.objectContaining({ status: 'CONNECTED' }),
      );
    });

    it('con una WABA que no es de la organización espera el webhook: no da de alta ni revela nada', async () => {
      ycloud.listPhoneNumbers.mockResolvedValue([number(SELECTED)]);
      sessions.isWabaKnownToOrganization.mockResolvedValue(false);
      configs.getWhatsappConfigByPhoneNumber.mockResolvedValue({
        id: 'cfg-x',
        organizationId: 'org-otra',
      });

      expect(await service.reconcileSession('org-1', 'session-1', { force: true })).toBe(false);
      expect(configs.getWhatsappConfigByPhoneNumber).not.toHaveBeenCalled();
      expect(configs.createRecordAndgenerateWebhookSecret).not.toHaveBeenCalled();
      expect(sessions.completeSession).not.toHaveBeenCalled();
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
      sessions.resolveWabaClaim.mockResolvedValue({
        kind: 'conflict',
        sessions: [
          { ...session, id: 's1' },
          { ...session, id: 's2' },
        ],
      });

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
      '%s marca desconectados los números de la WABA y lo deja en la bitácora',
      async (updateEvent) => {
        configs.markWabaDisconnected.mockResolvedValue([
          { id: 'cfg-1', organizationId: 'org-1', phoneNumber: SELECTED },
          { id: 'cfg-2', organizationId: 'org-1', phoneNumber: OTHER },
        ]);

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
        expect(audit.recordSystem).toHaveBeenCalledTimes(2);
        expect(audit.recordSystem).toHaveBeenCalledWith(
          expect.objectContaining({
            organizationId: 'org-1',
            action: 'disconnect',
            resource: 'whatsapp-config',
            resourceId: 'cfg-1',
          }),
        );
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
