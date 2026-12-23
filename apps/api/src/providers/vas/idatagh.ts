/**
 * iDataGH (idatagh.com) — results checkers and airtime.
 *
 * Base: https://idatagh.com/wp-json/custom/v1, `Authorization: Bearer <key>`.
 * Errors come back as WordPress REST errors: { code, message, data: { status } }.
 *
 * Results checkers: POST /checker-order returns the PIN and serial at once.
 * Sending the same client_reference again returns the original PIN
 * (200, duplicate: true) without a second charge, so any unclear outcome
 * is settled by asking again with the same reference.
 *
 * Nothing here logs or returns a PIN in an error, a log line or a message.
 */
import { jsonRequest, money, str, type HttpReply } from '../data/http';
import { ProviderHttpError } from '../data/types';
import type { Env } from '../../types/env';
import type { CheckerExam } from '@profjero/shared';

const DEFAULT_BASE = 'https://idatagh.com/wp-json/custom/v1';

export function idataghConfigured(env: Env): boolean {
  return !!env.IDATAGH_API_KEY?.trim();
}

function base(env: Env): string {
  return (env.IDATAGH_BASE_URL?.trim() || DEFAULT_BASE).replace(/\/+$/, '');
}
function headers(env: Env): Record<string, string> {
  if (!env.IDATAGH_API_KEY) throw new ProviderHttpError(401, 'IDATAGH_API_KEY is not set.');
  return { Authorization: `Bearer ${env.IDATAGH_API_KEY}` };
}

export interface IdataghError {
  status: number | null;
  code: string | null;
  /** Safe to show admins: the supplier's own words, never a PIN. */
  message: string;
}

export function errorOf(r: HttpReply): IdataghError {
  const j = r.json ?? {};
  const code = str(j.code) ?? str(j.error_code) ?? (typeof j.error === 'string' ? j.error : null);
  const message = str(j.message) ?? (typeof j.error === 'object' && j.error ? str((j.error as Record<string, unknown>).message) : null) ?? `HTTP ${r.status}`;
  return { status: r.status, code, message: message.slice(0, 200) };
}

function ok(r: HttpReply): boolean {
  return r.status >= 200 && r.status < 300 && (r.json?.status === 'success' || r.json?.success === true);
}

// ─────────────────────────────────────────────────────────────────────
// Results checkers
// ─────────────────────────────────────────────────────────────────────

export interface CheckerInfoItem {
  exam: CheckerExam;
  name: string;
  costGhs: number | null;
  inStock: boolean;
  website: string | null;
}

export async function checkerInfo(env: Env): Promise<{ items: CheckerInfoItem[]; balance: number | null }> {
  const r = await jsonRequest(`${base(env)}/checker-info`, { method: 'GET', headers: headers(env), timeoutMs: 15_000 });
  if (!ok(r) || !Array.isArray(r.json?.exams)) {
    const e = errorOf(r);
    throw new ProviderHttpError(r.status, `Checker info: ${e.code ?? ''} ${e.message}`.trim());
  }
  const items: CheckerInfoItem[] = [];
  for (const x of r.json!.exams as Array<Record<string, unknown>>) {
    const exam = String(x.exam ?? '').toLowerCase();
    if (exam !== 'bece' && exam !== 'wassce') continue;
    items.push({
      exam,
      name: str(x.name) ?? exam.toUpperCase(),
      costGhs: money(x.price),
      inStock: x.in_stock === true || x.in_stock === 1 || x.in_stock === '1' || x.in_stock === 'true',
      website: str(x.website),
    });
  }
  return { items, balance: money(r.json!.balance) };
}

/** What one purchase request led to. */
export type CheckerPurchaseResult =
  | { kind: 'bought'; providerOrderId: string; pin: string; serial: string; website: string | null; costGhs: number | null; duplicate: boolean; balance: number | null }
  /** The supplier can't sell right now; nothing was charged. Hold and retry. */
  | { kind: 'unavailable'; code: 'out_of_stock' | 'low_balance' | 'api_paused'; message: string; status: number }
  /** Busy (request_in_progress): ask again shortly with the same reference. */
  | { kind: 'busy'; message: string }
  /** Our API key was refused. Stop and alert. */
  | { kind: 'account'; message: string; status: number }
  /** The request itself was refused (invalid exam/phone). Nothing was charged. */
  | { kind: 'rejected'; code: string | null; message: string; status: number }
  /** No usable reply: it may or may not have been bought. Ask again with the same reference. */
  | { kind: 'unknown'; message: string; status: number | null };

export async function buyChecker(
  env: Env,
  args: { exam: CheckerExam; clientReference: string; phone?: string | null },
): Promise<CheckerPurchaseResult> {
  let r: HttpReply;
  try {
    r = await jsonRequest(`${base(env)}/checker-order`, {
      method: 'POST',
      headers: headers(env),
      body: { exam: args.exam, client_reference: args.clientReference, ...(args.phone ? { phone: args.phone } : {}) },
      timeoutMs: 25_000,
    });
  } catch (err) {
    return { kind: 'unknown', status: null, message: err instanceof Error ? err.message : 'No reply' };
  }
  if (ok(r)) {
    const j = r.json!;
    const pin = str(j.pin);
    const serial = str(j.serial);
    const id = str(j.order_id);
    if (!pin || !serial || !id) return { kind: 'unknown', status: r.status, message: 'Success reply without a PIN, serial or order ID.' };
    return {
      kind: 'bought',
      providerOrderId: id,
      pin,
      serial,
      website: str(j.website),
      costGhs: money(j.amount),
      duplicate: j.duplicate === true,
      balance: money(j.balance),
    };
  }
  return classifyCheckerError(r);
}

export function classifyCheckerError(r: HttpReply): CheckerPurchaseResult {
  const e = errorOf(r);
  const code = (e.code ?? '').toLowerCase();
  if (code === 'out_of_stock' || code === 'low_balance' || code === 'api_paused') {
    return { kind: 'unavailable', code, message: e.message, status: r.status };
  }
  if (r.status === 402) return { kind: 'unavailable', code: 'low_balance', message: e.message, status: r.status };
  if (r.status === 503) return { kind: 'unavailable', code: 'api_paused', message: e.message, status: r.status };
  if (code === 'request_in_progress') return { kind: 'busy', message: e.message };
  if (code === 'no_key' || code === 'invalid_key' || code === 'access_denied' || r.status === 401) {
    return { kind: 'account', message: e.message, status: r.status };
  }
  if (r.status === 400 || code === 'invalid_exam' || code === 'invalid_phone') {
    return { kind: 'rejected', code: e.code, message: e.message, status: r.status };
  }
  if (r.status === 403) return { kind: 'account', message: e.message, status: r.status };
  return { kind: 'unknown', status: r.status, message: `${e.code ?? ''} ${e.message}`.trim() };
}

/** Get a bought PIN again (recovery). */
export async function getChecker(
  env: Env,
  providerOrderId: string,
): Promise<{ pin: string; serial: string; website: string | null; clientReference: string | null } | null> {
  const r = await jsonRequest(`${base(env)}/checker-order/${encodeURIComponent(providerOrderId)}`, { method: 'GET', headers: headers(env), timeoutMs: 15_000 });
  if (r.status === 404) return null;
  if (!ok(r)) {
    const e = errorOf(r);
    throw new ProviderHttpError(r.status, `Get checker: ${e.code ?? ''} ${e.message}`.trim());
  }
  const pin = str(r.json!.pin);
  const serial = str(r.json!.serial);
  if (!pin || !serial) return null;
  return { pin, serial, website: str(r.json!.website), clientReference: str(r.json!.client_reference) };
}

// ─────────────────────────────────────────────────────────────────────
// Account
// ─────────────────────────────────────────────────────────────────────

export async function walletBalance(env: Env): Promise<number> {
  const r = await jsonRequest(`${base(env)}/wallet-balance`, { method: 'GET', headers: headers(env), timeoutMs: 15_000 });
  const b = money(r.json?.balance);
  if (!ok(r) || b === null) {
    const e = errorOf(r);
    throw new ProviderHttpError(r.status, `Balance: ${e.code ?? ''} ${e.message}`.trim());
  }
  return b;
}

/** Register our webhook address. Returns the signing secret (never log it). */
export async function setWebhook(env: Env, url: string): Promise<{ url: string | null; secret: string }> {
  const r = await jsonRequest(`${base(env)}/webhook-settings`, { method: 'POST', headers: headers(env), body: { webhook_url: url }, timeoutMs: 15_000 });
  const secret = str(r.json?.webhook_secret);
  if (!ok(r) || !secret) {
    const e = errorOf(r);
    throw new ProviderHttpError(r.status, `Webhook settings: ${e.code ?? ''} ${e.message}`.trim());
  }
  return { url: str(r.json!.webhook_url), secret };
}

// ─────────────────────────────────────────────────────────────────────
// Airtime (used from Phase 3)
// ─────────────────────────────────────────────────────────────────────

export interface AirtimeInfo {
  minAmount: number;
  maxAmount: number;
  networks: Array<{ network: string; name: string; discount: number }>;
  discountType: string | null;
  balance: number | null;
}

export async function airtimeInfo(env: Env): Promise<AirtimeInfo> {
  const r = await jsonRequest(`${base(env)}/airtime-info`, { method: 'GET', headers: headers(env), timeoutMs: 15_000 });
  if (!ok(r)) {
    const e = errorOf(r);
    throw new ProviderHttpError(r.status, `Airtime info: ${e.code ?? ''} ${e.message}`.trim());
  }
  const j = r.json!;
  const nets = Array.isArray(j.networks) ? (j.networks as Array<Record<string, unknown>>) : [];
  return {
    minAmount: money(j.min_amount) ?? 1,
    maxAmount: money(j.max_amount) ?? 500,
    networks: nets.map((n) => ({ network: String(n.network ?? ''), name: str(n.name) ?? String(n.network ?? ''), discount: money(n.discount) ?? 0 })),
    discountType: typeof j.discount === 'object' && j.discount ? str((j.discount as Record<string, unknown>).type) : null,
    balance: money(j.balance),
  };
}
