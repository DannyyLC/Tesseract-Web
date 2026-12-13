import { ScheduledEventStatus } from '@tesseract/database';
import { ScheduledEventsToolController } from './scheduled-events-tool.controller';

const IMAGE = {
  datasetId: 'ds-1',
  recordId: 'r-1',
  fieldKey: 'foto',
  imageId: 'img-1',
  caption: 'Foto',
};

describe('ScheduledEventsToolController.respond', () => {
  const prisma = { scheduledEvent: { findFirst: jest.fn(), update: jest.fn() } };
  const datasetImages = { resolveReference: jest.fn() };
  const controller = new ScheduledEventsToolController(
    prisma as any,
    {} as any,
    datasetImages as any,
  );
  const request = {
    eventClaims: {
      organizationId: 'org-1',
      conversationId: 'conv-1',
      workflowId: 'wf-1',
      eventId: 'evt-1',
      eventVersion: 1,
    },
  } as any;
  const givenTurn = (turn: Record<string, unknown>) =>
    prisma.scheduledEvent.findFirst.mockResolvedValue({
      id: 'evt-1',
      version: 1,
      status: ScheduledEventStatus.RUNNING,
      result: { turn },
    });
  const saved = () => prisma.scheduledEvent.update.mock.calls[0][0].data.result.response;
  const image = { recordId: 'r-1', field: 'foto' };

  beforeEach(() => {
    jest.resetAllMocks();
    datasetImages.resolveReference.mockResolvedValue(IMAGE);
  });

  it('modo libre: guarda el texto y la imagen, ya validada con el alcance del token', async () => {
    givenTurn({ mode: 'free' });

    await controller.respond(request, { send: true, text: ' Mira esta ', image });

    expect(datasetImages.resolveReference).toHaveBeenCalledWith('org-1', 'wf-1', image);
    expect(saved()).toEqual({ send: true, text: 'Mira esta', image: IMAGE });
  });

  it('plantilla con imagen: guarda los campos y la imagen elegida', async () => {
    givenTurn({ mode: 'template', templateFields: ['nombre'], templateHasImage: true });

    await controller.respond(request, { send: true, fields: { nombre: 'Ana' }, image });

    expect(saved()).toEqual({ send: true, fields: { nombre: 'Ana' }, image: IMAGE });
  });

  it('plantilla sin imagen: rechaza la imagen y lo dice, sin guardar nada', async () => {
    givenTurn({ mode: 'template', templateFields: [] });

    await expect(controller.respond(request, { send: true, image })).rejects.toThrow(
      /no lleva imagen/,
    );
    expect(prisma.scheduledEvent.update).not.toHaveBeenCalled();
  });

  it('una imagen que no existe se rechaza mientras el agente todavía puede corregir', async () => {
    givenTurn({ mode: 'free' });
    datasetImages.resolveReference.mockRejectedValue(new Error('No existe esa fila'));

    await expect(controller.respond(request, { send: true, text: 'Hola', image })).rejects.toThrow(
      'No existe esa fila',
    );
    expect(prisma.scheduledEvent.update).not.toHaveBeenCalled();
  });

  it('si decide no enviar, la imagen no importa', async () => {
    givenTurn({ mode: 'free' });

    await controller.respond(request, { send: false, image });

    expect(datasetImages.resolveReference).not.toHaveBeenCalled();
    expect(saved()).toEqual({ send: false });
  });
});
