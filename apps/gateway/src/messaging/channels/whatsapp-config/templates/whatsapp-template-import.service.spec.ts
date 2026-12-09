import { BadGatewayException, BadRequestException } from '@nestjs/common';
import { AxiosError, AxiosHeaders } from 'axios';
import { WhatsappTemplateImportService } from './whatsapp-template-import.service';

const metaConfig = {
  id: 'cfg-meta',
  provider: 'meta',
  phoneNumber: '+525511111111',
  wabaId: '123456789',
  sessionData: { phoneNumberId: 'pn-1', accessToken: 'cipher' },
};

const ycloudConfig = { ...metaConfig, id: 'cfg-yc', provider: 'ycloud', sessionData: null };

const approved = (name: string) => ({
  id: `meta-${name}`,
  name,
  language: 'es_MX',
  status: 'APPROVED',
  category: 'UTILITY',
  components: [{ type: 'BODY', text: 'Hola {{1}}' }],
});

describe('WhatsappTemplateImportService', () => {
  let prisma: {
    whatsAppTemplate: { findMany: jest.Mock; create: jest.Mock; update: jest.Mock; updateMany: jest.Mock };
    $transaction: jest.Mock;
  };
  let configs: { getWhatsappConfigById: jest.Mock; decryptSessionData: jest.Mock };
  let metaGraph: { listTemplates: jest.Mock; listPhoneNumberIds: jest.Mock };
  let ycloud: { listTemplates: jest.Mock; listPhoneNumbers: jest.Mock };
  let service: WhatsappTemplateImportService;

  beforeEach(() => {
    prisma = {
      whatsAppTemplate: {
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn((args) => ({ op: 'create', args })),
        update: jest.fn((args) => ({ op: 'update', args })),
        updateMany: jest.fn((args) => ({ op: 'updateMany', args })),
      },
      $transaction: jest.fn().mockResolvedValue([]),
    };
    configs = {
      getWhatsappConfigById: jest.fn().mockResolvedValue(metaConfig),
      decryptSessionData: jest.fn().mockResolvedValue({ phoneNumberId: 'pn-1', accessToken: 'token' }),
    };
    metaGraph = {
      listPhoneNumberIds: jest.fn().mockResolvedValue(['pn-1', 'pn-2']),
      listTemplates: jest.fn().mockResolvedValue([approved('recordatorio')]),
    };
    ycloud = {
      listPhoneNumbers: jest.fn().mockResolvedValue([{ phoneNumber: '+525511111111', wabaId: '123456789' }]),
      listTemplates: jest.fn().mockResolvedValue([approved('recordatorio')]),
    };
    const logger = { info: jest.fn(), error: jest.fn(), warn: jest.fn() };
    service = new WhatsappTemplateImportService(
      prisma as any,
      configs as any,
      metaGraph as any,
      ycloud as any,
      logger as any,
    );
  });

  it('Meta: consulta con el token del número y guarda en una transacción', async () => {
    prisma.whatsAppTemplate.findMany.mockResolvedValue([
      { id: 'old', name: 'vieja', language: 'es_MX', variables: {}, isActive: true, parameterFormat: null },
    ]);

    const summary = await service.importTemplates('cfg-meta');

    expect(metaGraph.listPhoneNumberIds).toHaveBeenCalledWith('123456789', 'token');
    expect(metaGraph.listTemplates).toHaveBeenCalledWith('123456789', 'token');
    expect(ycloud.listTemplates).not.toHaveBeenCalled();
    expect(prisma.whatsAppTemplate.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        name: 'recordatorio',
        whatsAppConfigId: 'cfg-meta',
        isActive: true,
        externalId: 'meta-recordatorio',
      }),
    });
    // Desactivar se acota al número: un id de otra config nunca se toca.
    expect(prisma.whatsAppTemplate.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['old'] }, whatsAppConfigId: 'cfg-meta' },
      data: { isActive: false },
    });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(summary).toMatchObject({
      total: 1,
      created: [{ name: 'recordatorio', language: 'es_MX' }],
      deactivated: [{ name: 'vieja', language: 'es_MX' }],
    });
  });

  it('YCloud: confirma el número en la WABA y trae sus plantillas', async () => {
    configs.getWhatsappConfigById.mockResolvedValue(ycloudConfig);

    await service.importTemplates('cfg-yc');

    expect(ycloud.listPhoneNumbers).toHaveBeenCalledWith('123456789');
    expect(ycloud.listTemplates).toHaveBeenCalledWith('123456789');
    expect(metaGraph.listTemplates).not.toHaveBeenCalled();
    expect(configs.decryptSessionData).not.toHaveBeenCalled();
  });

  it('sin wabaId no consulta a nadie', async () => {
    configs.getWhatsappConfigById.mockResolvedValue({ ...metaConfig, wabaId: null });

    await expect(service.importTemplates('cfg-meta')).rejects.toBeInstanceOf(BadRequestException);
    expect(metaGraph.listTemplates).not.toHaveBeenCalled();
  });

  it('un wabaId que no es numérico no llega a la URL', async () => {
    configs.getWhatsappConfigById.mockResolvedValue({ ...metaConfig, wabaId: '../me' });

    await expect(service.importTemplates('cfg-meta')).rejects.toBeInstanceOf(BadRequestException);
    expect(metaGraph.listPhoneNumberIds).not.toHaveBeenCalled();
  });

  it('Meta: si el número no es de esa WABA, no trae plantillas ni escribe', async () => {
    metaGraph.listPhoneNumberIds.mockResolvedValue(['otro']);

    await expect(service.importTemplates('cfg-meta')).rejects.toThrow(
      'The number does not belong to that WhatsApp Business Account',
    );
    expect(metaGraph.listTemplates).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('YCloud: si el número no es de esa WABA, no trae plantillas', async () => {
    configs.getWhatsappConfigById.mockResolvedValue(ycloudConfig);
    ycloud.listPhoneNumbers.mockResolvedValue([{ phoneNumber: '+529999999999', wabaId: '123456789' }]);

    await expect(service.importTemplates('cfg-yc')).rejects.toBeInstanceOf(BadRequestException);
    expect(ycloud.listTemplates).not.toHaveBeenCalled();
  });

  it('una WABA sin plantillas no desactiva nada', async () => {
    metaGraph.listTemplates.mockResolvedValue([]);

    await expect(service.importTemplates('cfg-meta')).rejects.toThrow(
      'The WhatsApp Business Account returned no templates',
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('el rechazo del proveedor llega como 502 con su mensaje, sin escribir nada', async () => {
    const error = new AxiosError('Request failed', '400', undefined, undefined, {
      status: 400,
      statusText: 'Bad Request',
      headers: {},
      config: { headers: new AxiosHeaders() },
      data: { error: { message: '(#200) Permissions error' } },
    });
    metaGraph.listTemplates.mockRejectedValue(error);

    const promise = service.importTemplates('cfg-meta');
    await expect(promise).rejects.toBeInstanceOf(BadGatewayException);
    await expect(promise).rejects.toThrow('meta rejected the request: (#200) Permissions error');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
