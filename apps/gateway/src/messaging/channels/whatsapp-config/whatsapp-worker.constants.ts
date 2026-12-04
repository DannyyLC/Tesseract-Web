/**
 * Ruta del worker que Cloud Tasks invoca para procesar una ventana de mensajes.
 *
 * Incluye el prefijo global `api` que fija `main.ts`, porque Cloud Tasks recibe la
 * URL absoluta y no pasa por el enrutado de Nest para construirla. Vive aparte para
 * que el controlador que encola y el que atiende no se importen entre sí.
 */
export const WHATSAPP_WORKER_PATH = '/api/whatsapp-config/internal/process-window';

/** Identificador de proveedor para la tabla de deduplicación de webhooks. */
export const WEBHOOK_PROVIDER_YCLOUD = 'ycloud';

/** Identificador de la Cloud API de Meta en la tabla de deduplicación de webhooks. */
export const WEBHOOK_PROVIDER_META_WHATSAPP = 'meta';

/**
 * Eventos de partner de YCloud (`whatsapp.business_account.updated`) en la tabla de
 * deduplicación. Aparte de `ycloud` porque sus ids son de evento, no de mensaje.
 */
export const WEBHOOK_PROVIDER_YCLOUD_PARTNER = 'ycloud-partner';
