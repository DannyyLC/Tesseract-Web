import * as crypto from 'crypto';

/** Ventana máxima entre el timestamp de la firma y ahora; cierra el replay de firmas capturadas. */
export const YCLOUD_SIGNATURE_TOLERANCE_SECONDS = 300;

export type YCloudSignatureResult =
  | { valid: true }
  | { valid: false; reason: 'missing' | 'malformed' | 'stale' | 'mismatch' };

/**
 * Verifica el header `YCloud-Signature` (`t=<unix>,s=<hmac_hex>`): el HMAC SHA-256 de
 * `<timestamp>.<rawBody>` con el secreto del endpoint. Acepta `v1` como alias de `s`.
 *
 * Cada endpoint de webhook en YCloud tiene su propio secreto, así que se aceptan varios: el
 * webhook de partner puede vivir en un endpoint aparte (su secreto) o en el de mensajes.
 *
 * @param rawBody Body crudo. Un `JSON.stringify` del body parseado no reproduce lo firmado.
 */
export function verifyYCloudSignature(
  rawBody: string,
  signatureHeader: string | undefined,
  secrets: (string | undefined)[],
  nowMs: number = Date.now(),
): YCloudSignatureResult {
  const usableSecrets = secrets.filter((secret): secret is string => !!secret);
  if (usableSecrets.length === 0 || !signatureHeader) return { valid: false, reason: 'missing' };

  // Parseo tolerante: el header puede venir con partes faltantes o en otro orden.
  let timestamp: string | undefined;
  let signature: string | undefined;
  for (const part of signatureHeader.split(',')) {
    const separator = part.indexOf('=');
    if (separator === -1) continue;
    const key = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (key === 't') timestamp = value;
    else if (key === 's' || key === 'v1') signature = value;
  }
  if (!timestamp || !signature) return { valid: false, reason: 'malformed' };

  // La unidad se detecta sola: en segundos ronda 1.7e9, en milisegundos 1.7e12.
  const rawTimestamp = Number(timestamp);
  if (!Number.isFinite(rawTimestamp)) return { valid: false, reason: 'malformed' };
  const timestampSeconds = rawTimestamp > 1e12 ? rawTimestamp / 1000 : rawTimestamp;
  if (Math.abs(nowMs / 1000 - timestampSeconds) > YCLOUD_SIGNATURE_TOLERANCE_SECONDS) {
    return { valid: false, reason: 'stale' };
  }

  const received = Buffer.from(signature, 'utf8');
  const matches = usableSecrets.some((secret) => {
    const expected = Buffer.from(
      crypto.createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex'),
      'utf8',
    );
    // timingSafeEqual exige buffers del mismo largo.
    return received.length === expected.length && crypto.timingSafeEqual(received, expected);
  });

  return matches ? { valid: true } : { valid: false, reason: 'mismatch' };
}
