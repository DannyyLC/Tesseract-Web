import { TelegramConfig } from '@tesseract/database';

/** Lo que las respuestas HTTP devuelven de un `TelegramConfig`: sin las dos credenciales. */
export type PublicTelegramConfig = Omit<TelegramConfig, 'botToken' | 'webhookSecretToken'> & {
  credentials: { hasBotToken: boolean; hasWebhookSecret: boolean };
};

/**
 * `botToken` y `webhookSecretToken` se guardan cifrados con KMS: ninguna respuesta HTTP
 * debe devolverlos, ni siquiera cifrados. En su lugar va un resumen (`credentials`) que
 * dice qué está cargado sin revelarlo.
 */
export function toPublicTelegramConfig(config: TelegramConfig): PublicTelegramConfig {
  const { botToken, webhookSecretToken, ...rest } = config;
  return {
    ...rest,
    credentials: {
      hasBotToken: Boolean(botToken),
      hasWebhookSecret: Boolean(webhookSecretToken),
    },
  };
}
