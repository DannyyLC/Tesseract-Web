import { Injectable } from '@nestjs/common';
import {
  ChannelBufferedMessage,
  ChannelDrainedWindow,
  ChannelMessageQueueService,
} from '../shared/channel-message-queue.service';
import { TelegramInboundEvent } from './dto/telegram-inbound-event.dto';

/**
 * Silencio que hay que esperar antes de responder. La ventana es *deslizante*: cada
 * mensaje nuevo la reinicia, así que se responde cuando la persona deja de escribir, no
 * a los N segundos del primer mensaje.
 */
export const TELEGRAM_WINDOW_SECONDS = Number(process.env.TELEGRAM_WINDOW_SECONDS ?? 8);

/**
 * Tope total de espera. Sin él, alguien que escribe cada 7 segundos extendería la
 * ventana para siempre y el bot nunca contestaría. Al alcanzarlo se responde con lo
 * acumulado; lo que llegue después arma la siguiente ventana, así que no se pierde
 * nada — solo se parte la respuesta en dos.
 */
export const TELEGRAM_MAX_WINDOW_SECONDS = Number(process.env.TELEGRAM_MAX_WINDOW_SECONDS ?? 40);

export type BufferedMessage = ChannelBufferedMessage<TelegramInboundEvent>;
export type DrainedWindow = ChannelDrainedWindow<TelegramInboundEvent>;

/**
 * Buffer de mensajes entrantes de Telegram.
 *
 * Toda la mecánica vive en {@link ChannelMessageQueueService}; aquí solo se fija el
 * namespace de las claves y el largo de la ventana de este canal.
 */
@Injectable()
export class TelegramMessageQueueService extends ChannelMessageQueueService<TelegramInboundEvent> {
  protected readonly keyPrefix = 'tg';
  protected readonly windowSeconds = TELEGRAM_WINDOW_SECONDS;
}
