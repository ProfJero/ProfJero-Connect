/**
 * Paystack events recorded on arrival, so the webhook can answer 200 at
 * once and do the work after the reply. If that work doesn't finish (the
 * run stopped, an error), the every-minute job processes the event again.
 * Processing is safe to repeat: an order is claimed for delivery once and
 * a wallet is credited once, whoever gets there first.
 */
import { firestoreQuery, firestoreUpdateDoc } from '../lib/firestore';
import { subrequestsLeft } from '../lib/subrequests';
import type { Env } from '../types/env';

const COLLECTION = 'paystackEvents';
/** Leave background work this long before the every-minute job takes over. */
const PICKUP_AFTER_MS = 2 * 60_000;
/** Give up re-processing after this many tries (an operator alert covers the rest). */
const MAX_TRIES = 5;
/** Worst-case requests to process one event (payment webhook path, measured in tests). */
const PROCESS_COST = 35;

function eventDocId(event: string, reference: string): string {
  return `${event}__${reference}`.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 300);
}

/** One write: the verified event, waiting to be processed. Returns its id. */
export async function recordPaystackEvent(env: Env, event: string, reference: string, rawBody: string): Promise<string> {
  const id = eventDocId(event, reference);
  await firestoreUpdateDoc(env, COLLECTION, id, {
    event,
    reference,
    raw: rawBody,
    pending: true,
    receivedAt: new Date().toISOString(),
  });
  return id;
}

/** Processed: drop the stored body and note the outcome. A failure stays pending for the cron. */
export async function finishPaystackEvent(env: Env, id: string, res: { ok: boolean; body: Record<string, unknown> }, tries = 1): Promise<void> {
  const result = JSON.stringify(res.body).slice(0, 300);
  if (res.ok) {
    await firestoreUpdateDoc(env, COLLECTION, id, { pending: false, raw: null, processedAt: new Date().toISOString(), result, tries });
  } else {
    await firestoreUpdateDoc(env, COLLECTION, id, { pending: tries < MAX_TRIES, lastError: result, tries, lastTriedAt: new Date().toISOString() });
  }
}

/**
 * Every minute: process at most one recorded event whose background work
 * didn't finish, if this run can afford it. Costs one query when there is
 * nothing waiting.
 */
export async function processStrandedPaystackEvents(env: Env): Promise<number> {
  if (subrequestsLeft() < PROCESS_COST) return 0;
  const docs = await firestoreQuery(env, COLLECTION, [{ field: 'pending', op: 'EQUAL', value: true }], { limit: 5 });
  const cutoff = Date.now() - PICKUP_AFTER_MS;
  const due = docs.filter((d) => Date.parse(String(d.data.lastTriedAt ?? d.data.receivedAt ?? '')) <= cutoff);
  if (!due.length) return 0;
  const d = due[0];
  const raw = String(d.data.raw ?? '');
  const tries = Number(d.data.tries ?? 0) + 1;
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    await firestoreUpdateDoc(env, COLLECTION, d.id, { pending: false, lastError: 'stored body unreadable', tries });
    return 0;
  }
  const data = (payload.data ?? {}) as Record<string, unknown>;
  const { processPaystackEvent } = await import('../routers/webhooks');
  const res = await processPaystackEvent(env, String(payload.event ?? ''), data, String(data.reference ?? d.data.reference), payload).catch((err) => ({
    ok: false,
    body: { reason: err instanceof Error ? err.message : String(err) },
  }));
  await finishPaystackEvent(env, d.id, res, tries);
  console.log(`[cron] re-processed Paystack event ${d.id}: ${res.ok ? 'ok' : 'failed'}`);
  return 1;
}
