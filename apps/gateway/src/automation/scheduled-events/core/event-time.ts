import { CronTime } from 'cron';
import { zonedParts, zonedTimeToUtc } from '@/platform/common/utils/zoned-dates';

/**
 * Fechas de los eventos. Las columnas son `timestamp(3)` sin zona (contenido UTC), así que todo
 * lo que va a SQL crudo se pasa como texto UTC sin `Z` y con cast explícito: comparar contra
 * `now()` (timestamptz) dejaría la conversión a la zona de la sesión. Ver CLAUDE.md.
 */
export function toPgTimestamp(date: Date): string {
  return date.toISOString().replace('T', ' ').replace('Z', '');
}

/** Siguiente ocurrencia de un cron de 5 campos, estrictamente después de `after`. */
export function nextCronOccurrence(expression: string, timezone: string, after: Date): Date {
  const cron = new CronTime(expression, timezone);
  // `getNextDateFrom` devuelve la siguiente ocurrencia DESPUÉS de la fecha dada.
  return cron.getNextDateFrom(after).toJSDate();
}

/** `true` si la expresión cron es válida para `cron`. */
export function isValidCron(expression: string, timezone: string): boolean {
  try {
    new CronTime(expression, timezone);
    return true;
  } catch {
    return false;
  }
}

const LOCAL_DATETIME = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/;

/**
 * Convierte "AAAA-MM-DD HH:MM" en hora local de `timezone` a un instante UTC. Devuelve `null` si
 * el formato no es válido. Es lo que manda el agente cuando programa algo "el lunes a las 10".
 */
export function parseLocalDateTime(value: string, timezone: string): Date | null {
  const match = LOCAL_DATETIME.exec(value.trim());
  if (!match) return null;

  const [, y, mo, d, h, mi] = match.map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null;

  const instant = new Date(zonedTimeToUtc(y, mo, d, h, timezone).getTime() + mi * 60_000);

  // Rechaza fechas que no existen (31 de febrero): al volver a leerlas en la zona, no coinciden.
  const back = zonedParts(instant, timezone);
  if (back.year !== y || back.month !== mo || back.day !== d) return null;

  return instant;
}

const WEEKDAYS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

/** "martes 25 nov, 17:00" en la zona dada. */
export function formatLocal(date: Date, timezone: string): string {
  const parts = zonedParts(date, timezone);
  const weekday = WEEKDAYS[new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay()];
  const hh = String(parts.hour).padStart(2, '0');
  const mm = String(parts.minute).padStart(2, '0');
  return `${weekday} ${parts.day} ${MONTHS[parts.month - 1]}, ${hh}:${mm}`;
}

/** "en 2 h 40 min", "en 3 días", "hace 5 min". Para que el modelo no haga aritmética. */
export function formatRelative(target: Date, now: Date): string {
  const diffMinutes = Math.round((target.getTime() - now.getTime()) / 60_000);
  const past = diffMinutes < 0;
  const minutes = Math.abs(diffMinutes);

  let text: string;
  if (minutes < 60) {
    text = `${minutes} min`;
  } else if (minutes < 48 * 60) {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    text = m ? `${h} h ${m} min` : `${h} h`;
  } else {
    text = `${Math.round(minutes / (24 * 60))} días`;
  }

  return past ? `hace ${text}` : `en ${text}`;
}
