import { z } from 'zod';

/**
 * Service badges ("New", "Popular", "Soon"…) shown next to each service in
 * the customer sidebar, the services grid, the dashboard cards and the
 * public home page. Set in admin → Settings → Services.
 */
export const SERVICE_BADGE_IDS = ['sms', 'data', 'checkers', 'airtime'] as const;
export type ServiceBadgeId = (typeof SERVICE_BADGE_IDS)[number];

export const SERVICE_BADGE_KINDS = ['none', 'new', 'popular', 'soon', 'beta', 'custom'] as const;
export type ServiceBadgeKind = (typeof SERVICE_BADGE_KINDS)[number];

export const ServiceBadgeSchema = z
  .object({
    kind: z.enum(SERVICE_BADGE_KINDS),
    /** Only for kind "custom": up to 14 characters. */
    text: z.string().trim().max(14).nullable().optional(),
    /** Stop showing the badge after this day (YYYY-MM-DD, Ghana time = UTC). Empty: no end. */
    until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2027-01-31.').nullable().optional(),
  })
  .refine((b) => b.kind !== 'custom' || (b.text ?? '').trim().length > 0, { message: 'Enter the badge text.', path: ['text'] });
export type ServiceBadge = z.infer<typeof ServiceBadgeSchema>;

export const ServiceSettingsSchema = z.object({
  badges: z.object({
    sms: ServiceBadgeSchema,
    data: ServiceBadgeSchema,
    checkers: ServiceBadgeSchema,
    airtime: ServiceBadgeSchema,
  }),
});
export type ServiceSettings = z.infer<typeof ServiceSettingsSchema>;

export const DEFAULT_SERVICE_SETTINGS: ServiceSettings = {
  badges: {
    sms: { kind: 'none', text: null, until: null },
    data: { kind: 'none', text: null, until: null },
    checkers: { kind: 'new', text: null, until: null },
    airtime: { kind: 'soon', text: null, until: null },
  },
};

export const SERVICE_BADGE_LABELS: Record<Exclude<ServiceBadgeKind, 'none' | 'custom'>, string> = {
  new: 'New',
  popular: 'Popular',
  soon: 'Soon',
  beta: 'Beta',
};

/** The badge text to show today, or null (none set, or past its "remove after" day). */
export function serviceBadgeLabel(b: ServiceBadge | null | undefined, now: Date = new Date()): string | null {
  if (!b || b.kind === 'none') return null;
  if (b.until && now.toISOString().slice(0, 10) > b.until) return null;
  if (b.kind === 'custom') return (b.text ?? '').trim() || null;
  return SERVICE_BADGE_LABELS[b.kind];
}

/** Badge text for every service, as the public endpoint serves it. */
export type ServiceBadgeMap = Record<ServiceBadgeId, string | null>;
export function resolveServiceBadges(s: ServiceSettings | null | undefined, now: Date = new Date()): ServiceBadgeMap {
  const badges = s?.badges ?? DEFAULT_SERVICE_SETTINGS.badges;
  return Object.fromEntries(SERVICE_BADGE_IDS.map((id) => [id, serviceBadgeLabel(badges[id], now)])) as ServiceBadgeMap;
}
