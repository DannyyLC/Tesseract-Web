import { BadRequestException, NotFoundException } from '@nestjs/common';
import { TelegramConfigAdminController } from './telegram-config.admin.controller';

/**
 * El id de la organización viene del path (`:id`), no del JWT: cualquier ruta que toque
 * una fila primero debe confirmar que es de esa organización, igual que en el panel del
 * cliente — una fila ajena se contesta como inexistente (404).
 */
describe('TelegramConfigAdminController', () => {
  const ORG = 'org-1';
  const ownConfig = { id: 'c-1', organizationId: ORG, botUsername: 'bot1' };
  const foreignConfig = { id: 'c-9', organizationId: 'org-9' };

  const service: any = {
    getTelegramConfigById: jest.fn((id: string) =>
      Promise.resolve(id === ownConfig.id ? ownConfig : id === foreignConfig.id ? foreignConfig : null),
    ),
    getConfigsByOrganization: jest.fn(),
    createRecord: jest.fn(),
    updateConfig: jest.fn(),
    deleteRecordAndWebhook: jest.fn(),
    updateIsActive: jest.fn(),
    approve: jest.fn(),
    registerWebhook: jest.fn(),
    updateConnectionError: jest.fn(),
  };
  const workflowsService: any = { getRoutingState: jest.fn() };
  const controller = new TelegramConfigAdminController(service, workflowsService);

  beforeEach(() => jest.clearAllMocks());

  describe('propiedad por organización', () => {
    it('update, remove, setActive, approve y registerWebhook rechazan una fila de otra organización', async () => {
      await expect(
        controller.update(ORG, foreignConfig.id, {}),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(controller.remove(ORG, foreignConfig.id)).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        controller.setActive(ORG, foreignConfig.id, { isActive: false }),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(controller.approve(ORG, foreignConfig.id)).rejects.toBeInstanceOf(NotFoundException);
      await expect(controller.registerWebhook(ORG, foreignConfig.id)).rejects.toBeInstanceOf(
        NotFoundException,
      );

      expect(service.updateConfig).not.toHaveBeenCalled();
      expect(service.deleteRecordAndWebhook).not.toHaveBeenCalled();
      expect(service.updateIsActive).not.toHaveBeenCalled();
      expect(service.approve).not.toHaveBeenCalled();
      expect(service.registerWebhook).not.toHaveBeenCalled();
    });

    it('lo mismo para una fila que no existe', async () => {
      await expect(controller.update(ORG, 'no-existe', {})).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('create', () => {
    it('no da de alta un bot en un workflow de otra organización', async () => {
      workflowsService.getRoutingState.mockResolvedValue(null);

      await expect(
        controller.create(ORG, { workflowId: 'wf-ajeno', botToken: '1:abc' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(service.createRecord).not.toHaveBeenCalled();
    });

    it('nace aprobado (lo da de alta un super admin) y registra el webhook de inmediato', async () => {
      workflowsService.getRoutingState.mockResolvedValue({ id: 'wf-1' });
      service.createRecord.mockResolvedValue(ownConfig);
      service.getTelegramConfigById.mockResolvedValue({ ...ownConfig, webhookUrl: 'https://x/hook' });
      service.registerWebhook.mockResolvedValue({ webhookUrl: 'https://x/hook' });

      await controller.create(ORG, { workflowId: 'wf-1', botToken: '1:abc' });

      expect(service.createRecord).toHaveBeenCalledWith(ORG, 'wf-1', '1:abc', expect.anything(), true);
      expect(service.registerWebhook).toHaveBeenCalledWith(ownConfig);
    });

    it('si falla el registro del webhook, el alta sigue en pie y el error queda en la fila', async () => {
      workflowsService.getRoutingState.mockResolvedValue({ id: 'wf-1' });
      service.createRecord.mockResolvedValue(ownConfig);
      service.getTelegramConfigById.mockResolvedValue(ownConfig);
      service.registerWebhook.mockRejectedValue(new Error('Unauthorized'));

      const result = await controller.create(ORG, { workflowId: 'wf-1', botToken: '1:bad' });

      expect(service.updateConnectionError).toHaveBeenCalledWith(ownConfig.id, 'Unauthorized');
      expect((result as any).data).toMatchObject({ id: ownConfig.id });
    });

    it('un BadRequestException del servicio (token inválido) se propaga tal cual', async () => {
      service.createRecord.mockRejectedValue(new BadRequestException('Telegram rechazó el token'));

      await expect(controller.create(ORG, { botToken: 'bad' })).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('un fallo inesperado del servicio se envuelve en un BadRequestException genérico', async () => {
      service.createRecord.mockRejectedValue(new Error('db down'));

      await expect(controller.create(ORG, { botToken: '1:abc' })).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });
  });

  describe('update', () => {
    it('reasignar a un workflow de otra organización se rechaza', async () => {
      workflowsService.getRoutingState.mockResolvedValue(null);

      await expect(
        controller.update(ORG, ownConfig.id, { workflowId: 'wf-ajeno' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(service.updateConfig).not.toHaveBeenCalled();
    });

    it('edita un bot propio', async () => {
      service.updateConfig.mockResolvedValue(true);

      const result = await controller.update(ORG, ownConfig.id, { displayName: 'Nuevo' });

      expect(service.updateConfig).toHaveBeenCalledWith(ownConfig.id, { displayName: 'Nuevo' });
      expect((result as any).data).toBe(true);
    });
  });

  describe('remove', () => {
    it('elimina el bot (y su webhook) a través del servicio', async () => {
      service.deleteRecordAndWebhook.mockResolvedValue(true);

      const result = await controller.remove(ORG, ownConfig.id);

      expect(service.deleteRecordAndWebhook).toHaveBeenCalledWith(ownConfig);
      expect((result as any).data).toBe(true);
    });
  });

  describe('setActive', () => {
    it('activa/pausa un bot propio', async () => {
      service.updateIsActive.mockResolvedValue(true);

      await controller.setActive(ORG, ownConfig.id, { isActive: false });

      expect(service.updateIsActive).toHaveBeenCalledWith(ownConfig.id, false);
    });
  });

  describe('approve', () => {
    it('aprueba un bot propio', async () => {
      service.approve.mockResolvedValue(true);

      const result = await controller.approve(ORG, ownConfig.id);

      expect(service.approve).toHaveBeenCalledWith(ownConfig.id);
      expect((result as any).data).toBe(true);
    });
  });

  describe('registerWebhook', () => {
    it('registra el webhook de un bot propio', async () => {
      service.registerWebhook.mockResolvedValue({ webhookUrl: 'https://x/hook' });

      const result = await controller.registerWebhook(ORG, ownConfig.id);

      expect((result as any).data).toEqual({ webhookUrl: 'https://x/hook' });
    });

    it('si Telegram rechaza el registro, deja el error en la fila y lanza BadRequestException', async () => {
      service.registerWebhook.mockRejectedValue(new Error('Unauthorized'));

      await expect(controller.registerWebhook(ORG, ownConfig.id)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(service.updateConnectionError).toHaveBeenCalledWith(ownConfig.id, 'Unauthorized');
    });
  });

  describe('list', () => {
    it('devuelve los bots de la organización ya sin credenciales', async () => {
      service.getConfigsByOrganization.mockResolvedValue([
        { ...ownConfig, botToken: 'enc(x)', webhookSecretToken: 'enc(y)' },
      ]);

      const result = await controller.list(ORG);

      expect(service.getConfigsByOrganization).toHaveBeenCalledWith(ORG);
      expect((result as any).data[0]).not.toHaveProperty('botToken');
      expect((result as any).data[0].credentials).toEqual({ hasBotToken: true, hasWebhookSecret: true });
    });
  });
});
