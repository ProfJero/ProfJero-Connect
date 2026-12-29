import { firestoreCreateDoc, firestoreGetDoc, firestoreQuery, firestoreUpdateDoc, runTransaction } from '../lib/firestore';
import { getSettings } from './settings';
import { notifyAdmins, notifyAdminsBySms } from './adminNotify';
import type { Env } from '../types/env';

/**
 * Protects the data provider account from being flooded (it can lock us
 * out for spam):
 *
 * - a global limit on requests per minute (all kinds),
 * - a circuit breaker: after N failed/rejected orders in a row, or at once
 *   on an account problem or a rate-limit reply, every provider request
 *   stops until an admin resumes,
 * - numbers the provider rejected are never sent another order for 24 h,
 * - every request is written to providerCalls so the history can be shown.
 *
 * State lives in systemStatus/dataProvider (EliteDataGH) and
 * systemStatus/dataProvider_<id> (other providers), shared by every isolate.
 * Each provider has its own limit, circuit and cached wallet balance.
 */

import { DATA_PROVIDER_NAMES, type DataProviderId } from '@profjero/shared';
import { DATA_PROVIDERS } from '../providers/data';

const STATE_COLLECTION = 'systemStatus';
/** EliteDataGH keeps its original record, so its lock and history carry over. */
export function guardDocId(provider: DataProviderId = 'elitedata'): string {
  return provider === 'elitedata' ? 'dataProvider' : `dataProvider_${provider}`;
}
export const REJECTED_NUMBER_HOURS = 24;

export type ProviderCallKind = 'purchase' | 'status' | 'recent' | 'balance' | 'packages' | 'reconcile' | 'precheck';
export type PurchaseOutcome = 'accepted' | 'rejected' | 'unknown' | 'account' | 'throttled' | 'balance';

export interface ProviderGuardState {
  open: boolean;
  openedAt: string | null;
  openReason: string | null;
  consecutiveFailures: number;
  lastOutcome: string | null;
  lastOutcomeAt: string | null;
  resumedAt: string | null;
  resumedBy: string | null;
  cachedBalance: number | null;
  balanceAt: string | null;
  lowBalanceAlertedAt: string | null;
}

function minuteKey(d = new Date()): string {
  return d.toISOString().slice(0, 16);
}

function parseState(data: Record<string, unknown> | undefined): ProviderGuardState {
  return {
    open: data?.open === true,
    openedAt: (data?.openedAt as string) ?? null,
    openReason: (data?.openReason as string) ?? null,
    consecutiveFailures: Number(data?.consecutiveFailures ?? 0),
    lastOutcome: (data?.lastOutcome as string) ?? null,
    lastOutcomeAt: (data?.lastOutcomeAt as string) ?? null,
    resumedAt: (data?.resumedAt as string) ?? null,
    resumedBy: (data?.resumedBy as string) ?? null,
    cachedBalance: typeof data?.cachedBalance === 'number' ? data.cachedBalance : null,
    balanceAt: (data?.balanceAt as string) ?? null,
    lowBalanceAlertedAt: (data?.lowBalanceAlertedAt as string) ?? null,
  };
}

export async function getProviderGuardState(env: Env, provider: DataProviderId = 'elitedata'): Promise<ProviderGuardState> {
  const doc = await firestoreGetDoc(env, STATE_COLLECTION, guardDocId(provider)).catch(() => null);
  return parseState(doc?.data);
}

export class ProviderBlockedError extends Error {
  constructor(readonly reason: 'paused' | 'rate') {
    super(reason === 'paused' ? 'Data provider requests are paused.' : 'Data provider request limit reached for this minute.');
    this.name = 'ProviderBlockedError';
  }
}

/**
 * Take one request slot. Refuses while the circuit is open or when this
 * minute's budget is spent. Every provider request goes through here.
 */
export async function acquireProviderSlot(
  env: Env,
  provider: DataProviderId = 'elitedata',
  opts: { readOnlyWhilePaused?: boolean } = {},
): Promise<{ ok: true } | { ok: false; reason: 'paused' | 'rate' }> {
  const limit = await providerMaxPerMinute(env, provider);
  const minute = minuteKey();
  const id = guardDocId(provider);
  return runTransaction(env, async (txn) => {
    const doc = await txn.get(STATE_COLLECTION, id);
    // A paused provider gets no requests, except an admin's read-only key check (balance), still rate-limited and logged.
    if (doc?.data.open === true && !opts.readOnlyWhilePaused) return { ok: false as const, reason: 'paused' as const };
    const used = doc?.data.minute === minute ? Number(doc.data.minuteCount ?? 0) : 0;
    if (used >= limit) return { ok: false as const, reason: 'rate' as const };
    txn.write({
      path: `${STATE_COLLECTION}/${id}`,
      fields: { minute, minuteCount: used + 1 },
      updateFieldPaths: ['minute', 'minuteCount'],
      ...(doc?.updateTime ? { precondition: { updateTime: doc.updateTime } } : {}),
    });
    return { ok: true as const };
  }, { maxAttempts: 5 });
}

/** Requests per minute allowed to a provider: its card in admin → Data providers. */
export async function providerMaxPerMinute(env: Env, provider: DataProviderId): Promise<number> {
  return (await getSettings(env)).dataRouting.providers[provider].maxPerMinute;
}

/** acquireProviderSlot, throwing ProviderBlockedError when refused. */
export async function requireProviderSlot(env: Env, provider: DataProviderId = 'elitedata'): Promise<void> {
  const slot = await acquireProviderSlot(env, provider);
  if (!slot.ok) throw new ProviderBlockedError(slot.reason);
}

/**
 * Record what a purchase request led to. Accepted resets the failure
 * count; rejections and unknown outcomes add to it; an account problem
 * or a rate-limit reply opens the circuit at once. Returns true when this
 * call opened the circuit.
 */
export async function recordPurchaseOutcome(env: Env, outcome: PurchaseOutcome, detail: string, provider: DataProviderId = 'elitedata'): Promise<boolean> {
  if (outcome === 'balance') return false; // handled by the balance check, not a spam signal
  const { payments } = await getSettings(env);
  const now = new Date().toISOString();
  const id = guardDocId(provider);
  const opened = await runTransaction(env, async (txn) => {
    const doc = await txn.get(STATE_COLLECTION, id);
    const st = parseState(doc?.data);
    const failures = outcome === 'accepted' ? 0 : st.consecutiveFailures + 1;
    const trip = !st.open && (outcome === 'account' || outcome === 'throttled' || (outcome !== 'accepted' && failures >= payments.dataCircuitThreshold));
    const reason = outcome === 'account'
      ? `The provider refused our account (${detail}).`
      : outcome === 'throttled'
        ? `The provider is rate-limiting us (${detail}).`
        : `${failures} orders in a row were rejected or failed. Last: ${detail}`;
    const fields: Record<string, unknown> = {
      consecutiveFailures: failures,
      lastOutcome: outcome,
      lastOutcomeAt: now,
      ...(trip ? { open: true, openedAt: now, openReason: reason.slice(0, 300) } : {}),
    };
    txn.write({
      path: `${STATE_COLLECTION}/${id}`,
      fields,
      updateFieldPaths: Object.keys(fields),
      ...(doc?.updateTime ? { precondition: { updateTime: doc.updateTime } } : {}),
    });
    return trip ? reason : null;
  }, { maxAttempts: 5 }).catch((err) => {
    console.error('[data guard] outcome not recorded:', err);
    return null;
  });
  if (opened) await alertOpened(env, opened, provider);
  return opened !== null;
}

async function alertOpened(env: Env, reason: string, provider: DataProviderId): Promise<void> {
  console.error(`[data guard] ${provider} requests paused: ${reason}`);
  if (provider === 'elitedata' && (await getSettings(env)).dataRouting.mode === 'legacy') {
    const text = `All requests to the data bundle provider have been STOPPED automatically to protect the provider account.\n\nReason: ${reason}\n\nNew data purchases are paused for customers. Orders already paid wait on hold and are refunded automatically if not delivered in time.\n\nWhen the provider problem is fixed, resume in admin → Data Orders → "Resume provider".`;
    await notifyAdmins(env, 'emailOnIncidents', 'Data provider requests stopped', text);
    await notifyAdminsBySms(env, `ProfJero: bundle provider requests STOPPED. ${reason.slice(0, 120)} Resume in admin when fixed.`);
    return;
  }
  const name = DATA_PROVIDER_NAMES[provider];
  const text = `All requests to ${name} have been STOPPED automatically to protect the provider account (its circuit breaker opened).\n\nReason: ${reason}\n\nOrders go to the other enabled providers. If none is available, new data purchases pause for customers and paid orders wait on hold (refunded automatically if not delivered in time).\n\nWhen the problem is fixed, resume ${name} in admin → Data providers.`;
  await notifyAdmins(env, 'emailOnIncidents', `${name}: requests stopped`, text);
  await notifyAdminsBySms(env, `ProfJero: ${name} requests STOPPED. ${reason.slice(0, 110)} Resume in admin when fixed.`);
}

/** Open the circuit by hand (admin) or from code. */
export async function pauseProvider(env: Env, reason: string, provider: DataProviderId = 'elitedata'): Promise<void> {
  const now = new Date().toISOString();
  await firestoreUpdateDoc(env, STATE_COLLECTION, guardDocId(provider), { open: true, openedAt: now, openReason: reason.slice(0, 300) });
}

/** Admin: close the circuit and clear the failure count. */
export async function resumeProvider(env: Env, actor: string, provider: DataProviderId = 'elitedata'): Promise<ProviderGuardState> {
  const now = new Date().toISOString();
  await firestoreUpdateDoc(env, STATE_COLLECTION, guardDocId(provider), {
    open: false,
    consecutiveFailures: 0,
    resumedAt: now,
    resumedBy: actor,
  });
  return getProviderGuardState(env, provider);
}

/** Remember a provider's wallet balance (from a balance check or a purchase reply). */
export async function setCachedBalance(env: Env, provider: DataProviderId, balance: number, extra: Record<string, unknown> = {}): Promise<void> {
  await firestoreUpdateDoc(env, STATE_COLLECTION, guardDocId(provider), { cachedBalance: balance, balanceAt: new Date().toISOString(), ...extra })
    .catch((err) => console.error(`[data guard] ${provider} balance not saved:`, err));
}

/**
 * Providers that may receive orders right now (enabled, configured, circuit
 * closed). In legacy mode that is EliteDataGH alone, as before.
 */
export async function availableProviders(env: Env): Promise<DataProviderId[]> {
  const { dataRouting } = await getSettings(env);
  if (dataRouting.mode === 'legacy') {
    return (await getProviderGuardState(env, 'elitedata')).open ? [] : ['elitedata'];
  }
  const out: DataProviderId[] = [];
  for (const id of dataRouting.priority) {
    if (!dataRouting.providers[id].enabled || !DATA_PROVIDERS[id].configured(env)) continue;
    if (DATA_PROVIDERS[id].testMode(env) && env.ENVIRONMENT === 'production') continue;
    if ((await getProviderGuardState(env, id)).open) continue;
    out.push(id);
  }
  return out;
}

/** Customers can't start a data checkout while sales are paused by an admin or the circuit is open. */
export async function dataSalesStatus(env: Env): Promise<{ paused: boolean; message: string | null }> {
  const [{ payments }, available] = await Promise.all([getSettings(env), availableProviders(env)]);
  if (!payments.customerTopupsEnabled) {
    return { paused: true, message: payments.topupsDisabledMessage ?? 'Payments are temporarily unavailable. Please try again later.' };
  }
  if (payments.dataSalesPaused || available.length === 0) {
    return { paused: true, message: payments.dataSalesPausedMessage || 'Data purchases are temporarily paused. Please try again later.' };
  }
  return { paused: false, message: null };
}

/** The night-time delivery notice (window + wording); the browser shows it only inside the window. */
export async function dataNightNotice(env: Env): Promise<{ message: string; start: string; end: string } | null> {
  const { payments } = await getSettings(env);
  if (!payments.dataNightNoticeEnabled) return null;
  return { message: payments.dataNightNoticeMessage, start: payments.dataNightNoticeStart, end: payments.dataNightNoticeEnd };
}

// ─────────────────────────────────────────────────────────────────────
// Rejected numbers
// ─────────────────────────────────────────────────────────────────────

export async function markRejectedNumber(env: Env, number: string, orderId: string, reason: string): Promise<void> {
  await firestoreUpdateDoc(env, 'dataRejectedNumbers', number, {
    number,
    orderId,
    reason: reason.slice(0, 200),
    rejectedAt: new Date().toISOString(),
  }).catch((err) => console.error('[data guard] rejected number not saved:', err));
}

/** The rejection on record for this number in the last 24 h, if any. */
export async function recentRejection(env: Env, number: string): Promise<{ rejectedAt: string; reason: string } | null> {
  const doc = await firestoreGetDoc(env, 'dataRejectedNumbers', number).catch(() => null);
  const at = doc?.data.rejectedAt as string | undefined;
  if (!at || Date.now() - new Date(at).getTime() > REJECTED_NUMBER_HOURS * 3600_000) return null;
  return { rejectedAt: at, reason: String(doc!.data.reason ?? '') };
}

// ─────────────────────────────────────────────────────────────────────
// Call log
// ─────────────────────────────────────────────────────────────────────

export interface ProviderCallLog {
  /** Missing on older entries: EliteDataGH. */
  provider?: DataProviderId;
  kind: ProviderCallKind;
  orderId: string | null;
  recipient: string | null;
  attempt: number | null;
  trigger: string;
  httpStatus: number | null;
  outcome: string;
  message: string | null;
  ms: number;
}

export async function logProviderCall(env: Env, call: ProviderCallLog): Promise<void> {
  await firestoreCreateDoc(env, 'providerCalls', {
    ...call,
    message: call.message?.slice(0, 200) ?? null,
    at: new Date().toISOString(),
  }).catch((err) => console.error('[data guard] provider call not logged:', err));
}

export async function listProviderCalls(env: Env, hours: number): Promise<Array<ProviderCallLog & { at: string }>> {
  const since = new Date(Date.now() - hours * 3600_000).toISOString();
  const docs = await firestoreQuery(env, 'providerCalls', [{ field: 'at', op: 'GREATER_THAN_OR_EQUAL', value: since }], {
    orderBy: { field: 'at', direction: 'DESCENDING' },
    limit: 1000,
  });
  return docs.map((d) => d.data as unknown as ProviderCallLog & { at: string });
}

/** Requests sent in the current minute (for the admin status panel). */
export async function providerCallsThisMinute(env: Env, provider: DataProviderId = 'elitedata'): Promise<number> {
  const doc = await firestoreGetDoc(env, STATE_COLLECTION, guardDocId(provider)).catch(() => null);
  return doc?.data.minute === minuteKey() ? Number(doc.data.minuteCount ?? 0) : 0;
}
