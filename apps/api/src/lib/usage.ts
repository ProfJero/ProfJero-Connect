import type { Env } from '../types/env';
/**
 * Firestore usage on the free (Spark) plan: 50,000 reads, 20,000 writes
 * and 20,000 deletes a day, reset at midnight Pacific time.
 *
 * Every Firestore call made through lib/firestore.ts is counted here
 * (reads like Google bills them: a query reads each document it returns,
 * at least 1; a count reads 1 per 1,000 matches). The tally rides along
 * with the monitoring flush (lib/monitor.ts) into `usageDay/{date}`, so
 * counting costs no extra writes. Counts kept in a worker's memory are
 * lost if it stops before the next flush, so the figure is a slight
 * underestimate.
 */
export const FREE_QUOTA = { reads: 50_000, writes: 20_000, deletes: 20_000 } as const;
/** Alert the admins at this share of any quota. */
export const ALERT_AT = 0.7;
/** Pause non-essential work at this share. */
export const LOW_USAGE_AT = 0.85;

export const fsTally = { r: 0, w: 0, d: 0 };

export function countReads(n = 1): void {
  fsTally.r += Math.max(1, n);
}
export function countWrites(n = 1): void {
  fsTally.w += n;
}
export function countDeletes(n = 1): void {
  fsTally.d += n;
}
/** Take the tally (for the flush); put it back with restoreTally if the flush fails. */
export function drainTally(): { r: number; w: number; d: number } {
  const t = { ...fsTally };
  fsTally.r = 0; fsTally.w = 0; fsTally.d = 0;
  return t;
}
export function restoreTally(t: { r: number; w: number; d: number }): void {
  fsTally.r += t.r; fsTally.w += t.w; fsTally.d += t.d;
}

/**
 * The quota day: Google resets the free quota at midnight in
 * America/Los_Angeles (08:00 UTC in winter, 07:00 UTC in summer).
 */
export function quotaDay(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** When the current quota day ends (the next midnight Pacific), as an ISO time. */
export function quotaResetAt(now = new Date()): string {
  const day = quotaDay(now);
  for (let h = 1; h <= 26; h++) {
    const t = new Date(now.getTime() + h * 3600_000);
    if (quotaDay(t) !== day) {
      // Step back to the exact hour boundary (Pacific midnight falls on a whole UTC hour).
      const top = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate(), t.getUTCHours()));
      return (quotaDay(new Date(top.getTime() - 1)) === day ? top : new Date(top.getTime() - 3600_000)).toISOString();
    }
  }
  return new Date(now.getTime() + 86400_000).toISOString();
}

/** A 429 "Quota exceeded" from Firestore: the daily free quota is used up. */
export function isQuotaExhausted(err: unknown): boolean {
  const m = err instanceof Error ? err.message : String(err);
  return /\(429\)/.test(m) && /Quota exceeded/i.test(m);
}

/** Set when a Firestore call came back "quota exceeded"; cleared at the reset. */
let exhaustedUntil = 0;
export function markQuotaExhausted(now = new Date()): void {
  exhaustedUntil = Date.parse(quotaResetAt(now));
}
export function quotaExhaustedNow(now = Date.now()): boolean {
  return exhaustedUntil > now;
}

// ---------- Shared state in KV (one read per server per minute, no Firestore) ----------


export type UsageMode = { low: boolean; exhaustedUntil: string | null; reads: number; writes: number; deletes: number; day: string; at: string };
const MODE_KEY = 'usage:mode';
let modeCache: { at: number; mode: UsageMode | null } | null = null;

/** Current usage mode (from KV, cached 60 s per server). Null when unknown. */
export async function getUsageMode(env: Env): Promise<UsageMode | null> {
  if (modeCache && Date.now() - modeCache.at < 60_000) return modeCache.mode;
  let mode: UsageMode | null = null;
  try {
    mode = env.CACHE ? ((await env.CACHE.get(MODE_KEY, 'json')) as UsageMode | null) : null;
  } catch {
    mode = null;
  }
  if (mode && mode.day !== quotaDay()) mode = null; // a new quota day starts clean
  modeCache = { at: Date.now(), mode };
  if (mode?.exhaustedUntil && Date.parse(mode.exhaustedUntil) > Date.now()) exhaustedUntil = Date.parse(mode.exhaustedUntil);
  return mode;
}

export async function setUsageMode(env: Env, mode: UsageMode): Promise<void> {
  modeCache = { at: Date.now(), mode };
  try {
    await env.CACHE?.put(MODE_KEY, JSON.stringify(mode), { expirationTtl: 2 * 86400 });
  } catch (err) {
    console.error('[usage] could not save mode:', err);
  }
}

/** Low-usage mode: pause non-essential work (price syncs, dashboard rebuilds). */
export async function lowUsageMode(env: Env): Promise<boolean> {
  const m = await getUsageMode(env);
  return !!m?.low || quotaExhaustedNow();
}

/** Remember "quota used up" for every server (KV) until the reset. */
export async function shareQuotaExhausted(env: Env): Promise<void> {
  const already = quotaExhaustedNow();
  markQuotaExhausted();
  if (already) return;
  const prev = (await getUsageMode(env).catch(() => null)) ?? null;
  await setUsageMode(env, {
    low: true,
    exhaustedUntil: new Date(exhaustedUntil).toISOString(),
    reads: prev?.reads ?? 0, writes: prev?.writes ?? 0, deletes: prev?.deletes ?? 0,
    day: quotaDay(), at: new Date().toISOString(),
  });
}

/** Tests only. */
export function resetUsageState(): void {
  exhaustedUntil = 0;
  modeCache = null;
  drainTally();
}
