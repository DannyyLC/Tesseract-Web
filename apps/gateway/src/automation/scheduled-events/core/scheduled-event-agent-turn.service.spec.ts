import { ChatRole, ScheduledEventStatus } from '@tesseract/database';
import {
  renderTemplateBody,
  ScheduledEventAgentTurnService,
  templateBodyFields,
} from './scheduled-event-agent-turn.service';

const HOUR = 60 * 60 * 1000;

function makeEvent(overrides: Record<string, unknown> = {}) {
  return {
    id: 'evt-1',
    action: 'AGENT_TURN',
    status: ScheduledEventStatus.RUNNING,
    version: 2,
    dueAt: new Date(),
    notes: 'seguimiento 1 de 5',
    createdByType: 'AGENT',
    organizationId: 'org-1',
    conversationId: 'conv-1',
    ...overrides,
  };
}

function makeConversation(overrides: Record<string, unknown> = {}) {
  return {
    id: 'conv-1',
    organizationId: 'org-1',
    channel: 'WHATSAPP',
    status: 'ACTIVE',
    isHumanInTheLoop: false,
    lastInboundAt: new Date(Date.now() - 2 * HOUR),
    whatsappConfigId: 'wac-1',
    whatsappConfig: { phoneNumber: '5218100000000' },
    phoneNumberSender: '5215511111111',
    messengerConfigId: null,
    messengerSenderId: null,
    telegramConfigId: null,
    telegramChatId: null,
    endUser: { blockedAt: null },
    workflow: {
      id: 'wf-1',
      isActive: true,
      isPaused: false,
      deletedAt: null,
      timezone: null,
      organization: { timezone: 'America/Mexico_City' },
      tenantTools: [{ id: 'tt-ev', config: { templates: { whatsapp: 'tpl-1' } } }],
    },
    ...overrides,
  };
}

describe('helpers de plantilla', () => {
  it('renderTemplateBody llena {{n}} en orden', () => {
    expect(renderTemplateBody('Hola {{1}}, ¿pudo revisar {{ 2 }}?', ['Carlos', 'el stand'])).toBe(
      'Hola Carlos, ¿pudo revisar el stand?',
    );
    expect(renderTemplateBody(null, ['x'])).toBeNull();
  });

  it('renderTemplateBody llena {{nombre}} por la posición del nombre en los campos', () => {
    expect(
      renderTemplateBody('Hola {{nombre}}, ¿pudo revisar {{ producto }}?', ['Carlos', 'el stand'], [
        'nombre',
        'producto',
      ]),
    ).toBe('Hola Carlos, ¿pudo revisar el stand?');
  });

  it('templateBodyFields lee los nombres del cuerpo', () => {
    expect(templateBodyFields({ variables: { body: ['nombre', 'producto'] } } as any)).toEqual([
      'nombre',
      'producto',
    ]);
    expect(templateBodyFields({ variables: {} } as any)).toEqual([]);
  });
});

describe('ScheduledEventAgentTurnService', () => {
  let prisma: any;
  let workflows: { execute: jest.Mock };
  let conversations: { addMessage: jest.Mock };
  let whatsapp: {
    sendTextMessage: jest.Mock;
    sendTemplateMessage: jest.Mock;
    sendImageLinks: jest.Mock;
  };
  let whatsappQueue: { acquireTurn: jest.Mock; releaseTurn: jest.Mock };
  let messenger: { getMessengerConfigById: jest.Mock; sendTextMessage: jest.Mock };
  let messengerQueue: { acquireTurn: jest.Mock; releaseTurn: jest.Mock };
  let telegram: { getTelegramConfigById: jest.Mock; sendTextMessage: jest.Mock };
  let telegramQueue: { acquireTurn: jest.Mock; releaseTurn: jest.Mock };
  let datasetImages: { hasCatalogImages: jest.Mock; signedUrl: jest.Mock };
  let service: ScheduledEventAgentTurnService;
  let storedResult: any;

  const respondWith = (response: unknown) => {
    prisma.scheduledEvent.findUnique.mockImplementation(() =>
      Promise.resolve({
        result: { ...storedResult, ...(response !== undefined && { response }) },
      }),
    );
  };

  beforeEach(() => {
    storedResult = undefined;
    prisma = {
      conversation: {
        findFirst: jest.fn().mockResolvedValue(makeConversation()),
        update: jest.fn(),
      },
      whatsAppTemplate: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'tpl-1',
          name: 'seguimiento_rgm',
          language: 'es_MX',
          body: 'Hola {{1}}, ¿seguimos con {{2}}?',
          variables: { body: ['nombre', 'producto'] },
        }),
      },
      scheduledEvent: {
        update: jest.fn(({ data }) => {
          storedResult = data.result;
          return Promise.resolve();
        }),
        findUnique: jest.fn(),
      },
    };
    workflows = {
      execute: jest.fn().mockResolvedValue({ id: 'exec-1', result: { messages: [] } }),
    };
    conversations = { addMessage: jest.fn() };
    whatsapp = {
      sendTextMessage: jest.fn(),
      sendTemplateMessage: jest.fn(),
      sendImageLinks: jest.fn(),
    };
    datasetImages = {
      hasCatalogImages: jest.fn().mockResolvedValue(true),
      signedUrl: jest.fn().mockResolvedValue('https://gcs/foto.jpg'),
    };
    whatsappQueue = {
      acquireTurn: jest.fn().mockResolvedValue({ acquired: true, token: 't' }),
      releaseTurn: jest.fn(),
    };
    messenger = { getMessengerConfigById: jest.fn(), sendTextMessage: jest.fn() };
    messengerQueue = { acquireTurn: jest.fn(), releaseTurn: jest.fn() };
    telegram = {
      getTelegramConfigById: jest.fn().mockResolvedValue({ id: 'tg-1', botToken: 'kms:cifrado' }),
      sendTextMessage: jest.fn(),
    };
    telegramQueue = {
      acquireTurn: jest.fn().mockResolvedValue({ acquired: true, token: 'tg-t' }),
      releaseTurn: jest.fn(),
    };
    service = new ScheduledEventAgentTurnService(
      prisma,
      workflows as any,
      conversations as any,
      whatsapp as any,
      whatsappQueue as any,
      messenger as any,
      messengerQueue as any,
      telegram as any,
      telegramQueue as any,
      datasetImages as any,
      { error: jest.fn(), info: jest.fn(), warn: jest.fn() } as any,
    );
  });

  it.each([
    ['cerrada', { status: 'CLOSED' }],
    ['intervenida', { isHumanInTheLoop: true }],
    ['con el contacto bloqueado', { endUser: { blockedAt: new Date() } }],
  ])('caduca si la conversación está %s', async (_label, overrides) => {
    prisma.conversation.findFirst.mockResolvedValue(makeConversation(overrides));
    await expect(service.run(makeEvent() as any)).resolves.toMatchObject({ kind: 'expired' });
    expect(workflows.execute).not.toHaveBeenCalled();
  });

  it('falla si el workflow no tiene la tool de eventos', async () => {
    prisma.conversation.findFirst.mockResolvedValue(
      makeConversation({ workflow: { ...makeConversation().workflow, tenantTools: [] } }),
    );
    await expect(service.run(makeEvent() as any)).resolves.toMatchObject({ kind: 'failed' });
  });

  it('fuera de la ventana sin plantilla configurada: FAILED (es de la plataforma)', async () => {
    prisma.conversation.findFirst.mockResolvedValue(
      makeConversation({ lastInboundAt: new Date(Date.now() - 30 * HOUR) }),
    );
    prisma.whatsAppTemplate.findFirst.mockResolvedValue(null);
    await expect(service.run(makeEvent() as any)).resolves.toMatchObject({ kind: 'failed' });
    expect(workflows.execute).not.toHaveBeenCalled();
  });

  it('si otro turno ocupa la conversación, avisa que está ocupada', async () => {
    whatsappQueue.acquireTurn.mockResolvedValue({ acquired: false, token: null });
    await expect(service.run(makeEvent() as any)).resolves.toEqual({ kind: 'busy' });
    expect(workflows.execute).not.toHaveBeenCalled();
  });

  it('ventana abierta: corre el turno, manda el texto por WhatsApp y lo guarda', async () => {
    respondWith({ send: true, text: '¿Pudo revisar la información?' });

    const outcome = await service.run(makeEvent() as any);

    expect(outcome).toMatchObject({ kind: 'done', result: { sent: true } });
    expect(workflows.execute).toHaveBeenCalledWith(
      'org-1',
      'wf-1',
      { message: expect.stringContaining('NO es un mensaje del cliente') },
      expect.objectContaining({
        channel: 'WHATSAPP',
        scheduledEventTurn: expect.objectContaining({ eventId: 'evt-1', version: 2, mode: 'free' }),
      }),
      undefined,
      undefined,
      undefined,
      'SCHEDULE',
    );
    expect(whatsapp.sendTextMessage).toHaveBeenCalledWith(
      '5218100000000',
      '5215511111111',
      '¿Pudo revisar la información?',
    );
    expect(conversations.addMessage).toHaveBeenCalledWith(
      'conv-1',
      ChatRole.ASSISTANT,
      '¿Pudo revisar la información?',
      expect.objectContaining({ source: 'scheduled_event', eventId: 'evt-1' }),
    );
    expect(whatsappQueue.releaseTurn).toHaveBeenCalledWith(
      'org-1',
      '5218100000000',
      '5215511111111',
      't',
    );
  });

  it('Telegram: sin ventana ni plantilla, manda texto libre por el bot con su candado', async () => {
    prisma.conversation.findFirst.mockResolvedValue(
      makeConversation({
        channel: 'TELEGRAM',
        whatsappConfigId: null,
        whatsappConfig: null,
        phoneNumberSender: null,
        telegramConfigId: 'tg-1',
        telegramChatId: '987654',
        // Hace una semana: en WhatsApp ya solo cabría plantilla; en Telegram no hay ventana.
        lastInboundAt: new Date(Date.now() - 7 * 24 * HOUR),
      }),
    );
    respondWith({ send: true, text: '¿Seguimos con su cotización?' });

    const outcome = await service.run(makeEvent() as any);

    expect(outcome).toMatchObject({ kind: 'done', result: { sent: true } });
    expect(telegramQueue.acquireTurn).toHaveBeenCalledWith('org-1', 'tg-1', '987654');
    expect(telegram.sendTextMessage).toHaveBeenCalledWith(
      { id: 'tg-1', botToken: 'kms:cifrado' },
      '987654',
      '¿Seguimos con su cotización?',
    );
    expect(whatsapp.sendTemplateMessage).not.toHaveBeenCalled();
    expect(telegramQueue.releaseTurn).toHaveBeenCalledWith('org-1', 'tg-1', '987654', 'tg-t');
  });

  it('ventana cerrada: manda la plantilla con los campos en orden y guarda el texto llenado', async () => {
    prisma.conversation.findFirst.mockResolvedValue(
      makeConversation({ lastInboundAt: new Date(Date.now() - 30 * HOUR) }),
    );
    respondWith({ send: true, fields: { producto: 'el stand de tiro', nombre: 'Carlos' } });

    const outcome = await service.run(makeEvent() as any);

    expect(outcome.kind).toBe('done');
    expect(storedResult.turn).toEqual({ mode: 'template', templateFields: ['nombre', 'producto'] });
    expect(whatsapp.sendTemplateMessage).toHaveBeenCalledWith(
      '5218100000000',
      '5215511111111',
      expect.objectContaining({ name: 'seguimiento_rgm', language: 'es_MX' }),
      { body: ['Carlos', 'el stand de tiro'] },
    );
    expect(conversations.addMessage).toHaveBeenCalledWith(
      'conv-1',
      ChatRole.ASSISTANT,
      'Hola Carlos, ¿seguimos con el stand de tiro?',
      expect.objectContaining({ template: 'seguimiento_rgm' }),
    );
    expect(whatsapp.sendTextMessage).not.toHaveBeenCalled();
  });

  describe('con una imagen del catálogo', () => {
    const image = {
      datasetId: 'ds-1',
      recordId: 'r-1',
      fieldKey: 'foto',
      imageId: 'img-1',
      caption: 'Foto · Hilux',
    };
    const closedWindow = () =>
      prisma.conversation.findFirst.mockResolvedValue(
        makeConversation({ lastInboundAt: new Date(Date.now() - 30 * HOUR) }),
      );
    const imageTemplate = () =>
      prisma.whatsAppTemplate.findFirst.mockResolvedValue({
        id: 'tpl-1',
        name: 'promo',
        language: 'es_MX',
        body: 'Hola {{1}}',
        variables: { body: ['nombre'] },
        headerFormat: 'IMAGE',
        headerImageId: 'predeterminada',
      });
    const notice = () => workflows.execute.mock.calls[0][2].message as string;

    it('ventana abierta: la manda después del texto y la guarda en el historial', async () => {
      respondWith({ send: true, text: 'Esta es la unidad', image });

      await expect(service.run(makeEvent() as any)).resolves.toMatchObject({ kind: 'done' });

      expect(notice()).toContain('imagen: { fila, columna }');
      expect(whatsapp.sendImageLinks).toHaveBeenCalledWith('5218100000000', '5215511111111', [
        { name: 'Foto · Hilux', link: 'https://gcs/foto.jpg' },
      ]);
      expect(whatsapp.sendTextMessage.mock.invocationCallOrder[0]).toBeLessThan(
        whatsapp.sendImageLinks.mock.invocationCallOrder[0],
      );
      expect(conversations.addMessage.mock.calls[0][3]).toMatchObject({ images: [image] });
    });

    it('si la imagen falla al enviarse, el texto ya salió y el evento no se marca fallido', async () => {
      respondWith({ send: true, text: 'Esta es la unidad', image });
      whatsapp.sendImageLinks.mockRejectedValue(new Error('proveedor caído'));

      await expect(service.run(makeEvent() as any)).resolves.toMatchObject({
        kind: 'done',
        result: { sent: true },
      });
    });

    it('ventana cerrada: va en el encabezado de la plantilla', async () => {
      closedWindow();
      imageTemplate();
      respondWith({ send: true, fields: { nombre: 'Ana' }, image });

      await service.run(makeEvent() as any);

      expect(storedResult.turn).toEqual({
        mode: 'template',
        templateFields: ['nombre'],
        templateHasImage: true,
      });
      expect(notice()).toContain('La plantilla lleva una imagen');
      expect(datasetImages.signedUrl).toHaveBeenCalledWith(image, 'org-1', 3600);
      expect(whatsapp.sendTemplateMessage.mock.calls[0][3]).toEqual({
        body: ['Ana'],
        headerImage: { link: 'https://gcs/foto.jpg' },
      });
      expect(conversations.addMessage.mock.calls[0][3]).toMatchObject({ images: [image] });
    });

    it('sin elegir imagen no se manda ninguna: el envío pone la predeterminada', async () => {
      closedWindow();
      imageTemplate();
      respondWith({ send: true, fields: { nombre: 'Ana' } });

      await service.run(makeEvent() as any);

      expect(whatsapp.sendTemplateMessage.mock.calls[0][3]).toEqual({ body: ['Ana'] });
    });

    it('sin catálogos con imágenes no se le ofrece elegir', async () => {
      datasetImages.hasCatalogImages.mockResolvedValue(false);
      respondWith({ send: true, text: 'Hola' });

      await service.run(makeEvent() as any);

      expect(notice()).not.toContain('imagen');
    });
  });

  it('las opciones [[opciones: …]] nunca salen crudas: quedan numeradas', async () => {
    respondWith({ send: true, text: '¿Le acomoda?\n[[opciones: Llamada || Visita presencial]]' });

    await service.run(makeEvent() as any);

    const sent = whatsapp.sendTextMessage.mock.calls[0][2] as string;
    expect(sent).not.toContain('[[');
    expect(sent).toContain('1. Llamada');
    expect(sent).toContain('2. Visita presencial');
  });

  it('si el agente decide no enviar, no sale nada', async () => {
    respondWith({ send: false });
    await expect(service.run(makeEvent() as any)).resolves.toMatchObject({
      kind: 'done',
      result: { sent: false },
    });
    expect(whatsapp.sendTextMessage).not.toHaveBeenCalled();
    expect(conversations.addMessage).not.toHaveBeenCalled();
  });

  it('si el agente no llamó responder_evento, tampoco sale nada', async () => {
    respondWith(undefined);
    const outcome = await service.run(makeEvent() as any);
    expect(outcome).toMatchObject({ kind: 'done', result: { sent: false } });
    expect(whatsapp.sendTextMessage).not.toHaveBeenCalled();
  });

  it('en el panel (DASHBOARD) solo guarda el mensaje en la conversación', async () => {
    prisma.conversation.findFirst.mockResolvedValue(
      makeConversation({
        channel: 'DASHBOARD',
        whatsappConfigId: null,
        whatsappConfig: null,
        phoneNumberSender: null,
        lastInboundAt: null,
      }),
    );
    respondWith({ send: true, text: 'Te recuerdo revisar el reporte.' });

    await expect(service.run(makeEvent() as any)).resolves.toMatchObject({ kind: 'done' });
    expect(whatsappQueue.acquireTurn).not.toHaveBeenCalled();
    expect(whatsapp.sendTextMessage).not.toHaveBeenCalled();
    expect(conversations.addMessage).toHaveBeenCalledWith(
      'conv-1',
      ChatRole.ASSISTANT,
      'Te recuerdo revisar el reporte.',
      expect.any(Object),
    );
  });

  it('si el canal rechaza el envío, FAILED y suelta el turno', async () => {
    respondWith({ send: true, text: 'Hola' });
    whatsapp.sendTextMessage.mockRejectedValue(new Error('YCloud 500'));

    await expect(service.run(makeEvent() as any)).resolves.toMatchObject({ kind: 'failed' });
    expect(conversations.addMessage).not.toHaveBeenCalled();
    expect(whatsappQueue.releaseTurn).toHaveBeenCalled();
  });
});
