import { DATA_PROVIDER_IDS, DATA_PROVIDER_NAMES } from '@profjero/shared';
import { firestoreQuery } from '../lib/firestore';
import { listProviderRecords } from '../repositories/providers';
import type { Env } from '../types/env';
import { getProviderGuardState } from './dataProviderGuard';
import { currentYear, getProfitReport, getYearProfitReport } from './profitReport';
import { getSettings } from './settings';
import { getSupplierState } from './vasSupplier';

/**
 * The admin dashboard's whole-business view: every service's sales, profit,
 * orders and success rate for a period, provider wallets, and the latest
 * activity across services.
 *
 * Cheap on purpose (about 20 database reads, no provider calls): wallet
 * figures are the balances saved by the hourly job and each provider's
 * Refresh button, so the page stays well inside the free plan's limit of
 * 50 outside requests per run.
 */

/** 'year': a calendar year (this year unless `year` is given), by month. */
export type OverviewRange = 'today' | '7' | '30' | '90' | 'year';
export const OVERVIEW_RANGES: OverviewRange[] = ['today', '7', '30', '90', 'year'];

export interface ServiceSummary {
  id: 'sms' | 'data' | 'checkers' | 'airtime';
  name: string;
  live: boolean;
  /** What customers paid for the service in the period (the service charge isn't part of it). */
  salesGhs: number;
  /** Null when hidden from this role, or when a cost isn't set (SMS cost per unit). */
  profitGhs: number | null;
  orders: number;
  succeeded: number;
  failed: number;
  /** succeeded ÷ (succeeded + failed); null with nothing finished yet. */
  successRate: number | null;
  /** What "orders" counts, in words ("top-ups", "orders"). */
  unit: string;
  link: string;
}

export interface WalletSummary {
  id: string;
  name: string;
  /** GH₵ for data and checker suppliers; SMS credits for Arkesel. */
  balance: number | null;
  unit: 'ghs' | 'credits';
  checkedAt: string | null;
  lowAt: number | null;
  low: boolean;
  /** Not in use right now (switched off in routing / nothing on sale). */
  idle: boolean;
  stopped: boolean;
  link: string;
}

export interface ActivityItem {
  kind: 'sms' | 'data' | 'checkers' | 'topup';
  id: string;
  at: string;
  title: string;
  detail: string;
  status: 'ok' | 'pending' | 'failed';
  statusLabel: string;
  link: string;
}

export interface BusinessOverview {
  range: OverviewRange;
  /** The calendar year shown (range 'year'). */
  year: number | null;
  /** The chart's rows: days, or months for a year. */
  granularity: 'day' | 'month';
  from: string;
  to: string;
  profitVisible: boolean;
  services: ServiceSummary[];
  totals: { salesGhs: number; profitGhs: number | null; orders: number };
  series: Array<{ date: string; smsGhs: number; dataGhs: number; checkersGhs: number }>;
  wallets: WalletSummary[];
  recent: ActivityItem[];
  /** The SMS cost per unit isn't set, so SMS (and total) profit can't be worked out. */
  smsCostMissing: boolean;
  truncated: boolean;
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const rate = (ok: number, bad: number) => (ok + bad > 0 ? ok / (ok + bad) : null);

export async function getBusinessOverview(env: Env, range: OverviewRange, opts: { profitVisible: boolean; year?: number }): Promise<BusinessOverview> {
  const days = range === 'today' ? 1 : range === 'year' ? 0 : Number(range);
  const since = range === 'today' ? `${new Date().toISOString().slice(0, 10)}T00:00:00.000Z` : undefined;
  const year = opts.year ?? currentYear();
  const [report, wallets, recent] = await Promise.all([
    range === 'year' ? getYearProfitReport(env, year) : getProfitReport(env, days, { since }),
    getWallets(env),
    getRecent(env),
  ]);
  const pv = opts.profitVisible;

  const services: ServiceSummary[] = [
    {
      id: 'sms',
      name: 'Bulk SMS',
      live: true,
      salesGhs: r2(report.sms.priceGhs),
      profitGhs: pv ? report.sms.profitGhs : null,
      orders: report.sms.payments,
      succeeded: report.sms.messagesSent,
      failed: report.sms.messagesFailed,
      successRate: rate(report.sms.messagesSent, report.sms.messagesFailed),
      unit: 'top-ups',
      link: '/reports?tab=sms',
    },
    {
      id: 'data',
      name: 'Data bundles',
      live: true,
      salesGhs: r2(report.data.salesGhs),
      profitGhs: pv ? report.data.profitGhs : null,
      orders: report.data.orders,
      succeeded: report.data.delivered,
      failed: report.data.refunded,
      successRate: rate(report.data.delivered, report.data.refunded),
      unit: 'orders',
      link: '/providers/data/orders',
    },
    {
      id: 'checkers',
      name: 'Results checkers',
      live: true,
      salesGhs: r2(report.checkers.salesGhs),
      profitGhs: pv ? report.checkers.profitGhs : null,
      orders: report.checkers.orders,
      succeeded: report.checkers.delivered,
      failed: report.checkers.refunded,
      successRate: rate(report.checkers.delivered, report.checkers.refunded),
      unit: 'orders',
      link: '/checkers',
    },
  ];

  return {
    range,
    year: range === 'year' ? year : null,
    granularity: report.granularity,
    from: report.from,
    to: report.to,
    profitVisible: pv,
    services,
    totals: {
      salesGhs: r2(services.reduce((n, s) => n + s.salesGhs, 0)),
      profitGhs: pv ? report.overall.profitGhs : null,
      orders: services.reduce((n, s) => n + s.orders, 0),
    },
    series: report.series.map((d) => ({ date: d.date, smsGhs: r2(d.smsRevenueGhs), dataGhs: r2(d.dataRevenueGhs), checkersGhs: r2(d.checkersRevenueGhs) })),
    wallets,
    recent,
    smsCostMissing: report.sms.costPerUnitGhs === null,
    truncated: report.truncated,
  };
}

/** Saved balances only: no provider is called here. */
async function getWallets(env: Env): Promise<WalletSummary[]> {
  const [settings, providers, supplier, ...guards] = await Promise.all([
    getSettings(env),
    listProviderRecords(env).catch(() => []),
    getSupplierState(env).catch(() => null),
    ...DATA_PROVIDER_IDS.map((id) => getProviderGuardState(env, id).catch(() => null)),
  ]);
  const out: WalletSummary[] = [];
  const smsLow = settings.notifications.providerLowBalanceCredits;
  for (const p of providers.filter((p) => p.driver === 'arkesel')) {
    out.push({
      id: p.id,
      name: 'Arkesel (SMS)',
      balance: p.credits,
      unit: 'credits',
      checkedAt: p.balanceCheckedAt ?? null,
      lowAt: smsLow,
      low: smsLow !== null && p.credits !== null && p.credits < smsLow,
      idle: false,
      stopped: p.status === 'error',
      link: `/providers/${p.id}`,
    });
  }
  const routing = settings.dataRouting;
  DATA_PROVIDER_IDS.forEach((id, i) => {
    const g = guards[i];
    const cfg = routing.providers[id];
    const inUse = cfg.enabled || (id === 'elitedata' && routing.mode === 'legacy');
    out.push({
      id,
      name: `${DATA_PROVIDER_NAMES[id]} (data)`,
      balance: g?.cachedBalance ?? null,
      unit: 'ghs',
      checkedAt: g?.balanceAt ?? null,
      lowAt: cfg.lowBalanceGhs,
      low: inUse && g?.cachedBalance != null && cfg.lowBalanceGhs !== null && g.cachedBalance < cfg.lowBalanceGhs,
      idle: !inUse,
      stopped: Boolean(g?.open),
      link: '/providers/data/providers',
    });
  });
  const checkersOn = Object.values(settings.checkers.products).some((p) => p.enabled);
  const chkLow = settings.checkers.lowBalanceGhs;
  out.push({
    id: 'idatagh',
    name: 'iDataGH (checkers)',
    balance: supplier?.cachedBalance ?? null,
    unit: 'ghs',
    checkedAt: supplier?.balanceAt ?? null,
    lowAt: chkLow,
    low: checkersOn && supplier?.cachedBalance != null && chkLow !== null && supplier.cachedBalance < chkLow,
    idle: !checkersOn,
    stopped: Boolean(supplier?.paused),
    link: '/checkers',
  });
  return out;
}

const PER_KIND = 6;
const NEWEST = { orderBy: { field: 'createdAt', direction: 'DESCENDING' as const }, limit: PER_KIND };

function money(n: unknown): string {
  return `GH₵${Number(n ?? 0).toFixed(2)}`;
}

/** The latest few of each kind, mixed and newest first. No phone numbers or PINs. */
async function getRecent(env: Env): Promise<ActivityItem[]> {
  const [batches, orders, checkers, payments] = await Promise.all([
    firestoreQuery(env, 'smsBatches', [], NEWEST).catch(() => []),
    firestoreQuery(env, 'dataOrders', [{ field: 'paymentStatus', op: 'EQUAL', value: 'paid' }], NEWEST).catch(() => []),
    firestoreQuery(env, 'checkerOrders', [{ field: 'paymentStatus', op: 'EQUAL', value: 'paid' }], NEWEST).catch(() => []),
    firestoreQuery(env, 'payments', [{ field: 'status', op: 'EQUAL', value: 'success' }], NEWEST).catch(() => []),
  ]);
  const items: ActivityItem[] = [];
  for (const { id, data: d } of batches) {
    const n = Number(d.totalRecipients ?? 0);
    const failed = Number(d.failedCount ?? 0);
    const status = String(d.status ?? '');
    items.push({
      kind: 'sms',
      id,
      at: String(d.createdAt),
      title: `SMS to ${n.toLocaleString('en-US')} ${n === 1 ? 'person' : 'people'}`,
      detail: d.senderId ? `From ${String(d.senderId)}` : 'Bulk SMS',
      status: status === 'failed' ? 'failed' : status === 'queued' || status === 'sending' || status === 'scheduled' ? 'pending' : failed > 0 && failed >= n ? 'failed' : 'ok',
      statusLabel: status === 'failed' || (failed > 0 && failed >= n) ? 'Failed' : status === 'queued' || status === 'sending' ? 'Sending' : status === 'scheduled' ? 'Scheduled' : 'Sent',
      link: '/sms-logs',
    });
  }
  for (const { id, data: d } of orders) {
    const st = String(d.orderStatus ?? '');
    items.push({
      kind: 'data',
      id,
      at: String(d.paidAt ?? d.createdAt),
      title: `${String(d.network ?? '')} ${String(d.bundleLabel ?? 'bundle')}`.trim(),
      detail: money(d.priceGhs ?? d.amountGhs),
      status: st === 'delivered' ? 'ok' : st === 'refunded' || st === 'failed' ? 'failed' : 'pending',
      statusLabel: st === 'delivered' ? 'Delivered' : st === 'refunded' ? 'Refunded' : st === 'failed' ? 'Failed' : st === 'on_hold' ? 'On hold' : st === 'awaiting_approval' ? 'Waiting for MTN approval' : st === 'needs_attention' ? 'Needs attention' : 'Processing',
      link: '/providers/data/orders',
    });
  }
  for (const { id, data: d } of checkers) {
    const st = String(d.orderStatus ?? '');
    const qty = Number(d.quantity ?? 1);
    items.push({
      kind: 'checkers',
      id,
      at: String(d.paidAt ?? d.createdAt),
      title: `${String(d.examName ?? d.exam ?? 'Results').toUpperCase()} checker${qty > 1 ? ` × ${qty}` : ''}`,
      detail: money(d.amountGhs),
      status: st === 'delivered' ? 'ok' : st === 'refunded' ? 'failed' : 'pending',
      statusLabel: st === 'delivered' ? 'Ready' : st === 'refunded' ? 'Refunded' : st === 'on_hold' ? 'On hold' : st === 'needs_attention' ? 'Needs attention' : 'Processing',
      link: '/checkers',
    });
  }
  for (const { id, data: d } of payments) {
    items.push({
      kind: 'topup',
      id,
      at: String(d.paidAt ?? d.createdAt),
      title: `Top-up: ${Number(d.units ?? 0).toLocaleString('en-US')} SMS units`,
      detail: money(Number(d.amountPesewas ?? 0) / 100),
      status: d.walletCreditedAt ? 'ok' : 'pending',
      statusLabel: d.walletCreditedAt ? 'Credited' : 'Paid',
      link: '/payments',
    });
  }
  return items.filter((i) => i.at && i.at !== 'undefined').sort((a, b) => b.at.localeCompare(a.at)).slice(0, 12);
}
