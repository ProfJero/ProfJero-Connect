import { dataProfit, type DataOrder, type SmsBatch } from '@profjero/shared';
import { feesFor, orderCostGhs, orderProvider } from './dataCost';
import { firestoreQuery } from '../lib/firestore';
import { getWalletForProject, listTransactions } from '../repositories/wallets';
import { listBatchesSince } from '../repositories/sms';
import { listApiKeysForProject } from '../repositories/apiKeys';
import { listAssignmentsForProject } from '../repositories/senderIds';
import { listOrdersSince } from '../repositories/dataOrders';
import { getProviderRecord } from '../repositories/providers';
import { getPricingSettings } from '../repositories/pricing';
import { getSettings } from './settings';
import type { Env } from '../types/env';

/**
 * Everything the admin project page shows, in one request: wallet and
 * ledger, SMS activity and a per-day series, money in and estimated cost,
 * data purchases, recent events, keys, Sender IDs and the limits in force.
 *
 * Each panel loads on its own: if one query fails (say an index is still
 * building) that panel reports its error and the rest still show.
 */

type Panel<T> = { ok: true; data: T } | { ok: false; error: string };

async function panel<T>(fn: () => Promise<T>): Promise<Panel<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[project overview] panel failed:', message);
    return { ok: false, error: /index/i.test(message) ? 'This panel needs a database index that is still being set up.' : 'Could not load this panel.' };
  }
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const day = (iso: string) => iso.slice(0, 10);

export async function getProjectOverview(env: Env, projectId: string, days: number) {
  const since = new Date(Date.now() - days * 86400_000).toISOString();
  const [settings, pricing, smsProvider] = await Promise.all([
    getSettings(env),
    getPricingSettings(env, 'sms').catch(() => null),
    getProviderRecord(env, env.DEFAULT_SMS_PROVIDER_ID ?? 'sms_gw_01').catch(() => null),
  ]);
  const unitPriceGhs = pricing?.unitPriceGhs ?? null;
  const costPerUnitGhs = smsProvider?.costPerUnitGhs ?? null;
  const fees = settings.payments;

  const [wallet, transactions, sms, payments, data, keys, senderIds, events] = await Promise.all([
    panel(async () => getWalletForProject(env, projectId)),
    panel(async () => listTransactions(env, projectId, 15)),
    panel(async () => {
      const batches = (await listBatchesSince(env, projectId, since)).filter((b) => b.status !== 'queued');
      return summariseSms(batches, days, costPerUnitGhs);
    }),
    panel(async () => {
      const docs = await firestoreQuery(env, 'payments', [{ field: 'projectId', op: 'EQUAL', value: projectId }]);
      const inRange = docs.map((d) => d.data).filter((p) => p.status === 'success' && String(p.paidAt ?? p.createdAt ?? '') >= since);
      const priceGhs = inRange.reduce((s, p) => s + Number(p.amountPesewas ?? 0), 0) / 100;
      const chargedGhs = inRange.reduce((s, p) => s + Number(p.chargePesewas ?? p.amountPesewas ?? 0), 0) / 100;
      const gatewayFeeGhs = (chargedGhs * fees.gatewayFeePercent) / 100;
      return {
        count: inRange.length,
        units: inRange.reduce((s, p) => s + Number(p.units ?? 0), 0),
        priceGhs: r2(priceGhs),
        chargedGhs: r2(chargedGhs),
        gatewayFeeGhs: r2(gatewayFeeGhs),
        netReceivedGhs: r2(chargedGhs - gatewayFeeGhs),
      };
    }),
    panel(async () => {
      const orders = await listOrdersSince(env, projectId, since, 300);
      return summariseData(orders, fees, (provider) => feesFor(settings, provider));
    }),
    panel(async () => {
      const list = await listApiKeysForProject(env, projectId);
      return {
        active: list.filter((k) => k.status === 'active').length,
        total: list.length,
        lastUsedAt: list.map((k) => k.lastUsedAt).filter(Boolean).sort().at(-1) ?? null,
      };
    }),
    panel(async () => (await listAssignmentsForProject(env, projectId)).map((a) => ({ value: a.senderId, status: a.status, providerStatus: a.providerStatus ?? null }))),
    panel(async () => {
      // Audit entries about this project (single-field query; sorted here).
      const docs = await firestoreQuery(env, 'auditLogs', [{ field: 'targetId', op: 'EQUAL', value: projectId }], { limit: 100 });
      return docs
        .map((d) => ({
          id: d.id,
          action: String(d.data.action ?? ''),
          summary: String(d.data.summary ?? ''),
          actorEmail: (d.data.actorEmail as string | null) ?? null,
          createdAt: String(d.data.createdAt ?? ''),
        }))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, 20);
    }),
  ]);

  return {
    projectId,
    days,
    pricing: { unitPriceGhs, costPerUnitGhs },
    wallet,
    transactions,
    sms,
    payments,
    data,
    keys,
    senderIds,
    events,
    limits: {
      maxRecipientsPerSend: settings.sms.maxRecipientsPerSend,
      sendsPerMinute: settings.security.customerSendsPerMinute,
      requestsPerMinute: settings.security.customerRequestsPerMinute,
      lowBalanceThreshold: wallet.ok ? (wallet.data?.lowBalanceThreshold ?? null) : null,
      checkoutAttemptsPerMinute: 10,
      senderIdRequestsPerDay: 10,
    },
  };
}

function summariseSms(batches: SmsBatch[], days: number, costPerUnitGhs: number | null) {
  const series = new Map<string, { date: string; sent: number; failed: number; units: number }>();
  for (let i = days - 1; i >= 0; i--) {
    const d = day(new Date(Date.now() - i * 86400_000).toISOString());
    series.set(d, { date: d, sent: 0, failed: 0, units: 0 });
  }
  let sent = 0;
  let delivered = 0;
  let failed = 0;
  let pending = 0;
  let units = 0;
  for (const b of batches) {
    sent += b.submittedCount;
    delivered += b.deliveredCount;
    failed += b.failedCount;
    pending += b.unknownCount;
    units += b.totalUnitsCharged;
    const row = series.get(day(b.createdAt));
    if (row) {
      row.sent += b.submittedCount;
      row.failed += b.failedCount;
      row.units += b.totalUnitsCharged;
    }
  }
  return {
    batches: batches.length,
    sent,
    delivered,
    failed,
    pending,
    unitsUsed: units,
    providerCostGhs: costPerUnitGhs !== null ? r2(units * costPerUnitGhs) : null,
    series: [...series.values()],
    recent: batches.slice(0, 10).map((b) => ({
      id: b.id,
      senderId: b.senderId,
      message: b.message.length > 80 ? `${b.message.slice(0, 77)}…` : b.message,
      status: b.status,
      recipients: b.totalRecipients,
      sent: b.submittedCount,
      failed: b.failedCount,
      units: b.totalUnitsCharged,
      source: b.apiKeyId ? 'api' : 'dashboard',
      createdAt: b.createdAt,
    })),
  };
}

function summariseData(orders: DataOrder[], fees: { serviceChargePercent: number; gatewayFeePercent: number; providerDepositFeePercent: number }, feesOf?: (provider: string) => { providerDepositFeePercent: number }) {
  const delivered = orders.filter((o) => o.orderStatus === 'delivered');
  let sales = 0;
  let profit = 0;
  for (const o of delivered) {
    const price = (o.amountPesewas ?? Math.round(o.sellPriceGhs * 100)) / 100;
    sales += price;
    profit += dataProfit({ priceGhs: price, providerCostGhs: orderCostGhs(o), chargedPesewas: o.chargePesewas ?? o.amountPesewas, fees: { ...fees, ...(feesOf ? feesOf(orderProvider(o)) : {}) } }).profitGhs;
  }
  return {
    orders: orders.filter((o) => o.paymentStatus === 'paid').length,
    delivered: delivered.length,
    refunded: orders.filter((o) => o.orderStatus === 'refunded').length,
    salesGhs: r2(sales),
    profitGhs: r2(profit),
    recent: orders.slice(0, 8).map((o) => ({ id: o.id, ref: o.ref ?? null, bundleLabel: o.bundleLabel, recipientNumber: o.recipientNumber, orderStatus: o.orderStatus, amountGhs: (o.amountPesewas ?? 0) / 100, createdAt: o.createdAt })),
  };
}
