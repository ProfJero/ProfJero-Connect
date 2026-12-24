import { dataProfit, type FeeModel } from '@profjero/shared';
import type { DataOrder } from '@profjero/shared';
import { feesFor, orderCostGhs, orderProvider } from './dataCost';
import { firestoreListDocs, firestoreQuery } from '../lib/firestore';
import { getProviderRecord } from '../repositories/providers';
import { getSettings } from './settings';
import type { Env } from '../types/env';

/**
 * Money report for the admin Reports page. SMS and data are worked out
 * separately (they make money differently), then added up for the
 * whole platform.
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
 *
 * Reads use single-field createdAt ranges only (no composite indexes) and
 * are capped; the result is cached for a minute per period.
 */

const MAX_DOCS = 5000;
const CACHE_MS = 60_000;
const cache = new Map<string, { at: number; value: ProfitReport }>();

const r2 = (n: number) => Math.round(n * 100) / 100;

export interface DayRow {
  date: string;
  smsRevenueGhs: number;
  smsProfitGhs: number;
  dataRevenueGhs: number;
  dataProfitGhs: number;
  checkersRevenueGhs: number;
  checkersProfitGhs: number;
}

export interface ProfitReport {
  days: number;
  from: string;
  to: string;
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
  series: DayRow[];
  truncated: boolean;
}

function normNetwork(n: string): string {
  const s = n.toUpperCase().replace(/[^A-Z]/g, '');
  if (s.startsWith('MTN')) return 'MTN';
  if (s.startsWith('TELECEL') || s.startsWith('VODAFONE')) return 'Telecel';
  if (s.startsWith('AIRTEL') || s.startsWith('TIGO') || s === 'AT') return 'AirtelTigo';
  return n;
}

export async function getProfitReport(env: Env, days: number, opts: { since?: string } = {}): Promise<ProfitReport> {
  const key = opts.since ?? String(days);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;

  const to = new Date();
  // "Today" starts at midnight Ghana time (UTC); otherwise the last N days.
  const from = opts.since ? new Date(opts.since) : new Date(to.getTime() - days * 86400_000);
  const fromIso = from.toISOString();
  const since = [{ field: 'createdAt', op: 'GREATER_THAN_OR_EQUAL' as const, value: fromIso }];

  const [settings, provider, payDocs, batchDocs, orderDocs, walletDocs, projectDocs] = await Promise.all([
    getSettings(env),
    getProviderRecord(env, env.DEFAULT_SMS_PROVIDER_ID ?? 'sms_gw_01').catch(() => null),
    firestoreQuery(env, 'payments', since, { limit: MAX_DOCS }),
    firestoreQuery(env, 'smsBatches', since, { limit: MAX_DOCS }),
    firestoreQuery(env, 'dataOrders', since, { limit: MAX_DOCS }),
    firestoreListDocs(env, 'wallets', { pageSize: 500 }).then((r) => r.docs),
    firestoreListDocs(env, 'projects', { pageSize: 500 }).then((r) => r.docs),
  ]);
  const checkerDocs = await firestoreQuery(env, 'checkerOrders', since, { limit: MAX_DOCS }).catch(() => []);
  const truncated = [payDocs, batchDocs, orderDocs, checkerDocs].some((d) => d.length >= MAX_DOCS);
  const fees: FeeModel = {
    serviceChargePercent: settings.payments.serviceChargePercent,
    gatewayFeePercent: settings.payments.gatewayFeePercent,
    providerDepositFeePercent: settings.payments.providerDepositFeePercent,
  };
  const costPerUnit = provider?.costPerUnitGhs ?? null;
  const names = new Map(projectDocs.map((d) => [d.id, String(d.data.name ?? d.id)]));

  const series = new Map<string, DayRow>();
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(to.getTime() - i * 86400_000).toISOString().slice(0, 10);
    series.set(d, { date: d, smsRevenueGhs: 0, smsProfitGhs: 0, dataRevenueGhs: 0, dataProfitGhs: 0, checkersRevenueGhs: 0, checkersProfitGhs: 0 });
  }
  const rowFor = (iso: string) => series.get(iso.slice(0, 10));

  // ── SMS ──
  const perProject = new Map<string, { net: number; units: number }>();
  const proj = (id: string) => {
    if (!perProject.has(id)) perProject.set(id, { net: 0, units: 0 });
    return perProject.get(id)!;
  };
  let payments = 0, unitsSold = 0, price = 0, charged = 0;
  for (const d of payDocs) {
    const p = d.data;
    if (p.status !== 'success') continue;
    const amount = Number(p.amountPesewas ?? 0) / 100;
    const ch = Number(p.chargePesewas ?? p.amountPesewas ?? 0) / 100;
    const net = ch * (1 - fees.gatewayFeePercent / 100);
    payments++;
    unitsSold += Number(p.units ?? 0);
    price += amount;
    charged += ch;
    proj(String(p.projectId ?? '')).net += net;
    const row = rowFor(String(p.paidAt ?? p.createdAt ?? ''));
    if (row) {
      row.smsRevenueGhs += amount;
      row.smsProfitGhs += net;
    }
  }
  let unitsSent = 0, messagesSent = 0, messagesFailed = 0;
  for (const d of batchDocs) {
    const b = d.data;
    if (b.status === 'queued') continue;
    const units = Number(b.totalUnitsCharged ?? 0);
    unitsSent += units;
    messagesSent += Number(b.submittedCount ?? 0);
    messagesFailed += Number(b.failedCount ?? 0);
    proj(String(b.projectId ?? '')).units += units;
    const row = rowFor(String(b.createdAt ?? ''));
    if (row && costPerUnit !== null) row.smsProfitGhs -= units * costPerUnit;
  }
  const gatewayFee = charged * (fees.gatewayFeePercent / 100);
  const netReceived = charged - gatewayFee;
  const smsCost = costPerUnit !== null ? unitsSent * costPerUnit : null;
  const smsProfit = smsCost !== null ? netReceived - smsCost : null;
  const unitsInWallets = walletDocs.reduce((s, w) => s + Number(w.data.availableUnits ?? 0) + Number(w.data.reservedUnits ?? 0), 0);

  // ── Data ──
  let orders = 0, delivered = 0, pending = 0, refunded = 0, held = 0;
  let dSales = 0, dService = 0, dCharged = 0, dGateway = 0, dCost = 0, dDeposit = 0, dRefundLoss = 0, dProfit = 0, guest = 0;
  const byNet = new Map<string, { delivered: number; sales: number; profit: number }>();
  const byBundle = new Map<string, { delivered: number; sales: number; profit: number }>();
  for (const d of orderDocs) {
    const o = d.data;
    if (o.paymentStatus !== 'paid') continue;
    orders++;
    const pricePes = Number(o.amountPesewas ?? Math.round(Number(o.sellPriceGhs ?? 0) * 100));
    const chargedPes = Number(o.chargePesewas ?? pricePes);
    if (o.orderStatus === 'refunded' || o.orderStatus === 'failed') {
      refunded++;
      // The gateway keeps its fee on a refunded payment.
      const loss = (chargedPes / 100) * (fees.gatewayFeePercent / 100);
      dRefundLoss += loss;
      dProfit -= loss;
      const row = rowFor(String(o.createdAt ?? ''));
      if (row) row.dataProfitGhs -= loss;
      continue;
    }
    if (o.orderStatus === 'on_hold') {
      held++;
      continue;
    }
    if (o.orderStatus !== 'delivered') {
      pending++;
      continue;
    }
    delivered++;
    if (o.guest === true || o.projectId === 'guest') guest++;
    const p = dataProfit({ priceGhs: pricePes / 100, providerCostGhs: orderCostGhs(o as Parameters<typeof orderCostGhs>[0]), chargedPesewas: chargedPes, fees: feesFor(settings, orderProvider(o as { provider?: DataOrder['provider'] })) });
    dSales += p.priceGhs;
    dService += p.serviceChargeGhs;
    dCharged += p.chargedGhs;
    dGateway += p.gatewayFeeGhs;
    dCost += p.providerCostGhs;
    dDeposit += p.depositFeeGhs;
    dProfit += p.profitGhs;
    const net = normNetwork(String(o.network ?? ''));
    const n = byNet.get(net) ?? { delivered: 0, sales: 0, profit: 0 };
    n.delivered++; n.sales += p.priceGhs; n.profit += p.profitGhs;
    byNet.set(net, n);
    const label = String(o.bundleLabel ?? `${net} ${o.size ?? ''}`);
    const bb = byBundle.get(label) ?? { delivered: 0, sales: 0, profit: 0 };
    bb.delivered++; bb.sales += p.priceGhs; bb.profit += p.profitGhs;
    byBundle.set(label, bb);
    const row = rowFor(String(o.completedAt ?? o.createdAt ?? ''));
    if (row) {
      row.dataRevenueGhs += p.priceGhs;
      row.dataProfitGhs += p.profitGhs;
    }
  }

  // ── Results checkers ──
  let cOrders = 0, cDelivered = 0, cHeld = 0, cRefunded = 0;
  let cSales = 0, cCharged = 0, cGateway = 0, cCost = 0, cRefundLoss = 0, cProfit = 0;
  const byExam = new Map<string, { delivered: number; sales: number; profit: number }>();
  for (const d of checkerDocs) {
    const o = d.data;
    if (o.paymentStatus !== 'paid') continue;
    cOrders++;
    const ch = Number(o.chargePesewas ?? o.amountPesewas ?? 0) / 100;
    const fee = ch * (fees.gatewayFeePercent / 100);
    if (o.orderStatus === 'refunded') {
      cRefunded++;
      cRefundLoss += fee;
      cProfit -= fee;
      const row = rowFor(String(o.createdAt ?? ''));
      if (row) row.checkersProfitGhs -= fee;
      continue;
    }
    if (o.orderStatus !== 'delivered') {
      cHeld++;
      continue;
    }
    cDelivered++;
    const sale = Number(o.amountPesewas ?? 0) / 100;
    const cost = Number(o.costGhs ?? 0);
    const profit = ch - fee - cost;
    cSales += sale; cCharged += ch; cGateway += fee; cCost += cost; cProfit += profit;
    const name = String(o.examName ?? o.exam ?? 'Checker');
    const e = byExam.get(name) ?? { delivered: 0, sales: 0, profit: 0 };
    e.delivered += Number(o.quantity ?? 1); e.sales += sale; e.profit += profit;
    byExam.set(name, e);
    const row = rowFor(String(o.deliveredAt ?? o.createdAt ?? ''));
    if (row) { row.checkersRevenueGhs += sale; row.checkersProfitGhs += profit; }
  }

  const overallProfit = smsProfit !== null ? smsProfit + dProfit + cProfit : null;
  const totalProfitAbs = overallProfit !== null ? Math.abs(smsProfit!) + Math.abs(dProfit) + Math.abs(cProfit) : 0;
  const report: ProfitReport = {
    days,
    from: fromIso,
    to: to.toISOString(),
    fees,
    sms: {
      payments,
      unitsSold,
      priceGhs: r2(price),
      serviceChargeGhs: r2(charged - price),
      chargedGhs: r2(charged),
      gatewayFeeGhs: r2(gatewayFee),
      netReceivedGhs: r2(netReceived),
      unitsSent,
      messagesSent,
      messagesFailed,
      costPerUnitGhs: costPerUnit,
      providerCostGhs: smsCost !== null ? r2(smsCost) : null,
      profitGhs: smsProfit !== null ? r2(smsProfit) : null,
      avgNetPricePerUnitGhs: unitsSold > 0 ? Math.round((netReceived / unitsSold) * 10000) / 10000 : null,
      unitsInWallets,
      byProject: [...perProject.entries()]
        .filter(([id, v]) => id && (v.net > 0 || v.units > 0))
        .map(([id, v]) => ({
          projectId: id,
          name: names.get(id) ?? id,
          netReceivedGhs: r2(v.net),
          unitsSent: v.units,
          providerCostGhs: costPerUnit !== null ? r2(v.units * costPerUnit) : null,
          profitGhs: costPerUnit !== null ? r2(v.net - v.units * costPerUnit) : null,
        }))
        .sort((a, b) => b.netReceivedGhs - a.netReceivedGhs)
        .slice(0, 15),
    },
    data: {
      orders,
      delivered,
      pending,
      held,
      refunded,
      salesGhs: r2(dSales),
      serviceChargeGhs: r2(dService),
      chargedGhs: r2(dCharged),
      gatewayFeeGhs: r2(dGateway),
      providerCostGhs: r2(dCost),
      depositFeeGhs: r2(dDeposit),
      refundLossGhs: r2(dRefundLoss),
      profitGhs: r2(dProfit),
      byNetwork: [...byNet.entries()].map(([network, v]) => ({ network, delivered: v.delivered, salesGhs: r2(v.sales), profitGhs: r2(v.profit) })).sort((a, b) => b.salesGhs - a.salesGhs),
      topBundles: [...byBundle.entries()].map(([label, v]) => ({ label, delivered: v.delivered, salesGhs: r2(v.sales), profitGhs: r2(v.profit) })).sort((a, b) => b.salesGhs - a.salesGhs).slice(0, 10),
      guestShare: delivered > 0 ? Math.round((guest / delivered) * 100) : 0,
    },
    checkers: {
      orders: cOrders,
      delivered: cDelivered,
      held: cHeld,
      refunded: cRefunded,
      salesGhs: r2(cSales),
      serviceChargeGhs: r2(cCharged - cSales),
      chargedGhs: r2(cCharged),
      gatewayFeeGhs: r2(cGateway),
      supplierCostGhs: r2(cCost),
      refundLossGhs: r2(cRefundLoss),
      profitGhs: r2(cProfit),
      byExam: [...byExam.entries()].map(([exam, v]) => ({ exam, delivered: v.delivered, salesGhs: r2(v.sales), profitGhs: r2(v.profit) })).sort((a, b) => b.salesGhs - a.salesGhs),
    },
    overall: {
      revenueGhs: r2(price + dSales + cSales),
      netReceivedGhs: r2(netReceived + dCharged - dGateway + cCharged - cGateway),
      costsGhs: smsCost !== null ? r2(smsCost + dCost + dDeposit + dRefundLoss + cCost + cRefundLoss) : null,
      profitGhs: overallProfit !== null ? r2(overallProfit) : null,
      smsShare: overallProfit !== null && totalProfitAbs > 0 ? Math.round((Math.abs(smsProfit!) / totalProfitAbs) * 100) : null,
      dataShare: overallProfit !== null && totalProfitAbs > 0 ? Math.round((Math.abs(dProfit) / totalProfitAbs) * 100) : null,
      checkersShare: overallProfit !== null && totalProfitAbs > 0 ? Math.round((Math.abs(cProfit) / totalProfitAbs) * 100) : null,
    },
    series: [...series.values()].map((r) => ({
      date: r.date,
      smsRevenueGhs: r2(r.smsRevenueGhs),
      smsProfitGhs: r2(r.smsProfitGhs),
      dataRevenueGhs: r2(r.dataRevenueGhs),
      dataProfitGhs: r2(r.dataProfitGhs),
      checkersRevenueGhs: r2(r.checkersRevenueGhs),
      checkersProfitGhs: r2(r.checkersProfitGhs),
    })),
    truncated,
  };
  cache.set(key, { at: Date.now(), value: report });
  return report;
}

/** For tests. */
export function resetProfitReportCache(): void {
  cache.clear();
}
