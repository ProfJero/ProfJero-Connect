import type { Env } from '../types/env';
import { firestoreCount, firestoreSum } from '../lib/firestore';
import { lowUsageMode, quotaExhaustedNow } from '../lib/usage';
import { getPeriodReports, type ProfitReport } from './profitReport';
import { getWallets } from './businessOverview';
import { getSavedAlerts } from './alerts';
import { listProviderRefundsDue } from './dataRouting';

/**
 * The read-only summary for ProfJero HQ (GET /hq/summary?part=sales|status).
 *
 * Totals only. Every reply is built field by field from the lists below;
 * nothing from an order, customer or alert record is passed through, and
 * alert titles are rewritten in fixed wording. As a last check the reply is
 * refused if any text looks like an email address or a phone number.
 *
 * Each part is kept for 1 hour in the shared cache (KV) and in memory. In
 * low-usage mode (85 % of the free daily database quota) or when the quota is
 * used up, the last saved copy is returned with its time, or "try later".
 */

export type HqPart = 'sales' | 'status';
export const HQ_PARTS: HqPart[] = ['sales', 'status'];

const FRESH_MS = 60 * 60_000;
/** A saved copy is kept a week, so low-usage mode has something to return. */
const KEEP_SEC = 7 * 86400;
const kvKey = (part: HqPart) => `hq:summary:${part}:v1`;

interface Money { sales: number; profit: number | null; orders: number }
interface Period { data: Money; checkers: Money; sms: Money; total: Money; paystackFees: number }

export interface HqSales {
  at: string;
  currency: 'GHS';
  today: Period;
  yesterday: Period;
  thisMonth: Period;
  lastMonth: Period;
  incomplete: boolean;
}

export interface HqStatus {
  at: string;
  wallets: Array<{ name: string; balance: number | null; unit: 'GHS' | 'credits'; low: boolean; checkedAt: string | null }>;
  /** heldByCustomers is null when the database couldn't add it up this time. */
  smsUnits: { withArkesel: number | null; heldByCustomers: number | null };
  /** data and checkers come from the bell's alerts: null when alertsAvailable is false. */
  openRefunds: { data: number | null; checkers: number | null; owedByProviders: number };
  heldOrders: { data: number; checkers: number };
  alerts: Array<{ level: 'error' | 'warning' | 'info'; title: string }>;
  /**
   * false when the bell's alerts have not been worked out in the last hour:
   * working them out here could take more than 33 outside requests, so the
   * summary skips them. Then alerts is [] and alertsAt is null.
   */
  alertsAvailable: boolean;
  alertsAt: string | null;
  /** Customer list counts only (never who). null when the database couldn't count this time. */
  customers: { total: number | null; optedIn: number | null; newThisMonth: number | null };
}

export type HqReply<T> = T & { cached: boolean; stale: boolean };

const r2 = (n: number) => Math.round(n * 100) / 100;
const r2n = (n: number | null) => (n === null ? null : r2(n));

function period(r: ProfitReport): Period {
  const data: Money = { sales: r2(r.data.salesGhs), profit: r2(r.data.profitGhs), orders: r.data.orders };
  const checkers: Money = { sales: r2(r.checkers.salesGhs), profit: r2(r.checkers.profitGhs), orders: r.checkers.orders };
  const sms: Money = { sales: r2(r.sms.priceGhs), profit: r2n(r.sms.profitGhs), orders: r.sms.payments };
  return {
    data,
    checkers,
    sms,
    total: { sales: r2(data.sales + checkers.sales + sms.sales), profit: r2n(r.overall.profitGhs), orders: data.orders + checkers.orders + sms.orders },
    paystackFees: r2(r.sms.gatewayFeeGhs + r.data.gatewayFeeGhs + r.checkers.gatewayFeeGhs),
  };
}

export async function buildHqSales(env: Env, now = new Date()): Promise<HqSales> {
  const p = await getPeriodReports(env, now);
  return {
    at: now.toISOString(),
    currency: 'GHS',
    today: period(p.today),
    yesterday: period(p.yesterday),
    thisMonth: period(p.thisMonth),
    lastMonth: period(p.lastMonth),
    incomplete: p.today.truncated || p.yesterday.truncated || p.thisMonth.truncated || p.lastMonth.truncated,
  };
}

// ─────────────────────────────────────────────────────────────────────
// Alerts: fixed wording per type, never the stored title or details.
// ─────────────────────────────────────────────────────────────────────

const DATA_PROVIDER_NAMES: Record<string, string> = { ordermart: 'OrderMart', dataplug: 'DataPlug', elitedata: 'EliteDataGH' };
const s = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The HQ title for one alert. Only its id, type and count are used. */
export function hqAlertTitle(a: { id: string; type: string; count: number }): string {
  const n = Math.max(0, Math.floor(Number(a.count) || 0));
  const provider = (prefix: string) => DATA_PROVIDER_NAMES[a.id.slice(prefix.length)] ?? 'A data provider';
  switch (a.type) {
    case 'sender_id_requests': return `${s(n, 'sender ID request')} waiting`;
    case 'database_usage': return 'Database use is high today';
    case 'low_balance_wallets': return `${s(n, 'customer wallet')} low on SMS units`;
    case 'provider_balance': return 'SMS provider balance is low';
    case 'provider_error': return 'SMS provider is reporting errors';
    case 'failed_payments': return `${s(n, 'failed payment')} this week`;
    case 'stuck_messages': return `${s(n, 'message')} with no delivery result`;
    case 'new_customers': return `${s(n, 'new customer')} this week`;
    case 'cron_stale': return 'Background jobs are running late';
    case 'error_spike': return 'More server errors than usual';
    case 'security_spike': return 'More refused requests than usual';
    case 'client_errors': return 'Errors reported by browsers';
    case 'data_orders_review': return `${s(n, 'data order')} need${n === 1 ? 's' : ''} attention`;
    case 'data_orders_held': return `${s(n, 'paid data order')} on hold`;
    case 'data_verification_long': return `${s(n, 'data order')} waiting long for MTN approval`;
    case 'email_failing': return 'Outgoing email is failing';
    case 'subrequest_limit': return 'A run hit the outside-request limit';
    case 'data_provider_paused': return a.id === 'data_provider_paused' ? 'EliteDataGH requests are stopped' : `${provider('data_provider_paused_')} requests are stopped`;
    case 'data_provider_low': return `${provider('data_provider_low_')} wallet is low`;
    case 'data_refunds_failed': return `${s(n, 'data refund')} need${n === 1 ? 's' : ''} action`;
    case 'data_provider_refunds_due': return `Providers owe refunds for ${s(n, 'failed order')}`;
    case 'data_delivery_disputed': return `${s(n, 'order')} marked delivered but reported failed`;
    case 'payments_pending': return `${s(n, 'payment')} waiting for confirmation`;
    case 'checker_orders_held': return `${s(n, 'paid checker order')} on hold`;
    case 'checker_orders_review': return `${s(n, 'checker order')} need${n === 1 ? 's' : ''} attention`;
    case 'checker_refunds_failed': return `${s(n, 'checker refund')} need${n === 1 ? 's' : ''} action`;
    case 'checker_supplier_low': return a.id === 'checker_supplier_paused' ? 'Checker supplier requests are stopped' : 'Checker supplier wallet is low';
    case 'checker_sms_failed': return `${s(n, 'checker PIN text')} not sent`;
    case 'promo_loss': return `${s(n, 'promotion')} selling below cost`;
    case 'theme_eid': return 'Eid dates need confirming';
    case 'sms_content_refused': return 'An automatic text was refused for its content';
    default: return 'Other alert';
  }
}

const level = (v: unknown): 'error' | 'warning' | 'info' => (v === 'error' || v === 'warning' ? v : 'info');

/**
 * SMS units held by customers: available + reserved over every wallet.
 * One sum per field: Firestore needs a composite index to sum two fields in
 * one query (the 1 Jan 2027 outage). If either sum fails the figure is
 * unknown (null) rather than failing the whole status part.
 */
async function unitsHeldByCustomers(env: Env): Promise<number | null> {
  try {
    const [a, r] = await Promise.all([
      firestoreSum(env, 'wallets', [], ['availableUnits']),
      firestoreSum(env, 'wallets', [], ['reservedUnits']),
    ]);
    return Math.round(a.availableUnits + r.reservedUnits);
  } catch (err) {
    console.error('[hq] SMS units sum failed:', String(err).slice(0, 200));
    return null;
  }
}

export async function buildHqStatus(env: Env, now = new Date()): Promise<HqStatus> {
  const monthStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
  const countOrNull = (filters: Parameters<typeof firestoreCount>[2]) => firestoreCount(env, 'buyers', filters).catch(() => null);
  const [wallets, heldByCustomers, heldData, heldCheckers, owed, snap, custTotal, custOptedIn, custNew] = await Promise.all([
    getWallets(env),
    unitsHeldByCustomers(env),
    firestoreCount(env, 'dataOrders', [{ field: 'orderStatus', op: 'EQUAL', value: 'on_hold' }]),
    firestoreCount(env, 'checkerOrders', [{ field: 'orderStatus', op: 'EQUAL', value: 'on_hold' }]).catch(() => 0),
    listProviderRefundsDue(env).catch(() => []),
    getSavedAlerts(env),
    countOrNull([]),
    countOrNull([{ field: 'optedIn', op: 'EQUAL', value: true }]),
    countOrNull([{ field: 'firstSeenMs', op: 'GREATER_THAN_OR_EQUAL', value: monthStart }]),
  ]);
  const countOf = (type: string): number | null => !snap ? null : snap.alerts.filter((a) => a.type === type).reduce((t, a) => t + (Number(a.count) || 0), 0);
  const arkesel = wallets.find((w) => w.unit === 'credits');
  return {
    at: now.toISOString(),
    wallets: wallets.map((w) => ({
      name: String(w.name),
      balance: typeof w.balance === 'number' ? r2(w.balance) : null,
      unit: w.unit === 'credits' ? 'credits' : 'GHS',
      low: w.low === true,
      checkedAt: typeof w.checkedAt === 'string' ? w.checkedAt : null,
    })),
    smsUnits: {
      withArkesel: typeof arkesel?.balance === 'number' ? arkesel.balance : null,
      heldByCustomers,
    },
    openRefunds: { data: countOf('data_refunds_failed'), checkers: countOf('checker_refunds_failed'), owedByProviders: owed.length },
    heldOrders: { data: heldData, checkers: heldCheckers },
    alerts: (snap?.alerts ?? []).map((a) => ({ level: level(a.severity), title: hqAlertTitle({ id: String(a.id), type: String(a.type), count: Number(a.count) }) })),
    alertsAvailable: snap !== null,
    alertsAt: snap?.at ?? null,
    customers: { total: custTotal, optedIn: custOptedIn, newThisMonth: custNew },
  };
}

// ─────────────────────────────────────────────────────────────────────
// Last check before anything leaves: no email addresses or phone numbers.
// ─────────────────────────────────────────────────────────────────────

const EMAIL = /[^\s@"]+@[^\s@"]+\.[a-z]{2,}/i;
/** Ghana numbers (0XX XXX XXXX, 233…, +233…), with or without spaces or dashes. */
const PHONE = /(?<!\d)(?:\+?233|0)[\s-]?[2-5]\d(?:[\s-]?\d){7}(?!\d)/;

export function hasPersonalData(value: unknown): boolean {
  const strings: string[] = [];
  const walk = (v: unknown) => {
    if (typeof v === 'string') strings.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.entries(v).forEach(([k, x]) => { strings.push(k); walk(x); });
  };
  walk(value);
  return strings.some((t) => EMAIL.test(t) || PHONE.test(t));
}

export class HqRefused extends Error {}
export class HqTryLater extends Error {}

// ─────────────────────────────────────────────────────────────────────
// Saved copies
// ─────────────────────────────────────────────────────────────────────

const memory = new Map<HqPart, { at: number; value: HqSales | HqStatus }>();

/** For tests. */
export function resetHqCache(): void {
  memory.clear();
}

async function readSaved(env: Env, part: HqPart): Promise<{ at: number; value: HqSales | HqStatus } | null> {
  const mem = memory.get(part);
  type Saved = { at: number; value: HqSales | HqStatus };
  let kv: Saved | null = null;
  try {
    kv = env.CACHE ? ((await env.CACHE.get(kvKey(part), 'json')) as Saved | null) : null;
  } catch (err) {
    console.error('[hq] saved copy read failed:', err);
  }
  if (mem && kv) return mem.at >= kv.at ? mem : kv;
  return mem ?? kv;
}

export async function getHqPart(env: Env, part: HqPart): Promise<HqReply<HqSales | HqStatus>> {
  const saved = await readSaved(env, part);
  const fresh = saved && Date.now() - saved.at < FRESH_MS;
  if (saved && fresh) return { ...saved.value, cached: true, stale: false };
  const low = quotaExhaustedNow() || (await lowUsageMode(env).catch(() => false));
  if (low) {
    if (saved) return { ...saved.value, cached: true, stale: true };
    throw new HqTryLater('Database use is high today. Try again later.');
  }
  const value = part === 'sales' ? await buildHqSales(env) : await buildHqStatus(env);
  if (hasPersonalData(value)) {
    console.error(`[hq] reply refused: personal data pattern in the ${part} part`);
    throw new HqRefused('refused');
  }
  const entry = { at: Date.now(), value };
  memory.set(part, entry);
  try {
    await env.CACHE?.put(kvKey(part), JSON.stringify(entry), { expirationTtl: KEEP_SEC });
  } catch (err) {
    console.error('[hq] saved copy write failed:', err);
  }
  return { ...value, cached: false, stale: false };
}
