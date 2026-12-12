import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { WhatsappConfigAdminController } from './whatsapp-config.admin.controller';
import { WhatsappConfigService } from '../../whatsapp-config.service';
import { WorkflowsService } from '@/automation/workflows/workflows.service';
import { WhatsappTemplateImportService } from '../../templates/whatsapp-template-import.service';
import { WhatsappTemplateAuthoringService } from '../../templates/whatsapp-template-authoring.service';
import { TemplateHeaderImageService } from '../../templates/template-header-image.service';

describe('WhatsappConfigAdminController', () => {
  let controller: WhatsappConfigAdminController;

  const mockWhatsappConfigService = {
    getConfigsByOrganization: jest.fn(),
    getWhatsappConfigByPhoneNumber: jest.fn(),
    isPhoneNumberTaken: jest.fn(),
    createRecordAndgenerateWebhookSecret: jest.fn(),
    findDeletedInOrganization: jest.fn(),
    restoreRecord: jest.fn(),
    getWhatsappConfigById: jest.fn(),
    updateConfig: jest.fn(),
    deleteRecord: jest.fn(),
    updateIsActive: jest.fn(),
    listTemplates: jest.fn(),
    createTemplate: jest.fn(),
    updateTemplate: jest.fn(),
    deleteTemplate: jest.fn(),
    getTemplate: jest.fn(),
    getTemplateStatusCounts: jest.fn(),
  };

  const mockWorkflowsService = {
    getRoutingState: jest.fn(),
  };

  const mockTemplateImportService = {
    importTemplates: jest.fn(),
    refreshStatuses: jest.fn(),
  };

  const mockTemplateAuthoringService = {
    create: jest.fn(),
    edit: jest.fn(),
    setHeaderImage: jest.fn(),
  };

  const mockTemplateHeaderImages = {
    store: jest.fn(),
    stream: jest.fn(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [WhatsappConfigAdminController],
      providers: [
        { provide: WhatsappConfigService, useValue: mockWhatsappConfigService },
        { provide: WorkflowsService, useValue: mockWorkflowsService },
        { provide: WhatsappTemplateImportService, useValue: mockTemplateImportService },
        { provide: WhatsappTemplateAuthoringService, useValue: mockTemplateAuthoringService },
        { provide: TemplateHeaderImageService, useValue: mockTemplateHeaderImages },
      ],
    }).compile();

    controller = module.get(WhatsappConfigAdminController);
    jest.clearAllMocks();
    mockWhatsappConfigService.findDeletedInOrganization.mockResolvedValue(null);
    mockWhatsappConfigService.getTemplateStatusCounts.mockResolvedValue(new Map());
  });

  describe('importTemplates', () => {
    it('importa las plantillas de un número de esta organización', async () => {
      mockWhatsappConfigService.getWhatsappConfigById.mockResolvedValue({ id: 'c-1', organizationId: 'org-1' });
      mockTemplateImportService.importTemplates.mockResolvedValue({ total: 2 });

      const res = await controller.importTemplates('org-1', 'c-1');

      expect(mockTemplateImportService.importTemplates).toHaveBeenCalledWith('c-1');
      expect(res.data).toEqual({ total: 2 });
    });

    it('no importa en un número de otra organización', async () => {
      mockWhatsappConfigService.getWhatsappConfigById.mockResolvedValue({ id: 'c-1', organizationId: 'org-2' });

      await expect(controller.importTemplates('org-1', 'c-1')).rejects.toBeInstanceOf(NotFoundException);
      expect(mockTemplateImportService.importTemplates).not.toHaveBeenCalled();
    });
  });

  describe('createRemoteTemplate', () => {
    const dto = {
      name: 'recordatorio',
      language: 'es_MX',
      category: 'UTILITY' as const,
      body: 'Hola {{1}}.',
      variables: [{ name: 'nombre', example: 'Ana' }],
      buttons: [{ type: 'URL' as const, text: 'Ver', url: 'https://example.com' }],
    };

    it('manda el borrador al servicio en un número de esta organización', async () => {
      mockWhatsappConfigService.getWhatsappConfigById.mockResolvedValue({ id: 'c-1', organizationId: 'org-1' });
      mockTemplateAuthoringService.create.mockResolvedValue({ id: 'tpl-1', status: 'PENDING' });

      const res = await controller.createRemoteTemplate('org-1', 'c-1', dto);

      expect(mockTemplateAuthoringService.create).toHaveBeenCalledWith(
        'c-1',
        expect.objectContaining({
          name: 'recordatorio',
          variables: [{ name: 'nombre', example: 'Ana' }],
          buttons: [{ type: 'URL', text: 'Ver', url: 'https://example.com' }],
        }),
      );
      expect(res.data).toEqual({ id: 'tpl-1', status: 'PENDING' });
    });

    it('no crea en un número de otra organización', async () => {
      mockWhatsappConfigService.getWhatsappConfigById.mockResolvedValue({ id: 'c-1', organizationId: 'org-2' });

      await expect(controller.createRemoteTemplate('org-1', 'c-1', dto)).rejects.toBeInstanceOf(NotFoundException);
      expect(mockTemplateAuthoringService.create).not.toHaveBeenCalled();
    });
  });

  describe('editRemoteTemplate', () => {
    const dto = {
      name: 'recordatorio',
      language: 'es_MX',
      category: 'UTILITY' as const,
      body: 'Hola {{1}}.',
      variables: [{ name: 'nombre', example: 'Ana' }],
    };

    it('no edita una plantilla cuyo número es de otra organización', async () => {
      mockWhatsappConfigService.getTemplate.mockResolvedValue({ id: 'tpl-1', whatsAppConfigId: 'c-1' });
      mockWhatsappConfigService.getWhatsappConfigById.mockResolvedValue({ id: 'c-1', organizationId: 'org-2' });

      await expect(controller.editRemoteTemplate('org-1', 'tpl-1', dto)).rejects.toBeInstanceOf(NotFoundException);
      expect(mockTemplateAuthoringService.edit).not.toHaveBeenCalled();
    });

    it('manda el borrador al servicio', async () => {
      mockWhatsappConfigService.getTemplate.mockResolvedValue({ id: 'tpl-1', whatsAppConfigId: 'c-1' });
      mockWhatsappConfigService.getWhatsappConfigById.mockResolvedValue({ id: 'c-1', organizationId: 'org-1' });
      mockTemplateAuthoringService.edit.mockResolvedValue({ id: 'tpl-1', status: 'PENDING' });

      await controller.editRemoteTemplate('org-1', 'tpl-1', dto);

      expect(mockTemplateAuthoringService.edit).toHaveBeenCalledWith(
        'tpl-1',
        expect.objectContaining({ name: 'recordatorio', body: 'Hola {{1}}.' }),
      );
    });
  });

  describe('refreshTemplateStatuses', () => {
    it('no consulta estados de un número de otra organización', async () => {
      mockWhatsappConfigService.getWhatsappConfigById.mockResolvedValue({ id: 'c-1', organizationId: 'org-2' });

      await expect(controller.refreshTemplateStatuses('org-1', 'c-1')).rejects.toBeInstanceOf(NotFoundException);
      expect(mockTemplateImportService.refreshStatuses).not.toHaveBeenCalled();
    });

    it('devuelve lo que cambió', async () => {
      mockWhatsappConfigService.getWhatsappConfigById.mockResolvedValue({ id: 'c-1', organizationId: 'org-1' });
      mockTemplateImportService.refreshStatuses.mockResolvedValue({ checked: 1, changed: [], missing: [] });

      const res = await controller.refreshTemplateStatuses('org-1', 'c-1');

      expect(mockTemplateImportService.refreshStatuses).toHaveBeenCalledWith('c-1');
      expect(res.data).toEqual({ checked: 1, changed: [], missing: [] });
    });
  });

  describe('create', () => {
    it('guarda el wabaId capturado y lo devuelve', async () => {
      mockWhatsappConfigService.getWhatsappConfigByPhoneNumber.mockResolvedValue(null);
      mockWorkflowsService.getRoutingState.mockResolvedValue({ isActive: true });
      mockWhatsappConfigService.createRecordAndgenerateWebhookSecret.mockResolvedValue({ id: 'c-1', wabaId: null });

      const res = await controller.create('org-1', {
        phoneNumber: '+1',
        workflowId: 'wf-1',
        wabaId: '123456789',
      });

      expect(mockWhatsappConfigService.updateConfig).toHaveBeenCalledWith('c-1', { wabaId: '123456789' });
      expect(res.data).toMatchObject({ id: 'c-1', wabaId: '123456789' });
    });

    it('crea el número cuando el workflow es de esta organización', async () => {
      mockWhatsappConfigService.getWhatsappConfigByPhoneNumber.mockResolvedValue(null);
      mockWorkflowsService.getRoutingState.mockResolvedValue({ isActive: true });
      mockWhatsappConfigService.createRecordAndgenerateWebhookSecret.mockResolvedValue({
        id: 'c-1',
      });

      const res = await controller.create('org-1', {
        phoneNumber: '+1',
        workflowId: 'wf-1',
        displayName: 'WhatsApp Ventas',
      });

      expect(mockWorkflowsService.getRoutingState).toHaveBeenCalledWith('org-1', 'wf-1');
      expect(mockWhatsappConfigService.createRecordAndgenerateWebhookSecret).toHaveBeenCalledWith(
        'org-1',
        'wf-1',
        '+1',
        { displayName: 'WhatsApp Ventas', description: undefined },
        undefined,
        true,
      );
      expect(res.data).toEqual({
        id: 'c-1',
        credentials: { phoneNumberId: null, hasAppSecret: false, hasAccessToken: false },
      });
    });

    it('si la misma organización lo había borrado, restaura esa fila en vez de crear otra', async () => {
      mockWhatsappConfigService.getWhatsappConfigByPhoneNumber.mockResolvedValue(null);
      mockWorkflowsService.getRoutingState.mockResolvedValue({ isActive: true });
      mockWhatsappConfigService.findDeletedInOrganization.mockResolvedValue({ id: 'c-viejo' });
      mockWhatsappConfigService.restoreRecord.mockResolvedValue({ id: 'c-viejo' });

      const res = await controller.create('org-1', { phoneNumber: '+1', workflowId: 'wf-2' });

      expect(mockWhatsappConfigService.findDeletedInOrganization).toHaveBeenCalledWith('org-1', '+1');
      expect(mockWhatsappConfigService.restoreRecord).toHaveBeenCalledWith(
        'c-viejo',
        expect.objectContaining({ workflowId: 'wf-2', approved: true, provider: 'ycloud' }),
      );
      expect(mockWhatsappConfigService.createRecordAndgenerateWebhookSecret).not.toHaveBeenCalled();
      expect(res.data).toMatchObject({ id: 'c-viejo' });
    });

    it('con provider meta guarda las credenciales en sessionData y no las devuelve', async () => {
      mockWhatsappConfigService.getWhatsappConfigByPhoneNumber.mockResolvedValue(null);
      mockWorkflowsService.getRoutingState.mockResolvedValue({ isActive: true });
      mockWhatsappConfigService.createRecordAndgenerateWebhookSecret.mockResolvedValue({
        id: 'c-1',
        provider: 'meta',
        sessionData: { accessToken: 'tok' },
      });

      const res = await controller.create('org-1', {
        phoneNumber: '+1',
        workflowId: 'wf-1',
        provider: 'meta',
        phoneNumberId: '123',
        appSecret: 'sec',
        accessToken: 'tok',
      } as any);

      expect(mockWhatsappConfigService.createRecordAndgenerateWebhookSecret).toHaveBeenCalledWith(
        'org-1',
        'wf-1',
        '+1',
        { displayName: undefined, description: undefined },
        {
          provider: 'meta',
          sessionData: { phoneNumberId: '123', appSecret: 'sec', accessToken: 'tok' },
        },
        true,
      );
      expect(res.data).toEqual({
        id: 'c-1',
        provider: 'meta',
        credentials: { phoneNumberId: null, hasAppSecret: false, hasAccessToken: true },
      });
    });

    it('rechaza si el teléfono ya existe', async () => {
      mockWhatsappConfigService.getWhatsappConfigByPhoneNumber.mockResolvedValue({
        id: 'existing',
      });

      await expect(controller.create('org-1', { phoneNumber: '+1' } as any)).rejects.toThrow(
        BadRequestException,
      );
      expect(mockWhatsappConfigService.createRecordAndgenerateWebhookSecret).not.toHaveBeenCalled();
    });

    it('rechaza si el workflowId no es de esta organización', async () => {
      mockWhatsappConfigService.getWhatsappConfigByPhoneNumber.mockResolvedValue(null);
      // Ajeno, borrado o interno: los tres llegan como null, no como excepción.
      mockWorkflowsService.getRoutingState.mockResolvedValue(null);

      await expect(
        controller.create('org-1', { phoneNumber: '+1', workflowId: 'wf-ajeno' } as any),
      ).rejects.toThrow(BadRequestException);
      expect(mockWhatsappConfigService.createRecordAndgenerateWebhookSecret).not.toHaveBeenCalled();
    });
  });

  describe('list', () => {
    it('no devuelve sessionData', async () => {
      mockWhatsappConfigService.getConfigsByOrganization.mockResolvedValue([
        { id: 'c-1', provider: 'meta', sessionData: { accessToken: 'tok', appSecret: 'sec' } },
      ]);

      const res = await controller.list('org-1');

      expect(res.data).toEqual([
        {
          id: 'c-1',
          provider: 'meta',
          credentials: { phoneNumberId: null, hasAppSecret: true, hasAccessToken: true },
          templateStatusCounts: undefined,
        },
      ]);
      expect(JSON.stringify(res.data)).not.toMatch(/tok|sec/);
    });

    it('agrega los conteos de plantillas por estado con una sola consulta', async () => {
      const counts = { approved: 2, pending: 1, rejected: 0, paused: 0, unknown: 0 };
      mockWhatsappConfigService.getConfigsByOrganization.mockResolvedValue([
        { id: 'c-1', provider: 'ycloud', sessionData: null },
        { id: 'c-2', provider: 'ycloud', sessionData: null },
      ]);
      mockWhatsappConfigService.getTemplateStatusCounts.mockResolvedValue(new Map([['c-1', counts]]));

      const res = await controller.list('org-1');

      expect(mockWhatsappConfigService.getTemplateStatusCounts).toHaveBeenCalledTimes(1);
      expect(mockWhatsappConfigService.getTemplateStatusCounts).toHaveBeenCalledWith(['c-1', 'c-2']);
      expect((res.data as any[])[0].templateStatusCounts).toEqual(counts);
    });
  });

  describe('update', () => {
    it('rechaza si el config es de otra organización', async () => {
      mockWhatsappConfigService.getWhatsappConfigById.mockResolvedValue({
        id: 'c-1',
        organizationId: 'org-otra',
      });

      await expect(controller.update('org-1', 'c-1', { displayName: 'x' } as any)).rejects.toThrow(
        NotFoundException,
      );
      expect(mockWhatsappConfigService.updateConfig).not.toHaveBeenCalled();
    });

    it('reasigna el workflow cuando es de la misma organización', async () => {
      mockWhatsappConfigService.getWhatsappConfigById.mockResolvedValue({
        id: 'c-1',
        organizationId: 'org-1',
      });
      mockWorkflowsService.getRoutingState.mockResolvedValue({ isActive: true });
      mockWhatsappConfigService.updateConfig.mockResolvedValue(true);

      const res = await controller.update('org-1', 'c-1', { workflowId: 'wf-2' });

      expect(mockWhatsappConfigService.updateConfig).toHaveBeenCalledWith('c-1', {
        workflowId: 'wf-2',
      });
      expect(res.data).toBe(true);
    });

    it('no valida workflow cuando se manda null (desasignar)', async () => {
      mockWhatsappConfigService.getWhatsappConfigById.mockResolvedValue({
        id: 'c-1',
        organizationId: 'org-1',
      });
      mockWhatsappConfigService.updateConfig.mockResolvedValue(true);

      await controller.update('org-1', 'c-1', { workflowId: null });

      expect(mockWorkflowsService.getRoutingState).not.toHaveBeenCalled();
      expect(mockWhatsappConfigService.updateConfig).toHaveBeenCalledWith('c-1', {
        workflowId: null,
      });
    });

    describe('credenciales de Meta', () => {
      const metaConfig = { id: 'c-1', organizationId: 'org-1', provider: 'meta', phoneNumber: '+1' };
      beforeEach(() => mockWhatsappConfigService.updateConfig.mockResolvedValue(true));

      it('manda solo las credenciales presentes como sessionData parcial', async () => {
        mockWhatsappConfigService.getWhatsappConfigById.mockResolvedValue(metaConfig);

        await controller.update('org-1', 'c-1', { displayName: 'x', accessToken: 'nuevo' } as any);

        expect(mockWhatsappConfigService.updateConfig).toHaveBeenCalledWith('c-1', {
          displayName: 'x',
          sessionData: { accessToken: 'nuevo' },
        });
      });

      it('sin credenciales no manda sessionData', async () => {
        mockWhatsappConfigService.getWhatsappConfigById.mockResolvedValue(metaConfig);

        await controller.update('org-1', 'c-1', { displayName: 'x' } as any);

        expect(mockWhatsappConfigService.updateConfig).toHaveBeenCalledWith('c-1', { displayName: 'x' });
      });

      it('rechaza credenciales en un número que no es de Meta', async () => {
        mockWhatsappConfigService.getWhatsappConfigById.mockResolvedValue({
          ...metaConfig,
          provider: 'ycloud',
        });

        await expect(
          controller.update('org-1', 'c-1', { accessToken: 'x' } as any),
        ).rejects.toThrow(BadRequestException);
        expect(mockWhatsappConfigService.updateConfig).not.toHaveBeenCalled();
      });
    });

    describe('phoneNumber', () => {
      beforeEach(() => {
        mockWhatsappConfigService.getWhatsappConfigById.mockResolvedValue({
          id: 'c-1',
          organizationId: 'org-1',
          phoneNumber: '+525511111111',
        });
        mockWhatsappConfigService.updateConfig.mockResolvedValue(true);
      });

      it('cambia el teléfono cuando está libre', async () => {
        mockWhatsappConfigService.isPhoneNumberTaken.mockResolvedValue(false);

        await controller.update('org-1', 'c-1', { phoneNumber: '+525522222222' } as any);

        expect(mockWhatsappConfigService.isPhoneNumberTaken).toHaveBeenCalledWith('+525522222222', 'c-1');
        expect(mockWhatsappConfigService.updateConfig).toHaveBeenCalledWith('c-1', {
          phoneNumber: '+525522222222',
        });
      });

      it('rechaza si otra config ya usa ese teléfono', async () => {
        mockWhatsappConfigService.isPhoneNumberTaken.mockResolvedValue(true);

        await expect(
          controller.update('org-1', 'c-1', { phoneNumber: '+525522222222' } as any),
        ).rejects.toThrow(BadRequestException);
        expect(mockWhatsappConfigService.updateConfig).not.toHaveBeenCalled();
      });

      it('si el teléfono no cambia, no consulta duplicados', async () => {
        await controller.update('org-1', 'c-1', { phoneNumber: '+525511111111', displayName: 'x' } as any);

        expect(mockWhatsappConfigService.isPhoneNumberTaken).not.toHaveBeenCalled();
      });
    });
  });

  describe('remove', () => {
    it('rechaza si el config es de otra organización', async () => {
      mockWhatsappConfigService.getWhatsappConfigById.mockResolvedValue({
        id: 'c-1',
        organizationId: 'org-otra',
      });

      await expect(controller.remove('org-1', 'c-1')).rejects.toThrow(NotFoundException);
      expect(mockWhatsappConfigService.deleteRecord).not.toHaveBeenCalled();
    });
  });

  describe('templates', () => {
    it('rechaza crear un template en un config de otra organización', async () => {
      mockWhatsappConfigService.getWhatsappConfigById.mockResolvedValue({
        id: 'c-1',
        organizationId: 'org-otra',
      });

      await expect(controller.createTemplate('org-1', 'c-1', { name: 't' } as any)).rejects.toThrow(
        NotFoundException,
      );
      expect(mockWhatsappConfigService.createTemplate).not.toHaveBeenCalled();
    });

    it('rechaza editar un template cuyo config es de otra organización', async () => {
      mockWhatsappConfigService.getTemplate.mockResolvedValue({
        id: 't-1',
        whatsAppConfigId: 'c-1',
      });
      mockWhatsappConfigService.getWhatsappConfigById.mockResolvedValue({
        id: 'c-1',
        organizationId: 'org-otra',
      });

      await expect(controller.updateTemplate('org-1', 't-1', { name: 'x' } as any)).rejects.toThrow(
        NotFoundException,
      );
      expect(mockWhatsappConfigService.updateTemplate).not.toHaveBeenCalled();
    });

    it('permite editar un template cuyo config es de la misma organización', async () => {
      mockWhatsappConfigService.getTemplate.mockResolvedValue({
        id: 't-1',
        whatsAppConfigId: 'c-1',
      });
      mockWhatsappConfigService.getWhatsappConfigById.mockResolvedValue({
        id: 'c-1',
        organizationId: 'org-1',
      });
      mockWhatsappConfigService.updateTemplate.mockResolvedValue({ id: 't-1', name: 'x' });

      const res = await controller.updateTemplate('org-1', 't-1', { name: 'x' });

      expect(mockWhatsappConfigService.updateTemplate).toHaveBeenCalledWith('t-1', { name: 'x' });
      expect(res.data).toEqual({ id: 't-1', name: 'x' });
    });
  });

  describe('imagen del header', () => {
    const ownConfig = { id: 'cfg-1', organizationId: 'org-1' };

    it('sube la imagen en un número de esta organización', async () => {
      mockWhatsappConfigService.getWhatsappConfigById.mockResolvedValue(ownConfig);
      mockTemplateHeaderImages.store.mockResolvedValue('img-1');
      const req = { body: Buffer.from([0xff, 0xd8, 0xff]) } as any;

      const response = await controller.uploadTemplateHeaderImage('org-1', 'cfg-1', req);

      expect(mockTemplateHeaderImages.store).toHaveBeenCalledWith('cfg-1', req.body);
      expect(response.data).toEqual({ imageId: 'img-1' });
    });

    it('no sube en un número de otra organización', async () => {
      mockWhatsappConfigService.getWhatsappConfigById.mockResolvedValue({ ...ownConfig, organizationId: 'org-2' });

      await expect(
        controller.uploadTemplateHeaderImage('org-1', 'cfg-1', { body: Buffer.from([1]) } as any),
      ).rejects.toThrow(NotFoundException);
      expect(mockTemplateHeaderImages.store).not.toHaveBeenCalled();
    });

    it('no asigna imagen a una plantilla cuyo número es de otra organización', async () => {
      mockWhatsappConfigService.getTemplate.mockResolvedValue({ id: 'tpl-1', whatsAppConfigId: 'cfg-1' });
      mockWhatsappConfigService.getWhatsappConfigById.mockResolvedValue({ ...ownConfig, organizationId: 'org-2' });

      await expect(
        controller.setTemplateHeaderImage('org-1', 'tpl-1', { imageId: 'img-1' }),
      ).rejects.toThrow(NotFoundException);
      expect(mockTemplateAuthoringService.setHeaderImage).not.toHaveBeenCalled();
    });
  });
});
