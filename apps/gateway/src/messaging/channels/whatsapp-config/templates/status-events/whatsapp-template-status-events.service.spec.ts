import { HttpStatus } from '@nestjs/common';
import * as crypto from 'crypto';
import { WhatsappTemplateStatusEventsService } from './whatsapp-template-status-events.service';
import { TemplateStatusEvent } from './template-status-event';

const APP_SECRET = 'app-secret';
const OCCURRED = new Date('2026-12-09T12:00:00Z');

const statusEvent = (overrides: Partial<Extract<TemplateStatusEvent, { kind: 'status' }>> = {}) =>
  ({
    provider: 'meta',
    wabaId: '123456789',
    externalId: '777',
    name: 'recordatorio',
    language: 'es_MX',
    occurredAt: OCCURRED,
    kind: 'status',
    providerEvent: 'APPROVED',
    status: 'APPROVED',
    rejectionReason: null,
    category: 'UTILITY',
    ...overrides,
  }) as TemplateStatusEvent;

const config = {
  id: 'cfg-1',
  phoneNumber: '+525511111111',
  displayName: 'Ventas',
  organization: { name: 'Org' },
};

describe('WhatsappTemplateStatusEventsService', () => {
  let prisma: {
    whatsAppConfig: { findMany: jest.Mock };
    whatsAppTemplate: { findMany: jest.Mock; update: jest.Mock; updateMany: jest.Mock };
    $transaction: jest.Mock;
  };
  let configs: { decryptSessionData: jest.Mock };
  let dedup: { claim: jest.Mock; release: jest.Mock };
  let email: { sendWhatsappTemplateStatusAlert: jest.Mock };
  let service: WhatsappTemplateStatusEventsService;
  const originalSupport = process.env.SUPPORT_EMAIL_TO;

  beforeEach(() => {
    process.env.SUPPORT_EMAIL_TO = 'equipo@example.com';
    prisma = {
      whatsAppConfig: { findMany: jest.fn().mockResolvedValue([config]) },
      whatsAppTemplate: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'tpl-1', whatsAppConfigId: 'cfg-1', status: 'PENDING', statusUpdatedAt: null },
        ]),
        update: jest.fn((args) => ({ op: 'update', args })),
        updateMany: jest.fn(),
      },
      $transaction: jest.fn().mockResolvedValue([]),
    };
    configs = { decryptSessionData: jest.fn().mockResolvedValue({ appSecret: APP_SECRET }) };
    dedup = { claim: jest.fn().mockResolvedValue(true), release: jest.fn() };
    email = { sendWhatsappTemplateStatusAlert: jest.fn() };
    const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    service = new WhatsappTemplateStatusEventsService(
      prisma as any,
      configs as any,
      dedup as any,
      email as any,
      logger as any,
    );
  });

  afterAll(() => {
    process.env.SUPPORT_EMAIL_TO = originalSupport;
  });

  describe('apply', () => {
    it('busca la plantilla en los números de esa WABA y proveedor, por id o nombre + idioma', async () => {
      await service.apply(statusEvent());

      expect(prisma.whatsAppConfig.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { wabaId: '123456789', provider: 'meta', deletedAt: null } }),
      );
      expect(prisma.whatsAppTemplate.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            whatsAppConfigId: { in: ['cfg-1'] },
            OR: [{ externalId: '777' }, { name: 'recordatorio', language: 'es_MX' }],
          },
        }),
      );
    });

    it('cambia el estado con la hora del proveedor y no avisa si queda aprobada', async () => {
      const result = await service.apply(statusEvent());

      expect(prisma.whatsAppTemplate.update).toHaveBeenCalledWith({
        where: { id: 'tpl-1' },
        data: expect.objectContaining({
          status: 'APPROVED',
          rejectionReason: null,
          statusUpdatedAt: OCCURRED,
        }),
      });
      expect(result).toEqual({ action: 'updated', templates: 1, changed: 1 });
      expect(email.sendWhatsappTemplateStatusAlert).not.toHaveBeenCalled();
    });

    it('rechazada: guarda el motivo y avisa al equipo con el número', async () => {
      await service.apply(
        statusEvent({ status: 'REJECTED', providerEvent: 'REJECTED', rejectionReason: 'INVALID_FORMAT' }),
      );

      expect(email.sendWhatsappTemplateStatusAlert).toHaveBeenCalledWith(
        'equipo@example.com',
        expect.objectContaining({
          templateName: 'recordatorio',
          status: 'REJECTED',
          previousStatus: 'PENDING',
          reason: 'INVALID_FORMAT',
          numbers: [{ organization: 'Org', number: expect.stringContaining('Ventas') }],
        }),
      );
    });

    it('el mismo evento otra vez no vuelve a avisar ni mueve statusUpdatedAt', async () => {
      prisma.whatsAppTemplate.findMany.mockResolvedValue([
        { id: 'tpl-1', whatsAppConfigId: 'cfg-1', status: 'REJECTED', statusUpdatedAt: OCCURRED },
      ]);

      const result = await service.apply(statusEvent({ status: 'REJECTED' }));

      expect(result).toMatchObject({ changed: 0 });
      expect(prisma.whatsAppTemplate.update.mock.calls[0][0].data.statusUpdatedAt).toBeUndefined();
      expect(email.sendWhatsappTemplateStatusAlert).not.toHaveBeenCalled();
    });

    it('un evento más viejo que el último cambio guardado se descarta', async () => {
      prisma.whatsAppTemplate.findMany.mockResolvedValue([
        { id: 'tpl-1', whatsAppConfigId: 'cfg-1', status: 'APPROVED', statusUpdatedAt: new Date('2026-12-10') },
      ]);

      const result = await service.apply(statusEvent({ status: 'PENDING' }));

      expect(result).toEqual({ action: 'ignored', reason: 'stale-event' });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('WABA o plantilla desconocidas no escriben nada', async () => {
      prisma.whatsAppTemplate.findMany.mockResolvedValue([]);
      await expect(service.apply(statusEvent())).resolves.toEqual({
        action: 'ignored',
        reason: 'unknown-template',
      });
      prisma.whatsAppConfig.findMany.mockResolvedValue([]);
      await expect(service.apply(statusEvent())).resolves.toEqual({
        action: 'ignored',
        reason: 'unknown-waba',
      });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('cambio de categoría: todas las filas, sin tocar el estado', async () => {
      await service.apply({
        ...statusEvent(),
        kind: 'category',
        providerEvent: 'CATEGORY_UPDATED',
        category: 'MARKETING',
      });

      expect(prisma.whatsAppTemplate.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ['tpl-1'] } },
        data: { category: 'MARKETING', syncedAt: expect.any(Date) },
      });
      expect(prisma.whatsAppTemplate.update).not.toHaveBeenCalled();
    });
  });

  describe('processMetaWebhook', () => {
    const payload = {
      object: 'whatsapp_business_account',
      entry: [
        {
          id: '123456789',
          time: 1765281600,
          changes: [
            {
              field: 'message_template_status_update',
              value: {
                event: 'APPROVED',
                message_template_id: 777,
                message_template_name: 'recordatorio',
                message_template_language: 'es_MX',
                reason: 'NONE',
              },
            },
          ],
        },
      ],
    };
    const raw = Buffer.from(JSON.stringify(payload));
    const signature = `sha256=${crypto.createHmac('sha256', APP_SECRET).update(raw).digest('hex')}`;

    it('valida la firma con el app secret de los números de la WABA y aplica', async () => {
      const outcome = await service.processMetaWebhook(raw, signature, payload);

      expect(outcome.status).toBe(HttpStatus.OK);
      expect(dedup.claim).toHaveBeenCalledTimes(1);
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    });

    it('firma inválida: 401 sin deduplicar ni escribir', async () => {
      const outcome = await service.processMetaWebhook(raw, 'sha256=00', payload);

      expect(outcome.status).toBe(HttpStatus.UNAUTHORIZED);
      expect(dedup.claim).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('una WABA sin números meta no puede validar la firma', async () => {
      prisma.whatsAppConfig.findMany.mockResolvedValue([]);

      const outcome = await service.processMetaWebhook(raw, signature, payload);

      expect(outcome.status).toBe(HttpStatus.UNAUTHORIZED);
    });

    it('duplicado: no se vuelve a aplicar', async () => {
      dedup.claim.mockResolvedValue(false);

      const outcome = await service.processMetaWebhook(raw, signature, payload);

      expect(outcome.body.results).toEqual([{ action: 'ignored', reason: 'duplicate' }]);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('si falla al aplicar, libera el claim y pide reintento', async () => {
      prisma.$transaction.mockRejectedValue(new Error('db'));

      const outcome = await service.processMetaWebhook(raw, signature, payload);

      expect(outcome.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
      expect(dedup.release).toHaveBeenCalledWith('meta', dedup.claim.mock.calls[0][1]);
    });
  });
});
