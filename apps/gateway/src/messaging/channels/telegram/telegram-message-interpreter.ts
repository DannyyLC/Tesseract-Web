import { mediaPlaceholder } from '@/automation/media-processing/media-placeholders';
import { MediaPolicy } from '@/automation/media-processing/media-policy';
import { TelegramMessage } from './dto/telegram-inbound-event.dto';

export interface TelegramInterpretedMessage {
  text?: string;
  /** Marcador de lo que no llegó como texto (una foto, un documento, un video...). */
  placeholder?: string;
  /** Lo que se le avisa al cliente cuando su mensaje no se puede procesar. */
  notice?: string;
}

/**
 * Interpreta un mensaje de Telegram contra la política de media del workflow.
 *
 * Mismo criterio conservador que `BaseWBPayloadConsumer` de WhatsApp: imagen y video
 * arrancan apagados (`MediaPolicy` los comparte entre canales) y lo que no se reconoce
 * —documento, sticker, nota de voz, ubicación— cae en "no soportado" con su marcador,
 * para que el historial no se quede corto y el cliente reciba un aviso en vez de
 * silencio. A diferencia de WhatsApp, por ahora no hay transcripción de audio ni OCR
 * para este canal: es puramente síncrono.
 */
export function interpretTelegramMessage(
  message: TelegramMessage,
  policy: MediaPolicy,
): TelegramInterpretedMessage {
  if (message.text) {
    return { text: message.text };
  }

  if (message.photo && message.photo.length > 0) {
    if (!policy.image.enabled) {
      return { notice: policy.messages.imageDisabled, placeholder: mediaPlaceholder('image') };
    }
    // Igual que WhatsApp: con la imagen encendida solo se aprovecha el pie, la imagen en
    // sí todavía no se procesa.
    return { text: message.caption, placeholder: mediaPlaceholder('image') };
  }

  if (message.video) {
    return { notice: policy.messages.videoDisabled, placeholder: mediaPlaceholder('video') };
  }

  if (message.document) {
    return { notice: policy.messages.unsupportedFormat, placeholder: mediaPlaceholder('document') };
  }

  return {
    notice: policy.messages.unsupportedFormat,
    placeholder: mediaPlaceholder(undefined),
  };
}

/** Texto + marcador juntos, para lo que se guarda en el historial (ver `WBInterpretedMessage`). */
export function telegramTranscriptOf(interpreted: TelegramInterpretedMessage): string {
  return [interpreted.placeholder, interpreted.text].filter(Boolean).join('\n');
}
