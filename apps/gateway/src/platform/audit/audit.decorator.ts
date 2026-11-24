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
 * @param resourceIdParam - Parámetro de ruta con el id del recurso. Por defecto `id`.
 */
export const Audit = (action: string, resource: string, resourceIdParam = 'id') =>
  SetMetadata(AUDIT_METADATA_KEY, { action, resource, resourceIdParam } satisfies AuditTarget);

/** Excluye una ruta de `/admin` del registro automático (p. ej. un sondeo frecuente). */
export const SkipAudit = () => SetMetadata(SKIP_AUDIT_METADATA_KEY, true);
