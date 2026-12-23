/**
 * Night-time delivery notice for data bundles. Providers mostly process
 * orders in working hours, so orders placed late may arrive in the morning.
 * Times are Ghana time, which is UTC all year (no daylight saving).
 */
export interface NightNotice {
  message: string;
  /** "HH:MM", Ghana time. */
  start: string;
  end: string;
}

export const DEFAULT_NIGHT_NOTICE_MESSAGE = 'Orders placed late at night may be delivered in the morning.';

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isValidHhmm(v: string): boolean {
  return HHMM.test(v);
}

function minutesOf(v: string): number | null {
  const m = HHMM.exec(v);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** True when `now` falls in [start, end), wrapping past midnight (e.g. 22:00–06:00). */
export function isInNightWindow(start: string, end: string, now: Date = new Date()): boolean {
  const s = minutesOf(start);
  const e = minutesOf(end);
  if (s === null || e === null || s === e) return false;
  const t = now.getUTCHours() * 60 + now.getUTCMinutes();
  return s < e ? t >= s && t < e : t >= s || t < e;
}
