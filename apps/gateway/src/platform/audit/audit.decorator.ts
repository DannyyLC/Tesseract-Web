import { SetMetadata } from '@nestjs/common';
import { AuditTarget } from './audit-route';

export const AUDIT_METADATA_KEY = 'audit:target';
export const SKIP_AUDIT_METADATA_KEY = 'audit:skip';

/**
 * Registra este endpoint en la bitácora con una acción y un recurso propios.
 *
 * Las rutas de `/admin` que llama un super admin se registran solas (ver `deriveAdminTarget`);
 * este decorador es para lo demás: login, 2FA, invitaciones, borrados… o para darle a una ruta
 * de admin un nombre mejor que el derivado.
 *
 * @param options.resourceIdParam - Parámetro de ruta con el id del recurso. Por defecto `id`.
 * @param options.dedupeMinutes - Ventana en la que no se repite el mismo evento (ver `AuditTarget`).
 * @param options.toggle - Interruptor del body que decide la acción (ver `AuditTarget.toggle`).
 */
export const Audit = (
  action: string,
  resource: string,
  options: { resourceIdParam?: string; dedupeMinutes?: number; toggle?: AuditTarget['toggle'] } = {},
) =>
  SetMetadata(AUDIT_METADATA_KEY, {
    action,
    resource,
    resourceIdParam: options.resourceIdParam ?? 'id',
    ...(options.dedupeMinutes && { dedupeMinutes: options.dedupeMinutes }),
    ...(options.toggle && { toggle: options.toggle }),
  } satisfies AuditTarget);

/** El interruptor de "activo" de canales y números: `{ isActive }` → activó / desactivó. */
export const IS_ACTIVE_TOGGLE = { field: 'isActive', on: 'activate', off: 'deactivate' } as const;

/** Excluye una ruta de `/admin` del registro automático (p. ej. un sondeo frecuente). */
export const SkipAudit = () => SetMetadata(SKIP_AUDIT_METADATA_KEY, true);
