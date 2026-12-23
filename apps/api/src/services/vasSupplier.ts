/**
 * iDataGH as a supplier (results checkers now, airtime later): request
 * limits, a stop switch, the wallet balance, the call log and the webhook
 * registration.
 *
 * State: systemStatus/vasSupplier_idatagh (shared by every isolate).
 * Webhook signing secret: providerSecrets/idatagh, encrypted with a key
 * derived from CHECKER_PIN_KEY (nobody ever sees it in plain text).
 */
import { firestoreGetDoc, firestoreUpdateDoc, runTransaction } from '../lib/firestore';
import { open, pinKeyConfigured, seal, type Sealed } from '../lib/pinCrypto';
import { publicMemo } from '../lib/publicMemo';
import { checkerInfo, idataghConfigured, setWebhook, walletBalance, type CheckerInfoItem } from '../providers/vas/idatagh';
import { notifyAdmins, notifyAdminsBySms } from './adminNotify';
import { logProviderCall } from './dataProviderGuard';
import { getSettings } from './settings';
import type { Env } from '../types/env';
import type { DataProviderId } from '@profjero/shared';

export const SUPPLIER = 'idatagh';
const STATE = 'systemStatus';
const STATE_ID = 'vasSupplier_idatagh';
/** Requests to iDataGH per minute, all kinds together. */
const MAX_PER_MINUTE = 30;
const DEFAULT_API = 'https://profjero-sms-api-prod.amoakob947.workers.dev';

export interface SupplierState {
  paused: boolean;
  pausedAt: string | null;
  pauseReason: string | null;
  resumedAt: string | null;
  resumedBy: string | null;
  cachedBalance: number | null;
  balanceAt: string | null;
  lowBalanceAlertedAt: string | null;
  lastWebhookAt: string | null;
}

function parse(d: Record<string, unknown> | undefined): SupplierState {
  return {
    paused: d?.paused === true,
    pausedAt: (d?.pausedAt as string) ?? null,
    pauseReason: (d?.pauseReason as string) ?? null,
    resumedAt: (d?.resumedAt as string) ?? null,
    resumedBy: (d?.resumedBy as string) ?? null,
    cachedBalance: typeof d?.cachedBalance === 'number' ? d.cachedBalance : null,
    balanceAt: (d?.balanceAt as string) ?? null,
    lowBalanceAlertedAt: (d?.lowBalanceAlertedAt as string) ?? null,
    lastWebhookAt: (d?.lastWebhookAt as string) ?? null,
  };
}

export async function getSupplierState(env: Env): Promise<SupplierState> {
  const doc = await firestoreGetDoc(env, STATE, STATE_ID).catch(() => null);
  return parse(doc?.data);
}

/** Take one request slot: refused while paused or past this minute's limit. */
export async function acquireSupplierSlot(env: Env): Promise<{ ok: true } | { ok: false; reason: 'paused' | 'rate' }> {
  const minute = new Date().toISOString().slice(0, 16);
  return runTransaction(env, async (txn) => {
    const doc = await txn.get(STATE, STATE_ID);
    if (doc?.data.paused === true) return { ok: false as const, reason: 'paused' as const };
    const used = doc?.data.minute === minute ? Number(doc.data.minuteCount ?? 0) : 0;
    if (used >= MAX_PER_MINUTE) return { ok: false as const, reason: 'rate' as const };
    txn.write({
      path: `${STATE}/${STATE_ID}`,
      fields: { minute, minuteCount: used + 1 },
      updateFieldPaths: ['minute', 'minuteCount'],
      ...(doc?.updateTime ? { precondition: { updateTime: doc.updateTime } } : {}),
    });
    return { ok: true as const };
  }, { maxAttempts: 5 });
}

/** Stop every request to iDataGH (our key was refused) and tell the admins. */
export async function pauseSupplier(env: Env, reason: string): Promise<void> {
  const st = await getSupplierState(env);
  if (st.paused) return;
  await firestoreUpdateDoc(env, STATE, STATE_ID, { paused: true, pausedAt: new Date().toISOString(), pauseReason: reason.slice(0, 200) });
  await notifyAdmins(env, 'emailOnIncidents', 'iDataGH requests stopped',
    `Results checker purchases are stopped. iDataGH refused our account: ${reason.slice(0, 200)}\n\nPaid checker orders are on hold and will be refunded automatically if not delivered within the hold window. Check the API key, then click Resume in Admin → Checkers.`);
  await notifyAdminsBySms(env, `ProfJero: iDataGH stopped (${reason.slice(0, 80)}). Check Admin → Checkers.`);
}

export async function resumeSupplier(env: Env, actor: string): Promise<SupplierState> {
  await firestoreUpdateDoc(env, STATE, STATE_ID, { paused: false, pauseReason: null, resumedAt: new Date().toISOString(), resumedBy: actor });
  return getSupplierState(env);
}

/** Log one request (never with a PIN in it). */
export async function logSupplierCall(env: Env, call: { kind: string; orderId: string | null; trigger: string; httpStatus: number | null; outcome: string; message: string | null; ms: number }): Promise<void> {
  await logProviderCall(env, {
    provider: SUPPLIER as unknown as DataProviderId,
    kind: call.kind as 'purchase',
    orderId: call.orderId,
    recipient: null,
    attempt: null,
    trigger: call.trigger,
    httpStatus: call.httpStatus,
    outcome: call.outcome,
    message: call.message,
    ms: call.ms,
  });
}

// ─────────────────────────────────────────────────────────────────────
// Stock and prices (checker-info), cached briefly
// ─────────────────────────────────────────────────────────────────────

export interface SupplierCheckerInfo {
  items: CheckerInfoItem[];
  balance: number | null;
  fetchedAt: string;
  error: string | null;
}

/** checker-info, cached up to 2 minutes per isolate. A failure is cached for 30 s. */
export async function supplierCheckerInfo(env: Env, opts: { fresh?: boolean } = {}): Promise<SupplierCheckerInfo> {
  const load = async (): Promise<SupplierCheckerInfo> => {
    if (!idataghConfigured(env)) return { items: [], balance: null, fetchedAt: new Date().toISOString(), error: 'not_configured' };
    const slot = await acquireSupplierSlot(env).catch(() => ({ ok: false as const, reason: 'rate' as const }));
    if (!slot.ok) return { items: [], balance: null, fetchedAt: new Date().toISOString(), error: slot.reason };
    const t0 = Date.now();
    try {
      const info = await checkerInfo(env);
      await logSupplierCall(env, { kind: 'packages', orderId: null, trigger: 'checker-info', httpStatus: 200, outcome: 'ok', message: null, ms: Date.now() - t0 });
      if (info.balance !== null) await noteBalance(env, info.balance);
      return { ...info, fetchedAt: new Date().toISOString(), error: null };
    } catch (err) {
      const message = (err instanceof Error ? err.message : String(err)).slice(0, 160);
      await logSupplierCall(env, { kind: 'packages', orderId: null, trigger: 'checker-info', httpStatus: (err as { status?: number }).status ?? null, outcome: 'error', message, ms: Date.now() - t0 });
      return { items: [], balance: null, fetchedAt: new Date().toISOString(), error: message };
    }
  };
  if (opts.fresh) return load();
  const v = await publicMemo('vas:checker-info', 120_000, load);
  if (v.error) {
    // Don't keep a failure for the full 2 minutes.
    const age = Date.now() - Date.parse(v.fetchedAt);
    if (age > 30_000) return publicMemo(`vas:checker-info:${Math.floor(Date.now() / 30_000)}`, 30_000, load);
  }
  return v;
}

// ─────────────────────────────────────────────────────────────────────
// Wallet balance
// ─────────────────────────────────────────────────────────────────────

export async function noteBalance(env: Env, balance: number): Promise<void> {
  const { checkers } = await getSettings(env);
  const st = await getSupplierState(env);
  const now = new Date().toISOString();
  const low = checkers.lowBalanceGhs !== null && balance < checkers.lowBalanceGhs;
  const alertDue = low && (!st.lowBalanceAlertedAt || Date.now() - Date.parse(st.lowBalanceAlertedAt) > 12 * 3600_000);
  await firestoreUpdateDoc(env, STATE, STATE_ID, {
    cachedBalance: balance,
    balanceAt: now,
    ...(alertDue ? { lowBalanceAlertedAt: now } : {}),
    ...(!low && st.lowBalanceAlertedAt ? { lowBalanceAlertedAt: null } : {}),
  });
  if (alertDue) {
    await notifyAdmins(env, 'emailOnProviderLowBalance', 'iDataGH balance is low',
      `The iDataGH wallet is at GH₵${balance.toFixed(2)}, below your alert level of GH₵${checkers.lowBalanceGhs!.toFixed(2)}.\n\nTop up iDataGH so results checker orders aren't put on hold.`);
  }
}

export async function refreshSupplierBalance(env: Env, trigger: string): Promise<number | null> {
  if (!idataghConfigured(env)) return null;
  const slot = await acquireSupplierSlot(env).catch(() => ({ ok: false as const }));
  if (!slot.ok) return null;
  const t0 = Date.now();
  try {
    const b = await walletBalance(env);
    await logSupplierCall(env, { kind: 'balance', orderId: null, trigger, httpStatus: 200, outcome: 'ok', message: null, ms: Date.now() - t0 });
    await noteBalance(env, b);
    return b;
  } catch (err) {
    await logSupplierCall(env, { kind: 'balance', orderId: null, trigger, httpStatus: (err as { status?: number }).status ?? null, outcome: 'error', message: (err instanceof Error ? err.message : String(err)).slice(0, 160), ms: Date.now() - t0 });
    return null;
  }
}

// ─────────────────────────────────────────────────────────────────────
// Webhook
// ─────────────────────────────────────────────────────────────────────

const SECRETS = 'providerSecrets';

export function expectedSupplierWebhookUrl(env: Env): string | null {
  const t = env.IDATAGH_WEBHOOK_TOKEN?.trim();
  return t ? `${(env.API_PUBLIC_URL ?? DEFAULT_API).replace(/\/+$/, '')}/webhooks/vas/idatagh/${t}` : null;
}

let secretCache: { value: string; at: number } | null = null;

/** The signing secret: IDATAGH_WEBHOOK_SECRET if set, otherwise the stored, encrypted one. */
export async function supplierWebhookSecret(env: Env): Promise<string | null> {
  if (env.IDATAGH_WEBHOOK_SECRET?.trim()) return env.IDATAGH_WEBHOOK_SECRET.trim();
  if (secretCache && Date.now() - secretCache.at < 300_000) return secretCache.value;
  if (!pinKeyConfigured(env)) return null;
  const doc = await firestoreGetDoc(env, SECRETS, SUPPLIER).catch(() => null);
  const sealed = doc?.data.secret as Sealed | undefined;
  if (!sealed?.ct) return null;
  try {
    const value = await open(env, 'provider-secret', `${SECRETS}/${SUPPLIER}`, sealed);
    secretCache = { value, at: Date.now() };
    return value;
  } catch {
    return null;
  }
}

export interface SupplierWebhookStatus {
  expectedUrl: string | null;
  tokenSet: boolean;
  /** A signing secret is available (stored and readable, or set on the Worker). */
  signingSecretSet: boolean;
  secretSource: 'worker' | 'database' | 'none';
  registeredUrlMatches: boolean | null;
  registeredAt: string | null;
  registeredBy: string | null;
  lastWebhookAt: string | null;
  problems: string[];
  ok: boolean;
}

export async function supplierWebhookStatus(env: Env): Promise<SupplierWebhookStatus> {
  const expected = expectedSupplierWebhookUrl(env);
  const doc = await firestoreGetDoc(env, SECRETS, SUPPLIER).catch(() => null);
  const st = await getSupplierState(env);
  const workerSecret = !!env.IDATAGH_WEBHOOK_SECRET?.trim();
  const dbSecret = !workerSecret && !!(await supplierWebhookSecret(env));
  const registeredUrl = (doc?.data.url as string | undefined) ?? null;
  const problems: string[] = [];
  if (!idataghConfigured(env)) problems.push('IDATAGH_API_KEY is not set on the API.');
  if (!expected) problems.push('IDATAGH_WEBHOOK_TOKEN is not set on the API.');
  if (!pinKeyConfigured(env)) problems.push('CHECKER_PIN_KEY is not set on the API.');
  if (!workerSecret && !dbSecret) problems.push(doc?.data.secret ? 'The stored signing secret can\'t be read (the key changed). Register again.' : 'Not registered with iDataGH yet. Click Register.');
  const matches = registeredUrl && expected ? registeredUrl === expected : null;
  if (matches === false) problems.push('iDataGH has an older address. Click Register to update it.');
  return {
    expectedUrl: expected,
    tokenSet: !!expected,
    signingSecretSet: workerSecret || dbSecret,
    secretSource: workerSecret ? 'worker' : dbSecret ? 'database' : 'none',
    registeredUrlMatches: matches,
    registeredAt: (doc?.data.registeredAt as string) ?? null,
    registeredBy: (doc?.data.registeredBy as string) ?? null,
    lastWebhookAt: st.lastWebhookAt,
    problems,
    ok: problems.length === 0,
  };
}

/** Tell iDataGH where to send updates, and keep the secret it returns (encrypted). */
export async function registerSupplierWebhook(env: Env, actor: string): Promise<SupplierWebhookStatus> {
  const url = expectedSupplierWebhookUrl(env);
  if (!url) throw new Error('IDATAGH_WEBHOOK_TOKEN is not set on the API.');
  if (!pinKeyConfigured(env)) throw new Error('CHECKER_PIN_KEY is not set on the API.');
  const t0 = Date.now();
  let result: { url: string | null; secret: string };
  try {
    result = await setWebhook(env, url);
  } catch (err) {
    await logSupplierCall(env, { kind: 'webhook', orderId: null, trigger: 'register-webhook', httpStatus: (err as { status?: number }).status ?? null, outcome: 'error', message: (err instanceof Error ? err.message : String(err)).slice(0, 160), ms: Date.now() - t0 });
    throw err;
  }
  await logSupplierCall(env, { kind: 'webhook', orderId: null, trigger: 'register-webhook', httpStatus: 200, outcome: 'ok', message: 'webhook registered', ms: Date.now() - t0 });
  const sealed = await seal(env, 'provider-secret', `${SECRETS}/${SUPPLIER}`, result.secret);
  await firestoreUpdateDoc(env, SECRETS, SUPPLIER, { secret: sealed, url: result.url ?? url, registeredAt: new Date().toISOString(), registeredBy: actor });
  secretCache = null;
  return supplierWebhookStatus(env);
}

export async function noteWebhookReceived(env: Env): Promise<void> {
  await firestoreUpdateDoc(env, STATE, STATE_ID, { lastWebhookAt: new Date().toISOString() }).catch(() => undefined);
}

export function resetSupplierCaches(): void {
  secretCache = null;
}
