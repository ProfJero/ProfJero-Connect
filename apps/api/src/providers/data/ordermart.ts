import type { ProviderPackage } from '@profjero/shared';
import type { Env } from '../../types/env';
import { constantTimeEqual, freshTimestamp, hmacSha256Hex, jsonRequest, localPhone, money, str, type HttpReply } from './http';
import { ProviderHttpError, type AttemptState, type DataProviderAdapter, type ProviderOrderStatus, type PurchaseResult, type WebhookEvent } from './types';

/**
 * OrderMart (https://ordermartgh.com/docs).
 *
 * - Our reference is idempotent: the same reference returns the original
 *   order, and GET /orders/reference/{ref} answering 404 proves nothing was
 *   placed, so a lost reply can always be settled.
 * - MTN orders are always sent with approved_only: true, so a number MTN
 *   hasn't approved is refused (NEW_NUMBER) instead of charged and failed.
 * - Statuses: pending → processing → delivered | failed. A failed order is
 *   refunded to our wallet later (refunded: true + order.refunded event).
 */

const DEFAULT_BASE = 'https://ordermartgh.com/api/v1';
const NETWORKS = ['MTN', 'TELECEL', 'AIRTELTIGO', 'AT_BIGTIME'] as const;

function base(env: Env): string {
  return (env.ORDERMART_BASE_URL ?? DEFAULT_BASE).replace(/\/+$/, '');
}

function headers(env: Env): Record<string, string> {
  if (!env.ORDERMART_API_KEY) throw new ProviderHttpError(null, 'ORDERMART_API_KEY is not configured.');
  return { 'X-API-Key': env.ORDERMART_API_KEY };
}

function errorOf(r: HttpReply): { code: string; message: string } {
  const e = (r.json?.error ?? null) as { code?: unknown; message?: unknown } | null;
  return {
    code: typeof e?.code === 'string' ? e.code : '',
    message: (typeof e?.message === 'string' ? e.message : r.text.slice(0, 200)) || `HTTP ${r.status}`,
  };
}

/** OrderMart order status → ours. Unknown statuses need attention, never "failed". */
export function mapOrderMartStatus(raw: unknown, failureCode: unknown): Pick<ProviderOrderStatus, 'state' | 'handover' | 'blameNumber'> {
  const s = typeof raw === 'string' ? raw.toLowerCase() : '';
  const code = typeof failureCode === 'string' ? failureCode.toUpperCase() : '';
  let state: AttemptState;
  if (s === 'pending' || s === 'processing') state = 'processing';
  else if (s === 'delivered') state = 'delivered';
  else if (s === 'failed') state = 'failed';
  else state = 'needs_attention';
  if (state !== 'failed') return { state, handover: false, blameNumber: false };
  // Number problems end the order for every provider; a plain "not delivered" may be tried elsewhere.
  if (code === 'INVALID_NUMBER' || code === 'NUMBER_NOT_VALIDATED') return { state, handover: false, blameNumber: true };
  if (code === 'NOT_DELIVERED') return { state, handover: true, blameNumber: false };
  return { state, handover: false, blameNumber: false };
}

export function orderMartOrderStatus(o: Record<string, unknown>): ProviderOrderStatus {
  const m = mapOrderMartStatus(o.status, o.failure_code);
  return {
    providerOrderId: str(o.id) ?? str(o.order_id),
    ...m,
    providerStatus: str(o.status),
    failureCode: str(o.failure_code),
    chargedGhs: money(o.amount),
    refunded: typeof o.refunded === 'boolean' ? o.refunded : null,
    at: str(o.delivered_at) ?? str(o.failed_at) ?? str(o.updated_at) ?? null,
  };
}

/** Classify a reply to POST /orders. */
export function classifyOrderMartPurchase(r: HttpReply): PurchaseResult {
  const data = (r.json?.data ?? null) as Record<string, unknown> | null;
  if (r.status >= 200 && r.status < 300) {
    if (r.json?.success === true && data && (str(data.id) || str(data.status))) {
      const st = orderMartOrderStatus(data);
      return { kind: 'accepted', providerOrderId: st.providerOrderId, status: st.state, providerStatus: st.providerStatus, chargedGhs: st.chargedGhs, balanceAfter: null, httpStatus: r.status };
    }
    return { kind: 'unknown', httpStatus: r.status, message: 'Unreadable reply to the order.' };
  }
  const { code, message } = errorOf(r);
  const m = `${code || r.status}: ${message}`.slice(0, 200);
  switch (code) {
    case 'UNAUTHORIZED':
    case 'IP_NOT_ALLOWED':
    case 'ACCOUNT_SUSPENDED':
      return { kind: 'not_accepted', reason: 'account', trip: 'account', httpStatus: r.status, message: m };
    case 'INSUFFICIENT_BALANCE':
    case 'CREDIT_LIMIT_REACHED':
      return { kind: 'not_accepted', reason: 'balance', httpStatus: r.status, message: m };
    case 'INVALID_PRODUCT':
      return { kind: 'not_accepted', reason: 'package', httpStatus: r.status, message: m };
    case 'VALIDATION_ERROR':
      return { kind: 'not_accepted', reason: 'invalid_request', httpStatus: r.status, message: m };
    case 'RATE_LIMITED':
      return { kind: 'not_accepted', reason: 'rate', trip: 'throttled', httpStatus: r.status, message: m };
    case 'INVALID_NUMBER':
      return { kind: 'number_problem', reason: 'invalid', httpStatus: r.status, message: m };
    case 'NEW_NUMBER':
      return { kind: 'number_problem', reason: 'not_approved', httpStatus: r.status, message: m };
    case 'DUPLICATE_ORDER':
    case 'REFERENCE_CONFLICT':
      return { kind: 'needs_attention', httpStatus: r.status, message: m, code };
    default:
      break;
  }
  if (r.status === 401 || r.status === 403) return { kind: 'not_accepted', reason: 'account', trip: 'account', httpStatus: r.status, message: m };
  if (r.status === 402) return { kind: 'not_accepted', reason: 'balance', httpStatus: r.status, message: m };
  if (r.status === 429) return { kind: 'not_accepted', reason: 'rate', trip: 'throttled', httpStatus: r.status, message: m };
  // 5xx or anything unrecognised: it may have been placed. The lookup by reference settles it.
  return { kind: 'unknown', httpStatus: r.status, message: m };
}

async function verify(env: Env, raw: string, h: Headers): Promise<WebhookEvent | 'bad_signature' | 'stale' | 'not_configured'> {
  const secret = env.ORDERMART_WEBHOOK_SECRET;
  if (!secret) return 'not_configured';
  const parts = Object.fromEntries((h.get('X-OrderMart-Signature') ?? '').split(',').map((p) => {
    const i = p.indexOf('=');
    return i < 0 ? [p.trim(), ''] : [p.slice(0, i).trim(), p.slice(i + 1).trim()];
  }));
  const t = parts.t ?? '';
  const v1 = (parts.v1 ?? '').toLowerCase();
  if (!t || !v1) return 'bad_signature';
  const expected = await hmacSha256Hex(secret, `${t}.${raw}`);
  if (!constantTimeEqual(expected, v1)) return 'bad_signature';
  if (!freshTimestamp(t)) return 'stale';
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return 'bad_signature';
  }
  const data = (body.data ?? {}) as Record<string, unknown>;
  const type = str(body.type) ?? h.get('X-OrderMart-Event') ?? '';
  const deliveryId = h.get('X-OrderMart-Delivery');
  const eventId = str(body.id) ?? deliveryId ?? '';
  if (type === 'number.verified') {
    return { eventId, deliveryId, type, reference: null, providerOrderId: null, status: null, approvedNumber: str(data.phone_number) };
  }
  const isOrder = type.startsWith('order.');
  const rep = isOrder && data.report && typeof data.report === 'object' ? (data.report as Record<string, unknown>) : null;
  return {
    eventId,
    deliveryId,
    type,
    reference: isOrder ? str(data.reference) : null,
    providerOrderId: isOrder ? (str(data.order_id) ?? str(data.id)) : null,
    status: isOrder ? orderMartOrderStatus(data) : null,
    report: rep ? { status: (str(rep.status) ?? 'pending').toLowerCase(), statusText: str(rep.status_text) } : null,
  };
}

export const ordermart: DataProviderAdapter = {
  id: 'ordermart',
  caps: { idempotentRef: true, lookupByRef: true, precheck: true, signedWebhooks: true, sandbox: true },
  configured: (env) => Boolean(env.ORDERMART_API_KEY),
  testMode: (env) => (env.ORDERMART_API_KEY ?? '').startsWith('omk_test_'),

  async listPackages(env) {
    const out: ProviderPackage[] = [];
    for (const network of NETWORKS) {
      const r = await jsonRequest(`${base(env)}/bundles?network=${network}`, { method: 'GET', headers: headers(env) });
      if (r.status !== 200 || !Array.isArray(r.json?.data)) throw new ProviderHttpError(r.status, `Bundles (${network}): ${errorOf(r).message}`);
      for (const b of r.json!.data as Array<Record<string, unknown>>) {
        const code = str(b.code);
        const cost = money(b.price);
        if (!code || cost === null) continue;
        out.push({ code, network: str(b.network) ?? network, sizeGb: typeof b.size_gb === 'number' ? b.size_gb : money(b.size_gb), sizeText: str(b.name), costGhs: cost });
      }
    }
    return out;
  },

  async balance(env) {
    const r = await jsonRequest(`${base(env)}/balance`, { method: 'GET', headers: headers(env) });
    const d = (r.json?.data ?? null) as Record<string, unknown> | null;
    const v = money(d?.available_to_spend ?? d?.balance);
    if (r.status !== 200 || v === null) throw new ProviderHttpError(r.status, `Balance: ${errorOf(r).message}`);
    return v;
  },

  async purchase(env, req) {
    const body: Record<string, unknown> = { phone_number: localPhone(req.phone), bundle: req.packageCode, reference: req.reference };
    if (/^MTN/i.test(req.packageCode)) body.approved_only = true;
    if (req.allowDuplicate) body.allow_duplicate = true;
    let r: HttpReply;
    try {
      r = await jsonRequest(`${base(env)}/orders`, { method: 'POST', headers: headers(env), body });
    } catch (err) {
      return { kind: 'unknown', httpStatus: null, message: err instanceof Error ? err.message : String(err) };
    }
    return classifyOrderMartPurchase(r);
  },

  async status(env, q) {
    const r = await jsonRequest(`${base(env)}/orders/reference/${encodeURIComponent(q.reference)}`, { method: 'GET', headers: headers(env) });
    if (r.status === 404) return null;
    const data = (r.json?.data ?? null) as Record<string, unknown> | null;
    if (r.status !== 200 || !data) throw new ProviderHttpError(r.status, `Order lookup: ${errorOf(r).message}`, r.json);
    return orderMartOrderStatus(data);
  },

  verifyWebhook: verify,
};

/**
 * OrderMart's number check (POST /numbers/precheck, number only: valid +
 * MTN approval; no balance or duplicate check). Nothing is created or
 * charged. Test keys check nothing about MTN approval.
 */
export async function orderMartNumberCheck(env: Env, phone: string): Promise<{ status: 'approved' | 'not_approved' | 'invalid' | 'not_needed' | 'not_checked'; message: string | null }> {
  const r = await jsonRequest(`${base(env)}/numbers/precheck`, {
    method: 'POST',
    headers: headers(env),
    body: { phone_numbers: [localPhone(phone)], approved_only: true },
    timeoutMs: 8_000,
  });
  const data = (r.json?.data ?? null) as Record<string, unknown> | null;
  const results = Array.isArray(data?.results) ? (data!.results as Array<Record<string, unknown>>) : null;
  if (r.status !== 200 || !results || results.length === 0) {
    throw new ProviderHttpError(r.status, `Number check: ${errorOf(r).message}`, r.json, Number(r.headers.get('Retry-After')) || null);
  }
  const x = results[0];
  const err = (x.error ?? null) as { code?: unknown; message?: unknown } | null;
  const raw = typeof x.status === 'string' ? x.status.toLowerCase() : '';
  const status = x.valid === false || raw === 'invalid' ? 'invalid'
    : raw === 'approved' ? 'approved'
      : raw === 'not_approved' ? 'not_approved'
        : raw === 'not_needed' ? 'not_needed'
          : 'not_checked';
  return { status, message: typeof err?.message === 'string' ? err.message.slice(0, 300) : null };
}

/** OrderMart's registered webhook (GET /webhook). Never includes the signing secret. */
export async function orderMartWebhookSettings(env: Env): Promise<{ url: string | null; active: boolean | null; events: string[] }> {
  const r = await jsonRequest(`${base(env)}/webhook`, { method: 'GET', headers: headers(env), timeoutMs: 8_000 });
  if (r.status === 404) return { url: null, active: null, events: [] };
  const d = (r.json?.data ?? null) as Record<string, unknown> | null;
  if (r.status !== 200 || !d) throw new ProviderHttpError(r.status, `Webhook settings: ${errorOf(r).message}`, r.json);
  return { url: str(d.url), active: typeof d.active === 'boolean' ? d.active : null, events: Array.isArray(d.events) ? d.events.map(String) : [] };
}

// ─────────────────────────────────────────────────────────────────────
// "Not received" reports (POST /orders/{id}/report, GET /reports)
// ─────────────────────────────────────────────────────────────────────

export interface OrderMartReport {
  orderId: string | null;
  reference: string | null;
  /** pending | refunded | confirmed_sent | resolved (unknown values are treated as pending). */
  status: string;
  statusText: string | null;
  closedAt: string | null;
}

export type OrderMartReportResult = { ok: true; report: OrderMartReport } | { ok: false; status: number | null; code: string; message: string };

export function parseOrderMartReport(d: Record<string, unknown>, fallback: { orderId?: string | null; reference?: string | null } = {}): OrderMartReport {
  return {
    orderId: str(d.order_id) ?? fallback.orderId ?? null,
    reference: str(d.reference) ?? fallback.reference ?? null,
    status: (str(d.status) ?? 'pending').toLowerCase(),
    statusText: str(d.status_text),
    closedAt: str(d.closed_at),
  };
}

/** Report a delivered order as not received (reporting twice returns the same report). */
export async function orderMartReportNotReceived(env: Env, providerOrderId: string, note: string): Promise<OrderMartReportResult> {
  let r: HttpReply;
  try {
    r = await jsonRequest(`${base(env)}/orders/${encodeURIComponent(providerOrderId)}/report`, { method: 'POST', headers: headers(env), body: { note: note.slice(0, 500) }, timeoutMs: 15_000 });
  } catch (err) {
    return { ok: false, status: null, code: 'NO_REPLY', message: err instanceof Error ? err.message : String(err) };
  }
  const data = (r.json?.data ?? null) as Record<string, unknown> | null;
  if (r.status >= 200 && r.status < 300 && data) {
    // The answer is the order (with its report) or the report itself.
    const rep = (data.report && typeof data.report === 'object' ? data.report : data) as Record<string, unknown>;
    return { ok: true, report: parseOrderMartReport(rep, { orderId: str(data.id) ?? providerOrderId, reference: str(data.reference) }) };
  }
  const e = errorOf(r);
  return { ok: false, status: r.status, code: e.code || `HTTP_${r.status}`, message: e.message };
}

/** Our not-received reports made since `from` (newest first, one page of up to 100). */
export async function orderMartListReports(env: Env, from: string): Promise<OrderMartReport[]> {
  const r = await jsonRequest(`${base(env)}/reports?from=${encodeURIComponent(from.slice(0, 10))}&per_page=100`, { method: 'GET', headers: headers(env), timeoutMs: 15_000 });
  if (r.status !== 200 || !Array.isArray(r.json?.data)) throw new ProviderHttpError(r.status, `Reports: ${errorOf(r).message}`);
  return (r.json!.data as Array<Record<string, unknown>>).map((d) => parseOrderMartReport(d));
}
