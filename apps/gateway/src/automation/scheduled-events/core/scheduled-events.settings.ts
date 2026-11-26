import { ConfigService } from '@nestjs/config';

/**
 * Valores de plataforma de los eventos programados. Viven en variables de entorno para poder
 * ajustarlos sin tocar código (ver docs/plans/eventos-programados.md, "Variables de entorno").
 *
 * Los límites que dependen del plan o de la organización (pendientes por conversación, horizonte)
 * NO están aquí: van en `PlanLimits` y en `Organization.customMax…`.
 */
export interface ScheduledEventsSettings {
  /** Cola de Cloud Tasks dedicada (`tesseract-events`). */
  queue: string;
  /** `W`: cuánto mira hacia adelante el despachador. Debe ser ≥ intervalo del Scheduler. */
  dispatchWindowMinutes: number;
  toleranceMinMinutes: number;
  toleranceMaxMinutes: number;
  toleranceDefaultMinutes: number;
  /** Separación mínima entre dos eventos vivos de la misma conversación. */
  minSeparationMinutes: number;
  maxNoteLength: number;
  /** Días que se conservan los eventos terminados (`DONE`/`EXPIRED`/`FAILED`). */
  retentionDays: number;
  inactivityMinHours: number;
  inactivityMaxHours: number;
  inactivityDefaultHours: number;
}

function intEnv(config: ConfigService, key: string, fallback: number): number {
  const raw = config.get<string | number>(key);
  if (raw === undefined || raw === null || raw === '') return fallback;
  const value = Number(raw);
  return Number.isInteger(value) && value >= 0 ? value : fallback;
}

export function readScheduledEventsSettings(config: ConfigService): ScheduledEventsSettings {
  return {
    queue: config.get<string>('GCP_EVENTS_QUEUE', '') || 'tesseract-events',
    dispatchWindowMinutes: intEnv(config, 'EVENTS_DISPATCH_WINDOW_MINUTES', 65),
    toleranceMinMinutes: intEnv(config, 'EVENTS_TOLERANCE_MIN_MINUTES', 10),
    toleranceMaxMinutes: intEnv(config, 'EVENTS_TOLERANCE_MAX_MINUTES', 1440),
    toleranceDefaultMinutes: intEnv(config, 'EVENTS_TOLERANCE_DEFAULT_MINUTES', 120),
    minSeparationMinutes: intEnv(config, 'EVENTS_MIN_SEPARATION_MINUTES', 60),
    maxNoteLength: intEnv(config, 'EVENTS_MAX_NOTE_LENGTH', 1000),
    retentionDays: intEnv(config, 'EVENTS_RETENTION_DAYS', 90),
    inactivityMinHours: intEnv(config, 'CONVERSATION_INACTIVITY_MIN_HOURS', 1),
    inactivityMaxHours: intEnv(config, 'CONVERSATION_INACTIVITY_MAX_HOURS', 720),
    inactivityDefaultHours: intEnv(config, 'CONVERSATION_INACTIVITY_DEFAULT_HOURS', 168),
  };
}

/**
 * Horas de inactividad efectivas de una conversación: las del workflow o, si no tiene, el valor
 * por defecto de plataforma; siempre dentro de los topes. `null` ya no significa "nunca": una
 * conversación que no se cierra acumula historial sin límite.
 *
 * No hay nivel de organización: o se deja el valor de plataforma o se ajusta por workflow.
 */
export function boundInactivityHours(
  workflowHours: number | null | undefined,
  settings: Pick<
    ScheduledEventsSettings,
    'inactivityMinHours' | 'inactivityMaxHours' | 'inactivityDefaultHours'
  >,
): number {
  const raw = workflowHours ?? settings.inactivityDefaultHours;
  const value = raw > 0 ? raw : settings.inactivityDefaultHours;
  return Math.min(settings.inactivityMaxHours, Math.max(settings.inactivityMinHours, value));
}
