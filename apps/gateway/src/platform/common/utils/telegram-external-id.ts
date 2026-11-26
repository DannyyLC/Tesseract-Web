/**
 * Identificador con el que se guarda a un contacto de Telegram en `EndUser.externalId`.
 *
 * El chat id de Telegram no es un teléfono ni un email, así que va en el identificador
 * libre; se prefija con el `TelegramConfig.id` porque el mismo chat id puede repetirse
 * entre bots distintos.
 *
 * Vive aquí y no repetido en cada llamador por la misma razón que `messengerExternalId`:
 * hay dos lados que TIENEN que coincidir —el que crea la fila al llegar el primer mensaje
 * y el que la busca para decidir si el contacto está bloqueado—. Si se separan, el
 * bloqueo deja de empatar y le contestas a quien prometiste no contestarle.
 */
export function telegramExternalId(telegramConfigId: string, chatId: string): string {
  return `telegram:${telegramConfigId}:${chatId}`;
}
