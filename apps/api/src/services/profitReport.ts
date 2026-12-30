import { dataProfit, type FeeModel } from '@profjero/shared';
import type { DataOrder } from '@profjero/shared';
import { feesFor, orderCostGhs, orderProvider } from './dataCost';
import { type BatchWrite, firestoreBatchGet, firestoreBatchWrite, firestoreDeleteDoc, firestoreGetDoc, firestoreListDocs, firestoreQuery } from '../lib/firestore';
import { getProviderRecord } from '../repositories/providers';
import { getSettings } from './settings';
import { sharedMemo } from '../lib/sharedCache';
import type { Env } from '../types/env';

/**
 * Money report for the admin Reports page and dashboard. SMS and data are
 * worked out separately (they make money differently), then added up for
 * the whole platform.
 *
 * SMS (cash basis, in the period):
 *   money in  = top-ups paid (+ the service charge), minus the gateway fee
 *   cost      = SMS units actually sent × provider cost per unit
 *   profit    = money in − cost
 *   Units bought now and sent later shift profit between periods; the
 *   "units still in wallets" figure shows how much is owed.
 *
 * Data (per delivered order):
 *   profit = (price + service charge) × (1 − gateway fee)
 *            − API price × (1 + provider top-up fee)
 *   Refunded orders lose the gateway fee (it isn't returned on refunds).
 *   Orders resolved as "replaced manually" count as delivered (no refund).
 *
 * How it is read (free plans): the figures for a period are first summed
 * into an "accumulator" (plain JSON). A closed calendar month's
 * accumulator is stored once in `reportMonths/{YYYY-MM}` (only when
 * nothing in it is still pending), so a year is the stored months plus
 * the current month read live. Rolling windows (today / 7 / 30 / 90 days)
 * are read live and cached for a minute. Reads use single-field
 * createdAt ranges only (no composite indexes) and are capped.
 *
 * Times: Ghana (Africa/Accra) is UTC+0 all year, so days, months and
 * years start at 00:00 UTC. Everything is filed under the date it was
 * ordered or paid for, so a period's rows always add up to its totals.
 */

const MAX_DOCS = 5000;
const CACHE_MS = 60_000;
/** A month is stored only once it has been over this long (late refunds and corrections settle first). */
const SETTLE_MS = 3 * 86400_000;
const MONTHS = 'reportMonths';
const ACC_VERSION = 1;
const cache = new Map<string, { at: number; value: ProfitReport }>();

const r2 = (n: number) => Math.round(n * 100) / 100;

export interface DayRow {
  /** YYYY-MM-DD, or YYYY-MM when the series is by month. */
  date: string;
  smsRevenueGhs: number;
  smsProfitGhs: number;
  dataRevenueGhs: number;
  dataProfitGhs: number;
  checkersRevenueGhs: number;
  checkersProfitGhs: number;
  smsPayments: number;
  smsMessagesSent: number;
  smsMessagesFailed: number;
  dataOrders: number;
  dataDelivered: number;
  dataRefunded: number;
  dataReplaced: number;
  checkersOrders: number;
  checkersDelivered: number;
  checkersRefunded: number;
}

export interface TopCustomer {
  projectId: string;
  name: string;
  smsGhs: number;
  dataGhs: number;
  checkersGhs: number;
  totalGhs: number;
  orders: number;
}

export interface ProfitReport {
  days: number;
  from: string;
  to: string;
  granularity: 'day' | 'month';
  fees: FeeModel;
  sms: {
    payments: number;
    unitsSold: number;
    priceGhs: number;
    serviceChargeGhs: number;
    chargedGhs: number;
    gatewayFeeGhs: number;
    netReceivedGhs: number;
    unitsSent: number;
    messagesSent: number;
    messagesFailed: number;
    costPerUnitGhs: number | null;
    providerCostGhs: number | null;
    profitGhs: number | null;
    avgNetPricePerUnitGhs: number | null;
    unitsInWallets: number;
    byProject: Array<{ projectId: string; name: string; netReceivedGhs: number; unitsSent: number; providerCostGhs: number | null; profitGhs: number | null }>;
  };
  data: {
    orders: number;
    delivered: number;
    pending: number;
    /** Paid, on hold: neither profit nor refunded until it is delivered or refunded. */
    held: number;
    refunded: number;
    /** Delivered by the operator another way ("replaced manually"); included in delivered. */
    replaced: number;
    salesGhs: number;
    serviceChargeGhs: number;
    chargedGhs: number;
    gatewayFeeGhs: number;
    providerCostGhs: number;
    depositFeeGhs: number;
    refundLossGhs: number;
    profitGhs: number;
    byNetwork: Array<{ network: string; delivered: number; salesGhs: number; profitGhs: number }>;
    topBundles: Array<{ label: string; delivered: number; salesGhs: number; profitGhs: number }>;
    guestShare: number;
  };
  /** Results checkers (iDataGH). The supplier's own wallet top-up fee isn't known, so none is counted. */
  checkers: {
    orders: number;
    delivered: number;
    held: number;
    refunded: number;
    salesGhs: number;
    serviceChargeGhs: number;
    chargedGhs: number;
    gatewayFeeGhs: number;
    supplierCostGhs: number;
    refundLossGhs: number;
    profitGhs: number;
    byExam: Array<{ exam: string; delivered: number; salesGhs: number; profitGhs: number }>;
  };
  overall: {
    revenueGhs: number;
    netReceivedGhs: number;
    costsGhs: number | null;
    profitGhs: number | null;
    smsShare: number | null;
    dataShare: number | null;
    checkersShare: number | null;
  };
  /** Biggest spenders in the period across all services (price paid, before the service charge). */
  topCustomers: TopCustomer[];
  series: DayRow[];
  truncated: boolean;
}

// ─────────────────────────────────────────────────────────────────────
// Accumulator: raw sums for a period, mergeable and storable as JSON.
// ─────────────────────────────────────────────────────────────────────

interface Bucket {
  smsRevenue: number; smsNet: number; smsUnits: number; smsPayments: number; smsSent: number; smsFailed: number;
  dataRevenue: number; dataProfit: number; dataOrders: number; dataDelivered: number; dataRefunded: number; dataReplaced: number;
  checkersRevenue: number; checkersProfit: number; checkersOrders: number; checkersDelivered: number; checkersRefunded: number;
}
type Tally = { delivered: number; sales: number; profit: number };
interface Accum {
  v: number;
  fees: FeeModel;
  sms: { payments: number; unitsSold: number; price: number; charged: number; unitsSent: number; messagesSent: number; messagesFailed: number; projects: Record<string, { net: number; units: number }> };
  data: {
    orders: number; delivered: number; pending: number; held: number; refunded: number; replaced: number;
    sales: number; service: number; charged: number; gateway: number; cost: number; deposit: number; refundLoss: number; profit: number; guest: number;
    byNet: Record<string, Tally>; byBundle: Record<string, Tally>;
  };
  checkers: { orders: number; delivered: number; held: number; refunded: number; sales: number; charged: number; gateway: number; cost: number; refundLoss: number; profit: number; byExam: Record<string, Tally> };
  customers: Record<string, { sms: number; data: number; checkers: number; orders: number }>;
  buckets: Record<string, Bucket>;
  truncated: boolean;
}

const emptyBucket = (): Bucket => ({
  smsRevenue: 0, smsNet: 0, smsUnits: 0, smsPayments: 0, smsSent: 0, smsFailed: 0,
  dataRevenue: 0, dataProfit: 0, dataOrders: 0, dataDelivered: 0, dataRefunded: 0, dataReplaced: 0,
  checkersRevenue: 0, checkersProfit: 0, checkersOrders: 0, checkersDelivered: 0, checkersRefunded: 0,
});

function emptyAccum(fees: FeeModel): Accum {
  return {
    v: ACC_VERSION,
    fees,
    sms: { payments: 0, unitsSold: 0, price: 0, charged: 0, unitsSent: 0, messagesSent: 0, messagesFailed: 0, projects: {} },
    data: { orders: 0, delivered: 0, pending: 0, held: 0, refunded: 0, replaced: 0, sales: 0, service: 0, charged: 0, gateway: 0, cost: 0, deposit: 0, refundLoss: 0, profit: 0, guest: 0, byNet: {}, byBundle: {} },
    checkers: { orders: 0, delivered: 0, held: 0, refunded: 0, sales: 0, charged: 0, gateway: 0, cost: 0, refundLoss: 0, profit: 0, byExam: {} },
    customers: {},
    buckets: {},
    truncated: false,
  };
}

function normNetwork(n: string): string {
  const s = n.toUpperCase().replace(/[^A-Z]/g, '');
  if (s.startsWith('MTN')) return 'MTN';
  if (s.startsWith('TELECEL') || s.startsWith('VODAFONE')) return 'Telecel';
  if (s.startsWith('AIRTEL') || s.startsWith('TIGO') || s === 'AT') return 'AirtelTigo';
  return n;
}

type Doc = { id: string; data: Record<string, unknown> };
type Settings = Awaited<ReturnType<typeof getSettings>>;

/** Sum the documents of one period into an accumulator (pure: no reads). */
function accumulate(settings: Settings, docs: { payments: Doc[]; batches: Doc[]; orders: Doc[]; checkers: Doc[] }): Accum {
  const fees: FeeModel = {
    serviceChargePercent: settings.payments.serviceChargePercent,
    gatewayFeePercent: settings.payments.gatewayFeePercent,
    providerDepositFeePercent: settings.payments.providerDepositFeePercent,
  };
  const a = emptyAccum(fees);
  const bucket = (iso: unknown) => {
    const key = String(iso ?? '').slice(0, 10);
    if (key.length !== 10) return null;
    return (a.buckets[key] ??= emptyBucket());
  };
  const customer = (pid: unknown) => {
    const id = String(pid ?? '') || 'guest';
    return (a.customers[id] ??= { sms: 0, data: 0, checkers: 0, orders: 0 });
  };
  const tally = (m: Record<string, Tally>, k: string, sales: number, profit: number, n = 1) => {
    const t = (m[k] ??= { delivered: 0, sales: 0, profit: 0 });
    t.delivered += n; t.sales += sales; t.profit += profit;
  };

  // ── SMS ──
  for (const d of docs.payments) {
    const p = d.data;
    if (p.status !== 'success') continue;
    const amount = Number(p.amountPesewas ?? 0) / 100;
    const ch = Number(p.chargePesewas ?? p.amountPesewas ?? 0) / 100;
    const net = ch * (1 - fees.gatewayFeePercent / 100);
    a.sms.payments++;
    a.sms.unitsSold += Number(p.units ?? 0);
    a.sms.price += amount;
    a.sms.charged += ch;
    const pid = String(p.projectId ?? '');
    (a.sms.projects[pid] ??= { net: 0, units: 0 }).net += net;
    const c = customer(pid); c.sms += amount; c.orders++;
    const b = bucket(p.createdAt);
    if (b) { b.smsRevenue += amount; b.smsNet += net; b.smsPayments++; }
  }
  for (const d of docs.batches) {
    const x = d.data;
    if (x.status === 'queued') continue;
    const units = Number(x.totalUnitsCharged ?? 0);
    a.sms.unitsSent += units;
    a.sms.messagesSent += Number(x.submittedCount ?? 0);
    a.sms.messagesFailed += Number(x.failedCount ?? 0);
    (a.sms.projects[String(x.projectId ?? '')] ??= { net: 0, units: 0 }).units += units;
    const b = bucket(x.createdAt);
    if (b) { b.smsUnits += units; b.smsSent += Number(x.submittedCount ?? 0); b.smsFailed += Number(x.failedCount ?? 0); }
  }

  // ── Data ──
  for (const d of docs.orders) {
    const o = d.data;
    if (o.paymentStatus !== 'paid') continue;
    a.data.orders++;
    const pricePes = Number(o.amountPesewas ?? Math.round(Number(o.sellPriceGhs ?? 0) * 100));
    const chargedPes = Number(o.chargePesewas ?? pricePes);
    const b = bucket(o.createdAt);
    if (b) b.dataOrders++;
    if (o.orderStatus === 'refunded' || o.orderStatus === 'failed') {
      a.data.refunded++;
      // The gateway keeps its fee on a refunded payment.
      const loss = (chargedPes / 100) * (fees.gatewayFeePercent / 100);
      a.data.refundLoss += loss;
      a.data.profit -= loss;
      if (b) { b.dataProfit -= loss; b.dataRefunded++; }
      continue;
    }
    if (o.orderStatus === 'on_hold') { a.data.held++; continue; }
    if (o.orderStatus !== 'delivered') { a.data.pending++; continue; }
    a.data.delivered++;
    if (o.resolution === 'replaced_manually') a.data.replaced++;
    if (o.guest === true || o.projectId === 'guest') a.data.guest++;
    const p = dataProfit({ priceGhs: pricePes / 100, providerCostGhs: orderCostGhs(o as Parameters<typeof orderCostGhs>[0]), chargedPesewas: chargedPes, fees: feesFor(settings, orderProvider(o as { provider?: DataOrder['provider'] })) });
    a.data.sales += p.priceGhs;
    a.data.service += p.serviceChargeGhs;
    a.data.charged += p.chargedGhs;
    a.data.gateway += p.gatewayFeeGhs;
    a.data.cost += p.providerCostGhs;
    a.data.deposit += p.depositFeeGhs;
    a.data.profit += p.profitGhs;
    const net = normNetwork(String(o.network ?? ''));
    tally(a.data.byNet, net, p.priceGhs, p.profitGhs);
    tally(a.data.byBundle, String(o.bundleLabel ?? `${net} ${o.size ?? ''}`), p.priceGhs, p.profitGhs);
    const c = customer(o.guest === true ? 'guest' : o.projectId); c.data += p.priceGhs; c.orders++;
    const row = bucket(o.createdAt);
    if (row) {
      row.dataRevenue += p.priceGhs;
      row.dataProfit += p.profitGhs;
      row.dataDelivered++;
      if (o.resolution === 'replaced_manually') row.dataReplaced++;
    }
  }

  // ── Results checkers ──
  for (const d of docs.checkers) {
    const o = d.data;
    if (o.paymentStatus !== 'paid') continue;
    a.checkers.orders++;
    const b = bucket(o.createdAt);
    if (b) b.checkersOrders++;
    const ch = Number(o.chargePesewas ?? o.amountPesewas ?? 0) / 100;
    const fee = ch * (fees.gatewayFeePercent / 100);
    if (o.orderStatus === 'refunded') {
      a.checkers.refunded++;
      a.checkers.refundLoss += fee;
      a.checkers.profit -= fee;
      if (b) { b.checkersProfit -= fee; b.checkersRefunded++; }
      continue;
    }
    if (o.orderStatus !== 'delivered') { a.checkers.held++; continue; }
    a.checkers.delivered++;
    const sale = Number(o.amountPesewas ?? 0) / 100;
    const cost = Number(o.costGhs ?? 0);
    const profit = ch - fee - cost;
    a.checkers.sales += sale; a.checkers.charged += ch; a.checkers.gateway += fee; a.checkers.cost += cost; a.checkers.profit += profit;
    tally(a.checkers.byExam, String(o.examName ?? o.exam ?? 'Checker'), sale, profit, Number(o.quantity ?? 1));
    const c = customer(o.guest === true ? 'guest' : o.projectId); c.checkers += sale; c.orders++;
    const row = bucket(o.createdAt);
    if (row) { row.checkersRevenue += sale; row.checkersProfit += profit; row.checkersDelivered++; }
  }
  a.truncated = [docs.payments, docs.batches, docs.orders, docs.checkers].some((x) => x.length >= MAX_DOCS);
  return a;
}

/** Add b into a (a is changed). */
function merge(a: Accum, b: Accum): Accum {
  const addNums = <T extends object>(x: T, y: T) => {
    for (const k of Object.keys(y) as Array<keyof T>) if (typeof y[k] === 'number') (x[k] as number) = ((x[k] as number) ?? 0) + (y[k] as number);
  };
  const addMap = <T extends object>(x: Record<string, T>, y: Record<string, T>, empty: () => T) => {
    for (const [k, v] of Object.entries(y)) addNums((x[k] ??= empty()), v);
  };
  addNums(a.sms, b.sms);
  addMap(a.sms.projects, b.sms.projects, () => ({ net: 0, units: 0 }));
  addNums(a.data, b.data);
  addMap(a.data.byNet, b.data.byNet, () => ({ delivered: 0, sales: 0, profit: 0 }));
  addMap(a.data.byBundle, b.data.byBundle, () => ({ delivered: 0, sales: 0, profit: 0 }));
  addNums(a.checkers, b.checkers);
  addMap(a.checkers.byExam, b.checkers.byExam, () => ({ delivered: 0, sales: 0, profit: 0 }));
  addMap(a.customers, b.customers, () => ({ sms: 0, data: 0, checkers: 0, orders: 0 }));
  addMap(a.buckets, b.buckets, emptyBucket);
  a.truncated = a.truncated || b.truncated;
  return a;
}

/** Read and sum [from, to). */
async function collect(env: Env, settings: Settings, fromIso: string, toIso: string | null): Promise<Accum> {
  return (await collectWithQueue(env, settings, fromIso, toIso)).acc;
}

/** collect(), also saying whether any SMS batch in the range is still queued. */
async function collectWithQueue(env: Env, settings: Settings, fromIso: string, toIso: string | null): Promise<{ acc: Accum; queued: boolean }> {
  const range = [
    { field: 'createdAt', op: 'GREATER_THAN_OR_EQUAL' as const, value: fromIso },
    ...(toIso ? [{ field: 'createdAt', op: 'LESS_THAN' as const, value: toIso }] : []),
  ];
  const [payments, batches, orders, checkers] = await Promise.all([
    firestoreQuery(env, 'payments', range, { limit: MAX_DOCS }),
    firestoreQuery(env, 'smsBatches', range, { limit: MAX_DOCS }),
    firestoreQuery(env, 'dataOrders', range, { limit: MAX_DOCS }),
    firestoreQuery(env, 'checkerOrders', range, { limit: MAX_DOCS }).catch(() => []),
  ]);
  return { acc: accumulate(settings, { payments, batches, orders, checkers }), queued: batches.some((d) => d.data.status === 'queued') };
}

/** Nothing in it can still change: no pending or held order, no queued batch, not cut short. */
const settledAccum = (acc: Accum, queued: boolean) => !queued && !acc.truncated && acc.data.pending === 0 && acc.data.held === 0 && acc.checkers.held === 0;

/** Stored totals of the current month's settled days: reportMonths/{YYYY-MM}-sofar. */
const sofarId = (monthKeyStr: string) => `${monthKeyStr}-sofar`;

/**
 * The current month: its settled days (older than SETTLE_MS, nothing
 * pending) come from a stored running total, extended at most once a day;
 * only the last few days are read live. Returns the totals and where the
 * live part starts.
 */
async function currentMonth(env: Env, settings: Settings, year: number, month: number, now: Date, force: boolean): Promise<{ acc: Accum; liveFrom: string }> {
  const k = monthKey(year, month);
  const monthFrom = monthStart(year, month);
  const dayCut = new Date(now.getTime() - SETTLE_MS);
  const cut = new Date(Date.UTC(dayCut.getUTCFullYear(), dayCut.getUTCMonth(), dayCut.getUTCDate())).toISOString();
  let base: Accum | null = null;
  let upTo = monthFrom;
  if (!force) {
    const doc = await firestoreGetDoc(env, MONTHS, sofarId(k)).catch(() => null);
    if (doc && doc.data.v === ACC_VERSION && typeof doc.data.upTo === 'string' && doc.data.upTo >= monthFrom) {
      try {
        base = JSON.parse(String(doc.data.json)) as Accum;
        upTo = doc.data.upTo;
      } catch { base = null; upTo = monthFrom; }
    }
  }
  const parts: Accum[] = base ? [base] : [];
  let liveFrom = upTo;
  if (cut > upTo) {
    const inc = await collectWithQueue(env, settings, upTo, cut);
    parts.push(inc.acc);
    if (settledAccum(inc.acc, inc.queued)) {
      // Extend the stored running total (at most once a day: the cut moves by days).
      const next = base ? merge(base, inc.acc) : inc.acc;
      await firestoreBatchWrite(env, [{ path: `${MONTHS}/${sofarId(k)}`, fields: { json: JSON.stringify(next), upTo: cut, computedAt: now.toISOString(), v: ACC_VERSION } }])
        .catch((err) => console.error('[reports] storing month-so-far failed:', err));
      parts.length = 0;
      parts.push(next);
      liveFrom = cut;
    }
    // Not settled: counted now, read again next time (liveFrom stays at upTo).
  }
  const fromLive = cut > upTo ? cut : upTo;
  const acc = parts.reduce((a, b) => merge(a, b), await collect(env, settings, fromLive, null));
  return { acc, liveFrom };
}


interface FinalizeOpts {
  from: string;
  to: string;
  days: number;
  granularity: 'day' | 'month';
  /** Every key of the series, in order. */
  keys: string[];
  costPerUnit: number | null;
  unitsInWallets: number;
  names: Map<string, string>;
}

function finalize(a: Accum, o: FinalizeOpts): ProfitReport {
  const fees = a.fees;
  const cpu = o.costPerUnit;
  const gatewayFee = a.sms.charged * (fees.gatewayFeePercent / 100);
  const netReceived = a.sms.charged - gatewayFee;
  const smsCost = cpu !== null ? a.sms.unitsSent * cpu : null;
  const smsProfit = smsCost !== null ? netReceived - smsCost : null;
  const dProfit = a.data.profit;
  const cProfit = a.checkers.profit;
  const overallProfit = smsProfit !== null ? smsProfit + dProfit + cProfit : null;
  const totalProfitAbs = overallProfit !== null ? Math.abs(smsProfit!) + Math.abs(dProfit) + Math.abs(cProfit) : 0;
  const share = (v: number) => (overallProfit !== null && totalProfitAbs > 0 ? Math.round((Math.abs(v) / totalProfitAbs) * 100) : null);
  const nameOf = (id: string) => (id === 'guest' ? 'Guest buyers (no account)' : o.names.get(id) ?? id);

  // Series: sum daily buckets into the requested keys.
  const rows = new Map<string, Bucket>(o.keys.map((k) => [k, emptyBucket()]));
  for (const [day, b] of Object.entries(a.buckets)) {
    const row = rows.get(o.granularity === 'month' ? day.slice(0, 7) : day);
    if (!row) continue;
    for (const k of Object.keys(b) as Array<keyof Bucket>) row[k] += b[k];
  }
  const tallyList = <K extends string>(m: Record<string, Tally>, key: K) =>
    Object.entries(m).map(([name, v]) => ({ [key]: name, delivered: v.delivered, salesGhs: r2(v.sales), profitGhs: r2(v.profit) }) as Record<K, string> & { delivered: number; salesGhs: number; profitGhs: number })
      .sort((x, y) => y.salesGhs - x.salesGhs);

  return {
    days: o.days,
    from: o.from,
    to: o.to,
    granularity: o.granularity,
    fees,
    sms: {
      payments: a.sms.payments,
      unitsSold: a.sms.unitsSold,
      priceGhs: r2(a.sms.price),
      serviceChargeGhs: r2(a.sms.charged - a.sms.price),
      chargedGhs: r2(a.sms.charged),
      gatewayFeeGhs: r2(gatewayFee),
      netReceivedGhs: r2(netReceived),
      unitsSent: a.sms.unitsSent,
      messagesSent: a.sms.messagesSent,
      messagesFailed: a.sms.messagesFailed,
      costPerUnitGhs: cpu,
      providerCostGhs: smsCost !== null ? r2(smsCost) : null,
      profitGhs: smsProfit !== null ? r2(smsProfit) : null,
      avgNetPricePerUnitGhs: a.sms.unitsSold > 0 ? Math.round((netReceived / a.sms.unitsSold) * 10000) / 10000 : null,
      unitsInWallets: o.unitsInWallets,
      byProject: Object.entries(a.sms.projects)
        .filter(([id, v]) => id && (v.net > 0 || v.units > 0))
        .map(([id, v]) => ({
          projectId: id,
          name: nameOf(id),
          netReceivedGhs: r2(v.net),
          unitsSent: v.units,
          providerCostGhs: cpu !== null ? r2(v.units * cpu) : null,
          profitGhs: cpu !== null ? r2(v.net - v.units * cpu) : null,
        }))
        .sort((x, y) => y.netReceivedGhs - x.netReceivedGhs)
        .slice(0, 15),
    },
    data: {
      orders: a.data.orders,
      delivered: a.data.delivered,
      pending: a.data.pending,
      held: a.data.held,
      refunded: a.data.refunded,
      replaced: a.data.replaced,
      salesGhs: r2(a.data.sales),
      serviceChargeGhs: r2(a.data.service),
      chargedGhs: r2(a.data.charged),
      gatewayFeeGhs: r2(a.data.gateway),
      providerCostGhs: r2(a.data.cost),
      depositFeeGhs: r2(a.data.deposit),
      refundLossGhs: r2(a.data.refundLoss),
      profitGhs: r2(dProfit),
      byNetwork: tallyList(a.data.byNet, 'network'),
      topBundles: tallyList(a.data.byBundle, 'label').slice(0, 10),
      guestShare: a.data.delivered > 0 ? Math.round((a.data.guest / a.data.delivered) * 100) : 0,
    },
    checkers: {
      orders: a.checkers.orders,
      delivered: a.checkers.delivered,
      held: a.checkers.held,
      refunded: a.checkers.refunded,
      salesGhs: r2(a.checkers.sales),
      serviceChargeGhs: r2(a.checkers.charged - a.checkers.sales),
      chargedGhs: r2(a.checkers.charged),
      gatewayFeeGhs: r2(a.checkers.gateway),
      supplierCostGhs: r2(a.checkers.cost),
      refundLossGhs: r2(a.checkers.refundLoss),
      profitGhs: r2(cProfit),
      byExam: tallyList(a.checkers.byExam, 'exam'),
    },
    overall: {
      revenueGhs: r2(a.sms.price + a.data.sales + a.checkers.sales),
      netReceivedGhs: r2(netReceived + a.data.charged - a.data.gateway + a.checkers.charged - a.checkers.gateway),
      costsGhs: smsCost !== null ? r2(smsCost + a.data.cost + a.data.deposit + a.data.refundLoss + a.checkers.cost + a.checkers.refundLoss) : null,
      profitGhs: overallProfit !== null ? r2(overallProfit) : null,
      smsShare: share(smsProfit ?? 0),
      dataShare: share(dProfit),
      checkersShare: share(cProfit),
    },
    topCustomers: Object.entries(a.customers)
      .map(([id, c]) => ({ projectId: id, name: nameOf(id), smsGhs: r2(c.sms), dataGhs: r2(c.data), checkersGhs: r2(c.checkers), totalGhs: r2(c.sms + c.data + c.checkers), orders: c.orders }))
      .filter((c) => c.totalGhs > 0)
      .sort((x, y) => y.totalGhs - x.totalGhs)
      .slice(0, 10),
    series: [...rows.entries()].map(([date, b]) => ({
      date,
      smsRevenueGhs: r2(b.smsRevenue),
      smsProfitGhs: r2(cpu !== null ? b.smsNet - b.smsUnits * cpu : b.smsNet),
      dataRevenueGhs: r2(b.dataRevenue),
      dataProfitGhs: r2(b.dataProfit),
      checkersRevenueGhs: r2(b.checkersRevenue),
      checkersProfitGhs: r2(b.checkersProfit),
      smsPayments: b.smsPayments,
      smsMessagesSent: b.smsSent,
      smsMessagesFailed: b.smsFailed,
      dataOrders: b.dataOrders,
      dataDelivered: b.dataDelivered,
      dataRefunded: b.dataRefunded,
      dataReplaced: b.dataReplaced,
      checkersOrders: b.checkersOrders,
      checkersDelivered: b.checkersDelivered,
      checkersRefunded: b.checkersRefunded,
    })),
    truncated: a.truncated,
  };
}

/** What every report needs besides the period's documents: settings, SMS cost, names, wallets. */
async function context(env: Env) {
  const [settings, provider, walletDocs, projectDocs] = await Promise.all([
    getSettings(env),
    getProviderRecord(env, env.DEFAULT_SMS_PROVIDER_ID ?? 'sms_gw_01').catch(() => null),
    firestoreListDocs(env, 'wallets', { pageSize: 500 }).then((r) => r.docs),
    firestoreListDocs(env, 'projects', { pageSize: 500 }).then((r) => r.docs),
  ]);
  return {
    settings,
    costPerUnit: provider?.costPerUnitGhs ?? null,
    unitsInWallets: walletDocs.reduce((s, w) => s + Number(w.data.availableUnits ?? 0) + Number(w.data.reservedUnits ?? 0), 0),
    names: new Map(projectDocs.map((d) => [d.id, String(d.data.name ?? d.id)])),
  };
}

// ─────────────────────────────────────────────────────────────────────
// Periods
// ─────────────────────────────────────────────────────────────────────

/** Last N days (or since a given start, for "today"), by day. */
export async function getProfitReport(env: Env, days: number, opts: { since?: string } = {}): Promise<ProfitReport> {
  const key = opts.since ?? String(days);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;

  const to = new Date();
  const from = opts.since ? new Date(opts.since) : new Date(to.getTime() - days * 86400_000);
  const ctx = await context(env);
  const acc = await collect(env, ctx.settings, from.toISOString(), null);
  const keys: string[] = [];
  for (let i = days - 1; i >= 0; i--) keys.push(new Date(to.getTime() - i * 86400_000).toISOString().slice(0, 10));
  const report = finalize(acc, { from: from.toISOString(), to: to.toISOString(), days, granularity: 'day', keys, ...ctx });
  cache.set(key, { at: Date.now(), value: report });
  return report;
}

/** The current year in Ghana (UTC+0). */
export function currentYear(now = new Date()): number {
  return now.getUTCFullYear();
}

const monthKey = (y: number, m: number) => `${y}-${String(m + 1).padStart(2, '0')}`;
const monthStart = (y: number, m: number) => new Date(Date.UTC(y, m, 1)).toISOString();

/**
 * A calendar year (1 Jan to 31 Dec, Ghana time), by month. Closed months
 * come from `reportMonths` (stored the first time they are needed, once
 * settled); the current month is read live. `force` recomputes and
 * re-stores the year's closed months.
 */
export async function getYearProfitReport(env: Env, year: number, opts: { force?: boolean } = {}): Promise<ProfitReport & { storedMonths: number; liveFrom: string | null }> {
  const key = `year:${year}`;
  const hit = cache.get(key);
  if (!opts.force && hit && Date.now() - hit.at < CACHE_MS) return hit.value as ProfitReport & { storedMonths: number; liveFrom: string | null };

  const now = new Date();
  const thisYear = currentYear(now);
  if (year > thisYear) throw new Error('That year has not started yet.');
  const lastMonth = year === thisYear ? now.getUTCMonth() : 11;
  const ctx = await context(env);
  const keys = Array.from({ length: 12 }, (_, m) => monthKey(year, m));

  // Months that are closed (they ended before this month began).
  const closed = keys.slice(0, year === thisYear ? lastMonth : 12);
  const stored = opts.force ? [] : await firestoreBatchGet(env, MONTHS, closed).catch(() => []);
  const have = new Map<string, Accum>();
  for (const d of stored) {
    try {
      const acc = JSON.parse(String(d.data.json)) as Accum;
      if (acc.v === ACC_VERSION) have.set(d.id, acc);
    } catch { /* recompute */ }
  }
  const total = emptyAccum({
    serviceChargePercent: ctx.settings.payments.serviceChargePercent,
    gatewayFeePercent: ctx.settings.payments.gatewayFeePercent,
    providerDepositFeePercent: ctx.settings.payments.providerDepositFeePercent,
  });
  for (const acc of have.values()) merge(total, acc);

  // Missing closed months: one read for the whole gap, split by month.
  const missing = closed.filter((k) => !have.has(k));
  const writes: BatchWrite[] = [];
  if (missing.length) {
    const first = closed.indexOf(missing[0]);
    const last = closed.indexOf(missing[missing.length - 1]);
    const fromIso = monthStart(year, first);
    const toIso = monthStart(year, last + 1);
    const range = [
      { field: 'createdAt', op: 'GREATER_THAN_OR_EQUAL' as const, value: fromIso },
      { field: 'createdAt', op: 'LESS_THAN' as const, value: toIso },
    ];
    const [payments, batches, orders, checkers] = await Promise.all([
      firestoreQuery(env, 'payments', range, { limit: MAX_DOCS }),
      firestoreQuery(env, 'smsBatches', range, { limit: MAX_DOCS }),
      firestoreQuery(env, 'dataOrders', range, { limit: MAX_DOCS }),
      firestoreQuery(env, 'checkerOrders', range, { limit: MAX_DOCS }).catch(() => []),
    ]);
    const truncated = [payments, batches, orders, checkers].some((x) => x.length >= MAX_DOCS);
    const inMonth = (docs: Doc[], k: string) => docs.filter((d) => String(d.data.createdAt ?? '').slice(0, 7) === k);
    for (const k of missing) {
      const m = Number(k.slice(5, 7)) - 1;
      const acc = accumulate(ctx.settings, { payments: inMonth(payments, k), batches: inMonth(batches, k), orders: inMonth(orders, k), checkers: inMonth(checkers, k) });
      acc.truncated = acc.truncated || truncated;
      merge(total, acc);
      // Store it once nothing can still change: settled, nothing pending or on hold, not cut short.
      const settled = now.getTime() - Date.parse(monthStart(year, m + 1)) >= SETTLE_MS;
      const queued = inMonth(batches, k).some((d) => d.data.status === 'queued');
      if (settled && !queued && !acc.truncated && acc.data.pending === 0 && acc.data.held === 0 && acc.checkers.held === 0) {
        writes.push({ path: `${MONTHS}/${k}`, fields: { json: JSON.stringify(acc), computedAt: now.toISOString(), v: ACC_VERSION } });
      } else if (opts.force) {
        // Not storable now: drop any older copy, so it is worked out again next time.
        writes.push({ deletePath: `${MONTHS}/${k}` });
      }
    }
  }
  // The current month, live.
  let liveFrom: string | null = null;
  if (year === thisYear) {
    const cm = await currentMonth(env, ctx.settings, year, lastMonth, now, !!opts.force);
    liveFrom = cm.liveFrom;
    merge(total, cm.acc);
  }
  if (writes.length) await firestoreBatchWrite(env, writes).catch((err) => console.error('[reports] storing month totals failed:', err));

  const report = {
    ...finalize(total, {
      from: monthStart(year, 0),
      to: year === thisYear ? now.toISOString() : monthStart(year + 1, 0),
      days: Math.round(((year === thisYear ? now.getTime() : Date.parse(monthStart(year + 1, 0))) - Date.parse(monthStart(year, 0))) / 86400_000),
      granularity: 'month' as const,
      keys,
      ...ctx,
    }),
    storedMonths: have.size + writes.filter((w) => !('deletePath' in w)).length,
    liveFrom,
  };
  cache.set(key, { at: Date.now(), value: report });
  return report;
}

/**
 * Today, yesterday, this month and last month (Ghana time, UTC+0), for the ProfJero HQ
 * summary. The same sums as the dashboard and Reports, read cheaply:
 * this month is the stored running total plus the last few days; last month
 * is its stored total (1 read) or, until it is stored, worked out and kept in
 * the shared cache for 12 hours. Customer names and wallets aren't read.
 */
export async function getPeriodReports(env: Env, now = new Date()): Promise<{ today: ProfitReport; yesterday: ProfitReport; thisMonth: ProfitReport; lastMonth: ProfitReport }> {
  const [settings, provider] = await Promise.all([
    getSettings(env),
    getProviderRecord(env, env.DEFAULT_SMS_PROVIDER_ID ?? 'sms_gw_01').catch(() => null),
  ]);
  const lite = { costPerUnit: provider?.costPerUnitGhs ?? null, unitsInWallets: 0, names: new Map<string, string>() };
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  const ly = m === 0 ? y - 1 : y;
  const lm = m === 0 ? 11 : m - 1;
  const dayStart = new Date(Date.UTC(y, m, now.getUTCDate())).toISOString();
  const yesterdayStart = new Date(Date.UTC(y, m, now.getUTCDate() - 1)).toISOString();
  const lastKey = monthKey(ly, lm);
  const [todayAcc, yesterdayAcc, cm, lastAcc] = await Promise.all([
    collect(env, settings, dayStart, null),
    collect(env, settings, yesterdayStart, dayStart),
    currentMonth(env, settings, y, m, now, false),
    (async (): Promise<Accum> => {
      const doc = await firestoreGetDoc(env, MONTHS, lastKey).catch(() => null);
      if (doc && doc.data.v === ACC_VERSION) {
        try { return JSON.parse(String(doc.data.json)) as Accum; } catch { /* work it out below */ }
      }
      return sharedMemo(env, `hq:month:${lastKey}:v${ACC_VERSION}`, 12 * 3600_000, () => collect(env, settings, monthStart(ly, lm), monthStart(ly, lm + 1)));
    })(),
  ]);
  const days = (from: string, to: string) => Math.max(1, Math.round((Date.parse(to) - Date.parse(from)) / 86400_000));
  const make = (acc: Accum, from: string, to: string) => finalize(acc, { from, to, days: days(from, to), granularity: 'day', keys: [], ...lite });
  return {
    today: make(todayAcc, dayStart, now.toISOString()),
    yesterday: make(yesterdayAcc, yesterdayStart, dayStart),
    thisMonth: make(cm.acc, monthStart(y, m), now.toISOString()),
    lastMonth: make(lastAcc, monthStart(ly, lm), monthStart(ly, lm + 1)),
  };
}

/**
 * A stored month changed after the fact (a manual refund or correction on
 * an old order): drop its stored totals so they are worked out again.
 */
export async function invalidateReportMonth(env: Env, createdAtIso: string | null | undefined): Promise<void> {
  const k = String(createdAtIso ?? '').slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(k)) return;
  cache.clear();
  const now = new Date();
  if (k === monthKey(now.getUTCFullYear(), now.getUTCMonth())) {
    // The current month: drop its stored settled days, so they are read again.
    await firestoreDeleteDoc(env, MONTHS, sofarId(k)).catch(() => {});
    return;
  }
  await firestoreDeleteDoc(env, MONTHS, k).catch(() => {});
  await firestoreDeleteDoc(env, MONTHS, sofarId(k)).catch(() => {});
}

/** For tests. */
export function resetProfitReportCache(): void {
  cache.clear();
}
