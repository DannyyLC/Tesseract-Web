import { TelegramConfigController } from './telegram-config.controller';
import { telegramExternalId } from '@/platform/common/utils/telegram-external-id';

const ORG = 'org-1';
const user = { organizationId: ORG, name: 'Ana', email: 'ana@example.com' } as any;

const response = () => {
  const res: any = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  res.send = jest.fn().mockReturnValue(res);
  return res;
};

const telegramMessage = (overrides: Partial<Record<string, unknown>> = {}) => ({
  message_id: 100,
  chat: { id: 555, type: 'private' },
  from: { id: 555, first_name: 'Lu', username: 'lu' },
  date: 1700000000,
  text: 'Hola',
  ...overrides,
});

const telegramUpdate = (message: any, updateId = 1) => ({ update_id: updateId, message });

describe('TelegramConfigController (config CRUD)', () => {
  const service = {
    getTelegramConfigById: jest.fn(),
    deleteRecordAndWebhook: jest.fn(),
    createRecord: jest.fn(),
    notifyBotRequested: jest.fn(),
    getConfigsByOrganizationAndWorkflow: jest.fn(),
    updateConfig: jest.fn(),
    updateIsActive: jest.fn(),
    registerWebhook: jest.fn(),
    unregisterWebhook: jest.fn(),
    updateConnectionError: jest.fn(),
    verifyWebhookSecret: jest.fn(),
    updateConnectionStatus: jest.fn(),
  };
  const logger = { warn: jest.fn(), error: jest.fn(), info: jest.fn() };
  const telegramMessageQueueService = { buildWindowId: jest.fn(), bufferMessage: jest.fn() };
  const cloudTasks = { enqueue: jest.fn() };
  const webhookDedup = { claim: jest.fn(), release: jest.fn() };
  const workflowsService = { getRoutingState: jest.fn(), getChannelPolicy: jest.fn(), findOne: jest.fn() };
  const conversationsService = {
    findOrCreateConversationFromTelegramMessage: jest.fn(),
    addMessage: jest.fn(),
  };
  const endUsersService = { isBlocked: jest.fn() };

  const controller = new TelegramConfigController(
    service as any,
    logger as any,
    telegramMessageQueueService as any,
    cloudTasks as any,
    webhookDedup as any,
    workflowsService as any,
    conversationsService as any,
    endUsersService as any,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    service.deleteRecordAndWebhook.mockResolvedValue(true);
    webhookDedup.claim.mockResolvedValue(true);
    endUsersService.isBlocked.mockResolvedValue(false);
    telegramMessageQueueService.buildWindowId.mockReturnValue('w-1');
  });

  describe('deleteConfig', () => {
    it('elimina el bot (y su webhook) a través del servicio', async () => {
      const config = { id: 'c-1', organizationId: ORG, webhookUrl: 'https://x/hook' };
      service.getTelegramConfigById.mockResolvedValue(config);

      await controller.deleteConfig(user, 'c-1', response());

      expect(service.deleteRecordAndWebhook).toHaveBeenCalledWith(config);
    });

    it('contesta 404 y no toca nada si el bot es de otra organización', async () => {
      service.getTelegramConfigById.mockResolvedValue({ id: 'c-1', organizationId: 'otra' });
      const res = response();

      await controller.deleteConfig(user, 'c-1', res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(service.deleteRecordAndWebhook).not.toHaveBeenCalled();
    });
  });

  describe('createConfig', () => {
    it('devuelve el id del bot creado', async () => {
      service.createRecord.mockResolvedValue({ id: 'new-1' });
      const res = response();

      await controller.createConfig(user, { botToken: '1:abc' }, res);

      expect(res.status).toHaveBeenCalledWith(201);
      expect(res.json.mock.calls[0][0].data).toEqual({ id: 'new-1' });
    });

    it('no da de alta un bot en un workflow de otra organización', async () => {
      workflowsService.getRoutingState.mockResolvedValue(null);
      const res = response();

      await controller.createConfig(user, { workflowId: 'wf-ajeno', botToken: '1:abc' }, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(service.createRecord).not.toHaveBeenCalled();
    });
  });

  describe('setIsActive', () => {
    it('contesta 404 y no toca nada si el bot es de otra organización', async () => {
      service.getTelegramConfigById.mockResolvedValue({ id: 'c-1', organizationId: 'otra' });
      const res = response();

      await controller.setIsActive(user, 'c-1', { isActive: false }, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(service.updateIsActive).not.toHaveBeenCalled();
    });

    it('pausa/reanuda un bot propio', async () => {
      service.getTelegramConfigById.mockResolvedValue({ id: 'c-1', organizationId: ORG });
      service.updateIsActive.mockResolvedValue(true);
      const res = response();

      await controller.setIsActive(user, 'c-1', { isActive: false }, res);

      expect(service.updateIsActive).toHaveBeenCalledWith('c-1', false);
      expect(res.status).toHaveBeenCalledWith(200);
    });
  });

  describe('updateConfig', () => {
    beforeEach(() => service.getTelegramConfigById.mockResolvedValue({ id: 'c-1', organizationId: ORG }));

    it('no reasigna a un workflow que findOne no resuelve', async () => {
      workflowsService.findOne.mockRejectedValue(new Error('not found'));
      const res = response();

      await controller.updateConfig(user, 'c-1', { workflowId: 'wf-ajeno' }, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(service.updateConfig).not.toHaveBeenCalled();
    });

    it('edita un bot propio y pide reaprobación si el bot cambia', async () => {
      service.updateConfig.mockResolvedValue(true);
      const res = response();

      await controller.updateConfig(user, 'c-1', { displayName: 'Nuevo' }, res);

      expect(service.updateConfig).toHaveBeenCalledWith('c-1', { displayName: 'Nuevo' }, {
        requireReapprovalOnBotChange: true,
      });
      expect(res.status).toHaveBeenCalledWith(200);
    });
  });

  describe('listConfigsByOrgAndWorkflow', () => {
    it('lista los bots del workflow de la organización', async () => {
      service.getConfigsByOrganizationAndWorkflow.mockResolvedValue([
        { id: 'c-1', botToken: 'enc(x)', webhookSecretToken: null },
      ]);
      const res = response();

      await controller.listConfigsByOrgAndWorkflow(user, 'wf-1', res);

      expect(service.getConfigsByOrganizationAndWorkflow).toHaveBeenCalledWith(ORG, 'wf-1');
      expect(res.json.mock.calls[0][0].data[0]).not.toHaveProperty('botToken');
    });
  });

  describe('registerWebhook / unregisterWebhook', () => {
    it('registerWebhook contesta 404 si el bot es de otra organización', async () => {
      service.getTelegramConfigById.mockResolvedValue({ id: 'c-1', organizationId: 'otra' });
      const res = response();

      await controller.registerWebhook(user, 'c-1', res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(service.registerWebhook).not.toHaveBeenCalled();
    });

    it('registerWebhook deja el error en la fila si Telegram lo rechaza', async () => {
      const config = { id: 'c-1', organizationId: ORG };
      service.getTelegramConfigById.mockResolvedValue(config);
      service.registerWebhook.mockRejectedValue(new Error('Unauthorized'));
      const res = response();

      await controller.registerWebhook(user, 'c-1', res);

      expect(service.updateConnectionError).toHaveBeenCalledWith('c-1', 'Unauthorized');
      expect(res.status).toHaveBeenCalledWith(400);
    });

    it('unregisterWebhook borra el webhook de un bot propio', async () => {
      const config = { id: 'c-1', organizationId: ORG };
      service.getTelegramConfigById.mockResolvedValue(config);
      service.unregisterWebhook.mockResolvedValue(undefined);
      const res = response();

      await controller.unregisterWebhook(user, 'c-1', res);

      expect(service.unregisterWebhook).toHaveBeenCalledWith(config);
      expect(res.status).toHaveBeenCalledWith(200);
    });
  });

  describe('ramas de error de la API de configuración', () => {
    const own = { id: 'c-1', organizationId: ORG };

    it('createConfig: un BadRequestException del servicio (token inválido) contesta 400 con su mensaje', async () => {
      const { BadRequestException } = jest.requireActual('@nestjs/common');
      service.createRecord.mockRejectedValue(new BadRequestException('Token inválido'));
      const res = response();

      await controller.createConfig(user, { botToken: 'x' }, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json.mock.calls[0][0].message).toBe('Token inválido');
      expect(service.notifyBotRequested).not.toHaveBeenCalled();
    });

    it('createConfig: un fallo inesperado contesta 500', async () => {
      service.createRecord.mockRejectedValue(new Error('db'));
      const res = response();

      await controller.createConfig(user, { botToken: '1:abc' }, res);

      expect(res.status).toHaveBeenCalledWith(500);
    });

    it('createConfig: notifica la solicitud de aprobación al crear', async () => {
      service.createRecord.mockResolvedValue({ id: 'new-1' });

      await controller.createConfig(user, { botToken: '1:abc' }, response());

      expect(service.notifyBotRequested).toHaveBeenCalledWith({ id: 'new-1' }, user);
    });

    it('deleteConfig: contesta 500 si el servicio no pudo borrar', async () => {
      service.getTelegramConfigById.mockResolvedValue(own);
      service.deleteRecordAndWebhook.mockResolvedValue(false);
      const res = response();

      await controller.deleteConfig(user, 'c-1', res);

      expect(res.status).toHaveBeenCalledWith(500);
    });

    it('deleteConfig: contesta 200 con data true al borrar', async () => {
      service.getTelegramConfigById.mockResolvedValue(own);
      const res = response();

      await controller.deleteConfig(user, 'c-1', res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json.mock.calls[0][0].data).toBe(true);
    });

    it('deleteConfig: un bot inexistente contesta 404', async () => {
      service.getTelegramConfigById.mockResolvedValue(null);
      const res = response();

      await controller.deleteConfig(user, 'nope', res);

      expect(res.status).toHaveBeenCalledWith(404);
    });

    it('updateConfig: contesta 404 si el bot es de otra organización', async () => {
      service.getTelegramConfigById.mockResolvedValue({ id: 'c-1', organizationId: 'otra' });
      const res = response();

      await controller.updateConfig(user, 'c-1', { displayName: 'x' }, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(service.updateConfig).not.toHaveBeenCalled();
    });

    it('updateConfig: contesta 500 si el servicio falla', async () => {
      service.getTelegramConfigById.mockResolvedValue(own);
      service.updateConfig.mockResolvedValue(false);
      const res = response();

      await controller.updateConfig(user, 'c-1', { displayName: 'x' }, res);

      expect(res.status).toHaveBeenCalledWith(500);
    });

    it('updateConfig: workflowId null (desasignar) no valida workflow', async () => {
      service.getTelegramConfigById.mockResolvedValue(own);
      service.updateConfig.mockResolvedValue(true);
      const res = response();

      await controller.updateConfig(user, 'c-1', { workflowId: null }, res);

      expect(workflowsService.findOne).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('setIsActive: contesta 500 si el servicio falla', async () => {
      service.getTelegramConfigById.mockResolvedValue(own);
      service.updateIsActive.mockResolvedValue(false);
      const res = response();

      await controller.setIsActive(user, 'c-1', { isActive: true }, res);

      expect(res.status).toHaveBeenCalledWith(500);
    });

    it('registerWebhook: devuelve la URL registrada en el camino feliz', async () => {
      service.getTelegramConfigById.mockResolvedValue(own);
      service.registerWebhook.mockResolvedValue({ webhookUrl: 'https://x/api/telegram-config/webhook/c-1' });
      const res = response();

      await controller.registerWebhook(user, 'c-1', res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json.mock.calls[0][0].data).toEqual({ webhookUrl: 'https://x/api/telegram-config/webhook/c-1' });
    });

    it('unregisterWebhook: contesta 404 si el bot es de otra organización', async () => {
      service.getTelegramConfigById.mockResolvedValue({ id: 'c-1', organizationId: 'otra' });
      const res = response();

      await controller.unregisterWebhook(user, 'c-1', res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(service.unregisterWebhook).not.toHaveBeenCalled();
    });

    it('unregisterWebhook: contesta 400 si Telegram rechaza', async () => {
      service.getTelegramConfigById.mockResolvedValue(own);
      service.unregisterWebhook.mockRejectedValue(new Error('Unauthorized'));
      const res = response();

      await controller.unregisterWebhook(user, 'c-1', res);

      expect(res.status).toHaveBeenCalledWith(400);
    });
  });

  // ─── Webhook entrante ────────────────────────────────────────────────

  describe('handleWebhook', () => {
    const CONFIG_ID = 'cfg-1';
    const SECRET_HEADER = 'secret-abc';
    const approvedActiveConfig = {
      id: CONFIG_ID,
      organizationId: ORG,
      isActive: true,
      approvedAt: new Date(),
      defaultWorkflowId: 'wf-1',
    };

    beforeEach(() => {
      service.verifyWebhookSecret.mockResolvedValue(true);
    });

    it('config inexistente: contesta 200 sin verificar secreto ni tocar nada más', async () => {
      service.getTelegramConfigById.mockResolvedValue(null);
      const res = response();

      await controller.handleWebhook(CONFIG_ID, telegramUpdate(telegramMessage()), res, SECRET_HEADER);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith(expect.objectContaining({ ignored: 'unknown-config' }));
      expect(service.verifyWebhookSecret).not.toHaveBeenCalled();
    });

    it('secreto inválido: contesta 401 y marca el bot como desconectado', async () => {
      service.getTelegramConfigById.mockResolvedValue(approvedActiveConfig);
      service.verifyWebhookSecret.mockResolvedValue(false);
      const res = response();

      await controller.handleWebhook(CONFIG_ID, telegramUpdate(telegramMessage()), res, 'malo');

      expect(res.status).toHaveBeenCalledWith(401);
      expect(service.updateConnectionStatus).toHaveBeenCalledWith(CONFIG_ID, 'DISCONNECTED');
      expect(service.updateConnectionError).toHaveBeenCalledWith(
        CONFIG_ID,
        'Secreto inválido en webhook de Telegram',
      );
      expect(webhookDedup.claim).not.toHaveBeenCalled();
    });

    it('secreto inválido repetido: si la fila ya está marcada, contesta 401 sin volver a escribir', async () => {
      service.getTelegramConfigById.mockResolvedValue({
        ...approvedActiveConfig,
        connectionStatus: 'DISCONNECTED',
        connectionError: 'Secreto inválido en webhook de Telegram',
      });
      service.verifyWebhookSecret.mockResolvedValue(false);
      const res = response();

      await controller.handleWebhook(CONFIG_ID, telegramUpdate(telegramMessage()), res, 'malo');

      expect(res.status).toHaveBeenCalledWith(401);
      expect(service.updateConnectionStatus).not.toHaveBeenCalled();
      expect(service.updateConnectionError).not.toHaveBeenCalled();
    });

    it('secreto inválido: si estaba DISCONNECTED por otra causa, sí registra el error del secreto', async () => {
      service.getTelegramConfigById.mockResolvedValue({
        ...approvedActiveConfig,
        connectionStatus: 'DISCONNECTED',
        connectionError: 'otro error',
      });
      service.verifyWebhookSecret.mockResolvedValue(false);

      await controller.handleWebhook(CONFIG_ID, telegramUpdate(telegramMessage()), response(), 'malo');

      expect(service.updateConnectionError).toHaveBeenCalledWith(
        CONFIG_ID,
        'Secreto inválido en webhook de Telegram',
      );
    });

    it('un update sin message (p. ej. edited_message) se descarta', async () => {
      service.getTelegramConfigById.mockResolvedValue(approvedActiveConfig);
      const res = response();

      await controller.handleWebhook(CONFIG_ID, { update_id: 1 } as any, res, SECRET_HEADER);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith(expect.objectContaining({ ignored: 'no-message' }));
      expect(webhookDedup.claim).not.toHaveBeenCalled();
    });

    it('un mensaje duplicado se omite sin reprocesar el workflow', async () => {
      service.getTelegramConfigById.mockResolvedValue(approvedActiveConfig);
      webhookDedup.claim.mockResolvedValue(false);
      const res = response();

      await controller.handleWebhook(CONFIG_ID, telegramUpdate(telegramMessage()), res, SECRET_HEADER);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith(expect.objectContaining({ duplicate: true }));
      expect(telegramMessageQueueService.bufferMessage).not.toHaveBeenCalled();
    });

    it('un bot pausado (isActive: false) ignora el mensaje', async () => {
      service.getTelegramConfigById.mockResolvedValue({ ...approvedActiveConfig, isActive: false });
      const res = response();

      await controller.handleWebhook(CONFIG_ID, telegramUpdate(telegramMessage()), res, SECRET_HEADER);

      expect(res.send).toHaveBeenCalledWith(expect.objectContaining({ ignored: 'inactive-config' }));
    });

    it('un bot sin aprobar no entrega el mensaje a ningún workflow', async () => {
      service.getTelegramConfigById.mockResolvedValue({ ...approvedActiveConfig, approvedAt: null });
      const res = response();

      await controller.handleWebhook(CONFIG_ID, telegramUpdate(telegramMessage()), res, SECRET_HEADER);

      expect(res.send).toHaveBeenCalledWith(expect.objectContaining({ ignored: 'unapproved-config' }));
      expect(endUsersService.isBlocked).not.toHaveBeenCalled();
    });

    it('sin workflow asignado, se ignora', async () => {
      service.getTelegramConfigById.mockResolvedValue({ ...approvedActiveConfig, defaultWorkflowId: undefined });
      const res = response();

      await controller.handleWebhook(CONFIG_ID, telegramUpdate(telegramMessage()), res, SECRET_HEADER);

      expect(res.send).toHaveBeenCalledWith(expect.objectContaining({ ignored: 'no-workflow' }));
    });

    it('un contacto bloqueado se descarta antes de resolver el workflow', async () => {
      service.getTelegramConfigById.mockResolvedValue(approvedActiveConfig);
      endUsersService.isBlocked.mockResolvedValue(true);
      const res = response();

      await controller.handleWebhook(CONFIG_ID, telegramUpdate(telegramMessage()), res, SECRET_HEADER);

      expect(endUsersService.isBlocked).toHaveBeenCalledWith(ORG, {
        externalId: telegramExternalId(CONFIG_ID, '555'),
      });
      expect(res.send).toHaveBeenCalledWith(expect.objectContaining({ ignored: 'blocked-contact' }));
      expect(workflowsService.getRoutingState).not.toHaveBeenCalled();
    });

    it('un workflow borrado o de otra organización corta sin reintentar', async () => {
      service.getTelegramConfigById.mockResolvedValue(approvedActiveConfig);
      workflowsService.getRoutingState.mockResolvedValue(null);
      const res = response();

      await controller.handleWebhook(CONFIG_ID, telegramUpdate(telegramMessage()), res, SECRET_HEADER);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith(expect.objectContaining({ ignored: 'missing-workflow' }));
    });

    it('con el workflow apagado, registra el mensaje en el historial pero no lo procesa', async () => {
      service.getTelegramConfigById.mockResolvedValue(approvedActiveConfig);
      workflowsService.getRoutingState.mockResolvedValue({ isActive: false });
      workflowsService.getChannelPolicy.mockResolvedValue({ mediaPolicy: {}, presenceIndicators: false });
      conversationsService.findOrCreateConversationFromTelegramMessage.mockResolvedValue({ id: 'conv-1' });
      const res = response();

      await controller.handleWebhook(CONFIG_ID, telegramUpdate(telegramMessage()), res, SECRET_HEADER);

      expect(conversationsService.findOrCreateConversationFromTelegramMessage).toHaveBeenCalledWith(
        'wf-1',
        CONFIG_ID,
        '555',
        'Lu',
      );
      expect(conversationsService.addMessage).toHaveBeenCalledWith('conv-1', 'USER', 'Hola', {
        source: 'telegram_message',
      });
      expect(telegramMessageQueueService.bufferMessage).not.toHaveBeenCalled();
      expect(res.send).toHaveBeenCalledWith(expect.objectContaining({ ignored: 'inactive-workflow' }));
    });

    it('camino feliz: deduplica, guarda en el buffer y encola la tarea', async () => {
      service.getTelegramConfigById.mockResolvedValue(approvedActiveConfig);
      workflowsService.getRoutingState.mockResolvedValue({ isActive: true });
      cloudTasks.enqueue.mockResolvedValue({ created: true });
      const res = response();

      await controller.handleWebhook(CONFIG_ID, telegramUpdate(telegramMessage()), res, SECRET_HEADER);

      expect(telegramMessageQueueService.bufferMessage).toHaveBeenCalledWith(
        ORG,
        CONFIG_ID,
        '555',
        expect.objectContaining({ messageId: '100' }),
      );
      expect(cloudTasks.enqueue).toHaveBeenCalledWith(
        expect.objectContaining({
          payload: expect.objectContaining({
            organizationId: ORG,
            telegramConfigId: CONFIG_ID,
            chatId: '555',
            windowId: 'w-1',
          }),
        }),
      );
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith(expect.objectContaining({ scheduled: true, windowId: 'w-1' }));
    });

    it('un fallo transitorio al encolar libera el claim de deduplicación y contesta 500', async () => {
      service.getTelegramConfigById.mockResolvedValue(approvedActiveConfig);
      workflowsService.getRoutingState.mockResolvedValue({ isActive: true });
      telegramMessageQueueService.bufferMessage.mockRejectedValue(new Error('redis down'));
      const res = response();

      await controller.handleWebhook(CONFIG_ID, telegramUpdate(telegramMessage(), 42), res, SECRET_HEADER);

      expect(webhookDedup.release).toHaveBeenCalledWith('telegram', `${CONFIG_ID}:42`);
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.send).toHaveBeenCalledWith({ received: false });
    });
  });
});
