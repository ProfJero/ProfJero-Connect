import { subrequestsLeft } from '../lib/subrequests';
import {
  DATA_PROVIDER_IDS,
  DATA_PROVIDER_NAMES,
  canonicalNetwork,
  type DataBundle,
  type DataOrder,
  type DataOrderAttempt,
  type DataProviderId,
  type DataRoutingSettings,
  type ProviderPackage,
  type RoutingCandidate,
  type RoutingDecision,
} from '@profjero/shared';
import { DATA_PROVIDERS } from '../providers/data';
import { sizeToGb } from '../providers/data/http';
import { firestoreCount, firestoreCreateDoc, firestoreGetDoc, firestoreQuery, firestoreUpdateDoc } from '../lib/firestore';
import { getBundle, listAllBundles } from '../repositories/dataBundles';
import { getSettings } from './settings';
import { getProviderGuardState, logProviderCall, setCachedBalance, acquireProviderSlot } from './dataProviderGuard';
import { notifyAdmins } from './adminNotify';
import { resetAlertsCache } from './alerts';
import { effectiveCost, getObservedCharges, scoreProviders, type ObservedCharge } from './routingPerformance';
import type { Env } from '../types/env';

/**
 * Which provider gets an order, and the data that decision needs:
 * live price lists, the bundle ↔ package mapping, cached wallet balances.
 *
 * Phase 1 routing is a fixed priority list (Settings → Data providers).
 * In legacy mode every order goes to EliteDataGH, exactly as before.
 */

// ─────────────────────────────────────────────────────────────────────
// Price lists (providerPackages/{provider})
// ─────────────────────────────────────────────────────────────────────

const memo = new Map<string, { at: number; value: unknown }>();
const MEMO_MS = 30_000;

async function memoised<T>(key: string, load: () => Promise<T>): Promise<T> {
  const hit = memo.get(key);
  if (hit && Date.now() - hit.at < MEMO_MS) return hit.value as T;
  const value = await load();
  memo.set(key, { at: Date.now(), value });
  return value;
}

export function clearRoutingMemo(): void {
  memo.clear();
}

export async function getProviderPackages(env: Env, provider: DataProviderId): Promise<{ packages: ProviderPackage[]; syncedAt: string | null }> {
  return memoised(`pkg:${provider}`, async () => {
    const doc = await firestoreGetDoc(env, 'providerPackages', provider).catch(() => null);
    const list = Array.isArray(doc?.data.packages) ? (doc!.data.packages as ProviderPackage[]) : [];
    return { packages: list, syncedAt: (doc?.data.syncedAt as string) ?? null };
  });
}

/** Admin overrides per bundle: { ordermart: 'MTN-1GB' | 'none', … }. */
export async function getMappingOverrides(env: Env, bundleId: string): Promise<Partial<Record<DataProviderId, string>>> {
  return (await getAllMappingOverrides(env)).get(bundleId) ?? {};
}

/** Every bundle's overrides in one read (a read per bundle would use up the Free plan's 50 requests per run). */
async function getAllMappingOverrides(env: Env): Promise<Map<string, Partial<Record<DataProviderId, string>>>> {
  return memoised('map:all', async () => {
    const docs = await firestoreQuery(env, 'bundleProviderMap', []).catch(() => []);
    const all = new Map<string, Partial<Record<DataProviderId, string>>>();
    for (const doc of docs) {
      const out: Partial<Record<DataProviderId, string>> = {};
      for (const id of DATA_PROVIDER_IDS) {
        const v = doc.data[id];
        if (typeof v === 'string' && v) out[id] = v;
      }
      all.set(doc.id, out);
    }
    return all;
  });
}

export async function setMappingOverride(env: Env, bundleId: string, provider: DataProviderId, code: string | null, actor: string): Promise<void> {
  await firestoreUpdateDoc(env, 'bundleProviderMap', bundleId, { [provider]: code, updatedAt: new Date().toISOString(), updatedBy: actor });
  memo.delete('map:all');
}

/** The provider network our bundle's network maps to. */
function providerNetwork(provider: DataProviderId, network: string, s: DataRoutingSettings): string | null {
  const n = canonicalNetwork(network);
  if (!n) return null;
  if (provider === 'ordermart') return n === 'MTN' ? 'MTN' : n === 'Telecel' ? 'TELECEL' : s.ordermartAirtelTigoNetwork;
  if (provider === 'dataplug') return n === 'MTN' ? s.dataplugMtnNetwork : n === 'Telecel' ? 'telecel' : 'airteltigo';
  return null;
}

export interface ResolvedPackage {
  code: string;
  costGhs: number;
  /** How it was matched: automatically, or set by an admin. */
  source: 'auto' | 'override' | 'catalog';
}

/**
 * The provider package for one of our bundles, or null when the provider
 * doesn't offer it (then it isn't eligible there). Exact network + size
 * match; an admin override ('none' to exclude) wins.
 */
export function resolvePackage(
  bundle: Pick<DataBundle, 'id' | 'network' | 'size' | 'providerCostGhs' | 'active'>,
  provider: DataProviderId,
  packages: ProviderPackage[],
  override: string | undefined,
  s: DataRoutingSettings,
): ResolvedPackage | null {
  if (provider === 'elitedata') {
    // Our catalogue is EliteDataGH's own bundle list: same id. Its live price list wins over the catalogue cost.
    if (override === 'none' || !bundle.active) return null;
    const code = override ?? bundle.id;
    const live = packages.find((x) => x.code === code);
    if (live) return { code, costGhs: live.costGhs, source: override ? 'override' : 'auto' };
    return override ? null : { code: bundle.id, costGhs: bundle.providerCostGhs, source: 'catalog' };
  }
  if (override === 'none') return null;
  if (override) {
    const p = packages.find((x) => x.code === override);
    return p ? { code: p.code, costGhs: p.costGhs, source: 'override' } : null;
  }
  const net = providerNetwork(provider, bundle.network, s);
  const gb = sizeToGb(bundle.size);
  if (!net || gb === null) return null;
  const hits = packages.filter((p) => p.network.toLowerCase() === net.toLowerCase() && p.sizeGb !== null && Math.abs(p.sizeGb - gb) < 1e-9
    && (provider !== 'dataplug' || !p.sizeText));
  if (hits.length !== 1) return null; // none, or ambiguous: an admin must choose
  return { code: hits[0].code, costGhs: hits[0].costGhs, source: 'auto' };
}

/**
 * What a bundle would really cost us: the lowest cost among providers that
 * are switched on, set up and offer it (recent real charges, else the list
 * price). Used by the promo margin check so a sale isn't refused at checkout
 * on a catalogue cost we wouldn't pay. Falls back to the catalogue cost.
 */
export async function marginCostGhs(env: Env, bundle: Pick<DataBundle, 'id' | 'network' | 'size' | 'providerCostGhs' | 'active'>): Promise<number> {
  try {
    const { dataRouting: s } = await getSettings(env);
    if (s.mode === 'legacy') return bundle.providerCostGhs;
    const overrides = await getMappingOverrides(env, bundle.id);
    let charges: Map<string, ObservedCharge> | undefined;
    let best: number | null = null;
    for (const id of s.priority) {
      if (!s.providers[id].enabled || !DATA_PROVIDERS[id].configured(env)) continue;
      if (DATA_PROVIDERS[id].testMode(env) && env.ENVIRONMENT === 'production') continue;
      const pkg = resolvePackage(bundle, id, (await getProviderPackages(env, id)).packages, overrides[id], s);
      if (!pkg) continue;
      const cost = effectiveCost(charges ??= await getObservedCharges(env).catch(() => new Map()), id, pkg.code, pkg.costGhs).costGhs;
      if (cost > 0 && (best === null || cost < best)) best = cost;
    }
    return best ?? bundle.providerCostGhs;
  } catch {
    return bundle.providerCostGhs;
  }
}

// ─────────────────────────────────────────────────────────────────────
// Choosing providers for an order
// ─────────────────────────────────────────────────────────────────────

export interface EligibleProvider {
  provider: DataProviderId;
  packageCode: string;
  costGhs: number;
}

/** Distinct providers an order has been sent to (older orders: EliteDataGH if submitted). */
export function providersTriedOf(o: DataOrder): DataProviderId[] {
  // Orders from before multi-provider routing were only ever sent to EliteDataGH.
  const legacySent = (o.purchaseCalls ?? 0) > 0 || Boolean(o.providerOrderId);
  const list = (o.providersTried ?? (legacySent ? [o.provider ?? 'elitedata'] : [])) as DataProviderId[];
  return [...new Set(list)];
}

/**
 * Providers that may take this order now, best first, with the reason each
 * other one was skipped. `skip`: providers already refused in this pass.
 */
export async function chooseProviders(env: Env, order: DataOrder, skip: Set<DataProviderId> = new Set()): Promise<{ eligible: EligibleProvider[]; decision: RoutingDecision }> {
  const { dataRouting: s } = await getSettings(env);
  const at = new Date().toISOString();
  if (s.mode === 'legacy') {
    const eligible = skip.has('elitedata') ? [] : [{ provider: 'elitedata' as const, packageCode: order.bundleId, costGhs: order.providerCostGhs }];
    return {
      eligible,
      decision: { mode: 'legacy', at, chosen: eligible[0]?.provider ?? null, candidates: [{ provider: 'elitedata', eligible: eligible.length > 0, reason: eligible.length ? 'Legacy mode: EliteDataGH only' : 'Refused this pass', packageCode: order.bundleId, costGhs: order.providerCostGhs }] },
    };
  }
  const bundle = await getBundle(env, order.bundleId);
  const overrides = await getMappingOverrides(env, order.bundleId);
  const tried = providersTriedOf(order);
  const candidates: RoutingCandidate[] = [];
  const eligible: EligibleProvider[] = [];
  let charges: Map<string, ObservedCharge> | undefined;
  // An MTN number not verified yet: only DataPlug's normal "mtn" network holds the order until MTN verifies it.
  const verify = order.numberCheck?.verify === true;
  const rs: DataRoutingSettings = verify ? { ...s, dataplugMtnNetwork: 'mtn' } : s;
  for (const id of s.priority) {
    const c: RoutingCandidate = { provider: id, eligible: false, reason: '', packageCode: null, costGhs: null };
    candidates.push(c);
    if (verify && id !== 'dataplug') { c.reason = 'MTN number not verified yet: DataPlug only'; continue; }
    if (skip.has(id)) { c.reason = 'Did not take the order just now'; continue; }
    if (!s.providers[id].enabled) { c.reason = 'Switched off'; continue; }
    if (!DATA_PROVIDERS[id].configured(env)) { c.reason = 'No API key configured'; continue; }
    // A sandbox key only simulates orders: real customers would pay and get nothing.
    if (DATA_PROVIDERS[id].testMode(env) && env.ENVIRONMENT === 'production') { c.reason = 'Test key: never used for real orders'; continue; }
    const guard = await getProviderGuardState(env, id);
    if (guard.open) { c.reason = `Circuit open: ${guard.openReason ?? 'paused'}`; continue; }
    if (!tried.includes(id) && tried.length >= s.maxProvidersPerOrder) { c.reason = `Already tried ${tried.length} provider(s) (limit ${s.maxProvidersPerOrder})`; continue; }
    if (!bundle) { c.reason = 'Bundle not found'; continue; }
    const pkgs = (await getProviderPackages(env, id)).packages;
    // A hand-picked package on another network (e.g. MTN Express) isn't used for verification orders.
    const ov = verify && overrides[id] && overrides[id] !== 'none' && pkgs.find((x) => x.code === overrides[id])?.network.toLowerCase() !== 'mtn' ? undefined : overrides[id];
    const pkg = resolvePackage(bundle, id, pkgs, ov, rs);
    if (!pkg) { c.reason = 'Bundle not offered (no package mapped)'; continue; }
    c.packageCode = pkg.code;
    // Route on what the provider really charges for this package lately; its list price until there are orders.
    const cost = effectiveCost(charges ??= await getObservedCharges(env).catch(() => new Map()), id, pkg.code, pkg.costGhs);
    c.costGhs = cost.costGhs;
    c.listCostGhs = pkg.costGhs;
    c.costSource = cost.source;
    if (cost.costGhs > order.sellPriceGhs) { c.reason = `Cost GH₵${cost.costGhs.toFixed(2)} is above our price GH₵${order.sellPriceGhs.toFixed(2)}`; continue; }
    if (guard.cachedBalance !== null && guard.cachedBalance < cost.costGhs) { c.reason = `Wallet GH₵${guard.cachedBalance.toFixed(2)} doesn't cover GH₵${cost.costGhs.toFixed(2)}`; continue; }
    c.eligible = true;
    c.reason = eligible.length === 0 ? 'First eligible in priority order' : 'Eligible (lower priority)';
    eligible.push({ provider: id, packageCode: pkg.code, costGhs: cost.costGhs });
  }
  const decision: RoutingDecision = { mode: s.mode, at, chosen: eligible[0]?.provider ?? null, candidates };
  if ((s.mode === 'smart' || s.smartShadow) && eligible.length > 0) {
    try {
      const scores = await scoreProviders(env, order.network ?? bundle?.network, eligible, s);
      decision.scores = scores;
      if (s.mode === 'smart') {
        // Same eligible set and safety rules: only the order changes.
        eligible.sort((x, y) => scores.findIndex((z) => z.provider === x.provider) - scores.findIndex((z) => z.provider === y.provider));
        decision.chosen = eligible[0].provider;
        for (const c of candidates) if (c.eligible) c.reason = c.provider === decision.chosen ? 'Best smart-routing score' : 'Eligible (higher score)';
      } else {
        decision.shadowChosen = scores[0].provider;
      }
    } catch (err) {
      // Scores are an optimisation: priority order still works without them.
      console.error('[routing] scoring failed, using priority order:', err instanceof Error ? err.message : err);
    }
  }
  return { eligible, decision };
}

// ─────────────────────────────────────────────────────────────────────
// Attempts (dataOrderAttempts/{orderId}_{n})
// ─────────────────────────────────────────────────────────────────────

export function attemptId(orderId: string, n: number): string {
  return `${orderId}_${n}`;
}

export async function getAttempt(env: Env, id: string): Promise<DataOrderAttempt | null> {
  const doc = await firestoreGetDoc(env, 'dataOrderAttempts', id).catch(() => null);
  return doc ? ({ id: doc.id, ...doc.data } as unknown as DataOrderAttempt) : null;
}

export async function createAttempt(env: Env, a: Omit<DataOrderAttempt, 'createdAt' | 'updatedAt'>): Promise<void> {
  const now = new Date().toISOString();
  const { id, ...rest } = a;
  await firestoreCreateDoc(env, 'dataOrderAttempts', { ...rest, createdAt: now, updatedAt: now }, { docId: id });
}

/** Monday (Ghana time = UTC) of the week `at` falls in, as YYYY-MM-DD. */
export function weekOf(at: string | number | Date = Date.now()): string {
  const d = new Date(at);
  const day = (d.getUTCDay() + 6) % 7; // Monday = 0
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day)).toISOString().slice(0, 10);
}

/** Deliveries through a provider this week (Monday to Sunday). Equality filters only: no extra index. */
export async function deliveredThisWeek(env: Env, provider: DataProviderId): Promise<number> {
  return firestoreCount(env, 'dataOrderAttempts', [
    { field: 'provider', op: 'EQUAL', value: provider },
    { field: 'deliveredWeek', op: 'EQUAL', value: weekOf() },
  ]);
}

export async function updateAttempt(env: Env, id: string, patch: Partial<DataOrderAttempt>): Promise<void> {
  // Delivered attempts carry their week, for the weekly delivery count.
  const extra = patch.status === 'delivered' ? { deliveredWeek: weekOf(patch.deliveredAt ?? Date.now()) } : {};
  await firestoreUpdateDoc(env, 'dataOrderAttempts', id, { ...patch, ...extra, updatedAt: new Date().toISOString() })
    .catch((err) => console.error(`[routing] attempt ${id} not updated:`, err));
}

export async function listAttemptsForOrder(env: Env, orderId: string): Promise<DataOrderAttempt[]> {
  const docs = await firestoreQuery(env, 'dataOrderAttempts', [{ field: 'orderId', op: 'EQUAL', value: orderId }], { limit: 20 });
  return docs.map((d) => ({ id: d.id, ...d.data }) as unknown as DataOrderAttempt).sort((a, b) => a.n - b.n);
}

export async function findAttemptByProviderOrderId(env: Env, provider: DataProviderId, providerOrderId: string): Promise<DataOrderAttempt | null> {
  const docs = await firestoreQuery(env, 'dataOrderAttempts', [{ field: 'providerOrderId', op: 'EQUAL', value: providerOrderId }], { limit: 5 });
  // The same reference can be resent to a provider after "never placed": the latest live attempt is the one.
  const hits = docs.filter((d) => d.data.provider === provider).sort((a, b) => Number(b.data.n ?? 0) - Number(a.data.n ?? 0));
  const hit = hits.find((d) => d.data.status !== 'not_placed') ?? hits[0];
  return hit ? ({ id: hit.id, ...hit.data } as unknown as DataOrderAttempt) : null;
}

export async function findAttemptByReference(env: Env, provider: DataProviderId, reference: string): Promise<DataOrderAttempt | null> {
  const docs = await firestoreQuery(env, 'dataOrderAttempts', [{ field: 'reference', op: 'EQUAL', value: reference }], { limit: 5 });
  // The same reference can be resent to a provider after "never placed": the latest live attempt is the one.
  const hits = docs.filter((d) => d.data.provider === provider).sort((a, b) => Number(b.data.n ?? 0) - Number(a.data.n ?? 0));
  const hit = hits.find((d) => d.data.status !== 'not_placed') ?? hits[0];
  return hit ? ({ id: hit.id, ...hit.data } as unknown as DataOrderAttempt) : null;
}

/** Provider order ids already tied to attempts (so reconciliation never adopts someone else's). */
export async function adoptedProviderOrderIds(env: Env, provider: DataProviderId, phone: string): Promise<string[]> {
  const docs = await firestoreQuery(env, 'dataOrderAttempts', [{ field: 'recipientNumber', op: 'EQUAL', value: phone }], { limit: 50 });
  return docs.filter((d) => d.data.provider === provider && typeof d.data.providerOrderId === 'string').map((d) => String(d.data.providerOrderId));
}

// ─────────────────────────────────────────────────────────────────────
// Price lists and balances (cron)
// ─────────────────────────────────────────────────────────────────────

async function gatedCall<T>(env: Env, provider: DataProviderId, kind: 'packages' | 'balance', fn: () => Promise<T>, opts: { readOnlyWhilePaused?: boolean; trigger?: string } = {}): Promise<T | null> {
  const slot = await acquireProviderSlot(env, provider, { readOnlyWhilePaused: opts.readOnlyWhilePaused && kind === 'balance' });
  if (!slot.ok) return null;
  const t0 = Date.now();
  try {
    const r = await fn();
    await logProviderCall(env, { provider, kind, orderId: null, recipient: null, attempt: null, trigger: opts.trigger ?? 'cron:sync', httpStatus: 200, outcome: 'ok', message: null, ms: Date.now() - t0 });
    return r;
  } catch (err) {
    const status = (err as { status?: number | null }).status ?? null;
    await logProviderCall(env, { provider, kind, orderId: null, recipient: null, attempt: null, trigger: opts.trigger ?? 'cron:sync', httpStatus: status, outcome: 'error', message: err instanceof Error ? err.message : String(err), ms: Date.now() - t0 });
    throw err;
  }
}

/** Refresh one provider's balance and run its low-balance alert (email on the drop, a reminder every 24 h, "back to normal"). */
export async function refreshProviderBalance(env: Env, provider: DataProviderId, opts: { readOnlyWhilePaused?: boolean; trigger?: string } = {}): Promise<number | null> {
  const { dataRouting: s } = await getSettings(env);
  const bal = await gatedCall(env, provider, 'balance', () => DATA_PROVIDERS[provider].balance(env), { ...opts, trigger: opts.trigger ?? (opts.readOnlyWhilePaused ? 'admin:key-check' : undefined) });
  if (bal === null) return null;
  const threshold = s.providers[provider].lowBalanceGhs;
  const low = threshold !== null && bal < threshold;
  await setCachedBalance(env, provider, bal, { lowBalanceAlertedAt: low ? new Date().toISOString() : null });
  const { noteLowBalance } = await import('./lowBalance');
  const name = DATA_PROVIDER_NAMES[provider];
  const outcome = await noteLowBalance(env, {
    key: provider, name, balance: bal, threshold, unit: 'ghs', link: '/providers/data',
    impact: `Orders that don't fit go to the next provider, or wait on hold.`,
  });
  if (outcome !== 'none') resetAlertsCache();
  return bal;
}

/**
 * Cron: refresh price lists and balances of providers with an API key, when
 * due (Settings → Data providers → sync interval). EliteDataGH's catalogue
 * keeps its own 6-hourly sync; its circuit is respected here too.
 */
/** Requests one provider's sync can use (guard, packages, list call, write, balance call and writes). */
const SYNC_COST = 12;

/**
 * Refresh price lists and balances. The cron passes `maxProviders: 1` and
 * syncs the provider waiting longest, so no run needs more than one
 * provider's requests; a provider switched off is never contacted.
 */
export async function syncProviderPrices(
  env: Env,
  opts: { force?: boolean; only?: DataProviderId; maxProviders?: number; skipPriceAlerts?: boolean } = {},
): Promise<Record<string, string>> {
  const { dataRouting: s } = await getSettings(env);
  const out: Record<string, string> = {};
  let ids: DataProviderId[] = [...DATA_PROVIDER_IDS];
  if (opts.maxProviders) {
    // Oldest sync first (one read for all three; memoised for the loop below).
    const synced = await Promise.all(ids.map(async (id) => [id, (await getProviderPackages(env, id)).syncedAt ?? ''] as const));
    ids = synced.sort((a, b) => a[1].localeCompare(b[1])).map(([id]) => id);
  }
  let synced = 0;
  for (const id of ids) {
    if (opts.only && opts.only !== id) continue;
    const a = DATA_PROVIDERS[id];
    if (!a.configured(env)) { out[id] = 'no key'; continue; }
    if (!opts.force && !s.providers[id].enabled) { out[id] = 'off'; continue; }
    const guard = await getProviderGuardState(env, id);
    if (guard.open) { out[id] = 'circuit open'; continue; }
    const cur = await getProviderPackages(env, id);
    if (!opts.force && cur.syncedAt && Date.now() - Date.parse(cur.syncedAt) < (s.priceSyncMinutes - 1) * 60_000) { out[id] = 'not due'; continue; }
    if (opts.maxProviders && synced >= opts.maxProviders) { out[id] = 'next run'; continue; }
    if (subrequestsLeft() < SYNC_COST) { out[id] = 'next run (request limit)'; continue; }
    synced++;
    try {
      const packages = await gatedCall(env, id, 'packages', () => a.listPackages(env));
      if (packages) {
        await firestoreUpdateDoc(env, 'providerPackages', id, { packages, syncedAt: new Date().toISOString(), testMode: a.testMode(env) });
        memo.delete(`pkg:${id}`);
      }
      const bal = await refreshProviderBalance(env, id);
      out[id] = `${packages?.length ?? 0} packages, balance ${bal ?? '?'}`;
    } catch (err) {
      out[id] = `error: ${err instanceof Error ? err.message : String(err)}`.slice(0, 160);
    }
  }
  if (!opts.skipPriceAlerts) await checkPriceAlerts(env).catch((err) => console.error('[routing] price alerts failed:', err));
  return out;
}

/** Email once per bundle/provider when a provider's cost reaches our selling price. */
export async function checkPriceAlerts(env: Env): Promise<void> {
  const { dataRouting: s } = await getSettings(env);
  const bundles = (await listAllBundles(env)).filter((b) => b.availableToCustomers && b.active);
  const lines: string[] = [];
  for (const id of DATA_PROVIDER_IDS) {
    if (!s.providers[id].enabled) continue;
    const pk = (await getProviderPackages(env, id)).packages;
    for (const b of bundles) {
      const p = resolvePackage(b, id, pk, (await getMappingOverrides(env, b.id))[id], s);
      if (p && p.costGhs >= b.sellPriceGhs) lines.push(`${DATA_PROVIDER_NAMES[id]} ${b.label}: cost GH₵${p.costGhs.toFixed(2)} ≥ our price GH₵${b.sellPriceGhs.toFixed(2)}`);
    }
  }
  const key = lines.sort().join('\n');
  const doc = await firestoreGetDoc(env, 'systemStatus', 'dataPriceAlerts').catch(() => null);
  if ((doc?.data.key ?? '') === key) return;
  await firestoreUpdateDoc(env, 'systemStatus', 'dataPriceAlerts', { key, lines, at: new Date().toISOString() });
  if (lines.length > 0) {
    await notifyAdmins(env, 'emailOnIncidents', 'Data provider cost at or above our price',
      `These providers now charge as much as (or more than) our selling price, so the router skips them for these bundles:\n\n${lines.join('\n')}\n\nRaise the price in admin → Data Bundles, or check the price comparison in admin → Data providers.`);
  }
  resetAlertsCache();
}

// ─────────────────────────────────────────────────────────────────────
// Money a provider owes us (failed orders not refunded to our wallet)
// ─────────────────────────────────────────────────────────────────────

export async function listProviderRefundsDue(env: Env): Promise<DataOrderAttempt[]> {
  const docs = await firestoreQuery(env, 'dataOrderAttempts', [{ field: 'providerRefunded', op: 'EQUAL', value: false }], { limit: 200 });
  return docs.map((d) => ({ id: d.id, ...d.data }) as unknown as DataOrderAttempt)
    .filter((a) => a.status === 'failed')
    .sort((a, b) => (a.failedAt ?? a.sentAt).localeCompare(b.failedAt ?? b.sentAt));
}

/**
 * Cron: ask the provider again about failed attempts it hasn't refunded
 * yet (at most hourly each), then alert once for those older than the
 * configured hours (default 48).
 */
export async function checkProviderRefundsDue(env: Env): Promise<{ due: number; overdue: number; settled: number }> {
  const { dataRouting: s } = await getSettings(env);
  const due = await listProviderRefundsDue(env);
  let settled = 0;
  const overdue: DataOrderAttempt[] = [];
  for (const a of due) {
    const adapter = DATA_PROVIDERS[a.provider];
    const checkedLongAgo = !a.lastCheckedAt || Date.now() - Date.parse(a.lastCheckedAt) > 60 * 60_000;
    // About 6 requests a check: stop asking providers before the run's request limit (the rest wait an hour).
    if (checkedLongAgo && subrequestsLeft() >= 10 && adapter.configured(env) && !(await getProviderGuardState(env, a.provider)).open) {
      const slot = await acquireProviderSlot(env, a.provider);
      if (slot.ok) {
        try {
          const st = await adapter.status(env, { reference: a.reference, providerOrderId: a.providerOrderId, phone: a.recipientNumber, packageCode: a.packageCode, sentAt: a.sentAt });
          await updateAttempt(env, a.id, { lastCheckedAt: new Date().toISOString(), ...(st?.refunded ? { providerRefunded: true, providerRefundedAt: new Date().toISOString() } : {}) });
          if (st?.refunded) { settled++; continue; }
        } catch (err) {
          console.warn(`[routing] refund check for ${a.id} failed:`, err instanceof Error ? err.message : err);
        }
      }
    }
    const since = Date.parse(a.failedAt ?? a.sentAt);
    if (Date.now() - since >= s.providerRefundAlertHours * 3600_000) overdue.push(a);
  }
  const fresh = overdue.filter((a) => !a.refundAlertedAt);
  if (fresh.length > 0) {
    const total = fresh.reduce((n, a) => n + (a.chargedGhs ?? a.expectedCostGhs ?? 0), 0);
    await notifyAdmins(env, 'emailOnIncidents', `Providers owe us GH₵${total.toFixed(2)} for failed orders`,
      `These provider orders failed more than ${s.providerRefundAlertHours} hours ago and the provider hasn't refunded our wallet yet:\n\n`
      + fresh.map((a) => `${DATA_PROVIDER_NAMES[a.provider]} · order ${a.orderId} · provider id ${a.providerOrderId ?? '—'} · GH₵${(a.chargedGhs ?? a.expectedCostGhs ?? 0).toFixed(2)} · failed ${a.failedAt ?? a.sentAt}`).join('\n')
      + '\n\nAsk the provider to refund them. They stay in admin → Data providers → "Provider refunds due" until refunded or marked settled.');
    const now = new Date().toISOString();
    for (const a of fresh) await updateAttempt(env, a.id, { refundAlertedAt: now });
    resetAlertsCache();
  }
  return { due: due.length - settled, overdue: overdue.length, settled };
}

/** Admin: the provider refunded us outside the API (or we wrote it off). */
export async function markProviderRefundSettled(env: Env, attempt: string, note: string, actor: string): Promise<void> {
  await updateAttempt(env, attempt, { providerRefunded: true, providerRefundedAt: new Date().toISOString(), message: `Settled by ${actor}: ${note}`.slice(0, 300) });
  resetAlertsCache();
}
