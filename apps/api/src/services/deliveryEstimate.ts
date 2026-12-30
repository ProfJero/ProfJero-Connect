import { canonicalNetwork, type DataProviderId, type GhanaNetwork } from '@profjero/shared';
import type { Env } from '../types/env';
import { getSettings } from './settings';
import { DATA_PROVIDERS } from '../providers/data';
import { getProviderPerformance } from './routingPerformance';
import { subrequestsLeft } from '../lib/subrequests';
import { getProviderGuardState } from './dataProviderGuard';

/**
 * Live delivery estimates for customers (DataPlug's Delivery Progress API).
 *
 * Customers see only our own wording: never DataPlug's message, its name,
 * or the "last delivered" number it returns. Answers are kept for 5 minutes
 * in Cloudflare's page cache (free and unlimited; no KV or database use),
 * so every visitor shares one call per network.
 */

const CACHE_SECONDS = 300;
/** An answer DataPlug last updated longer ago than this is too old to show. */
const STALE_MS = 6 * 60 * 60 * 1000;

export type EstimateTone = 'green' | 'amber' | 'red';

export interface DeliveryEstimate {
  network: GhanaNetwork;
  tone: EstimateTone;
  /** Our wording, ready to show. */
  text: string;
  minMinutes: number | null;
  maxMinutes: number | null;
  /** live: from the provider's progress feed; record: from our own recent deliveries. */
  source: 'live' | 'record';
}

/** What DataPlug returned, for the admin card only. */
export interface ProgressSnapshot {
  network: string;
  enabled: boolean;
  statusColor: string | null;
  message: string | null;
  minMinutes: number | null;
  maxMinutes: number | null;
  updatedAt: string | null;
  fetchedAt: string;
}

const DATAPLUG_NETWORK: Record<GhanaNetwork, string> = { MTN: 'mtn', Telecel: 'telecel', AirtelTigo: 'airteltigo' };

function progressBase(env: Env): string {
  return (env.DATAPLUG_BASE_URL ?? 'https://api.dataplug.store/functions/v1').replace(/\/+$/, '');
}

/** The provider that gets this network's orders first, or null if none is on. */
export async function leadProvider(env: Env): Promise<DataProviderId | null> {
  const { dataRouting: s } = await getSettings(env);
  if (s.mode === 'legacy') return 'elitedata';
  const on = s.priority.filter((id) => s.providers[id].enabled && DATA_PROVIDERS[id].configured(env));
  // Smart mode ranks per order; DataPlug's feed is used whenever it can get orders.
  if (s.mode === 'smart' && on.includes('dataplug')) return 'dataplug';
  return on[0] ?? null;
}

/**
 * DataPlug's progress for one of its networks (mtn, mtn_express, telecel,
 * airteltigo), from the shared 5-minute cache when there is one. Null when
 * there's no key, the call fails, or the answer is unusable.
 */
export async function fetchProgress(env: Env, dpNetwork: string): Promise<ProgressSnapshot | null> {
  const key = env.DATAPLUG_PROGRESS_KEY;
  if (!key) return null;
  const cacheKey = new Request(`https://cache.profjero.internal/delivery-progress/${encodeURIComponent(dpNetwork)}`);
  const cache = typeof caches !== 'undefined' ? (caches as unknown as { default?: Cache }).default : undefined;
  if (cache) {
    const hit = await cache.match(cacheKey).catch(() => undefined);
    if (hit) return (await hit.json().catch(() => null)) as ProgressSnapshot | null;
  }
  if (subrequestsLeft() < 6) return null;
  let snap: ProgressSnapshot | null = null;
  try {
    const res = await fetch(`${progressBase(env)}/delivery-progress?network=${encodeURIComponent(dpNetwork)}`, {
      headers: { 'x-progress-key': key, Accept: 'application/json' },
      signal: AbortSignal.timeout(6000),
    });
    if (res.ok) {
      const body = (await res.json()) as { success?: boolean; data?: Record<string, unknown> };
      const d = body.data;
      if (body.success && d) {
        const est = (d.estimatedDelivery ?? {}) as { minMinutes?: unknown; maxMinutes?: unknown };
        const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 100_000 ? Math.round(v) : null);
        snap = {
          network: dpNetwork,
          enabled: d.enabled !== false,
          statusColor: typeof d.statusColor === 'string' ? d.statusColor.toLowerCase() : null,
          message: typeof d.message === 'string' ? d.message.slice(0, 300) : null,
          minMinutes: num(est.minMinutes),
          maxMinutes: num(est.maxMinutes),
          updatedAt: typeof d.updatedAt === 'string' ? d.updatedAt : null,
          fetchedAt: new Date().toISOString(),
        };
      }
      // One short line per fetch (at most every 5 minutes per network), no key or numbers.
      console.log(`[delivery progress] ${dpNetwork}: ${snap ? `enabled=${snap.enabled} colour=${snap.statusColor ?? '-'} range=${snap.minMinutes ?? '-'}-${snap.maxMinutes ?? '-'}` : `unusable answer (success=${String(body.success)})`}`);
    } else {
      console.warn(`[delivery progress] ${dpNetwork}: HTTP ${res.status}`);
    }
  } catch (err) {
    console.warn(`[delivery progress] ${dpNetwork}:`, err instanceof Error ? err.message : err);
  }
  // Failures are cached for a minute so a down feed isn't asked on every page view.
  if (cache) {
    await cache.put(cacheKey, new Response(JSON.stringify(snap), {
      headers: { 'Content-Type': 'application/json', 'Cache-Control': `max-age=${snap ? CACHE_SECONDS : 60}` },
    })).catch(() => undefined);
  }
  return snap;
}

const range = (a: number, b: number) => (a === b ? `about ${a} minutes` : `${a}–${b} minutes`);

/** Our customer wording for a progress answer. Pure, for tests. */
export function wordEstimate(network: GhanaNetwork, p: ProgressSnapshot, now = Date.now()): DeliveryEstimate | null {
  // updatedAt is when DataPlug last edited its message, not when the estimate
  // was worked out (that is live on every call), so freshness is our own fetch.
  if (p.fetchedAt && now - Date.parse(p.fetchedAt) > STALE_MS) return null;
  if (!p.enabled) {
    return { network, tone: 'red', text: `${network} deliveries are delayed right now. Orders are kept safe and delivered as soon as they can be, or refunded.`, minMinutes: null, maxMinutes: null, source: 'live' };
  }
  const tone: EstimateTone = p.statusColor === 'red' ? 'red' : p.statusColor === 'amber' || p.statusColor === 'orange' || p.statusColor === 'yellow' ? 'amber' : 'green';
  const has = p.minMinutes !== null && p.maxMinutes !== null && p.maxMinutes >= p.minMinutes;
  if (tone === 'green') {
    if (!has) return null;
    return { network, tone, text: `Usually delivered in ${range(p.minMinutes!, p.maxMinutes!)} right now.`, minMinutes: p.minMinutes, maxMinutes: p.maxMinutes, source: 'live' };
  }
  const base = tone === 'red' ? 'Deliveries are slow right now' : 'Deliveries are a little slower than usual';
  return {
    network,
    tone,
    text: has ? `${base}: usually ${range(p.minMinutes!, p.maxMinutes!)}.` : `${base}.`,
    minMinutes: has ? p.minMinutes : null,
    maxMinutes: has ? p.maxMinutes : null,
    source: 'live',
  };
}

/** From our own recent deliveries, when there's no live feed for the network's provider. */
async function fromRecord(env: Env, network: GhanaNetwork, provider: DataProviderId): Promise<DeliveryEstimate | null> {
  const { rows } = await getProviderPerformance(env);
  const row = rows.find((r) => r.provider === provider && canonicalNetwork(r.network) === network);
  if (!row || row.delivered < 10 || row.medianMinutes === null) return null;
  const m = Math.max(1, Math.round(row.medianMinutes));
  return { network, tone: 'green', text: `Usually delivered in about ${m} minute${m === 1 ? '' : 's'}.`, minMinutes: null, maxMinutes: null, source: 'record' };
}

/**
 * True only when DataPlug's own feed says it has this network switched off
 * right now (it does this overnight). Unknown (no key, feed down) is false.
 */
export async function dataplugNetworkOff(env: Env, network: GhanaNetwork, mtnNetwork?: 'mtn' | 'mtn_express'): Promise<boolean> {
  if (!env.DATAPLUG_PROGRESS_KEY) return false;
  const mtn = mtnNetwork ?? (await getSettings(env)).dataRouting.dataplugMtnNetwork;
  const snap = await fetchProgress(env, network === 'MTN' ? mtn : DATAPLUG_NETWORK[network]);
  return snap !== null && snap.enabled === false;
}

/** Providers after DataPlug, in priority order, that could take an order now. */
async function othersOn(env: Env): Promise<DataProviderId[]> {
  const { dataRouting: s } = await getSettings(env);
  const out: DataProviderId[] = [];
  for (const id of s.priority) {
    if (id === 'dataplug' || !s.providers[id].enabled || !DATA_PROVIDERS[id].configured(env)) continue;
    if ((await getProviderGuardState(env, id)).open) continue;
    out.push(id);
  }
  return out;
}

export async function deliveryEstimate(env: Env, networkInput: string): Promise<DeliveryEstimate | null> {
  const network = canonicalNetwork(networkInput);
  if (!network) return null;
  const lead = await leadProvider(env);
  if (!lead) return null;
  if (lead === 'dataplug') {
    const { dataRouting } = await getSettings(env);
    const dp = network === 'MTN' ? dataRouting.dataplugMtnNetwork : DATAPLUG_NETWORK[network];
    const snap = await fetchProgress(env, dp);
    if (snap && !snap.enabled) {
      // DataPlug is off for this network, so new orders go to the next provider:
      // use its record, or say nothing. Red only when nobody else can deliver.
      const next = (await othersOn(env))[0];
      if (next) return fromRecord(env, network, next);
      return wordEstimate(network, snap);
    }
    const live = snap ? wordEstimate(network, snap) : null;
    if (live) return live;
  }
  return fromRecord(env, network, lead);
}
