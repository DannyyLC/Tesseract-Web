import { isAxiosError } from 'axios';

/** Mensaje legible de algo lanzado en un `catch`, que TypeScript tipa como `unknown`. */
export function errorMessage(error: unknown, fallback = 'Unknown error'): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  return fallback;
}

/** Hasta dónde se siguen `cause` y los errores agrupados: evita ciclos y logs enormes. */
const MAX_ERROR_DEPTH = 3;

/**
 * Todo lo que un error dice de sí mismo, para logs: tipo, mensaje, `code` (ECONNREFUSED,
 * ENOTFOUND…), su `cause` y los errores de un AggregateError. No lee nada más del error
 * (`config`, `response`, headers): ahí es donde viajan tokens y cuerpos de petición.
 *
 * `errorMessage` solo lee `.message`, y hay errores de red de Node que llegan sin mensaje
 * propio: un AggregateError al fallar la conexión, o `fetch failed` con el motivo en `cause`.
 * Con solo el mensaje, el log de un encolado fallido quedaba en blanco y escondía la causa.
 */
export function describeError(error: unknown, depth = 0): string {
  if (!(error instanceof Error)) {
    if (typeof error === 'string') return error || '(error vacío)';
    // Un objeto lanzado a mano se describe solo por su tipo, nunca se serializa: podría traer
    // credenciales o datos del cliente y terminarían completos en el log.
    return `(valor lanzado de tipo ${error === null ? 'null' : typeof error})`;
  }

  const code = (error as { code?: unknown }).code;
  let text = error.message ? `${error.name}: ${error.message}` : error.name;
  if (typeof code === 'string' || typeof code === 'number') text += ` [${code}]`;

  if (depth >= MAX_ERROR_DEPTH) return text;

  if (error instanceof AggregateError && error.errors.length > 0) {
    text += ` (${error.errors.map((inner) => describeError(inner, depth + 1)).join('; ')})`;
  }
  if (error.cause !== undefined) {
    text += ` — causa: ${describeError(error.cause, depth + 1)}`;
  }
  return text;
}

/**
 * Detalle de un error HTTP de axios: lo que respondió el proveedor, que es donde viene el
 * motivo real del rechazo (el `message` de axios solo dice el status).
 */
export function httpErrorDetail(error: unknown): string {
  if (isAxiosError(error) && error.response?.data !== undefined) {
    return JSON.stringify(error.response.data);
  }
  return errorMessage(error);
}

/** `error_description` de una respuesta OAuth de Google, o el mensaje del error. */
export function oauthErrorDescription(error: unknown): string {
  if (isAxiosError<{ error_description?: string }>(error)) {
    const description = error.response?.data?.error_description;
    if (description) return description;
  }
  return errorMessage(error);
}
