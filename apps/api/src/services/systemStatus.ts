import { withReserve } from '../lib/subrequests';
import { firestoreGetDoc, firestoreUpdateDoc } from '../lib/firestore';
import type { Env } from '../types/env';

/**
 * Heartbeats for scheduled jobs, so the admin can see that background
 * recovery (reconciliation, cleanup, balance refresh) is actually running
 * and an alert fires when it stops. Stored in systemStatus/cron.
 */

export type JobName =
  | 'reconciliation'
  | 'providerCleanup'
  | 'balanceRefresh'
  | 'dispatcher'
  | 'dataBundleSync'
  | 'dataOrders'
  | 'dataProviders'
  | 'senderIdRegistrations'
  | 'deliveryPoll'
  | 'paymentExpiry'
  | 'checkerOrders';

export interface JobRun {
  lastRunAt: string;
  ok: boolean;
  summary: string;
  durationMs: number;
}

/**
 * A scheduled run collects its jobs' heartbeats and saves them in one write
 * at the end (was one write per job: ~1,000 writes a day).
 */
let batch: Partial<Record<JobName, JobRun>> | null = null;
export function startJobBatch(): void {
  batch = {};
}
export async function flushJobBatch(env: Env): Promise<void> {
  const b = batch;
  batch = null;
  if (!b || Object.keys(b).length === 0) return;
  try {
    await withReserve(() => firestoreUpdateDoc(env, 'systemStatus', 'cron', b));
  } catch (err) {
    console.error('[systemStatus] could not record job runs:', err);
  }
}

export async function recordJobRun(env: Env, job: JobName, run: JobRun): Promise<void> {
  if (batch) {
    batch[job] = run;
    return;
  }
  try {
    // May use the request reserve: a job that stopped at the limit still records why.
    await withReserve(() => firestoreUpdateDoc(env, 'systemStatus', 'cron', { [job]: run }));
  } catch (err) {
    console.error(`[systemStatus] could not record ${job} run:`, err);
  }
}

export async function getJobRuns(env: Env): Promise<Partial<Record<JobName, JobRun>>> {
  const doc = await firestoreGetDoc(env, 'systemStatus', 'cron');
  return (doc?.data ?? {}) as Partial<Record<JobName, JobRun>>;
}
