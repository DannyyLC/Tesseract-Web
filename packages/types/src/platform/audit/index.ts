import { UserRole } from '../../identity/users';

/**
 * Bitácora de auditoría: quién vio o cambió qué, cuándo y desde dónde.
 *
 * Nunca trae contenido: de un cambio solo los nombres de los campos, y la ruta como plantilla
 * (`/admin/conversations/:id`), no la URL real.
 */

/**
 * Acciones con nombre propio (login, 2FA, invitar…). Las rutas del super admin se registran con
 * un verbo derivado del método (`list`, `view`, `create`, `update`, `delete`) o con el último
 * tramo de la ruta (`deactivate`, `test-execute`…), así que `action` puede traer otros valores:
 * el front muestra el valor tal cual cuando no tiene traducción.
 */
export const AUDIT_ACTIONS = [
  'list',
  'view',
  'create',
  'update',
  'delete',
  'login',
  'login-google',
  'verify-2fa',
  'setup-2fa',
  'enable-2fa',
  'disable-2fa',
  'regenerate-backup-codes',
  'change-password',
  'reset-password-request',
  'reset-password',
  'logout-all',
  'block',
  'unblock',
  'invite-user',
  'cancel-invitation',
  'update-status-or-role',
  'transfer-ownership',
  'leave-organization',
  'link',
  'unlink',
  'request-connection',
  'bulk-delete',
  'clear',
  'import',
  'disconnect',
  'link-whatsapp-outbound',
] as const;

export type KnownAuditAction = (typeof AUDIT_ACTIONS)[number];

/** Quién actuó: el equipo de super admin o un usuario de la organización. */
export enum AuditActorScope {
  SUPER_ADMIN = 'SUPER_ADMIN',
  ORGANIZATION = 'ORGANIZATION',
}

export interface AuditLogDto {
  id: string;
  /** ISO 8601. */
  timestamp: string;
  userId: string | null;
  userEmail: string;
  userName: string;
  actorRole: UserRole | null;
  action: string;
  resource: string;
  resourceId: string | null;
  method: string;
  /** Plantilla de la ruta, p. ej. `/admin/conversations/:id`. */
  endpoint: string;
  statusCode: number;
  success: boolean;
  errorMessage: string | null;
  /** En milisegundos. */
  duration: number | null;
  ipAddress: string;
  userAgent: string | null;
  /** Organización afectada (para un super admin, la del recurso que tocó). */
  organizationId: string | null;
  organizationName: string | null;
  /** Solo los nombres de los campos que se mandaron a cambiar, nunca sus valores. */
  changedFields: string[];
}

export interface AuditLogListResult {
  data: AuditLogDto[];
  meta: { total: number; page: number; limit: number; totalPages: number };
}

/**
 * Quién actuó, visto desde la organización: un miembro de su equipo, el equipo de soporte de
 * Tesseract (cuentas de la organización de plataforma) o alguien sin cuenta (un login fallido
 * con un correo que no existe).
 */
export enum OrganizationAuditActorKind {
  MEMBER = 'MEMBER',
  SUPPORT = 'SUPPORT',
  UNKNOWN = 'UNKNOWN',
}

/**
 * Un evento de la bitácora tal como lo ve un OWNER/ADMIN de la organización.
 *
 * Más corto que `AuditLogDto` a propósito: sin ruta, código HTTP, duración, navegador ni nombres
 * de campos. Son para diagnosticar, no le dicen nada a un cliente y exponen cómo está hecho el
 * sistema: la bitácora de la organización es un resumen de acciones. Y si actuó soporte de Tesseract, sin nombre,
 * correo ni IP de la persona: la organización sabe que entró soporte, no quién en particular.
 */
export interface OrganizationAuditLogDto {
  id: string;
  /** ISO 8601. */
  timestamp: string;
  actorKind: OrganizationAuditActorKind;
  /** Vacíos cuando `actorKind` es SUPPORT. */
  userId: string | null;
  userName: string;
  userEmail: string;
  ipAddress: string | null;
  action: string;
  resource: string;
  success: boolean;
}

export interface OrganizationAuditLogListResult {
  data: OrganizationAuditLogDto[];
  meta: { total: number; page: number; limit: number; totalPages: number };
}
