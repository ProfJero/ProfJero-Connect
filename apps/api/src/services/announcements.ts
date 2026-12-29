import {
  MAX_ANNOUNCEMENTS,
  announcementStatus,
  liveAnnouncements,
  type Announcement,
  type AnnouncementInput,
  type AnnouncementSite,
  type PublicAnnouncement,
} from '@profjero/shared';
import { DomainError } from '../lib/domainError';
import { getSettings, getSettingsWithMeta, writeSettingsSection } from './settings';
import type { Env } from '../types/env';

/**
 * Announcements live in the `announcements` settings section, so a page view
 * reads them from the shared settings cache (memory, then KV): no database
 * read per view. Saving one writes that section once and refreshes the cache.
 */

function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return 'ann_' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Live now on a site (from the shared cache). */
export async function liveFor(env: Env, site: AnnouncementSite): Promise<PublicAnnouncement[]> {
  const s = await getSettings(env);
  return liveAnnouncements(s.announcements?.items ?? [], site);
}

/** Every announcement, newest first, with its status (admins; read fresh). */
export async function listAnnouncements(env: Env) {
  const { settings } = await getSettingsWithMeta(env, { fresh: true });
  const now = Date.now();
  return [...settings.announcements.items]
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .map((a) => ({ ...a, status: announcementStatus(a, now) }));
}

async function save(env: Env, items: Announcement[], actor: string) {
  await writeSettingsSection(env, 'announcements', { items }, actor);
}

/** Keep the list within the cap: drop the oldest ended ones first. */
function trim(items: Announcement[]): Announcement[] {
  if (items.length <= MAX_ANNOUNCEMENTS) return items;
  const now = Date.now();
  const ended = items
    .filter((a) => announcementStatus(a, now) === 'ended')
    .sort((a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt));
  const drop = new Set(ended.slice(0, items.length - MAX_ANNOUNCEMENTS).map((a) => a.id));
  const kept = items.filter((a) => !drop.has(a.id));
  if (kept.length > MAX_ANNOUNCEMENTS) {
    throw new DomainError(`There are already ${MAX_ANNOUNCEMENTS} live or scheduled announcements. End some first.`, 409, 'too_many');
  }
  return kept;
}

function fromInput(input: AnnouncementInput) {
  return {
    kind: input.kind,
    title: input.title,
    message: input.message ?? '',
    buttonText: input.buttonText || null,
    buttonUrl: input.buttonUrl || null,
    closeText: input.closeText?.trim() || null,
    level: input.level,
    audience: input.audience,
    sites: [...new Set(input.sites)],
    startsAt: new Date(input.startsAt).toISOString(),
    endsAt: input.endsAt ? new Date(input.endsAt).toISOString() : null,
    frequency: input.frequency,
    minOpenMinutes: input.kind === 'update' ? input.minOpenMinutes : 0,
  };
}

export async function createAnnouncement(env: Env, input: AnnouncementInput, actor: string): Promise<Announcement> {
  const { settings } = await getSettingsWithMeta(env, { fresh: true });
  const now = new Date().toISOString();
  const a: Announcement = { id: newId(), ...fromInput(input), rev: 1, createdAt: now, createdBy: actor, updatedAt: now, updatedBy: actor, endedAt: null };
  await save(env, trim([...settings.announcements.items, a]), actor);
  return a;
}

export async function updateAnnouncement(env: Env, id: string, input: AnnouncementInput, actor: string): Promise<Announcement> {
  const { settings } = await getSettingsWithMeta(env, { fresh: true });
  const items = settings.announcements.items;
  const old = items.find((a) => a.id === id);
  if (!old) throw new DomainError('Announcement not found.', 404, 'not_found');
  if (announcementStatus(old) === 'ended') throw new DomainError('This announcement has ended. Create a new one instead.', 409, 'ended');
  const next: Announcement = { ...old, ...fromInput(input), rev: input.showAgain ? old.rev + 1 : old.rev, updatedAt: new Date().toISOString(), updatedBy: actor };
  await save(env, items.map((a) => (a.id === id ? next : a)), actor);
  return next;
}

export async function endAnnouncement(env: Env, id: string, actor: string): Promise<Announcement> {
  const { settings } = await getSettingsWithMeta(env, { fresh: true });
  const items = settings.announcements.items;
  const old = items.find((a) => a.id === id);
  if (!old) throw new DomainError('Announcement not found.', 404, 'not_found');
  if (announcementStatus(old) === 'ended') return old;
  const now = new Date().toISOString();
  const next: Announcement = { ...old, endedAt: now, updatedAt: now, updatedBy: actor };
  await save(env, items.map((a) => (a.id === id ? next : a)), actor);
  return next;
}
