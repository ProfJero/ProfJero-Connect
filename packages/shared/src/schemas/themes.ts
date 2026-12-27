import { z } from 'zod';

/**
 * Seasonal themes: light decorations on the logo, header and hero for
 * holidays. One theme at a time; scheduled themes switch on and off by
 * themselves. Dates are Ghana time (Africa/Accra is UTC+0, all year).
 */

export const THEME_IDS = [
  'christmas',
  'new_year',
  'valentine',
  'easter',
  'eid_fitr',
  'eid_adha',
  'independence',
  'republic',
  'founders',
  'farmers',
] as const;
export type ThemeId = (typeof THEME_IDS)[number];
export const ThemeIdSchema = z.enum(THEME_IDS);

export interface ThemeInfo {
  name: string;
  /** How the anchor date is found. */
  anchor: 'fixed' | 'easter' | 'farmers' | 'eid';
  /** Fixed themes: month (1–12) and day of the anchor date. */
  month?: number;
  day?: number;
  /** Shown under the name in admin. */
  dateNote: string;
  defaultGreeting: string;
  defaultBefore: number;
  defaultAfter: number;
}

export const THEMES: Record<ThemeId, ThemeInfo> = {
  christmas: { name: 'Christmas', anchor: 'fixed', month: 12, day: 25, dateNote: '25 December', defaultGreeting: 'Merry Christmas from ProfJero Connect!', defaultBefore: 24, defaultAfter: 6 },
  new_year: { name: 'New Year', anchor: 'fixed', month: 1, day: 1, dateNote: '1 January', defaultGreeting: 'Happy New Year {year} from ProfJero Connect!', defaultBefore: 0, defaultAfter: 4 },
  valentine: { name: "Valentine's Day", anchor: 'fixed', month: 2, day: 14, dateNote: '14 February', defaultGreeting: "Happy Valentine's Day. Send some love today.", defaultBefore: 3, defaultAfter: 0 },
  easter: { name: 'Easter', anchor: 'easter', dateNote: 'Easter Sunday, worked out each year', defaultGreeting: 'Happy Easter from ProfJero Connect!', defaultBefore: 2, defaultAfter: 1 },
  eid_fitr: { name: 'Eid al-Fitr', anchor: 'eid', dateNote: 'confirm the date each year', defaultGreeting: 'Eid Mubarak from ProfJero Connect!', defaultBefore: 0, defaultAfter: 1 },
  eid_adha: { name: 'Eid al-Adha', anchor: 'eid', dateNote: 'confirm the date each year', defaultGreeting: 'Eid Mubarak from ProfJero Connect!', defaultBefore: 0, defaultAfter: 1 },
  independence: { name: 'Independence Day', anchor: 'fixed', month: 3, day: 6, dateNote: '6 March', defaultGreeting: 'Happy Independence Day, Ghana!', defaultBefore: 1, defaultAfter: 0 },
  republic: { name: 'Republic Day', anchor: 'fixed', month: 7, day: 1, dateNote: '1 July', defaultGreeting: 'Happy Republic Day, Ghana!', defaultBefore: 0, defaultAfter: 0 },
  founders: { name: "Founders' Day", anchor: 'fixed', month: 8, day: 4, dateNote: '4 August', defaultGreeting: "Happy Founders' Day, Ghana!", defaultBefore: 0, defaultAfter: 0 },
  farmers: { name: "Farmers' Day", anchor: 'farmers', dateNote: 'first Friday of December, worked out each year', defaultGreeting: "Happy Farmers' Day! Thank you to Ghana's farmers.", defaultBefore: 0, defaultAfter: 0 },
};

/**
 * Expected Eid dates, used only to remind the admin and to prefill the
 * confirm box. An Eid theme never shows until its date is confirmed in admin,
 * because the real date follows the moon sighting.
 */
export const EID_ESTIMATES: Record<string, { eid_fitr: string; eid_adha: string }> = {
  '2027': { eid_fitr: '2027-03-10', eid_adha: '2027-05-17' },
  '2028': { eid_fitr: '2028-02-27', eid_adha: '2028-05-05' },
  '2029': { eid_fitr: '2029-02-14', eid_adha: '2029-04-24' },
  '2030': { eid_fitr: '2030-02-04', eid_adha: '2030-04-13' },
};
/** Days before an expected Eid that admin is reminded to confirm it. */
export const EID_REMINDER_DAYS = 21;

const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');

export const ThemeConfigSchema = z.object({
  enabled: z.boolean(),
  /** Days the theme starts before its date, and ends after it. */
  before: z.number().int().min(0).max(40),
  after: z.number().int().min(0).max(40),
  greeting: z.string().trim().max(140).nullable(),
});
export type ThemeConfig = z.infer<typeof ThemeConfigSchema>;

export const AppearanceSettingsSchema = z.object({
  /** schedule: themes show on their dates. always: one theme all the time. off: no themes. */
  mode: z.enum(['schedule', 'always', 'off']),
  alwaysTheme: ThemeIdSchema,
  themes: z.object(Object.fromEntries(THEME_IDS.map((id) => [id, ThemeConfigSchema])) as Record<ThemeId, typeof ThemeConfigSchema>),
  /** Confirmed Eid dates, by year. */
  eidDates: z.record(z.string().regex(/^\d{4}$/), z.object({ eid_fitr: IsoDate.nullable(), eid_adha: IsoDate.nullable() })),
});
export type AppearanceSettings = z.infer<typeof AppearanceSettingsSchema>;

export const DEFAULT_APPEARANCE_SETTINGS: AppearanceSettings = {
  mode: 'schedule',
  alwaysTheme: 'christmas',
  themes: Object.fromEntries(
    THEME_IDS.map((id) => [id, { enabled: true, before: THEMES[id].defaultBefore, after: THEMES[id].defaultAfter, greeting: null }]),
  ) as Record<ThemeId, ThemeConfig>,
  eidDates: {},
};

/** What the public site needs to draw the current theme. */
export interface PublicTheme {
  id: ThemeId;
  name: string;
  greeting: string;
  /** Last moment it shows (ISO), so caches know when to stop. */
  endsAt: string | null;
}

// ─── Dates ────────────────────────────────────────────────────────────

const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d));
const iso = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86400_000);

/** Easter Sunday (Gregorian), by the anonymous Gregorian algorithm. */
export function easterSunday(year: number): Date {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return utc(year, month, day);
}

/** Farmers' Day: the first Friday of December. */
export function farmersDay(year: number): Date {
  const first = utc(year, 12, 1);
  return addDays(first, (5 - first.getUTCDay() + 7) % 7);
}

/** The theme's date in a year, or null when it isn't known (an unconfirmed Eid). */
export function anchorDate(id: ThemeId, year: number, s: AppearanceSettings): Date | null {
  const t = THEMES[id];
  if (t.anchor === 'fixed') return utc(year, t.month!, t.day!);
  if (t.anchor === 'easter') return easterSunday(year);
  if (t.anchor === 'farmers') return farmersDay(year);
  const confirmed = s.eidDates[String(year)]?.[id as 'eid_fitr' | 'eid_adha'];
  return confirmed ? new Date(`${confirmed}T00:00:00Z`) : null;
}

export interface ThemeWindow {
  id: ThemeId;
  start: string; // YYYY-MM-DD, first day shown
  end: string; // YYYY-MM-DD, last day shown
}

/** The theme's window for the occurrence whose date falls in `year`. */
export function themeWindow(id: ThemeId, year: number, s: AppearanceSettings): ThemeWindow | null {
  const a = anchorDate(id, year, s);
  if (!a) return null;
  const c = s.themes[id] ?? DEFAULT_APPEARANCE_SETTINGS.themes[id];
  return { id, start: iso(addDays(a, -c.before)), end: iso(addDays(a, c.after)) };
}

const windowDays = (w: ThemeWindow) => (Date.parse(w.end) - Date.parse(w.start)) / 86400_000 + 1;

/**
 * The theme showing at `now`. When two scheduled themes overlap (Farmers' Day
 * falls inside Christmas), the shorter one shows on its days.
 */
export function activeTheme(s: AppearanceSettings, now: Date = new Date()): { id: ThemeId; endsAt: string | null; year: number } | null {
  if (s.mode === 'off') return null;
  if (s.mode === 'always') return { id: s.alwaysTheme, endsAt: null, year: themeYear(s.alwaysTheme, now) };
  const today = iso(now);
  const year = now.getUTCFullYear();
  let best: ThemeWindow | null = null;
  let bestYear = year;
  for (const id of THEME_IDS) {
    if (!(s.themes[id] ?? DEFAULT_APPEARANCE_SETTINGS.themes[id]).enabled) continue;
    for (const y of [year - 1, year, year + 1]) {
      const w = themeWindow(id, y, s);
      if (!w || today < w.start || today > w.end) continue;
      if (!best || windowDays(w) < windowDays(best)) {
        best = w;
        bestYear = y;
      }
    }
  }
  return best ? { id: best.id, endsAt: `${best.end}T23:59:59.999Z`, year: bestYear } : null;
}

/** The year a theme belongs to when it isn't from the schedule: New Year previewed in December is next year's. */
function themeYear(id: ThemeId, now: Date): number {
  return id === 'new_year' && now.getUTCMonth() === 11 ? now.getUTCFullYear() + 1 : now.getUTCFullYear();
}

export function publicTheme(s: AppearanceSettings, now: Date = new Date(), previewId?: ThemeId | null): PublicTheme | null {
  const pick = previewId ? { id: previewId, endsAt: null, year: themeYear(previewId, now) } : activeTheme(s, now);
  if (!pick) return null;
  const c = s.themes[pick.id] ?? DEFAULT_APPEARANCE_SETTINGS.themes[pick.id];
  const greeting = (c.greeting?.trim() || THEMES[pick.id].defaultGreeting).replace(/\{year\}/g, String(pick.year));
  return { id: pick.id, name: THEMES[pick.id].name, greeting, endsAt: pick.endsAt };
}

/** Eids coming up that still need their date confirmed (for the admin reminder). */
export function eidsToConfirm(s: AppearanceSettings, now: Date = new Date()): Array<{ id: 'eid_fitr' | 'eid_adha'; year: number; expected: string; daysAway: number }> {
  const out: Array<{ id: 'eid_fitr' | 'eid_adha'; year: number; expected: string; daysAway: number }> = [];
  if (s.mode !== 'schedule') return out;
  const today = Date.parse(iso(now));
  for (const year of [now.getUTCFullYear(), now.getUTCFullYear() + 1]) {
    const est = EID_ESTIMATES[String(year)];
    if (!est) continue;
    for (const id of ['eid_fitr', 'eid_adha'] as const) {
      if (!s.themes[id]?.enabled || s.eidDates[String(year)]?.[id]) continue;
      const daysAway = Math.round((Date.parse(est[id]) - today) / 86400_000);
      if (daysAway >= -1 && daysAway <= EID_REMINDER_DAYS) out.push({ id, year, expected: est[id], daysAway });
    }
  }
  return out;
}
