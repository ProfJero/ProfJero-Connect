import type { Env } from '../types/env';
import { firestoreGetDoc, firestoreUpdateDoc } from '../lib/firestore';
import { withReserve, type Budget } from '../lib/subrequests';
import { notifyAdmins } from './adminNotify';

/**
 * systemStatus/subrequests: the last run that reached the per-run request
 * limit. Shown in the admin bell for 24 hours; emailed at most every 6 hours.
 */
export interface SubrequestStatus {
  lastHitAt: string | null;
  lastLabel: string | null;
  lastCount: number | null;
  hitsSinceEmail: number;
  lastEmailedAt: string | null;
}

export async function recordSubrequestLimitHit(env: Env, budget: Budget): Promise<void> {
  console.error(`[subrequests] limit reached: ${budget.label} (${budget.count} of ${budget.limit})`);
  await withReserve(async () => {
    const cur = await getSubrequestStatus(env).catch(() => null);
    await firestoreUpdateDoc(env, 'systemStatus', 'subrequests', {
      lastHitAt: new Date().toISOString(),
      lastLabel: budget.label.slice(0, 120),
      lastCount: budget.count,
      hitsSinceEmail: (cur?.hitsSinceEmail ?? 0) + 1,
    });
  }).catch((err) => console.error('[subrequests] could not record the limit hit:', err instanceof Error ? err.message : err));
}

export async function getSubrequestStatus(env: Env): Promise<SubrequestStatus> {
  const d = (await firestoreGetDoc(env, 'systemStatus', 'subrequests'))?.data ?? {};
  return {
    lastHitAt: (d.lastHitAt as string) ?? null,
    lastLabel: (d.lastLabel as string) ?? null,
    lastCount: d.lastCount === undefined || d.lastCount === null ? null : Number(d.lastCount),
    hitsSinceEmail: Number(d.hitsSinceEmail ?? 0),
    lastEmailedAt: (d.lastEmailedAt as string) ?? null,
  };
}

/** Cron: email admins about limit hits, at most every 6 hours. */
export async function emailSubrequestHits(env: Env): Promise<void> {
  const s = await getSubrequestStatus(env);
  if (!s.lastHitAt || s.hitsSinceEmail === 0) return;
  if (s.lastEmailedAt && Date.now() - Date.parse(s.lastEmailedAt) < 6 * 3600_000) return;
  await notifyAdmins(
    env,
    'emailOnIncidents',
    'A background job or request reached the request limit',
    `${s.hitsSinceEmail} run(s) reached Cloudflare's per-run request limit since the last alert. The latest: "${s.lastLabel}" at ${s.lastHitAt} (${s.lastCount} requests).\n\nWork stops cleanly and resumes on the next run, but if this keeps happening something is doing more work per run than the plan allows. See Settings → System.`,
    { push: 'requestLimit' },
  );
  await firestoreUpdateDoc(env, 'systemStatus', 'subrequests', { hitsSinceEmail: 0, lastEmailedAt: new Date().toISOString() });
}
