import { TelegramConnectionStatus } from '@tesseract/database';
import { TelegramConfigService } from './telegram-config.service';

describe('TelegramConfigService', () => {
  const prisma = {
    telegramConfig: {
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      delete: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn(),
    },
    workflow: { findUnique: jest.fn() },
    organization: { findUnique: jest.fn() },
  };
  const kms = {
    encrypt: jest.fn((v: string) => Promise.resolve(`enc(${v})`)),
    decrypt: jest.fn((v: string) => Promise.resolve(v.replace(/^enc\((.*)\)$/, '$1'))),
  };
  const drive = { getFilesFromPublicFolder: jest.fn() };
  const conversations = { addMessage: jest.fn(), update: jest.fn() };
  const logger = { error: jest.fn(), warn: jest.fn(), info: jest.fn() };
  const email = { sendServiceRequestEmail: jest.fn() };

  const service = new TelegramConfigService(
    prisma as any,
    {} as any,
    kms as any,
    drive as any,
    conversations as any,
    logger as any,
    email as any,
  );

  beforeEach(() => {
    jest.clearAllMocks();
  });

  // ─── sanitizeOutput ──────────────────────────────────────────────────

  describe('sanitizeOutput', () => {
    it('convierte títulos de cualquier nivel a negrita', () => {
      expect(service.sanitizeOutput('# Título')).toBe('*Título*');
      expect(service.sanitizeOutput('### Subtítulo ###')).toBe('*Subtítulo*');
    });

    it('elimina líneas horizontales', () => {
      expect(service.sanitizeOutput('arriba\n---\nabajo')).toBe('arriba\n\nabajo');
      expect(service.sanitizeOutput('***')).toBe('');
      expect(service.sanitizeOutput('___')).toBe('');
    });

    it('convierte viñetas de - y + a •, pero deja * intacto (es negrita)', () => {
      expect(service.sanitizeOutput('- uno\n+ dos\n* tres')).toBe('• uno\n• dos\n* tres');
    });

    it('quita el marcado de tachado y conserva el texto', () => {
      expect(service.sanitizeOutput('esto ~~no aplica~~ ya')).toBe('esto no aplica ya');
    });

    it('deja intacto lo que Markdown legacy ya soporta', () => {
      const text = '*bold* _italic_ `code` [link](https://x.com)';
      expect(service.sanitizeOutput(text)).toBe(text);
    });

    it('con texto vacío, lo devuelve tal cual', () => {
      expect(service.sanitizeOutput('')).toBe('');
    });
  });

  // ─── splitIntoChunks ─────────────────────────────────────────────────

  describe('splitIntoChunks', () => {
    const split = (text: string, max: number): string[] =>
      (service as any).splitIntoChunks(text, max);

    it('un texto corto vuelve en un solo trozo', () => {
      expect(split('hola', 100)).toEqual(['hola']);
    });

    it('un texto vacío o solo espacios no produce trozos', () => {
      expect(split('', 100)).toEqual([]);
      expect(split('   ', 100)).toEqual([]);
    });

    it('empaqueta líneas cortas juntas hasta el límite', () => {
      expect(split('ab\ncd\nef', 6)).toEqual(['ab\ncd', 'ef']);
    });

    it('respeta los párrafos: el primero cierra su propio trozo antes de que el segundo se corte a lo bruto', () => {
      const chunks = split(`intro\n\n${'b'.repeat(15)}`, 10);
      expect(chunks).toEqual(['intro', 'b'.repeat(10), 'b'.repeat(5)]);
    });

    it('una sola línea más larga que el límite se corta a lo bruto', () => {
      expect(split('a'.repeat(25), 10)).toEqual(['a'.repeat(10), 'a'.repeat(10), 'a'.repeat(5)]);
    });
  });

  // ─── sendTextMessage ─────────────────────────────────────────────────

  describe('sendTextMessage', () => {
    const config = { id: 'c-1', botToken: 'enc(TOKEN)' };
    const callBotApi = () => jest.spyOn(service as any, 'callBotApi').mockResolvedValue(true);

    it('sanea el markdown y manda un solo sendMessage si cabe en el límite', async () => {
      const spy = callBotApi();

      await service.sendTextMessage(config as any, 'chat-1', '# Hola');

      expect(spy).toHaveBeenCalledWith('TOKEN', 'sendMessage', {
        chat_id: 'chat-1',
        text: '*Hola*',
        parse_mode: 'Markdown',
      });
    });

    it('no manda nada si el mensaje queda vacío tras sanear', async () => {
      const spy = callBotApi();

      await service.sendTextMessage(config as any, 'chat-1', '');

      expect(spy).not.toHaveBeenCalled();
    });

    it('un texto largo se manda en varias llamadas a sendMessage', async () => {
      const spy = callBotApi();
      const longText = `${'a'.repeat(4090)}\n\n${'b'.repeat(20)}`;

      await service.sendTextMessage(config as any, 'chat-1', longText);

      expect(spy).toHaveBeenCalledTimes(2);
      expect(spy.mock.calls[0][2]).toMatchObject({ text: 'a'.repeat(4090) });
      expect(spy.mock.calls[1][2]).toMatchObject({ text: 'b'.repeat(20) });
    });
  });

  // ─── sendTypingIndicator ─────────────────────────────────────────────

  describe('sendTypingIndicator', () => {
    const config = { id: 'c-1', botToken: 'enc(TOKEN)' };

    it('manda sendChatAction con action typing', async () => {
      const spy = jest.spyOn(service as any, 'callBotApi').mockResolvedValue(true);

      await service.sendTypingIndicator(config as any, 'chat-1');

      expect(spy).toHaveBeenCalledWith('TOKEN', 'sendChatAction', {
        chat_id: 'chat-1',
        action: 'typing',
      });
    });

    it('no lanza si Telegram rechaza la llamada (best-effort)', async () => {
      jest.spyOn(service as any, 'callBotApi').mockRejectedValue(new Error('rate limited'));

      await expect(service.sendTypingIndicator(config as any, 'chat-1')).resolves.toBeUndefined();
      expect(logger.warn).toHaveBeenCalled();
    });
  });

  // ─── sendFile ────────────────────────────────────────────────────────

  describe('sendFile', () => {
    const config = { id: 'c-1', botToken: 'enc(TOKEN)' };

    it.each([
      ['image', 'sendPhoto', 'photo'],
      ['video', 'sendVideo', 'video'],
      ['document', 'sendDocument', 'document'],
    ] as const)('%s usa %s con el campo %s', async (type, method, field) => {
      const spy = jest.spyOn(service as any, 'callBotApi').mockResolvedValue(true);

      await service.sendFile(config as any, 'chat-1', { type, name: 'f', link: 'https://x/f' });

      expect(spy).toHaveBeenCalledWith('TOKEN', method, { chat_id: 'chat-1', [field]: 'https://x/f' });
    });
  });

  // ─── verifyWebhookSecret ─────────────────────────────────────────────

  describe('verifyWebhookSecret', () => {
    it('sin secreto guardado, rechaza sin intentar descifrar', async () => {
      await expect(
        service.verifyWebhookSecret({ webhookSecretToken: null } as any, 'algo'),
      ).resolves.toBe(false);
      expect(kms.decrypt).not.toHaveBeenCalled();
    });

    it('sin header recibido, rechaza', async () => {
      await expect(
        service.verifyWebhookSecret({ webhookSecretToken: 'enc(s)' } as any, ''),
      ).resolves.toBe(false);
    });

    it('con el secreto correcto, acepta', async () => {
      await expect(
        service.verifyWebhookSecret({ webhookSecretToken: 'enc(s3cret)' } as any, 's3cret'),
      ).resolves.toBe(true);
    });

    it('con el secreto incorrecto (mismo largo), rechaza', async () => {
      await expect(
        service.verifyWebhookSecret({ webhookSecretToken: 'enc(s3cret)' } as any, 'xxxxxx'),
      ).resolves.toBe(false);
    });

    it('con el secreto incorrecto (largo distinto), rechaza sin lanzar', async () => {
      await expect(
        service.verifyWebhookSecret({ webhookSecretToken: 'enc(s3cret)' } as any, 'corto'),
      ).resolves.toBe(false);
    });

    it('si el descifrado falla, rechaza en vez de lanzar', async () => {
      kms.decrypt.mockRejectedValueOnce(new Error('kms down'));

      await expect(
        service.verifyWebhookSecret({ id: 'c-1', webhookSecretToken: 'enc(s)' } as any, 's'),
      ).resolves.toBe(false);
      expect(logger.error).toHaveBeenCalled();
    });
  });

  // ─── createRecord ────────────────────────────────────────────────────

  describe('createRecord', () => {
    beforeEach(() => {
      jest.spyOn(service, 'assertBotTokenIsValid').mockResolvedValue({ id: 1, username: 'bot1' });
      prisma.telegramConfig.create.mockImplementation(({ data }: any) => Promise.resolve(data));
    });

    it('nace pendiente de aprobación por default', async () => {
      const record: any = await service.createRecord('org-1', 'wf-1', 'TOKEN');
      expect(record.approvedAt).toBeNull();
      expect(record.isActive).toBe(true);
      expect(record.botToken).toBe('enc(TOKEN)');
    });

    it('nace aprobado cuando lo da de alta un super admin', async () => {
      const record: any = await service.createRecord('org-1', 'wf-1', 'TOKEN', undefined, true);
      expect(record.approvedAt).toBeInstanceOf(Date);
    });

    it('recorta displayName/description y los deja undefined si quedan vacíos', async () => {
      const record: any = await service.createRecord('org-1', undefined, 'TOKEN', {
        displayName: '   ',
        description: '  Nota  ',
      });
      expect(record.displayName).toBeUndefined();
      expect(record.description).toBe('Nota');
    });
  });

  // ─── approve ─────────────────────────────────────────────────────────

  describe('approve', () => {
    it('solo aprueba si todavía estaba pendiente (no pisa la fecha original)', async () => {
      prisma.telegramConfig.updateMany.mockResolvedValue({ count: 1 });

      await service.approve('c-1');

      expect(prisma.telegramConfig.updateMany).toHaveBeenCalledWith({
        where: { id: 'c-1', approvedAt: null },
        data: { approvedAt: expect.any(Date) },
      });
    });

    it('un fallo de base de datos no lanza', async () => {
      prisma.telegramConfig.updateMany.mockRejectedValue(new Error('db down'));
      await expect(service.approve('c-1')).resolves.toBe(false);
    });
  });

  // ─── updateConnectionStatus ──────────────────────────────────────────

  describe('updateConnectionStatus', () => {
    it('al conectar, marca lastConnectedAt', async () => {
      prisma.telegramConfig.update.mockResolvedValue({});

      await service.updateConnectionStatus('c-1', TelegramConnectionStatus.CONNECTED);

      expect(prisma.telegramConfig.update.mock.calls[0][0].data.lastConnectedAt).toBeInstanceOf(Date);
    });

    it('al desconectar, no toca lastConnectedAt', async () => {
      prisma.telegramConfig.update.mockResolvedValue({});

      await service.updateConnectionStatus('c-1', TelegramConnectionStatus.DISCONNECTED);

      expect(prisma.telegramConfig.update.mock.calls[0][0].data.lastConnectedAt).toBeUndefined();
    });
  });

  // ─── unregisterWebhook ───────────────────────────────────────────────

  describe('unregisterWebhook', () => {
    it('borra el webhook en Telegram y limpia lo guardado', async () => {
      const callBotApi = jest.spyOn(service as any, 'callBotApi').mockResolvedValue(true);
      prisma.telegramConfig.update.mockResolvedValue({});

      await service.unregisterWebhook({ id: 'c-1', botToken: 'enc(TOKEN)' } as any);

      expect(callBotApi).toHaveBeenCalledWith('TOKEN', 'deleteWebhook');
      expect(prisma.telegramConfig.update).toHaveBeenCalledWith({
        where: { id: 'c-1' },
        data: {
          webhookUrl: null,
          webhookSecretToken: null,
          connectionStatus: TelegramConnectionStatus.DISCONNECTED,
        },
      });
    });
  });

  // ─── registerWebhook ─────────────────────────────────────────────────

  describe('registerWebhook', () => {
    const config = { id: 'c-1', botToken: 'enc(TOKEN)' };

    it('lanza si DOMAIN_BASE_URL no está configurado', async () => {
      const original = process.env.DOMAIN_BASE_URL;
      delete process.env.DOMAIN_BASE_URL;

      await expect(service.registerWebhook(config as any)).rejects.toThrow(
        'DOMAIN_BASE_URL no está configurado',
      );

      process.env.DOMAIN_BASE_URL = original;
    });
  });

  // ─── handleActionsDerivatedFromMetadata ─────────────────────────────

  describe('handleActionsDerivatedFromMetadata', () => {
    const config = { id: 'c-1', botToken: 'enc(TOKEN)' };

    it('sin variables en la metadata, no hace nada', async () => {
      await service.handleActionsDerivatedFromMetadata('conv-1', 'org-1', {}, config as any, 'chat-1', 'wf-1');

      expect(prisma.workflow.findUnique).not.toHaveBeenCalled();
    });

    it('sin workflowId, no hace nada aunque haya variables', async () => {
      await service.handleActionsDerivatedFromMetadata(
        'conv-1',
        'org-1',
        { variables: { x: 1 } },
        config as any,
        'chat-1',
      );

      expect(conversations.update).not.toHaveBeenCalled();
    });

    it('ejecuta un send_text_message declarado y lo registra en la conversación', async () => {
      jest.spyOn(service as any, 'callBotApi').mockResolvedValue(true);
      prisma.workflow.findUnique.mockResolvedValue({
        config: {
          post_turn_actions: [
            {
              id: 'aviso',
              when: { variable: 'ready' },
              action: 'send_text_message',
              params: { text: 'Listo' },
              once_per_conversation: true,
            },
          ],
        },
      });

      await service.handleActionsDerivatedFromMetadata(
        'conv-1',
        'org-1',
        { variables: { ready: 'si' } },
        config as any,
        'chat-1',
        'wf-1',
      );

      expect(conversations.addMessage).toHaveBeenCalledWith('conv-1', 'ASSISTANT', 'Listo', {
        postTurnAction: 'aviso',
      });
      expect(conversations.update).toHaveBeenCalledWith('org-1', 'conv-1', {
        metadata: { variables: { ready: 'si' }, postTurnActions: { aviso: true } },
      });
    });

    it('un archivo de la carpeta que falle no detiene a los demás', async () => {
      jest.spyOn(service as any, 'callBotApi').mockResolvedValue(true);
      prisma.workflow.findUnique.mockResolvedValue({
        config: {
          post_turn_actions: [
            {
              id: 'media',
              when: { variable: 'folder' },
              action: 'send_drive_folder_media',
              params: {},
            },
          ],
        },
      });
      drive.getFilesFromPublicFolder.mockResolvedValue([
        { id: '0', name: 'ignorado', mimeType: 'x', type: 'unknown', downloadUrl: 'https://x/0' },
        { id: '1', name: 'roto', mimeType: 'application/pdf', type: 'document', downloadUrl: 'https://x/1' },
        { id: '2', name: 'bien', mimeType: 'video/mp4', type: 'video', downloadUrl: 'https://x/2' },
      ]);
      const sendFileSpy = jest.spyOn(service, 'sendFile');
      sendFileSpy.mockImplementationOnce(() => Promise.reject(new Error('falló')));
      sendFileSpy.mockImplementationOnce(() => Promise.resolve());

      await service.handleActionsDerivatedFromMetadata(
        'conv-1',
        'org-1',
        { variables: { folder: 'https://drive.google.com/x' } },
        config as any,
        'chat-1',
        'wf-1',
      );

      // El 'unknown' se ignora sin llamar a sendFile; de los otros dos, el que falla no
      // evita que el segundo se intente mandar.
      expect(sendFileSpy).toHaveBeenCalledTimes(2);
      expect(sendFileSpy).toHaveBeenNthCalledWith(
        1,
        config,
        'chat-1',
        expect.objectContaining({ type: 'document', name: 'roto' }),
      );
      expect(sendFileSpy).toHaveBeenNthCalledWith(
        2,
        config,
        'chat-1',
        expect.objectContaining({ type: 'video', name: 'bien' }),
      );
    });
  });
});
