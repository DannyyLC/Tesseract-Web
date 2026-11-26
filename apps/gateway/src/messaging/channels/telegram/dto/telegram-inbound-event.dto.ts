/**
 * Forma del webhook de Telegram (Bot API).
 *
 * Telegram manda un `Update` por request (a diferencia de Meta, que agrupa varios en un
 * solo POST), así que no hace falta aplanar nada: el `message` de este `Update` ya es la
 * unidad con la que trabaja el resto del canal.
 *
 * Solo se tipan los campos que se usan; Telegram manda más.
 * https://core.telegram.org/bots/api#update
 */

export interface TelegramUpdate {
  /** Secuencial y único por bot. Es la llave de deduplicación (ver TELEGRAM_WORKER_PATH). */
  update_id: number;
  message?: TelegramMessage;
  /** Edición de un mensaje ya entregado. No se procesa: no hay nada que ejecutar dos veces. */
  edited_message?: TelegramMessage;
}

export interface TelegramChat {
  /** Id del chat. En un chat privado (el único caso que se soporta) es el id del usuario. */
  id: number;
  type: 'private' | 'group' | 'supergroup' | 'channel' | (string & {});
}

export interface TelegramUser {
  id: number;
  is_bot?: boolean;
  first_name?: string;
  last_name?: string;
  username?: string;
}

export interface TelegramPhotoSize {
  file_id: string;
  file_unique_id: string;
  width: number;
  height: number;
  file_size?: number;
}

export interface TelegramDocument {
  file_id: string;
  file_unique_id: string;
  file_name?: string;
  mime_type?: string;
  file_size?: number;
}

export interface TelegramVideo {
  file_id: string;
  file_unique_id: string;
  mime_type?: string;
  file_size?: number;
}

export interface TelegramMessage {
  message_id: number;
  from?: TelegramUser;
  chat: TelegramChat;
  /** Epoch en segundos. */
  date: number;
  text?: string;
  /** Pie de un adjunto (foto, documento, video). */
  caption?: string;
  photo?: TelegramPhotoSize[];
  document?: TelegramDocument;
  video?: TelegramVideo;
  /** Lo que no se soporta todavía (nota de voz, audio, sticker, ubicación...) no se tipa:
   *  `rawMessageType()` solo necesita saber que no cae en ninguno de los casos de arriba. */
}

/**
 * Un `Update` ya resuelto contra su bot.
 *
 * Es el análogo de `MessengerInboundEvent`/`WhatsAppInboundEvent`: lo que se persiste en
 * el buffer y lo que recibe `workflows.execute()` como contexto del canal.
 */
export interface TelegramInboundEvent {
  /** `TelegramConfig.id` del bot que recibió el mensaje. */
  telegramConfigId: string;
  /** Chat id de quien escribe, como string (Prisma/Redis lo tratan como texto). */
  chatId: string;
  /** `update_id`, como string. */
  updateId: string;
  /** `message.message_id`, como string. */
  messageId: string;
  /** Epoch ms. */
  timestamp?: number;
  message: TelegramMessage;
}

export default TelegramInboundEvent;
