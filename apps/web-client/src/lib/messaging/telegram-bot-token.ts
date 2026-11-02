/**
 * `<id numérico>:<secreto>`, como lo emite @BotFather. Solo filtra errores de tipeo: la
 * validez real la confirma Telegram con `getMe` al guardar.
 */
const BOT_TOKEN_FORMAT = /^\d+:[A-Za-z0-9_-]+$/;

export const isValidTelegramBotToken = (token: string): boolean => BOT_TOKEN_FORMAT.test(token);
