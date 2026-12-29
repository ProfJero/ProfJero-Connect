import { z } from 'zod';

/**
 * Announcements: banners, one-time pop-ups and "new version" prompts that
 * admins schedule in admin → Announcements. Stored in the `announcements`
 * settings section and served from the shared settings cache, so showing
 * one never costs a database read per page view.
 */
export const ANNOUNCEMENT_KINDS = ['banner', 'popup', 'update'] as const;
export type AnnouncementKind = (typeof ANNOUNCEMENT_KINDS)[number];
export const ANNOUNCEMENT_LEVELS = ['info', 'warning', 'urgent'] as const;
export type AnnouncementLevel = (typeof ANNOUNCEMENT_LEVELS)[number];
export const ANNOUNCEMENT_AUDIENCES = ['everyone', 'signed_in', 'visitors'] as const;
export type AnnouncementAudience = (typeof ANNOUNCEMENT_AUDIENCES)[number];
export const ANNOUNCEMENT_SITES = ['customer', 'admin'] as const;
export type AnnouncementSite = (typeof ANNOUNCEMENT_SITES)[number];
export const MAX_ANNOUNCEMENTS = 50;

/** A link on our own site ("/data") or an https address. Never javascript: or data:. */
const SafeLink = z
  .string()
  .trim()
  .max(300)
  .refine((v) => /^\/(?!\/)[^\s]*$/.test(v) || /^https:\/\/[^\s/]+\.[^\s]+$/i.test(v), {
    message: 'Use a link on this site (starting with /) or a full https:// address.',
  });

const iso = z.string().refine((v) => !Number.isNaN(Date.parse(v)), 'Enter a valid date and time.');

/** What an admin fills in. */
export const AnnouncementInputSchema = z
  .object({
    kind: z.enum(ANNOUNCEMENT_KINDS),
    title: z.string().trim().min(1, 'Enter a title.').max(80),
    message: z.string().trim().max(280).default(''),
    buttonText: z.string().trim().max(30).nullable().optional(),
    buttonUrl: SafeLink.nullable().optional(),
    /** The close button's words ("Got it", "OK", "Remind me later"…). Empty: the default for its kind. */
    closeText: z.string().trim().max(24).nullable().optional(),
    level: z.enum(ANNOUNCEMENT_LEVELS),
    audience: z.enum(ANNOUNCEMENT_AUDIENCES),
    sites: z.array(z.enum(ANNOUNCEMENT_SITES)).min(1, 'Choose at least one site.').max(2),
    startsAt: iso,
    endsAt: iso.nullable(),
    frequency: z.enum(['once', 'every_visit']),
    /** "New version" prompts only: shown only to people who've had the page open at least this long. */
    minOpenMinutes: z.number().int().min(0).max(720).default(15),
    /** On edit: show it again to people who already dismissed it. */
    showAgain: z.boolean().optional(),
  })
  .refine((a) => !a.endsAt || Date.parse(a.endsAt) > Date.parse(a.startsAt), { message: 'The end must be after the start.', path: ['endsAt'] })
  .refine((a) => !a.buttonText === !a.buttonUrl, { message: 'Give both the button text and its link, or neither.', path: ['buttonUrl'] });
export type AnnouncementInput = z.infer<typeof AnnouncementInputSchema>;

export const AnnouncementSchema = z.object({
  id: z.string().regex(/^ann_[a-z0-9]{6,32}$/),
  kind: z.enum(ANNOUNCEMENT_KINDS),
  title: z.string().max(80),
  message: z.string().max(280),
  buttonText: z.string().max(30).nullable(),
  buttonUrl: z.string().max(300).nullable(),
  closeText: z.string().max(24).nullable().optional(),
  level: z.enum(ANNOUNCEMENT_LEVELS),
  audience: z.enum(ANNOUNCEMENT_AUDIENCES),
  sites: z.array(z.enum(ANNOUNCEMENT_SITES)).min(1).max(2),
  startsAt: z.string(),
  endsAt: z.string().nullable(),
  frequency: z.enum(['once', 'every_visit']),
  minOpenMinutes: z.number().int().min(0).max(720),
  /** Goes up when an edit should show it again to people who dismissed it. */
  rev: z.number().int().min(1),
  createdAt: z.string(),
  createdBy: z.string(),
  updatedAt: z.string(),
  updatedBy: z.string(),
  endedAt: z.string().nullable(),
});
export type Announcement = z.infer<typeof AnnouncementSchema>;

export const AnnouncementSettingsSchema = z.object({
  items: z.array(AnnouncementSchema).max(MAX_ANNOUNCEMENTS),
});
export type AnnouncementSettings = z.infer<typeof AnnouncementSettingsSchema>;
export const DEFAULT_ANNOUNCEMENT_SETTINGS: AnnouncementSettings = { items: [] };

/** What a browser gets: only what it needs to show it. */
export type PublicAnnouncement = Pick<
  Announcement,
  'id' | 'kind' | 'title' | 'message' | 'buttonText' | 'buttonUrl' | 'closeText' | 'level' | 'audience' | 'startsAt' | 'endsAt' | 'frequency' | 'minOpenMinutes' | 'rev'
>;

/** Suggestions for the close button's words. */
export const CLOSE_TEXT_SUGGESTIONS = ['Got it', 'OK', 'Close', 'Remind me later', 'Thanks'] as const;

/** The words on an announcement's close button. Urgent pop-ups always ask for acknowledgement. */
export function closeLabel(a: Pick<Announcement, 'kind' | 'level'> & { closeText?: string | null }): string {
  if (a.kind === 'popup' && a.level === 'urgent') return 'I understand';
  return a.closeText?.trim() || (a.kind === 'update' ? 'Later' : 'Got it');
}

export type AnnouncementStatus = 'scheduled' | 'live' | 'ended';

export function announcementStatus(a: Pick<Announcement, 'startsAt' | 'endsAt' | 'endedAt'>, now = Date.now()): AnnouncementStatus {
  if (a.endedAt) return 'ended';
  if (a.endsAt && Date.parse(a.endsAt) <= now) return 'ended';
  if (Date.parse(a.startsAt) > now) return 'scheduled';
  return 'live';
}

/** Live now on a site, trimmed for the browser. Newest start first. */
export function liveAnnouncements(items: Announcement[], site: AnnouncementSite, now = Date.now()): PublicAnnouncement[] {
  return items
    .filter((a) => a.sites.includes(site) && announcementStatus(a, now) === 'live')
    .sort((x, y) => Date.parse(y.startsAt) - Date.parse(x.startsAt))
    .map(({ id, kind, title, message, buttonText, buttonUrl, closeText, level, audience, startsAt, endsAt, frequency, minOpenMinutes, rev }) => ({
      id, kind, title, message, buttonText, buttonUrl, closeText: closeText ?? null, level, audience, startsAt, endsAt, frequency, minOpenMinutes, rev,
    }));
}

/** Pages where a pop-up must never interrupt (checkout and payment). */
export const NO_POPUP_PATHS = /^\/(data|checkers|services\/data|services\/checkers|wallet\/add-funds|pricing)(\/|$)/;

export interface ShowContext {
  signedIn: boolean;
  path: string;
  /** When this page was loaded (ms). */
  loadedAt: number;
  now: number;
  /** Has it been dismissed (respecting once / every visit)? */
  dismissed: (a: PublicAnnouncement) => boolean;
  /** A pop-up was already shown during this visit. */
  popupShownThisVisit: boolean;
}

/**
 * Which of the live announcements to show right now: banners (urgent first),
 * at most one pop-up (never on checkout or payment pages, one per visit)
 * and at most one "new version" prompt (only for a page opened before the
 * prompt started and kept open at least `minOpenMinutes`).
 */
export function pickAnnouncements(live: PublicAnnouncement[], ctx: ShowContext): { banners: PublicAnnouncement[]; popup: PublicAnnouncement | null; update: PublicAnnouncement | null } {
  const forMe = live.filter((a) => a.audience === 'everyone' || (a.audience === 'signed_in') === ctx.signedIn);
  const rank = { urgent: 0, warning: 1, info: 2 } as const;
  const banners = forMe
    .filter((a) => a.kind === 'banner' && (a.level === 'urgent' || !ctx.dismissed(a)))
    .sort((x, y) => rank[x.level] - rank[y.level])
    .slice(0, 3);
  const popup =
    ctx.popupShownThisVisit || NO_POPUP_PATHS.test(ctx.path)
      ? null
      : (forMe.filter((a) => a.kind === 'popup' && !ctx.dismissed(a)).sort((x, y) => rank[x.level] - rank[y.level])[0] ?? null);
  const update =
    forMe.find(
      (a) =>
        a.kind === 'update' &&
        !ctx.dismissed(a) &&
        ctx.loadedAt < Date.parse(a.startsAt) &&
        ctx.now - ctx.loadedAt >= a.minOpenMinutes * 60_000,
    ) ?? null;
  return { banners, popup, update };
}
