/**
 * Lo común a toda llamada a la API v2 de YCloud: base URL y headers de autenticación. Lo usan el
 * transporter (mensajes) y el cliente de partner (Embedded Signup), para que la llave y la base
 * vivan en un solo lugar.
 */
export const YCLOUD_API_BASE = process.env.YCLOUD_API_BASE ?? 'https://api.ycloud.com/v2';

/** Se lee en cada llamada, no al cargar el módulo: los tests y el arranque la fijan después. */
export function ycloudHeaders(): Record<string, string> {
  return {
    'X-API-Key': process.env.Y_CLOUD_API_KEY ?? '',
    'Content-Type': 'application/json',
  };
}

/**
 * `partnerCustomerId` configurado en la consola de YCloud para la plataforma. Es uno solo para
 * todos los clientes: viaja en cada link de alta y el webhook de vinculación debe traerlo igual.
 * Lanza si falta, para no crear links que el webhook luego no podría reconocer.
 */
export function ycloudPartnerCustomerId(): string {
  const value = process.env.Y_CLOUD_PARTNER_CUSTOMER_ID?.trim();
  if (!value) {
    throw new Error('Y_CLOUD_PARTNER_CUSTOMER_ID no está configurado');
  }
  return value;
}
