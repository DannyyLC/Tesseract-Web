/**
 * Funciones puras de la bitácora: de una petición HTTP a qué se registra. Separadas del
 * interceptor para poder probarlas sin levantar Nest.
 */

/** Lo que se registra de una petición, antes de saber cómo terminó. */
export interface AuditTarget {
  action: string;
  resource: string;
  /** Nombre del parámetro de ruta que identifica al recurso, si lo hay. */
  resourceIdParam?: string;
  /**
   * Si el mismo usuario ya registró esta acción sobre este recurso en los últimos N minutos, no se
   * vuelve a registrar. Para lecturas que el front repite solas (revalidar al recuperar el foco):
   * a la bitácora le importa que alguien abrió la conversación, no cuántas veces se refrescó.
   */
  dedupeMinutes?: number;
}

const PREFIXES_TO_DROP = new Set(['api', 'admin']);

const METHOD_VERB: Record<string, string> = {
  GET: 'view',
  POST: 'create',
  PUT: 'update',
  PATCH: 'update',
  DELETE: 'delete',
};

const isParam = (segment: string) => segment.startsWith(':');

/**
 * Deriva acción y recurso de una ruta del super admin, para no tener que decorar a mano cada
 * endpoint de `/admin` (y que uno nuevo quede registrado sin acordarse).
 *
 * - `GET` sin parámetros es `list`; con alguno, `view`. `GET /admin/conversations` → list;
 *   `GET /admin/conversations/:id` → view.
 * - `POST` con tramos fijos después del último parámetro los toma como la acción:
 *   `POST /admin/organizations/:id/deactivate` → deactivate sobre `organizations`.
 * - El resto usa el verbo del método y todos los tramos fijos como recurso:
 *   `PATCH /admin/organizations/:id/custom-limits` → update sobre `organizations/custom-limits`.
 */
export function deriveAdminTarget(method: string, routePattern: string): AuditTarget {
  const segments = routePattern
    .split('/')
    .filter(Boolean)
    .filter((segment, index) => !(index < 2 && PREFIXES_TO_DROP.has(segment)));

  const lastParamIndex = segments.map(isParam).lastIndexOf(true);
  const resourceIdParam = lastParamIndex === -1 ? undefined : segments[lastParamIndex].slice(1);
  const statics = (list: string[]) => list.filter((segment) => !isParam(segment));
  const upper = method.toUpperCase();

  if (upper === 'POST' && lastParamIndex !== -1 && lastParamIndex < segments.length - 1) {
    return {
      action: segments.slice(lastParamIndex + 1).join('-'),
      resource: statics(segments.slice(0, lastParamIndex)).join('/'),
      resourceIdParam,
    };
  }

  const action =
    upper === 'GET' ? (lastParamIndex === -1 ? 'list' : 'view') : (METHOD_VERB[upper] ?? upper);
  return { action, resource: statics(segments).join('/'), resourceIdParam };
}

/** Si la ruta es del panel de super admin (`/api/admin/...`). */
export function isAdminRoute(routePattern: string): boolean {
  const segments = routePattern.split('/').filter(Boolean);
  return segments[0] === 'admin' || (segments[0] === 'api' && segments[1] === 'admin');
}

/**
 * Los NOMBRES de los campos que se mandaron a cambiar; nunca sus valores. Un body que no es un
 * objeto plano (archivo, texto) no aporta nombres.
 */
export function changedFieldNames(method: string, body: unknown): string[] {
  if (method.toUpperCase() === 'GET') return [];
  if (!body || typeof body !== 'object' || Array.isArray(body)) return [];
  return Object.keys(body).sort();
}

/** Recorta un mensaje de error: es para orientarse, no para guardar el detalle completo. */
export function shortError(message: string | undefined, max = 200): string | undefined {
  if (!message) return undefined;
  return message.length > max ? `${message.slice(0, max - 1)}…` : message;
}
