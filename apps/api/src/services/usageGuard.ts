import type { Env } from '../types/env';
import { firestoreGetDoc } from '../lib/firestore';
import { ALERT_AT, FREE_QUOTA, LOW_USAGE_AT, getUsageMode, lowUsageMode, quotaDay, quotaResetAt, setUsageMode, type UsageMode } from '../lib/usage';
import { notifyAdmins } from './adminNotify';

export { lowUsageMode };

/** The day's Firestore use as counted by the API (usageDay/{quota day}). */
export async function readUsageDay(env: Env, day = quotaDay()): Promise<{ reads: number; writes: number; deletes: number }> {
  const d = (await firestoreGetDoc(env, 'usageDay', day))?.data ?? {};
  return { reads: Number(d.reads ?? 0), writes: Number(d.writes ?? 0), deletes: Number(d.deletes ?? 0) };
}

export function usageShare(u: { reads: number; writes: number; deletes: number }): number {
  return Math.max(u.reads / FREE_QUOTA.reads, u.writes / FREE_QUOTA.writes, u.deletes / FREE_QUOTA.deletes);
}

const pct = (n: number) => `${Math.round(n * 100)}%`;

/**
 * Every 5 minutes (one read): update the shared usage mode, switch low-usage
 * mode on at 85 % and off at the next quota day, and email the admins once a
 * day when usage passes 70 % (and again at 85 %).
 */
export async function checkUsage(env: Env): Promise<UsageMode> {
  const day = quotaDay();
  const prev = await getUsageMode(env);
  const u = await readUsageDay(env, day);
  const share = usageShare(u);
  const mode: UsageMode & { alerted70?: boolean; alerted85?: boolean } = {
    ...(prev && prev.day === day ? prev : {}),
    low: share >= LOW_USAGE_AT || !!(prev?.day === day && prev.exhaustedUntil && Date.parse(prev.exhaustedUntil) > Date.now()),
    exhaustedUntil: prev?.day === day ? prev.exhaustedUntil : null,
    ...u,
    day,
    at: new Date().toISOString(),
  };
  const before = (prev && prev.day === day ? prev : {}) as { alerted70?: boolean; alerted85?: boolean };
  const line = `Today so far: ${u.reads.toLocaleString('en-US')} of ${FREE_QUOTA.reads.toLocaleString('en-US')} reads, ${u.writes.toLocaleString('en-US')} of ${FREE_QUOTA.writes.toLocaleString('en-US')} writes, ${u.deletes.toLocaleString('en-US')} of ${FREE_QUOTA.deletes.toLocaleString('en-US')} deletes. The quota resets at ${quotaResetAt()} (UTC).`;
  if (share >= LOW_USAGE_AT && !before.alerted85) {
    mode.alerted85 = mode.alerted70 = true;
    await notifyAdmins(env, 'emailOnIncidents', `Database use at ${pct(share)}: low-usage mode is on`,
      `ProfJero Connect has used ${pct(share)} of today's free Firestore quota. Low-usage mode is on: price syncs, provider statistics and dashboard rebuilds are paused; payments, deliveries and refunds keep running.\n\n${line}`).catch((e) => console.error('[usage] alert failed:', e));
  } else if (share >= ALERT_AT && !before.alerted70) {
    mode.alerted70 = true;
    await notifyAdmins(env, 'emailOnIncidents', `Database use at ${pct(share)} of the free daily quota`,
      `ProfJero Connect has used ${pct(share)} of today's free Firestore quota. At 85% it switches to low-usage mode automatically.\n\n${line}`).catch((e) => console.error('[usage] alert failed:', e));
  }
  if (mode.low !== !!prev?.low && prev?.day === day) console.log(`[usage] low-usage mode ${mode.low ? 'ON' : 'off'} at ${pct(share)}`);
  // KV's free plan allows 1,000 writes a day: save when something changed, otherwise every 30 minutes (≈ 50 a day).
  const changed = !prev || prev.day !== day || prev.low !== mode.low || prev.exhaustedUntil !== mode.exhaustedUntil
    || (prev as { alerted70?: boolean }).alerted70 !== mode.alerted70 || (prev as { alerted85?: boolean }).alerted85 !== mode.alerted85;
  if (changed || Date.now() - Date.parse(prev.at) >= 30 * 60_000) await setUsageMode(env, mode);
  return mode;
}

/** For the admin bell and System page (no Firestore read: KV only). */
export async function getUsageSummary(env: Env): Promise<{ day: string; reads: number; writes: number; deletes: number; share: number; low: boolean; exhausted: boolean; resetAt: string; quota: typeof FREE_QUOTA } | null> {
  const m = await getUsageMode(env);
  if (!m) return null;
  return {
    day: m.day, reads: m.reads, writes: m.writes, deletes: m.deletes, share: usageShare(m), low: m.low,
    exhausted: !!(m.exhaustedUntil && Date.parse(m.exhaustedUntil) > Date.now()), resetAt: quotaResetAt(), quota: FREE_QUOTA,
  };
}
