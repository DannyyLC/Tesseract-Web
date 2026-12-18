import { ForbiddenException, HttpStatus } from '@nestjs/common';
import { TelegramConnectionStatus } from '@tesseract/database';
import { TURN_MAX_WAIT_SECONDS, TURN_POLL_SECONDS } from '../../../shared/channel-message-queue.service';
import { TELEGRAM_MAX_WINDOW_SECONDS, TELEGRAM_WINDOW_SECONDS } from '../../telegram-message-queue.service';
import { DEFAULT_MEDIA_POLICY } from '@/automation/media-processing/media-policy';
import { TelegramWorkerController } from './telegram-worker.controller';

const response = () => {
  const res: any = {};
  res.status = jest.fn().mockReturnValue(res);
  res.send = jest.fn().mockReturnValue(res);
  return res;
};

const body = (overrides: Record<string, unknown> = {}) => ({
  organizationId: 'org-1',
  telegramConfigId: 'cfg-1',
  chatId: '555',
  windowId: 'w-1',
  ...overrides,
});

const buffered = (message: Record<string, unknown>) => ({
  messageId: String((message.message_id as number | undefined) ?? 1),
  sendTime: new Date().toISOString(),
  bufferedAt: Date.now(),
  event: { telegramConfigId: 'cfg-1', chatId: '555', updateId: '1', messageId: '1', timestamp: 0, message },
});

const textMsg = (text: string) => buffered({ message_id: 1, chat: { id: 555 }, date: 1, text });

describe('TelegramWorkerController', () => {
  const policy = DEFAULT_MEDIA_POLICY;
  const account = {
    id: 'cfg-1',
    isActive: true,
    approvedAt: new Date(),
    defaultWorkflowId: 'wf-1',
    connectionStatus: TelegramConnectionStatus.CONNECTED,
  };

  const telegramConfigService = {
    getTelegramConfigById: jest.fn(),
    sendTypingIndicator: jest.fn(),
    sendTextMessage: jest.fn(),
    updateConnectionStatus: jest.fn(),
    handleActionsDerivatedFromMetadata: jest.fn(),
  };
  const logger = { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() };
  const workflowsService = { getChannelPolicy: jest.fn(), getRoutingState: jest.fn(), execute: jest.fn() };
  const queue = {
    peekLastBufferedAt: jest.fn(),
    acquireTurn: jest.fn(),
    releaseTurn: jest.fn(),
    drainWindow: jest.fn(),
    commitWindow: jest.fn(),
  };
  const conversationsService = {
    findActiveTelegramConversation: jest.fn(),
    findOrCreateConversationFromTelegramMessage: jest.fn(),
    addMessage: jest.fn(),
    update: jest.fn(),
    findOne: jest.fn(),
  };
  const cloudTasks = { enqueue: jest.fn() };

  const controller = new TelegramWorkerController(
    telegramConfigService as any,
    logger as any,
    workflowsService as any,
    queue as any,
    conversationsService as any,
    cloudTasks as any,
    { signedUrl: jest.fn() } as any,
  );

  const run = async (b = body()) => {
    const res = response();
    await controller.processWindow(b, res);
    return res;
  };
  const sentBody = (res: any) => res.send.mock.calls[0][0];

  beforeEach(() => {
    jest.resetAllMocks();
    queue.peekLastBufferedAt.mockResolvedValue(null);
    queue.acquireTurn.mockResolvedValue({ acquired: true, token: 't-1' });
    queue.drainWindow.mockResolvedValue({ messages: [textMsg('Hola')], processingKey: 'pk-1' });
    telegramConfigService.getTelegramConfigById.mockResolvedValue(account);
    conversationsService.findActiveTelegramConversation.mockResolvedValue(null);
    workflowsService.getRoutingState.mockResolvedValue({ isActive: true });
    workflowsService.getChannelPolicy.mockResolvedValue({ mediaPolicy: policy, presenceIndicators: true });
    workflowsService.execute.mockResolvedValue({
      id: 'ex-1',
      result: { conversationId: 'conv-1', messages: [{ role: 'assistant', content: 'Hola, ¿en qué ayudo?' }] },
    });
    conversationsService.findOne.mockResolvedValue({ id: 'conv-1', metadata: {} });
  });

  describe('ventana deslizante', () => {
    it('si la persona sigue escribiendo, reagenda la tarea y no drena', async () => {
      queue.peekLastBufferedAt.mockResolvedValue(Date.now() - 1000);

      const res = await run(body({ windowStartedAt: Date.now() - 2000 }));

      expect(cloudTasks.enqueue).toHaveBeenCalledTimes(1);
      expect(cloudTasks.enqueue.mock.calls[0][0].taskId).toMatch(/-w-1-x1$/);
      expect(sentBody(res)).toMatchObject({ reason: 'still-typing', extension: 1 });
      expect(queue.drainWindow).not.toHaveBeenCalled();
    });

    it('al alcanzar el tope total, responde con lo acumulado aunque siga escribiendo', async () => {
      queue.peekLastBufferedAt.mockResolvedValue(Date.now() - 1000);

      const res = await run(body({ windowStartedAt: Date.now() - TELEGRAM_MAX_WINDOW_SECONDS * 1000 - 1 }));

      expect(cloudTasks.enqueue).not.toHaveBeenCalled();
      expect(sentBody(res)).toEqual({ processed: true });
    });

    it('con silencio suficiente, procesa sin reagendar', async () => {
      queue.peekLastBufferedAt.mockResolvedValue(Date.now() - TELEGRAM_WINDOW_SECONDS * 1000 - 100);

      const res = await run();

      expect(cloudTasks.enqueue).not.toHaveBeenCalled();
      expect(sentBody(res)).toEqual({ processed: true });
    });
  });

  describe('turno de conversación', () => {
    it('con otro turno en curso, reagenda esperando', async () => {
      queue.acquireTurn.mockResolvedValue({ acquired: false, token: null });

      const res = await run();

      expect(cloudTasks.enqueue.mock.calls[0][0].delaySeconds).toBe(TURN_POLL_SECONDS);
      expect(sentBody(res)).toMatchObject({ reason: 'busy', extension: 1 });
      expect(workflowsService.execute).not.toHaveBeenCalled();
    });

    it('tras el tope de espera, procesa sin turno', async () => {
      queue.acquireTurn.mockResolvedValue({ acquired: false, token: null });

      const res = await run(body({ busySince: Date.now() - TURN_MAX_WAIT_SECONDS * 1000 - 1 }));

      expect(cloudTasks.enqueue).not.toHaveBeenCalled();
      expect(sentBody(res)).toEqual({ processed: true });
    });

    it('suelta el turno incluso si el procesamiento falla', async () => {
      workflowsService.execute.mockRejectedValue(new Error('boom'));

      const res = await run();

      expect(queue.releaseTurn).toHaveBeenCalledWith('org-1', 'cfg-1', '555', 't-1');
      expect(res.status).toHaveBeenCalledWith(HttpStatus.INTERNAL_SERVER_ERROR);
    });
  });

  describe('procesamiento', () => {
    it('camino feliz: ejecuta el workflow, responde por Telegram y confirma la ventana', async () => {
      const res = await run();

      expect(workflowsService.execute).toHaveBeenCalledWith(
        'org-1',
        'wf-1',
        { message: 'Hola' },
        { channel: 'TELEGRAM', telegramData: { telegramConfigId: 'cfg-1', chatId: '555' } },
        undefined,
        undefined,
        undefined,
        'WEBHOOK',
      );
      expect(telegramConfigService.sendTextMessage).toHaveBeenCalledWith(account, '555', 'Hola, ¿en qué ayudo?');
      expect(queue.commitWindow).toHaveBeenCalledWith('pk-1');
      expect(telegramConfigService.handleActionsDerivatedFromMetadata).toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(HttpStatus.OK);
      expect(sentBody(res)).toEqual({ processed: true });
    });

    it('agrega varios mensajes de la ráfaga en un solo texto', async () => {
      queue.drainWindow.mockResolvedValue({
        messages: [textMsg('Hola'), textMsg('quiero info')],
        processingKey: 'pk-1',
      });

      await run();

      expect(workflowsService.execute.mock.calls[0][2]).toEqual({ message: 'Hola\nquiero info' });
    });

    it('ventana vacía: no ejecuta nada y contesta 200', async () => {
      queue.drainWindow.mockResolvedValue({ messages: [], processingKey: null });

      const res = await run();

      expect(sentBody(res)).toEqual({ processed: false, reason: 'empty-window' });
      expect(workflowsService.execute).not.toHaveBeenCalled();
    });

    it.each([
      ['bot ausente', null, 'inactive-config'],
      ['bot inactivo', { ...account, isActive: false }, 'inactive-config'],
      ['bot sin aprobar', { ...account, approvedAt: null }, 'unapproved-config'],
      ['bot sin workflow', { ...account, defaultWorkflowId: null }, 'missing-config'],
    ])('%s: confirma la ventana sin ejecutar ni responder', async (_n, cfg, reason) => {
      telegramConfigService.getTelegramConfigById.mockResolvedValue(cfg);

      const res = await run();

      expect(sentBody(res)).toEqual({ processed: false, reason });
      expect(queue.commitWindow).toHaveBeenCalledWith('pk-1');
      expect(workflowsService.execute).not.toHaveBeenCalled();
      expect(telegramConfigService.sendTextMessage).not.toHaveBeenCalled();
    });

    it('con presenceIndicators manda "escribiendo..."; sin ellos, no', async () => {
      await run();
      expect(telegramConfigService.sendTypingIndicator).toHaveBeenCalledWith(account, '555');

      telegramConfigService.sendTypingIndicator.mockClear();
      workflowsService.getChannelPolicy.mockResolvedValue({ mediaPolicy: policy, presenceIndicators: false });
      await run();
      expect(telegramConfigService.sendTypingIndicator).not.toHaveBeenCalled();
    });

    it('si el bot estaba DISCONNECTED lo marca como CONECTADO', async () => {
      telegramConfigService.getTelegramConfigById.mockResolvedValue({
        ...account,
        connectionStatus: TelegramConnectionStatus.DISCONNECTED,
      });

      await run();

      expect(telegramConfigService.updateConnectionStatus).toHaveBeenCalledWith(
        'cfg-1',
        TelegramConnectionStatus.CONNECTED,
      );
    });

    it('conversación intervenida por humano: no manda typing ni avisos', async () => {
      conversationsService.findActiveTelegramConversation.mockResolvedValue({ id: 'conv-1', isHumanInTheLoop: true });

      await run();

      expect(telegramConfigService.sendTypingIndicator).not.toHaveBeenCalled();
    });

    it('el workflow responde "hitl": no envía nada y confirma', async () => {
      workflowsService.execute.mockResolvedValue({ id: 'ex-1', result: { skipped: 'hitl', messages: [] } });

      const res = await run();

      expect(sentBody(res)).toEqual({ processed: false, reason: 'hitl' });
      expect(telegramConfigService.sendTextMessage).not.toHaveBeenCalled();
      expect(queue.commitWindow).toHaveBeenCalledWith('pk-1');
    });

    it('ejecución sin mensaje del asistente: no envía nada', async () => {
      workflowsService.execute.mockResolvedValue({ id: 'ex-1', result: { messages: [] } });

      const res = await run();

      expect(sentBody(res)).toEqual({ processed: false, reason: 'no-assistant-message' });
      expect(telegramConfigService.sendTextMessage).not.toHaveBeenCalled();
    });

    it('si falla la lectura de metadata, la respuesta ya enviada se conserva (200)', async () => {
      conversationsService.findOne.mockRejectedValue(new Error('not found'));

      const res = await run();

      expect(telegramConfigService.sendTextMessage).toHaveBeenCalled();
      expect(sentBody(res)).toEqual({ processed: true });
      expect(logger.error).toHaveBeenCalled();
    });
  });

  describe('mensajes sin texto', () => {
    const photoOnly = buffered({ message_id: 2, chat: { id: 555 }, date: 1, photo: [{ file_id: 'f', width: 1, height: 1 }] });

    it('no ejecuta el workflow y deja constancia en el historial', async () => {
      queue.drainWindow.mockResolvedValue({ messages: [photoOnly], processingKey: 'pk-1' });
      conversationsService.findOrCreateConversationFromTelegramMessage.mockResolvedValue({
        id: 'conv-1',
        organizationId: 'org-1',
      });

      const res = await run();

      expect(sentBody(res)).toEqual({ processed: false, reason: 'no-text' });
      expect(workflowsService.execute).not.toHaveBeenCalled();
      expect(queue.commitWindow).toHaveBeenCalledWith('pk-1');
      expect(telegramConfigService.sendTextMessage).toHaveBeenCalledWith(account, '555', policy.messages.imageDisabled);
      expect(conversationsService.addMessage).toHaveBeenCalledWith('conv-1', 'USER', expect.any(String), {
        source: 'unprocessed_media',
      });
    });

    it('un fallo al guardar el historial no tumba la ventana', async () => {
      queue.drainWindow.mockResolvedValue({ messages: [photoOnly], processingKey: 'pk-1' });
      conversationsService.findOrCreateConversationFromTelegramMessage.mockRejectedValue(new Error('db'));

      const res = await run();

      expect(sentBody(res)).toEqual({ processed: false, reason: 'no-text' });
    });
  });

  describe('errores', () => {
    it('ForbiddenException (créditos/bloqueo): confirma sin reintento, 200', async () => {
      workflowsService.execute.mockRejectedValue(new ForbiddenException('sin créditos'));

      const res = await run();

      expect(res.status).toHaveBeenCalledWith(HttpStatus.OK);
      expect(sentBody(res)).toEqual({ processed: false, reason: 'blocked' });
      expect(queue.commitWindow).toHaveBeenCalledWith('pk-1');
    });

    it('error transitorio: 500 y NO confirma la ventana (Cloud Tasks reintenta)', async () => {
      workflowsService.execute.mockRejectedValue(new Error('agents caído'));

      const res = await run();

      expect(res.status).toHaveBeenCalledWith(HttpStatus.INTERNAL_SERVER_ERROR);
      expect(queue.commitWindow).not.toHaveBeenCalled();
    });

    it('si falla el envío a Telegram: 500 y no confirma', async () => {
      telegramConfigService.sendTextMessage.mockRejectedValue(new Error('429'));

      const res = await run();

      expect(res.status).toHaveBeenCalledWith(HttpStatus.INTERNAL_SERVER_ERROR);
      expect(queue.commitWindow).not.toHaveBeenCalled();
    });
  });
});
