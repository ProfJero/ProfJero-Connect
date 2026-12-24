import type { Env } from '../types/env';
import { lowUsageMode } from './usage';

/**
 * A result shared by every server through KV (when bound), so a page that
 * reads many documents is built once per few minutes instead of once per
 * server and per admin. In low-usage mode results are kept 15 minutes.
 */
export async function sharedMemo<T>(env: Env, key: string, maxAgeMs: number, build: () => Promise<T>): Promise<T> {
  if (!env.CACHE) return build();
  const maxAge = (await lowUsageMode(env).catch(() => false)) ? Math.max(maxAgeMs, 15 * 60_000) : maxAgeMs;
  try {
    const hit = (await env.CACHE.get(`memo:${key}`, 'json')) as { at: number; value: T } | null;
    if (hit && Date.now() - hit.at < maxAge) return hit.value;
  } catch (err) {
    console.error('[sharedCache] read failed:', err);
  }
  const value = await build();
  try {
    await env.CACHE.put(`memo:${key}`, JSON.stringify({ at: Date.now(), value }), { expirationTtl: 3600 });
  } catch (err) {
    console.error('[sharedCache] write failed:', err);
  }
  return value;
}
