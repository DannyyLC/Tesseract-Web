import {
  BadRequestException,
  ConflictException,
  InternalServerErrorException,
} from '@nestjs/common';
import { WhatsAppTemplateDraft } from '@tesseract/types';
import { WhatsappTemplateAuthoringService } from './whatsapp-template-authoring.service';

const config = { id: 'cfg-1', provider: 'meta', phoneNumber: '+525511111111', wabaId: '123456789' };

const draft = (overrides: Partial<WhatsAppTemplateDraft> = {}): WhatsAppTemplateDraft => ({
  name: 'recordatorio_cita',
  language: 'es_MX',
  category: 'UTILITY',
  displayName: ' Recordatorio ',
  body: 'Hola {{1}}, su cita es el {{2}}.',
  variables: [
    { name: 'nombre_cliente', example: 'Ana' },
    { name: 'fecha_cita', example: 'lunes 3' },
  ],
  ...overrides,
});

describe('WhatsappTemplateAuthoringService', () => {
  let prisma: { whatsAppTemplate: { findFirst: jest.Mock; create: jest.Mock } };
  let configs: { getWhatsappConfigById: jest.Mock };
  let waba: { access: jest.Mock; createTemplate: jest.Mock };
  let logger: { error: jest.Mock };
  let service: WhatsappTemplateAuthoringService;

  beforeEach(() => {
    prisma = {
      whatsAppTemplate: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn(({ data }) => Promise.resolve({ id: 'tpl-1', ...data })),
      },
    };
    configs = { getWhatsappConfigById: jest.fn().mockResolvedValue(config) };
    waba = {
      access: jest.fn().mockResolvedValue({ provider: 'meta', wabaId: '123456789', accessToken: 'token' }),
      createTemplate: jest.fn().mockResolvedValue({ externalId: '777', status: 'PENDING', category: 'UTILITY' }),
    };
    logger = { error: jest.fn() };
    service = new WhatsappTemplateAuthoringService(
      prisma as any,
      configs as any,
      waba as any,
      logger as any,
    );
  });

  it('crea en la WABA y la guarda en revisión, activa y posicional', async () => {
    await service.create('cfg-1', draft());

    expect(waba.createTemplate).toHaveBeenCalledWith(
      expect.objectContaining({ wabaId: '123456789' }),
      {
        name: 'recordatorio_cita',
        language: 'es_MX',
        category: 'UTILITY',
        components: [
          {
            type: 'BODY',
            text: 'Hola {{1}}, su cita es el {{2}}.',
            example: { body_text: [['Ana', 'lunes 3']] },
          },
        ],
      },
    );
    const { data } = prisma.whatsAppTemplate.create.mock.calls[0][0];
    expect(data).toMatchObject({
      whatsAppConfigId: 'cfg-1',
      name: 'recordatorio_cita',
      displayName: 'Recordatorio',
      variables: { body: ['nombre_cliente', 'fecha_cita'] },
      externalId: '777',
      status: 'PENDING',
      category: 'UTILITY',
      parameterFormat: 'POSITIONAL',
      isActive: true,
    });
    expect(data.submittedAt).toBeInstanceOf(Date);
    expect(data.statusUpdatedAt).toEqual(data.submittedAt);
  });

  it('un borrador inválido no llega al proveedor', async () => {
    await expect(service.create('cfg-1', draft({ body: 'Hola {{nombre}}' }))).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(configs.getWhatsappConfigById).not.toHaveBeenCalled();
    expect(waba.createTemplate).not.toHaveBeenCalled();
  });

  it('si ya hay una con ese nombre e idioma en el número, 409 sin llamar al proveedor', async () => {
    prisma.whatsAppTemplate.findFirst.mockResolvedValue({ id: 'tpl-0' });

    await expect(service.create('cfg-1', draft())).rejects.toBeInstanceOf(ConflictException);
    expect(waba.access).not.toHaveBeenCalled();
  });

  it('si el número no es de la WABA, no crea nada', async () => {
    waba.access.mockRejectedValue(new BadRequestException('The number does not belong to that WhatsApp Business Account'));

    await expect(service.create('cfg-1', draft())).rejects.toBeInstanceOf(BadRequestException);
    expect(waba.createTemplate).not.toHaveBeenCalled();
    expect(prisma.whatsAppTemplate.create).not.toHaveBeenCalled();
  });

  it('creada en la WABA pero sin guardar: lo deja en el log y pide importar', async () => {
    prisma.whatsAppTemplate.create.mockRejectedValue(new Error('db down'));

    await expect(service.create('cfg-1', draft())).rejects.toBeInstanceOf(InternalServerErrorException);
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('id 777'));
    expect(logger.error).not.toHaveBeenCalledWith(expect.stringContaining('+525511111111'));
  });
});
