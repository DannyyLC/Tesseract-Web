import { ConversationChannel } from '@tesseract/database';
import { resolveEventMode } from './channel-policies';

const NOW = new Date('2026-11-25T18:00:00.000Z');
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 60 * 60 * 1000);

describe('resolveEventMode', () => {
  it('WhatsApp con el último mensaje del cliente hace menos de 24 h: texto libre', () => {
    expect(resolveEventMode(ConversationChannel.WHATSAPP, hoursAgo(23), NOW).mode).toBe('free');
  });

  it('WhatsApp pasadas 24 h: solo la plantilla del workflow', () => {
    const mode = resolveEventMode(ConversationChannel.WHATSAPP, hoursAgo(25), NOW);
    expect(mode).toMatchObject({ mode: 'template', templateKey: 'whatsapp' });
  });

  it('WhatsApp sin ningún mensaje del cliente registrado: ventana cerrada', () => {
    expect(resolveEventMode(ConversationChannel.WHATSAPP, null, NOW).mode).toBe('template');
  });

  it('Messenger dentro de la ventana: texto libre', () => {
    expect(resolveEventMode(ConversationChannel.MESSENGER, hoursAgo(2), NOW).mode).toBe('free');
  });

  it('Messenger fuera de la ventana: no disponible hasta que existan plantillas de utilidad', () => {
    const mode = resolveEventMode(ConversationChannel.MESSENGER, hoursAgo(30), NOW);
    expect(mode.mode).toBe('unavailable');
  });

  it('Telegram no tiene ventana: texto libre aunque el cliente no escriba en semanas', () => {
    const mode = resolveEventMode(ConversationChannel.TELEGRAM, hoursAgo(24 * 20), NOW);
    expect(mode.mode).toBe('free');
    expect(mode.policy.delivery).toBe('telegram');
  });

  it.each([ConversationChannel.DASHBOARD, ConversationChannel.WEB, ConversationChannel.API])(
    '%s no tiene ventana: siempre texto libre',
    (channel) => {
      const mode = resolveEventMode(channel, null, NOW);
      expect(mode.mode).toBe('free');
      expect(mode.policy.delivery).toBe('store');
    },
  );

  it('CRON no admite mensajes iniciados por la plataforma', () => {
    expect(resolveEventMode(ConversationChannel.CRON, null, NOW).mode).toBe('unavailable');
  });
});
