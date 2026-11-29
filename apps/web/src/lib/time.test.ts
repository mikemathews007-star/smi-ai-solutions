import { describe, expect, it } from 'vitest';
import { utcToZonedLocal, zonedLocalToUtc } from './time';

describe('zoned time conversion', () => {
  it('converts wall-clock time in a zone to UTC, across DST', () => {
    expect(zonedLocalToUtc('2026-01-15T09:30', 'America/Chicago')!.toISOString()).toBe('2026-01-15T15:30:00.000Z'); // CST
    expect(zonedLocalToUtc('2026-07-15T09:30', 'America/Chicago')!.toISOString()).toBe('2026-07-15T14:30:00.000Z'); // CDT
    expect(zonedLocalToUtc('2026-07-15T09:30', 'Asia/Kolkata')!.toISOString()).toBe('2026-07-15T04:00:00.000Z');
    expect(zonedLocalToUtc('2026-07-15T09:30', 'UTC')!.toISOString()).toBe('2026-07-15T09:30:00.000Z');
    expect(zonedLocalToUtc('not a date', 'UTC')).toBeNull();
  });

  it('round-trips for datetime-local inputs', () => {
    const d = new Date('2026-03-08T16:45:00Z'); // US DST starts this day
    const local = utcToZonedLocal(d, 'America/New_York');
    expect(local).toBe('2026-03-08T12:45');
    expect(zonedLocalToUtc(local, 'America/New_York')!.toISOString()).toBe(d.toISOString());
  });
});
