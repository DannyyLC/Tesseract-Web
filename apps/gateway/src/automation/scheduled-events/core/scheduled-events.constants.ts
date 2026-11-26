/** Nombre de la tool especial en `tool_catalog` (ver `seed-data.ts`). */
export const SCHEDULED_EVENTS_TOOL_NAME = 'scheduled_events';

/**
 * Rutas que invocan Cloud Scheduler y Cloud Tasks. Incluyen el prefijo global `api` porque la URL
 * se arma completa, sin pasar por el enrutado de Nest. El job de Cloud Scheduler ya apunta a
 * `DISPATCH`: no cambiarla sin cambiar el job.
 */
export const EVENTS_DISPATCH_PATH = '/api/scheduled-events/internal/dispatch';
export const EVENTS_EXECUTE_PATH = '/api/scheduled-events/internal/execute';

/**
 * Qué ejecuta un evento. Se guarda como texto (columna `action`) para poder agregar acciones sin
 * migración; este enum es la lista válida.
 */
export enum ScheduledEventAction {
  /** Despierta al agente de una conversación (seguimientos, recordatorios). */
  AGENT_TURN = 'AGENT_TURN',
  /** Cierra las conversaciones inactivas de una organización (obligatorio, cada hora). */
  CLOSE_INACTIVE_CONVERSATIONS = 'CLOSE_INACTIVE_CONVERSATIONS',
  CLEANUP_VERIFICATIONS = 'CLEANUP_VERIFICATIONS',
  CLEANUP_REFRESH_TOKENS = 'CLEANUP_REFRESH_TOKENS',
  CLEANUP_WEBHOOK_EVENTS = 'CLEANUP_WEBHOOK_EVENTS',
  CLEANUP_NOTIFICATIONS = 'CLEANUP_NOTIFICATIONS',
  PROBE_TOOL_CREDENTIALS = 'PROBE_TOOL_CREDENTIALS',
  RETRY_CFDI = 'RETRY_CFDI',
  PURGE_AUDIT_LOGS = 'PURGE_AUDIT_LOGS',
  PURGE_SCHEDULED_EVENTS = 'PURGE_SCHEDULED_EVENTS',
  /** Ejecuta un cron trigger de workflow (`WorkflowCronTrigger`). Un evento recurrente por trigger. */
  RUN_CRON_TRIGGER = 'RUN_CRON_TRIGGER',
}

export const SYSTEM_ACTIONS: ReadonlySet<string> = new Set(
  Object.values(ScheduledEventAction).filter(
    (action) => action !== ScheduledEventAction.AGENT_TURN,
  ),
);

export interface PlatformEventDefinition {
  systemKey: string;
  action: ScheduledEventAction;
  /** Cron de 5 campos (mismos horarios que tenían los antiguos `@Cron`). */
  recurrence: string;
  timezone: string;
}

/**
 * Eventos internos de plataforma (`PLATFORM_INTERNAL`). El despachador se asegura de que exista
 * uno por clave en cada corrida: agregar uno aquí basta para que empiece a correr.
 */
export const PLATFORM_INTERNAL_EVENTS: readonly PlatformEventDefinition[] = [
  {
    systemKey: 'platform:cleanup_verifications',
    action: ScheduledEventAction.CLEANUP_VERIFICATIONS,
    recurrence: '0 * * * *',
    timezone: 'UTC',
  },
  {
    systemKey: 'platform:cleanup_refresh_tokens',
    action: ScheduledEventAction.CLEANUP_REFRESH_TOKENS,
    recurrence: '0 0 * * *',
    timezone: 'UTC',
  },
  {
    systemKey: 'platform:cleanup_webhook_events',
    action: ScheduledEventAction.CLEANUP_WEBHOOK_EVENTS,
    recurrence: '0 0 * * *',
    timezone: 'UTC',
  },
  {
    systemKey: 'platform:cleanup_notifications',
    action: ScheduledEventAction.CLEANUP_NOTIFICATIONS,
    recurrence: '0 0 * * *',
    timezone: 'UTC',
  },
  {
    systemKey: 'platform:probe_tool_credentials',
    action: ScheduledEventAction.PROBE_TOOL_CREDENTIALS,
    recurrence: '0 3 * * *',
    timezone: 'UTC',
  },
  {
    systemKey: 'platform:purge_audit_logs',
    action: ScheduledEventAction.PURGE_AUDIT_LOGS,
    recurrence: '30 3 * * *',
    timezone: 'UTC',
  },
  {
    systemKey: 'platform:retry_cfdi',
    action: ScheduledEventAction.RETRY_CFDI,
    recurrence: '0 4 * * *',
    timezone: 'UTC',
  },
  {
    systemKey: 'platform:purge_scheduled_events',
    action: ScheduledEventAction.PURGE_SCHEDULED_EVENTS,
    recurrence: '30 4 * * *',
    timezone: 'UTC',
  },
];

/** Cierre obligatorio de conversaciones: uno por organización, cada hora. */
export const ENFORCED_CLOSE_RECURRENCE = '0 * * * *';

export function enforcedCloseSystemKey(organizationId: string): string {
  return `org:${organizationId}:close_inactive`;
}

/** Evento recurrente que ejecuta un cron trigger de workflow: uno por trigger activo. */
export function cronTriggerSystemKey(triggerId: string): string {
  return `cron-trigger:${triggerId}`;
}
