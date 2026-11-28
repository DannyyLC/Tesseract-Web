/**
 * Proveedores del catálogo de herramientas que NO piden credenciales al cliente:
 *
 * - `none` / `custom`: corren dentro de la plataforma sin cuenta externa (calculadora,
 *   HTTP request con su propia config, handoff humano).
 * - `platform`: herramientas de la plataforma que se autentican con lo nuestro (eventos
 *   programados, datasets, WhatsApp Outbound). El gateway firma sus propios tokens y Cloud
 *   Scheduler / Cloud Tasks entran con la cuenta de servicio; no hay OAuth del cliente.
 */
const NO_CREDENTIALS_PROVIDERS = new Set(['none', 'custom', 'platform']);

/**
 * `true` si conectar la herramienta pide credenciales del cliente (hoy, OAuth de Google).
 *
 * Es la única regla para decidirlo: la usan el gateway (crear la herramienta ya conectada o
 * no) y el panel (mandar a OAuth o terminar en el modal, mostrar acciones de credenciales).
 * Antes cada lado tenía su lista y no coincidían: `platform` se mandaba a Google con un
 * `scope` vacío y Google lo rechazaba.
 */
export function toolRequiresCredentials(provider: string | null | undefined): boolean {
  const normalized = provider?.trim().toLowerCase();
  return !!normalized && !NO_CREDENTIALS_PROVIDERS.has(normalized);
}
