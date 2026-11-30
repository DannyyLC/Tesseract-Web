/**
 * Ruta del worker que Cloud Tasks invoca para procesar una ventana de mensajes.
 *
 * Incluye el prefijo global `api` que fija `main.ts`, porque Cloud Tasks recibe la URL
 * absoluta y no pasa por el enrutado de Nest para construirla. Vive aparte para que el
 * controlador que encola y el que atiende no se importen entre sí.
 */
export const TELEGRAM_WORKER_PATH = '/api/telegram-config/internal/process-window';

/** Identificador de proveedor para la tabla de deduplicación de webhooks. */
export const WEBHOOK_PROVIDER_TELEGRAM = 'telegram';

/** Prefijo de los nombres de tarea en Cloud Tasks (`wa` WhatsApp, `ms` Messenger). */
export const TELEGRAM_TASK_PREFIX = 'tg';
