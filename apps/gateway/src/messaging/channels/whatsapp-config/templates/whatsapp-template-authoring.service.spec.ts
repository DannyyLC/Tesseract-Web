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
  let prisma: {
    whatsAppTemplate: { findFirst: jest.Mock; create: jest.Mock; findUnique: jest.Mock; update: jest.Mock };
  };
  let configs: { getWhatsappConfigById: jest.Mock };
  let waba: { access: jest.Mock; createTemplate: jest.Mock; editTemplate: jest.Mock };
  let logger: { error: jest.Mock };
  let headerImages: { assertExists: jest.Mock; signedUrl: jest.Mock };
  let service: WhatsappTemplateAuthoringService;

  beforeEach(() => {
    prisma = {
      whatsAppTemplate: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn(({ data }) => Promise.resolve({ id: 'tpl-1', ...data })),
        findUnique: jest.fn(),
        update: jest.fn(({ data }) => Promise.resolve({ id: 'tpl-1', ...data })),
      },
    };
    configs = { getWhatsappConfigById: jest.fn().mockResolvedValue(config) };
    waba = {
      access: jest.fn().mockResolvedValue({ provider: 'meta', wabaId: '123456789', accessToken: 'token' }),
      createTemplate: jest.fn().mockResolvedValue({ externalId: '777', status: 'PENDING', category: 'UTILITY' }),
      editTemplate: jest.fn().mockResolvedValue({ status: 'PENDING' }),
    };
    logger = { error: jest.fn() };
    headerImages = {
      assertExists: jest.fn().mockResolvedValue(undefined),
      signedUrl: jest.fn().mockResolvedValue('https://signed/sample.jpg'),
    };
    service = new WhatsappTemplateAuthoringService(
      prisma as any,
      configs as any,
      waba as any,
      headerImages as any,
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

  describe('edit', () => {
    const stored = {
      id: 'tpl-1',
      whatsAppConfigId: 'cfg-1',
      name: 'recordatorio_cita',
      language: 'es_MX',
      category: 'MARKETING',
      displayName: null,
      status: 'REJECTED',
      parameterFormat: 'POSITIONAL',
      unsupportedReason: null,
      externalId: '777',
      variables: { body: ['nombre_cliente', 'fecha_cita'] },
      components: [{ type: 'BODY', text: 'Hola {{1}}, el {{2}}', example: { body_text: [['Ana', 'lunes']] } }],
    };

    beforeEach(() => prisma.whatsAppTemplate.findUnique.mockResolvedValue(stored));

    it('manda los componentes nuevos y la deja en revisión, sin tocar la categoría guardada', async () => {
      await service.edit('tpl-1', draft({ category: 'UTILITY' }));

      expect(waba.editTemplate).toHaveBeenCalledWith(
        expect.objectContaining({ wabaId: '123456789' }),
        stored,
        [
          {
            type: 'BODY',
            text: 'Hola {{1}}, su cita es el {{2}}.',
            example: { body_text: [['Ana', 'lunes 3']] },
          },
        ],
      );
      const { data } = prisma.whatsAppTemplate.update.mock.calls[0][0];
      expect(data).toMatchObject({
        status: 'PENDING',
        rejectionReason: null,
        body: 'Hola {{1}}, su cita es el {{2}}.',
        variables: { body: ['nombre_cliente', 'fecha_cita'] },
      });
      expect(data).not.toHaveProperty('category');
      expect(data.statusUpdatedAt).toBeInstanceOf(Date);
    });

    it('no deja cambiar nombre ni idioma', async () => {
      await expect(service.edit('tpl-1', draft({ name: 'otro_nombre' }))).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(waba.editTemplate).not.toHaveBeenCalled();
    });

    it('una en revisión no se puede editar', async () => {
      prisma.whatsAppTemplate.findUnique.mockResolvedValue({ ...stored, status: 'PENDING' });

      await expect(service.edit('tpl-1', draft())).rejects.toThrow('(status)');
      expect(waba.access).not.toHaveBeenCalled();
    });

    it('editada en la WABA pero sin guardar: log y pide importar', async () => {
      prisma.whatsAppTemplate.update.mockRejectedValue(new Error('db down'));

      await expect(service.edit('tpl-1', draft())).rejects.toBeInstanceOf(InternalServerErrorException);
      expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('editada en la WABA'));
    });
  });

  describe('header de imagen', () => {
    const imageDraft = () => draft({ headerFormat: 'IMAGE', headerImageId: '6f1c1b1e-6c1a-4b8e-9b1d-3f2a1c0d9e8f' });

    beforeEach(() => {
      configs.getWhatsappConfigById.mockResolvedValue({ ...config, provider: 'ycloud' });
    });

    it('manda el ejemplo firmado y guarda la imagen, sin el enlace en los componentes', async () => {
      await service.create('cfg-1', imageDraft());

      expect(headerImages.assertExists).toHaveBeenCalledWith('cfg-1', '6f1c1b1e-6c1a-4b8e-9b1d-3f2a1c0d9e8f');
      expect(headerImages.signedUrl).toHaveBeenCalledWith('cfg-1', '6f1c1b1e-6c1a-4b8e-9b1d-3f2a1c0d9e8f', 900);
      const sent = waba.createTemplate.mock.calls[0][1].components;
      expect(sent[0]).toEqual({
        type: 'HEADER',
        format: 'IMAGE',
        example: { header_url: ['https://signed/sample.jpg'] },
      });

      const { data } = prisma.whatsAppTemplate.create.mock.calls[0][0];
      expect(data).toMatchObject({
        headerFormat: 'IMAGE',
        headerImageId: '6f1c1b1e-6c1a-4b8e-9b1d-3f2a1c0d9e8f',
      });
      expect(data.components[0]).toEqual({ type: 'HEADER', format: 'IMAGE' });
    });

    it('en un número de Meta no se crea: Meta pide subir el ejemplo por otro lado', async () => {
      configs.getWhatsappConfigById.mockResolvedValue(config);

      await expect(service.create('cfg-1', imageDraft())).rejects.toThrow(BadRequestException);
      expect(waba.createTemplate).not.toHaveBeenCalled();
    });

    it('una imagen que no existe se rechaza antes de llamar a la WABA', async () => {
      headerImages.assertExists.mockRejectedValue(new BadRequestException('not found'));

      await expect(service.create('cfg-1', imageDraft())).rejects.toThrow(BadRequestException);
      expect(waba.createTemplate).not.toHaveBeenCalled();
    });

    it('un header de texto guarda TEXT y ninguna imagen', async () => {
      await service.create('cfg-1', draft({ header: 'Aviso' }));

      expect(prisma.whatsAppTemplate.create.mock.calls[0][0].data).toMatchObject({
        headerFormat: 'TEXT',
        headerImageId: null,
      });
    });

    describe('setHeaderImage', () => {
      it('asigna la imagen sin pasar por la WABA', async () => {
        prisma.whatsAppTemplate.findUnique.mockResolvedValue({
          id: 'tpl-1',
          whatsAppConfigId: 'cfg-1',
          headerFormat: 'IMAGE',
        });

        await service.setHeaderImage('tpl-1', 'img-2');

        expect(headerImages.assertExists).toHaveBeenCalledWith('cfg-1', 'img-2');
        expect(prisma.whatsAppTemplate.update).toHaveBeenCalledWith({
          where: { id: 'tpl-1' },
          data: { headerImageId: 'img-2' },
        });
        expect(waba.editTemplate).not.toHaveBeenCalled();
      });

      it('rechaza una plantilla sin header de imagen', async () => {
        prisma.whatsAppTemplate.findUnique.mockResolvedValue({ id: 'tpl-1', headerFormat: 'TEXT' });

        await expect(service.setHeaderImage('tpl-1', 'img-2')).rejects.toThrow(BadRequestException);
        expect(prisma.whatsAppTemplate.update).not.toHaveBeenCalled();
      });
    });
  });
});
