import {
  DATA_PROVIDER_IDS,
  canonicalNetwork,
  smartScore,
  smoothedSuccessRate,
  type DataOrder,
  type DataProviderId,
  type DataRoutingSettings,
  type ProviderPerformance,
  type RoutingDecision,
  type RoutingScore,
} from '@profjero/shared';
import type { Env } from '../types/env';
import { firestoreGetDoc, firestoreQuery, firestoreUpdateDoc } from '../lib/firestore';
import { getSettings } from './settings';

/**
 * Smart routing (Phase 3): how well each provider has been delivering, per
 * network, over the last few days, and the score each eligible provider
 * gets for an order. Performance is worked out by the 15-minute job and
 * stored in providerStats/current, so checkout reads one document.
 */

const MAX_ATTEMPTS = 3000;

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const a = [...xs].sort((x, y) => x - y);
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

const keyOf = (provider: string, network: string) => `${provider}:${network}`;

/** Recompute performance from recent attempts and store it. */
export async function refreshProviderPerformance(env: Env): Promise<ProviderPerformance[]> {
  const { dataRouting: s } = await getSettings(env);
  const since = new Date(Date.now() - s.smartWindowDays * 86400_000).toISOString();
  const docs = await firestoreQuery(env, 'dataOrderAttempts', [{ field: 'createdAt', op: 'GREATER_THAN_OR_EQUAL', value: since }], { limit: MAX_ATTEMPTS });
  const acc = new Map<string, { provider: DataProviderId; network: string; attempts: number; delivered: number; failed: number; notAccepted: number; minutes: number[] }>();
  for (const d of docs) {
    const a = d.data as Record<string, unknown>;
    const provider = a.provider as DataProviderId;
    if (!DATA_PROVIDER_IDS.includes(provider)) continue;
    const network = canonicalNetwork(String(a.network ?? '')) ?? String(a.network ?? '?');
    const k = keyOf(provider, network);
    const row = acc.get(k) ?? { provider, network, attempts: 0, delivered: 0, failed: 0, notAccepted: 0, minutes: [] };
    row.attempts++;
    // Number problems ("rejected") are not the provider's fault: left out of its record.
    if (a.status === 'delivered') {
      row.delivered++;
      const t0 = Date.parse(String(a.sentAt ?? ''));
      const t1 = Date.parse(String(a.deliveredAt ?? ''));
      if (Number.isFinite(t0) && Number.isFinite(t1) && t1 >= t0) row.minutes.push((t1 - t0) / 60_000);
    } else if (a.status === 'failed') row.failed++;
    else if (a.status === 'not_accepted') row.notAccepted++;
    acc.set(k, row);
  }
  // Older EliteDataGH orders were sent before per-attempt records existed: count them
  // from the orders themselves, so its record isn't empty. Number problems are left out.
  const withAttempts = new Set(docs.map((d) => String(d.data.orderId ?? '')));
  const legacy = await firestoreQuery(env, 'dataOrders', [{ field: 'createdAt', op: 'GREATER_THAN_OR_EQUAL', value: since }], { limit: MAX_ATTEMPTS }).catch(() => []);
  for (const d of legacy) {
    const o = d.data as Record<string, unknown>;
    if (withAttempts.has(d.id) || !o.providerSubmittedAt) continue;
    if ((o.provider ?? 'elitedata') !== 'elitedata' || Array.isArray(o.providersTried)) continue;
    const network = canonicalNetwork(String(o.network ?? '')) ?? String(o.network ?? '?');
    const k = keyOf('elitedata', network);
    const row = acc.get(k) ?? { provider: 'elitedata' as DataProviderId, network, attempts: 0, delivered: 0, failed: 0, notAccepted: 0, minutes: [] };
    if (o.orderStatus === 'delivered') {
      row.attempts++;
      row.delivered++;
      const t0 = Date.parse(String(o.providerSubmittedAt));
      const t1 = Date.parse(String(o.completedAt ?? ''));
      if (Number.isFinite(t0) && Number.isFinite(t1) && t1 >= t0) row.minutes.push((t1 - t0) / 60_000);
    } else if (o.orderStatus === 'failed' || o.orderStatus === 'refunded') {
      if (/invalid|not (a )?valid|not eligible|number|recipient/i.test(String(o.providerError ?? ''))) continue;
      row.attempts++;
      row.failed++;
    } else continue;
    acc.set(k, row);
  }
  const rows: ProviderPerformance[] = [...acc.values()].map((r) => {
    const done = r.delivered + r.failed;
    const med = median(r.minutes);
    return {
      provider: r.provider,
      network: r.network,
      attempts: r.attempts,
      delivered: r.delivered,
      failed: r.failed,
      notAccepted: r.notAccepted,
      rawSuccessRate: done ? Math.round((r.delivered / done) * 10000) / 10000 : null,
      successRate: Math.round(smoothedSuccessRate(r.delivered, r.failed, s.smartMinSamples) * 10000) / 10000,
      medianMinutes: med === null ? null : Math.round(med * 10) / 10,
    };
  }).sort((a, b) => a.provider.localeCompare(b.provider) || a.network.localeCompare(b.network));
  await firestoreUpdateDoc(env, 'providerStats', 'current', { rows, windowDays: s.smartWindowDays, computedAt: new Date().toISOString(), sampled: docs.length });
  perfMemo = { rows, at: Date.now() };
  return rows;
}

let perfMemo: { rows: ProviderPerformance[]; at: number } | null = null;

export function clearPerformanceMemo(): void {
  perfMemo = null;
  chargeMemo = null;
}

// ─────────────────────────────────────────────────────────────────────
// Actual charges: what each provider really charged for a package
// ─────────────────────────────────────────────────────────────────────

/** Delivered orders looked at per provider and package, and how far back. */
const CHARGE_SAMPLES = 10;
const CHARGE_WINDOW_DAYS = 30;

export interface ObservedCharge {
  provider: DataProviderId;
  packageCode: string;
  /** Average of the last (up to 10) actual charges, in GH₵. */
  avgGhs: number;
  n: number;
  lastAt: string;
}

let chargeMemo: { map: Map<string, ObservedCharge>; at: number } | null = null;

export const chargeKey = (provider: string, packageCode: string) => `${provider}|${packageCode}`;

/** Recompute recent actual charges per provider and package (cron, with the delivery record). */
export async function refreshObservedCharges(env: Env): Promise<ObservedCharge[]> {
  const since = new Date(Date.now() - CHARGE_WINDOW_DAYS * 86400_000).toISOString();
  const docs = await firestoreQuery(env, 'dataOrderAttempts', [{ field: 'createdAt', op: 'GREATER_THAN_OR_EQUAL', value: since }], { limit: MAX_ATTEMPTS });
  const groups = new Map<string, Array<{ ghs: number; at: string }>>();
  for (const d of docs) {
    const a = d.data as Record<string, unknown>;
    const provider = String(a.provider ?? '');
    if (!DATA_PROVIDER_IDS.includes(provider as DataProviderId) || a.status !== 'delivered') continue;
    const ghs = Number(a.chargedGhs);
    if (a.chargedGhs === null || a.chargedGhs === undefined || !Number.isFinite(ghs) || ghs <= 0 || !a.packageCode) continue;
    const k = chargeKey(provider, String(a.packageCode));
    const list = groups.get(k) ?? [];
    list.push({ ghs, at: String(a.deliveredAt ?? a.sentAt ?? '') });
    groups.set(k, list);
  }
  const rows: ObservedCharge[] = [...groups.entries()].map(([k, list]) => {
    const recent = list.sort((x, y) => y.at.localeCompare(x.at)).slice(0, CHARGE_SAMPLES);
    const [provider, ...code] = k.split('|');
    return {
      provider: provider as DataProviderId,
      packageCode: code.join('|'),
      avgGhs: Math.round((recent.reduce((t, x) => t + x.ghs, 0) / recent.length) * 10000) / 10000,
      n: recent.length,
      lastAt: recent[0].at,
    };
  });
  await firestoreUpdateDoc(env, 'providerStats', 'charges', { rows, windowDays: CHARGE_WINDOW_DAYS, computedAt: new Date().toISOString() });
  chargeMemo = { map: new Map(rows.map((r) => [chargeKey(r.provider, r.packageCode), r])), at: Date.now() };
  return rows;
}

export async function getObservedCharges(env: Env): Promise<Map<string, ObservedCharge>> {
  if (chargeMemo && Date.now() - chargeMemo.at < 60_000) return chargeMemo.map;
  const doc = await firestoreGetDoc(env, 'providerStats', 'charges');
  const rows = (Array.isArray(doc?.data.rows) ? doc!.data.rows : []) as ObservedCharge[];
  chargeMemo = { map: new Map(rows.map((r) => [chargeKey(r.provider, r.packageCode), r])), at: Date.now() };
  return chargeMemo.map;
}

/** Cost to route on: recent actual charges for this package when there are any, else the list price. */
export function effectiveCost(charges: Map<string, ObservedCharge>, provider: DataProviderId, packageCode: string, listCostGhs: number): { costGhs: number; source: 'observed' | 'list'; samples: number } {
  const o = charges.get(chargeKey(provider, packageCode));
  return o ? { costGhs: o.avgGhs, source: 'observed', samples: o.n } : { costGhs: listCostGhs, source: 'list', samples: 0 };
}

export async function getProviderPerformance(env: Env): Promise<{ rows: ProviderPerformance[]; computedAt: string | null; windowDays: number | null }> {
  const doc = await firestoreGetDoc(env, 'providerStats', 'current').catch(() => null);
  const d = (doc?.data ?? {}) as { rows?: ProviderPerformance[]; computedAt?: string; windowDays?: number };
  return { rows: d.rows ?? [], computedAt: d.computedAt ?? null, windowDays: d.windowDays ?? null };
}

async function performanceRows(env: Env): Promise<ProviderPerformance[]> {
  if (perfMemo && Date.now() - perfMemo.at < 60_000) return perfMemo.rows;
  const rows = (await getProviderPerformance(env)).rows;
  perfMemo = { rows, at: Date.now() };
  return rows;
}

/** Score each eligible provider for an order (lower = better), best first; ties keep priority order. */
export async function scoreProviders(
  env: Env,
  network: string | null | undefined,
  eligible: Array<{ provider: DataProviderId; costGhs: number }>,
  s: DataRoutingSettings,
): Promise<RoutingScore[]> {
  const rows = await performanceRows(env);
  const net = canonicalNetwork(network ?? '') ?? network ?? '?';
  return eligible
    .map((e, i) => {
      const p = rows.find((r) => r.provider === e.provider && r.network === net);
      const successRate = p?.successRate ?? smoothedSuccessRate(0, 0, s.smartMinSamples);
      const medianMinutes = p?.medianMinutes ?? null;
      return { i, score: { provider: e.provider, score: smartScore(e.costGhs, successRate, medianMinutes, s), costGhs: e.costGhs, successRate, medianMinutes, samples: p ? p.delivered + p.failed : 0 } };
    })
    .sort((a, b) => a.score.score - b.score.score || a.i - b.i)
    .map((x) => x.score);
}

/**
 * Shadow report: over recent routed orders, how often smart routing would
 * have picked the same provider as priority, and what the picks would have
 * cost. Nothing here changes routing.
 */
export async function shadowReport(env: Env, days = 7): Promise<{
  orders: number;
  compared: number;
  agreed: number;
  disagreed: Array<{ orderId: string; at: string; network: string; actual: DataProviderId | null; smart: DataProviderId | null; actualCostGhs: number | null; smartCostGhs: number | null; outcome: string }>;
  costDifferenceGhs: number;
}> {
  const since = new Date(Date.now() - days * 86400_000).toISOString();
  const docs = await firestoreQuery(env, 'dataOrders', [{ field: 'createdAt', op: 'GREATER_THAN_OR_EQUAL', value: since }], { limit: 1000 });
  let compared = 0;
  let agreed = 0;
  let diff = 0;
  const disagreed: Awaited<ReturnType<typeof shadowReport>>['disagreed'] = [];
  for (const d of docs) {
    const o = d.data as unknown as DataOrder & { routing?: RoutingDecision | null };
    const r = o.routing;
    if (!r || r.shadowChosen === undefined || !r.scores) continue;
    compared++;
    if (r.shadowChosen === r.chosen) { agreed++; continue; }
    const cost = (p: DataProviderId | null) => (p ? r.scores!.find((x) => x.provider === p)?.costGhs ?? null : null);
    const a = cost(r.chosen);
    const b = cost(r.shadowChosen ?? null);
    if (a !== null && b !== null) diff += b - a;
    disagreed.push({ orderId: d.id, at: r.at, network: o.network, actual: r.chosen, smart: r.shadowChosen ?? null, actualCostGhs: a, smartCostGhs: b, outcome: o.orderStatus });
  }
  disagreed.sort((x, y) => y.at.localeCompare(x.at));
  return { orders: docs.length, compared, agreed, disagreed: disagreed.slice(0, 50), costDifferenceGhs: Math.round(diff * 100) / 100 };
}
