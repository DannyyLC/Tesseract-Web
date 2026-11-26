import {
  formatLocal,
  formatRelative,
  isValidCron,
  nextCronOccurrence,
  parseLocalDateTime,
  toPgTimestamp,
} from './event-time';

describe('event-time', () => {
  it('toPgTimestamp deja el instante en UTC sin zona', () => {
    expect(toPgTimestamp(new Date('2026-11-25T18:05:09.123Z'))).toBe('2026-11-25 18:05:09.123');
  });

  it('parseLocalDateTime interpreta la hora en la zona dada', () => {
    // Ciudad de México es UTC-6 (sin horario de verano desde 2022).
    const instant = parseLocalDateTime('2026-12-01 10:30', 'America/Mexico_City');
    expect(instant?.toISOString()).toBe('2026-12-01T16:30:00.000Z');
  });

  it('parseLocalDateTime rechaza formatos y fechas inválidas', () => {
    expect(parseLocalDateTime('mañana a las 10', 'UTC')).toBeNull();
    expect(parseLocalDateTime('2026-02-31 10:00', 'UTC')).toBeNull();
    expect(parseLocalDateTime('2026-12-01 25:00', 'UTC')).toBeNull();
  });

  it('formatLocal escribe día, fecha y hora en español y en la zona', () => {
    expect(formatLocal(new Date('2026-11-25T23:00:00.000Z'), 'America/Mexico_City')).toBe(
      'miércoles 25 nov, 17:00',
    );
  });

  it('formatRelative evita que el modelo haga aritmética', () => {
    const now = new Date('2026-11-25T12:00:00.000Z');
    expect(formatRelative(new Date('2026-11-25T14:40:00.000Z'), now)).toBe('en 2 h 40 min');
    expect(formatRelative(new Date('2026-11-25T12:20:00.000Z'), now)).toBe('en 20 min');
    expect(formatRelative(new Date('2026-11-28T12:00:00.000Z'), now)).toBe('en 3 días');
    expect(formatRelative(new Date('2026-11-25T11:55:00.000Z'), now)).toBe('hace 5 min');
  });

  it('nextCronOccurrence da la siguiente hora en punto', () => {
    const next = nextCronOccurrence('0 * * * *', 'UTC', new Date('2026-11-25T18:20:00.000Z'));
    expect(next.toISOString()).toBe('2026-11-25T19:00:00.000Z');
  });

  it('isValidCron', () => {
    expect(isValidCron('30 3 * * *', 'UTC')).toBe(true);
    expect(isValidCron('no es cron', 'UTC')).toBe(false);
  });
});
