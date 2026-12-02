import { TelegramConnectionStatus } from '@tesseract/database';
import { of, throwError } from 'rxjs';
import { TelegramConfigService } from './telegram-config.service';

describe('TelegramConfigService.updateConfig — reemplazo de token', () => {
  const prisma = { telegramConfig: { findUnique: jest.fn(), update: jest.fn() } };
  const kms = {
    encrypt: jest.fn((v: string) => Promise.resolve(`enc(${v})`)),
    decrypt: jest.fn((v: string) => Promise.resolve(v.replace(/^enc\((.*)\)$/, '$1'))),
  };
  const logger = { error: jest.fn(), warn: jest.fn(), info: jest.fn() };
  const service = new TelegramConfigService(
    prisma as any,
    {} as any,
    kms as any,
    {} as any,
    {} as any,
    logger as any,
    {} as any,
  );
  const callBotApi = jest.spyOn(service as any, 'callBotApi') as jest.Mock;

  const registered = {
    id: 'c-1',
    botUsername: 'old_bot',
    botToken: 'enc(OLD)',
    webhookUrl: 'https://x/hook',
    webhookSecretToken: 'enc(s)',
  };

  const newBotIs = (username: string) =>
    callBotApi.mockImplementation((_t: string, method: string) =>
      Promise.resolve(method === 'getMe' ? { id: 1, username } : true),
    );

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.DOMAIN_BASE_URL = 'https://api.example.com';
    prisma.telegramConfig.findUnique.mockResolvedValue(registered);
    prisma.telegramConfig.update.mockImplementation(({ data }: any) =>
      Promise.resolve({
        ...registered,
        ...data,
        botToken: data.botToken ?? registered.botToken,
      }),
    );
  });

  it('con otro bot: borra el webhook viejo con el token viejo y registra el del nuevo', async () => {
    newBotIs('new_bot');

    await expect(service.updateConfig('c-1', { botToken: 'NEW' })).resolves.toBe(true);

    expect(callBotApi).toHaveBeenCalledWith('OLD', 'deleteWebhook');
    expect(prisma.telegramConfig.update.mock.calls[0][0].data).toMatchObject({
      webhookUrl: null,
      webhookSecretToken: null,
      connectionStatus: TelegramConnectionStatus.DISCONNECTED,
      botUsername: 'new_bot',
    });
    expect(callBotApi).toHaveBeenCalledWith('NEW', 'setWebhook', expect.anything());
  });

  it('con el mismo bot (token rotado): no toca el webhook', async () => {
    newBotIs('old_bot');

    await service.updateConfig('c-1', { botToken: 'NEW' });

    expect(callBotApi).not.toHaveBeenCalledWith(expect.anything(), 'deleteWebhook');
    expect(callBotApi).not.toHaveBeenCalledWith(expect.anything(), 'setWebhook', expect.anything());
    expect(prisma.telegramConfig.update.mock.calls[0][0].data.webhookUrl).toBeUndefined();
  });

  it('sin webhook previo: solo guarda el token', async () => {
    prisma.telegramConfig.findUnique.mockResolvedValue({ ...registered, webhookUrl: null });
    newBotIs('new_bot');

    await service.updateConfig('c-1', { botToken: 'NEW' });

    expect(callBotApi).not.toHaveBeenCalledWith(expect.anything(), 'setWebhook', expect.anything());
  });

  it('guarda el token aunque Telegram rechace borrar el webhook viejo o registrar el nuevo', async () => {
    callBotApi.mockImplementation((_t: string, method: string) => {
      if (method === 'getMe') return Promise.resolve({ id: 1, username: 'new_bot' });
      return Promise.reject(new Error('Unauthorized'));
    });

    await expect(service.updateConfig('c-1', { botToken: 'NEW' })).resolves.toBe(true);

    // Segunda escritura: el error de registro queda en la fila para que la tarjeta lo muestre.
    expect(prisma.telegramConfig.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ connectionError: 'Unauthorized' }) }),
    );
  });

  it('un token inválido no cambia nada', async () => {
    callBotApi.mockRejectedValue(new Error('Unauthorized'));

    await expect(service.updateConfig('c-1', { botToken: 'BAD' })).resolves.toBe(false);

    expect(prisma.telegramConfig.update).not.toHaveBeenCalled();
  });
});

describe('TelegramConfigService — seguridad', () => {
  const prisma = { telegramConfig: { findUnique: jest.fn(), update: jest.fn(), delete: jest.fn() } };
  const kms = {
    encrypt: jest.fn((v: string) => Promise.resolve(`enc(${v})`)),
    decrypt: jest.fn((v: string) => Promise.resolve(v.replace(/^enc\((.*)\)$/, '$1'))),
  };
  const http = { post: jest.fn() };
  const logger = { error: jest.fn(), warn: jest.fn(), info: jest.fn() };
  const service = new TelegramConfigService(
    prisma as any,
    http as any,
    kms as any,
    {} as any,
    {} as any,
    logger as any,
    {} as any,
  );
  const approved = {
    id: 'c-1',
    botUsername: 'old_bot',
    botToken: 'enc(OLD)',
    webhookUrl: null,
    approvedAt: new Date(),
  };

  const telegramSays = (username: string) =>
    http.post.mockImplementation((url: string) =>
      of({ data: { ok: true, result: url.endsWith('/getMe') ? { id: 1, username } : true } }),
    );

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.telegramConfig.findUnique.mockResolvedValue(approved);
    prisma.telegramConfig.update.mockImplementation(({ data }: any) =>
      Promise.resolve({ ...approved, ...data }),
    );
  });

  it('el cliente que cambia a OTRO bot vuelve a pendiente de aprobación', async () => {
    telegramSays('other_bot');

    await service.updateConfig('c-1', { botToken: 'NEW' }, { requireReapprovalOnBotChange: true });

    expect(prisma.telegramConfig.update.mock.calls[0][0].data.approvedAt).toBeNull();
  });

  it('rotar el token del MISMO bot conserva la aprobación', async () => {
    telegramSays('old_bot');

    await service.updateConfig('c-1', { botToken: 'NEW' }, { requireReapprovalOnBotChange: true });

    expect(prisma.telegramConfig.update.mock.calls[0][0].data).not.toHaveProperty('approvedAt');
  });

  it('el super admin puede cambiar de bot sin perder la aprobación', async () => {
    telegramSays('other_bot');

    await service.updateConfig('c-1', { botToken: 'NEW' });

    expect(prisma.telegramConfig.update.mock.calls[0][0].data).not.toHaveProperty('approvedAt');
  });

  it('un fallo de Telegram no deja el token en el mensaje ni en la pila', async () => {
    const secret = '123456:SECRET-token';
    http.post.mockReturnValue(
      throwError(() =>
        Object.assign(new Error(`failed https://api.telegram.org/bot${secret}/getMe`), {
          isAxiosError: true,
          config: { url: `https://api.telegram.org/bot${secret}/getMe` },
        }),
      ),
    );

    const failure = await service.assertBotTokenIsValid(secret).catch((e) => e);

    expect(JSON.stringify([failure.message, failure.stack])).not.toContain('SECRET-token');
  });

  it('prefiere la descripción que manda Telegram', async () => {
    http.post.mockReturnValue(
      throwError(() =>
        Object.assign(new Error('Request failed with status code 401'), {
          isAxiosError: true,
          response: { data: { ok: false, description: 'Unauthorized' } },
        }),
      ),
    );

    await expect(service.assertBotTokenIsValid('1:abc')).rejects.toThrow(/Unauthorized/);
  });

  it('elimina el bot aunque Telegram rechace quitar el webhook', async () => {
    http.post.mockReturnValue(throwError(() => new Error('Unauthorized')));
    prisma.telegramConfig.delete.mockResolvedValue({});

    await expect(
      service.deleteRecordAndWebhook({ ...approved, webhookUrl: 'https://x/hook' } as any),
    ).resolves.toBe(true);
    expect(prisma.telegramConfig.delete).toHaveBeenCalledWith({ where: { id: 'c-1' } });
  });

  it('registra el webhook bajo DOMAIN_BASE_URL (que ya incluye /api) sin duplicar el prefijo', async () => {
    process.env.DOMAIN_BASE_URL = 'https://tunnel.example/api/';
    prisma.telegramConfig.update.mockResolvedValue({});
    http.post.mockReturnValue(of({ data: { ok: true, result: true } }));

    const { webhookUrl } = await service.registerWebhook(approved as any);

    expect(webhookUrl).toBe('https://tunnel.example/api/telegram-config/webhook/c-1');
  });

  it('sin webhook registrado no llama a Telegram', async () => {
    prisma.telegramConfig.delete.mockResolvedValue({});

    await service.deleteRecordAndWebhook(approved as any);

    expect(http.post).not.toHaveBeenCalled();
  });
});
