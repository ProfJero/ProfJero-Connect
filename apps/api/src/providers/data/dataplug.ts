import type { ProviderPackage } from '@profjero/shared';
import type { Env } from '../../types/env';
import { constantTimeEqual, freshTimestamp, hmacSha256Hex, jsonRequest, localPhone, money, sameLocal, str, type HttpReply } from './http';
import { ProviderHttpError, type AttemptState, type DataProviderAdapter, type ProviderOrderStatus, type PurchaseResult, type StatusLookup, type WebhookEvent } from './types';

/**
 * DataPlug / JustBuy cheap data API (api.dataplug.store/functions/v1).
 *
 * No client reference and no idempotency on /purchase: a lost reply can
 * only be settled by finding the order in /get-orders (same number, size
 * and time). We never resend to DataPlug automatically.
 *
 * Package codes are "<network>|<size_gb>|<size_gb_text>" (text may be empty).
 */

const DEFAULT_BASE = 'https://api.dataplug.store/functions/v1';
/** Orders up to this long before our request count as a match (clock drift). */
const MATCH_BEFORE_MS = 2 * 60_000;

function base(env: Env): string {
  return (env.DATAPLUG_BASE_URL ?? DEFAULT_BASE).replace(/\/+$/, '');
}

function headers(env: Env): Record<string, string> {
  if (!env.DATAPLUG_API_KEY) throw new ProviderHttpError(null, 'DATAPLUG_API_KEY is not configured.');
  return { Authorization: `Bearer ${env.DATAPLUG_API_KEY}` };
}

export function dataPlugCode(network: string, sizeGb: number | null, sizeText: string | null): string {
  return `${network}|${sizeGb ?? ''}|${sizeText ?? ''}`;
}

export function parseDataPlugCode(code: string): { network: string; sizeGb: number | null; sizeText: string | null } {
  const [network = '', size = '', ...text] = code.split('|');
  const n = Number(size);
  return { network, sizeGb: size !== '' && Number.isFinite(n) ? n : null, sizeText: text.join('|') || null };
}

function messageOf(r: HttpReply): string {
  const j = r.json ?? {};
  return (str(j.error) ?? str(j.message) ?? r.text.slice(0, 200)) || `HTTP ${r.status}`;
}

/** DataPlug status → ours. Unknown statuses need attention, never "failed". */
export function mapDataPlugStatus(raw: unknown): { state: AttemptState; refunded: boolean | null } {
  const s = typeof raw === 'string' ? raw.toLowerCase() : '';
  if (['processing', 'placed', 'waiting', 'unverified'].includes(s)) return { state: 'processing', refunded: null };
  if (s === 'delivered' || s === 'completed') return { state: 'delivered', refunded: null };
  if (s === 'refunded') return { state: 'failed', refunded: true };
  if (s === 'failed' || s === 'cancelled') return { state: 'failed', refunded: null };
  return { state: 'needs_attention', refunded: null };
}

export function dataPlugOrderStatus(o: Record<string, unknown>): ProviderOrderStatus {
  const m = mapDataPlugStatus(o.status ?? o.order_status);
  const refunded = m.refunded ?? (o.refunded === true || o.payment_status === 'refunded' ? true : o.refunded === false ? false : null);
  return {
    providerOrderId: str(o.order_id) ?? str(o.id),
    state: m.state,
    providerStatus: str(o.status ?? o.order_status),
    failureCode: null,
    // A failed DataPlug order didn't reach the number: another provider may try.
    handover: m.state === 'failed',
    blameNumber: false,
    chargedGhs: money(o.amount),
    refunded,
    at: str(o.updated_at) ?? null,
  };
}

/** Classify a reply to POST /purchase. */
export function classifyDataPlugPurchase(r: HttpReply): PurchaseResult {
  const data = (r.json?.data ?? null) as Record<string, unknown> | null;
  const msg = messageOf(r);
  const m = `${r.status}: ${msg}`.slice(0, 200);
  if (r.status >= 200 && r.status < 300) {
    if (r.json?.success === true && data && str(data.order_id)) {
      const st = dataPlugOrderStatus(data);
      return { kind: 'accepted', providerOrderId: st.providerOrderId, status: st.state, providerStatus: st.providerStatus, chargedGhs: st.chargedGhs, balanceAfter: money(data.wallet_balance), httpStatus: r.status };
    }
    return { kind: 'unknown', httpStatus: r.status, message: 'Unreadable reply to the order.' };
  }
  if (r.status === 402) return { kind: 'not_accepted', reason: 'balance', httpStatus: 402, message: m };
  if (r.status === 401) return { kind: 'not_accepted', reason: 'account', trip: 'account', httpStatus: 401, message: m };
  if (r.status === 403) {
    if (/NUMBER_BLOCKED|blocked/i.test(msg) && !/key/i.test(msg)) return { kind: 'number_problem', reason: 'blocked', httpStatus: 403, message: m };
    return { kind: 'not_accepted', reason: 'account', trip: 'account', httpStatus: 403, message: m };
  }
  if (r.status === 404) return { kind: 'not_accepted', reason: 'package', httpStatus: 404, message: m };
  if (r.status === 429) {
    // Their 65-second rule: the same number and size was just ordered, maybe by
    // us (a lost reply). Settle it by looking, never by sending again.
    if (r.json?.rate_limited === true) return { kind: 'unknown', httpStatus: 429, message: `${m} (same number and size within 65 s)` };
    return { kind: 'not_accepted', reason: 'rate', trip: 'throttled', httpStatus: 429, message: m };
  }
  if (r.status === 400) {
    if (/not available/i.test(msg)) return { kind: 'not_accepted', reason: 'package', httpStatus: 400, message: m };
    if (/phone|number|msisdn/i.test(msg)) return { kind: 'number_problem', reason: 'invalid', httpStatus: 400, message: m };
    return { kind: 'not_accepted', reason: 'invalid_request', httpStatus: 400, message: m };
  }
  return { kind: 'unknown', httpStatus: r.status, message: m };
}

function sizeMatches(o: Record<string, unknown>, code: { sizeGb: number | null; sizeText: string | null }): boolean {
  if (code.sizeText) return str(o.size_gb_text) === code.sizeText;
  const s = typeof o.size_gb === 'number' ? o.size_gb : money(o.size_gb);
  return s !== null && code.sizeGb !== null && Math.abs(s - code.sizeGb) < 1e-9;
}

/**
 * The order we may have placed: same network, number and size, created from
 * shortly before our request on. Picks the one closest to our request.
 */
export function matchDataPlugOrder(orders: Array<Record<string, unknown>>, q: StatusLookup, excludeIds: string[]): Record<string, unknown> | null {
  const code = parseDataPlugCode(q.packageCode);
  const want = localPhone(q.phone);
  const sent = Date.parse(q.sentAt);
  const hits = orders.filter((o) => {
    const id = str(o.order_id) ?? str(o.id);
    if (!id || excludeIds.includes(id)) return false;
    if (sameLocal(o.phone ?? o.customer_number) !== want) return false;
    if (code.network && str(o.network) && str(o.network) !== code.network) return false;
    if (!sizeMatches(o, code)) return false;
    const at = Date.parse(String(o.created_at ?? ''));
    return Number.isFinite(at) && at >= sent - MATCH_BEFORE_MS;
  });
  hits.sort((a, b) => Math.abs(Date.parse(String(a.created_at)) - sent) - Math.abs(Date.parse(String(b.created_at)) - sent));
  return hits[0] ?? null;
}

async function verify(env: Env, raw: string, h: Headers): Promise<WebhookEvent | 'bad_signature' | 'stale' | 'not_configured'> {
  const secret = env.DATAPLUG_WEBHOOK_SECRET;
  if (!secret) return 'not_configured';
  const ts = h.get('X-Webhook-Timestamp') ?? '';
  const sig = (h.get('X-Webhook-Signature') ?? '').replace(/^sha256=/i, '').toLowerCase();
  if (!ts || !sig) return 'bad_signature';
  const expected = await hmacSha256Hex(secret, `${ts}.${raw}`);
  if (!constantTimeEqual(expected, sig)) return 'bad_signature';
  if (!freshTimestamp(ts)) return 'stale';
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return 'bad_signature';
  }
  const type = str(body.event) ?? h.get('X-Webhook-Event') ?? '';
  const eventId = h.get('X-Webhook-Id') ?? str(body.id) ?? '';
  const data = (body.data ?? {}) as Record<string, unknown>;
  if (type === 'complaint.updated' && str(data.complaint_id)) {
    return { eventId, type, reference: null, providerOrderId: str(data.order_id), status: null, complaint: { complaintId: str(data.complaint_id)!, status: str(data.status), change: str(data.change) } };
  }
  if (type !== 'order.status_changed') return { eventId, type, reference: null, providerOrderId: null, status: null };
  return { eventId, type, reference: null, providerOrderId: str(data.order_id), status: dataPlugOrderStatus(data) };
}

export const dataplug: DataProviderAdapter = {
  id: 'dataplug',
  caps: { idempotentRef: false, lookupByRef: false, precheck: false, signedWebhooks: true, sandbox: false },
  configured: (env) => Boolean(env.DATAPLUG_API_KEY),
  testMode: () => false,

  async listPackages(env) {
    const r = await jsonRequest(`${base(env)}/get-packages`, { method: 'GET', headers: headers(env) });
    if (r.status !== 200 || !Array.isArray(r.json?.data)) throw new ProviderHttpError(r.status, `Packages: ${messageOf(r)}`);
    const out: ProviderPackage[] = [];
    for (const p of r.json!.data as Array<Record<string, unknown>>) {
      const network = str(p.network);
      const cost = money(p.price);
      const sizeGb = typeof p.size_gb === 'number' ? p.size_gb : money(p.size_gb);
      if (!network || cost === null) continue;
      const sizeText = str(p.size_gb_text);
      out.push({ code: dataPlugCode(network, sizeGb, sizeText), network, sizeGb, sizeText, costGhs: cost });
    }
    return out;
  },

  async balance(env) {
    const r = await jsonRequest(`${base(env)}/get-balance`, { method: 'GET', headers: headers(env) });
    const d = (r.json?.data ?? null) as Record<string, unknown> | null;
    const v = money(d?.balance ?? d?.wallet_balance);
    if (r.status !== 200 || v === null) throw new ProviderHttpError(r.status, `Balance: ${messageOf(r)}`);
    return v;
  },

  async purchase(env, req) {
    const code = parseDataPlugCode(req.packageCode);
    const body: Record<string, unknown> = { network: code.network, phone: localPhone(req.phone) };
    if (code.sizeText) body.size_gb_text = code.sizeText;
    if (code.sizeGb !== null) body.size_gb = code.sizeGb;
    let r: HttpReply;
    try {
      r = await jsonRequest(`${base(env)}/purchase`, { method: 'POST', headers: headers(env), body });
    } catch (err) {
      return { kind: 'unknown', httpStatus: null, message: err instanceof Error ? err.message : String(err) };
    }
    return classifyDataPlugPurchase(r);
  },

  async status(env, q) {
    if (!q.providerOrderId) return null;
    const r = await jsonRequest(`${base(env)}/track-order?reference=${encodeURIComponent(q.providerOrderId)}`, { method: 'GET', headers: headers(env) });
    if (r.status === 404) return null;
    const data = (r.json?.data ?? null) as Record<string, unknown> | null;
    if (r.status !== 200 || !data) throw new ProviderHttpError(r.status, `Track order: ${messageOf(r)}`, r.json, Number(r.headers.get('Retry-After')) || null);
    return dataPlugOrderStatus(data);
  },

  async reconcile(env, q, excludeIds) {
    const { network } = parseDataPlugCode(q.packageCode);
    const r = await jsonRequest(`${base(env)}/get-orders?limit=100${network ? `&network=${encodeURIComponent(network)}` : ''}`, { method: 'GET', headers: headers(env) });
    const orders = ((r.json?.data ?? {}) as { orders?: unknown }).orders;
    if (r.status !== 200 || !Array.isArray(orders)) throw new ProviderHttpError(r.status, `Order list: ${messageOf(r)}`);
    const hit = matchDataPlugOrder(orders as Array<Record<string, unknown>>, q, excludeIds);
    return hit ? dataPlugOrderStatus(hit) : null;
  },

  verifyWebhook: verify,
};

/** DataPlug's registered webhook ({ action: 'get' }; the secret comes back masked and is not returned). */
export async function dataPlugWebhookSettings(env: Env): Promise<{ url: string | null; active: boolean | null; events: string[] }> {
  const r = await jsonRequest(`${base(env)}/api-webhook-settings`, { method: 'POST', headers: headers(env), body: { action: 'get' }, timeoutMs: 8_000 });
  const j = (r.json ?? {}) as Record<string, unknown>;
  const d = ((j.data ?? j.webhook ?? j) as Record<string, unknown>) ?? {};
  if (r.status !== 200) throw new ProviderHttpError(r.status, `Webhook settings: HTTP ${r.status}`, r.json);
  const enabled = d.enabled ?? d.active ?? d.is_active;
  return { url: str(d.url ?? d.webhook_url), active: typeof enabled === 'boolean' ? enabled : null, events: [] };
}

// ─────────────────────────────────────────────────────────────────────
// Complaints API ("Report a problem" on a delivered order)
// ─────────────────────────────────────────────────────────────────────

export interface DataPlugComplaint {
  complaintId: string;
  status: 'pending' | 'in_progress' | 'resolved' | string;
  replies: Array<{ id: string; message: string; needsResponse: boolean; response: string | null; at: string }>;
  evidence: Array<{ url: string; at: string | null }>;
  duplicate: boolean;
}

export type DataPlugComplaintResult =
  | { ok: true; complaint: DataPlugComplaint }
  /** Refused: code is DataPlug's (ORDER_NOT_DELIVERED, ALREADY_REPORTED, ...). */
  | { ok: false; status: number | null; code: string; message: string };

export function parseDataPlugComplaint(d: Record<string, unknown>, duplicate = false): DataPlugComplaint | null {
  const id = str(d.complaint_id);
  if (!id) return null;
  const replies = Array.isArray(d.replies) ? (d.replies as Array<Record<string, unknown>>) : [];
  const evidence = Array.isArray(d.evidence) ? (d.evidence as Array<Record<string, unknown>>) : [];
  return {
    complaintId: id,
    status: str(d.status) ?? 'pending',
    replies: replies
      .map((r) => ({ id: str(r.reply_id) ?? '', message: str(r.message) ?? '', needsResponse: r.needs_your_response === true, response: str(r.your_response), at: str(r.created_at) ?? '' }))
      .filter((r) => r.id && r.message),
    evidence: evidence.map((e) => ({ url: str(e.url) ?? '', at: str(e.added_at) })).filter((e) => /^https:\/\//.test(e.url)),
    duplicate,
  };
}

async function complaintCall(env: Env, init: { method: 'GET' | 'POST'; query?: string; body?: unknown }): Promise<DataPlugComplaintResult> {
  let r: HttpReply;
  try {
    r = await jsonRequest(`${base(env)}/api-complaints${init.query ?? ''}`, { method: init.method, headers: headers(env), body: init.body, timeoutMs: 15_000 });
  } catch (err) {
    return { ok: false, status: null, code: 'NO_REPLY', message: err instanceof Error ? err.message : String(err) };
  }
  const data = (r.json?.data ?? null) as Record<string, unknown> | null;
  if (r.status >= 200 && r.status < 300 && r.json?.success === true && data) {
    const c = parseDataPlugComplaint(data, r.json.duplicate === true || data.duplicate === true);
    if (c) return { ok: true, complaint: c };
  }
  return { ok: false, status: r.status, code: str(r.json?.error) ?? `HTTP_${r.status}`, message: (str(r.json?.message) ?? messageOf(r)).slice(0, 300) };
}

/** POST /api-complaints (type order). Sending the same order again returns the same complaint. */
export function dataPlugSubmitComplaint(env: Env, c: { orderId: string; details: string; issue: string; owingAirtime: boolean; owingBundle: boolean; owingMomo: boolean; externalReference: string }): Promise<DataPlugComplaintResult> {
  return complaintCall(env, {
    method: 'POST',
    body: {
      type: 'order',
      order_id: c.orderId,
      details: c.details,
      issue: c.issue,
      owing_airtime: c.owingAirtime,
      owing_bundle: c.owingBundle,
      owing_momo: c.owingMomo,
      external_reference: c.externalReference.replace(/[^A-Za-z0-9._:-]/g, '').slice(0, 64),
    },
  });
}

export function dataPlugGetComplaint(env: Env, complaintId: string): Promise<DataPlugComplaintResult> {
  return complaintCall(env, { method: 'GET', query: `?complaint_id=${encodeURIComponent(complaintId)}` });
}

/** Answer support's question (only when a reply needs_your_response). */
export function dataPlugRespondComplaint(env: Env, complaintId: string, message: string): Promise<DataPlugComplaintResult> {
  return complaintCall(env, { method: 'POST', body: { action: 'respond', complaint_id: complaintId, message } });
}

/** Find a complaint by our own reference (after ALREADY_REPORTED). */
export function dataPlugGetComplaintByReference(env: Env, ref: string): Promise<DataPlugComplaintResult> {
  return complaintCall(env, { method: 'GET', query: `?external_reference=${encodeURIComponent(ref.replace(/[^A-Za-z0-9._:-]/g, '').slice(0, 64))}` });
}
