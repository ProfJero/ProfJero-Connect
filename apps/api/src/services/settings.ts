import {
  DEFAULT_SETTINGS,
  SETTINGS_SECTIONS,
  SettingsSchemas,
  type PlatformSettings,
  type SettingsSection,
} from '@profjero/shared';
import { clearPublicMemo } from '../lib/publicMemo';
import { firestoreBatchGet, firestoreUpdateDoc } from '../lib/firestore';
import type { Env } from '../types/env';

/**
 * Platform settings (settings/{section}). Reads merge stored values over
 * DEFAULT_SETTINGS and validate each section; an invalid stored section
 * falls back to defaults rather than breaking the request path.
 *
 * Reads are cached per isolate for a short TTL because hot paths (SMS
 * send, signup) consult settings. Writes made through this module clear
 * the local cache immediately; other isolates pick up changes within TTL.
 */

const CACHE_TTL_MS = 60_000;
/** Shared copy of all settings (KV), replaced on every save; expires after 30 minutes as a safety net. */
const SETTINGS_KV_KEY = 'settings:v1';
const SETTINGS_KV_TTL_S = 1800;
let cache: { value: PlatformSettings; expiresAt: number; meta: SettingsMeta } | null = null;

export type SettingsMeta = Record<SettingsSection, { updatedAt: string | null; updatedBy: string | null }>;

export async function getSettingsWithMeta(
  env: Env,
  opts: { fresh?: boolean } = {},
): Promise<{ settings: PlatformSettings; meta: SettingsMeta }> {
  if (!opts.fresh && cache && cache.expiresAt > Date.now()) {
    return { settings: cache.value, meta: cache.meta };
  }

  // Shared copy in KV first: every server reading every section costs ~1 Firestore read per section.
  if (!opts.fresh && env.CACHE) {
    try {
      const shared = (await env.CACHE.get(SETTINGS_KV_KEY, 'json')) as { settings: PlatformSettings; meta: SettingsMeta } | null;
      if (shared?.settings && shared.meta) {
        // A copy saved before a section or field existed: fill the missing ones with defaults.
        const all = shared.settings as unknown as Record<string, Record<string, unknown> | undefined>;
        for (const section of SETTINGS_SECTIONS) {
          all[section] = { ...(structuredClone(DEFAULT_SETTINGS[section]) as unknown as Record<string, unknown>), ...(all[section] ?? {}) };
          if (!shared.meta[section]) shared.meta[section] = { updatedAt: null, updatedBy: null };
        }
        cache = { value: shared.settings, meta: shared.meta, expiresAt: Date.now() + CACHE_TTL_MS };
        return shared;
      }
    } catch (err) {
      console.error('[settings] shared cache read failed:', err);
    }
  }

  // One request for every section (each separate read counts against the per-run request limit).
  const found = await firestoreBatchGet(env, 'settings', [...SETTINGS_SECTIONS]);
  const byId = new Map(found.map((d) => [d.id, d]));
  const docs = SETTINGS_SECTIONS.map((s) => byId.get(s) ?? null);
  const settings = structuredClone(DEFAULT_SETTINGS) as PlatformSettings;
  const meta = {} as SettingsMeta;

  SETTINGS_SECTIONS.forEach((section, i) => {
    const stored = docs[i]?.data ?? {};
    const { updatedAt, updatedBy, ...values } = stored as Record<string, unknown>;
    const merged = { ...DEFAULT_SETTINGS[section], ...values };
    const parsed = SettingsSchemas[section].safeParse(merged);
    if (parsed.success) {
      (settings as unknown as Record<string, unknown>)[section] = parsed.data;
    } else {
      console.error(`[settings] invalid stored "${section}", using defaults:`, parsed.error.flatten());
    }
    meta[section] = {
      updatedAt: typeof updatedAt === 'string' ? updatedAt : null,
      updatedBy: typeof updatedBy === 'string' ? updatedBy : null,
    };
  });

  cache = { value: settings, meta, expiresAt: Date.now() + CACHE_TTL_MS };
  try {
    await env.CACHE?.put(SETTINGS_KV_KEY, JSON.stringify({ settings, meta }), { expirationTtl: SETTINGS_KV_TTL_S });
  } catch (err) {
    console.error('[settings] shared cache write failed:', err);
  }
  return { settings, meta };
}

export async function getSettings(env: Env): Promise<PlatformSettings> {
  return (await getSettingsWithMeta(env)).settings;
}

/** Replace one section (validated by the caller) and drop the cache. */
export async function writeSettingsSection<S extends SettingsSection>(
  env: Env,
  section: S,
  values: PlatformSettings[S],
  actor: string,
): Promise<void> {
  await firestoreUpdateDoc(env, 'settings', section, {
    ...(values as Record<string, unknown>),
    updatedAt: new Date().toISOString(),
    updatedBy: actor,
  });
  cache = null;
  // Replace the shared copy straight away, so other servers see the change within about a minute.
  await getSettingsWithMeta(env, { fresh: true }).catch((err) => console.error('[settings] refresh after save failed:', err));
  // Public answers built from settings (business details, catalogues) show the change at once in this isolate.
  clearPublicMemo();
}

/** For tests: forget cached settings. */
export function resetSettingsCache(): void {
  cache = null;
}
