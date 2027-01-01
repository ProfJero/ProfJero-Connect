import { applyPromo, gatewayAmountPesewas, promoCovers, type Promotion } from '@profjero/shared';
import type { Env } from '../types/env';
import { firestoreQuery } from '../lib/firestore';
import { getSettings } from './settings';

/**
 * One-off, read-only report for the 1 January 2027 incident, written to the
 * Worker log (order references and amounts only: no phone numbers, names or
 * emails). Runs once (a KV flag), from the 15-minute job.
 *
 * 1. Orders sent past DataPlug because of its progress-feed "enabled" flag
 *    (night routing, live from 30 Dec 00:06 UTC), and the extra cost.
 * 2. Paid orders that an automatic sale covered but that were charged the
 *    full price, and how much each customer overpaid.
 */
const FLAG = 'incident:2027-01-01:report:v1';
const NIGHT_ROUTING_LIVE = '2026-12-30T00:06:00.000Z';

type Row = Record<string, unknown>;
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const ghs = (p: number) => (p / 100).toFixed(2);

export interface NightRow { ref: string; chosen: string; chosenCostGhs: number | null; dataplugCostGhs: number | null; extraGhs: number | null }
export interface PromoRow { ref: string; service: 'data' | 'checkers'; guest: boolean; promoId: string; paidPesewas: number; shouldPayPesewas: number; overpaidPesewas: number; itemPricePesewas: number; promoItemPesewas: number }

/** Night-routing orders. Pure, for tests. */
export function nightRoutedOrders(orders: Row[]): NightRow[] {
  const out: NightRow[] = [];
  for (const o of orders) {
    const routing = o.routing as { chosen?: string; candidates?: { provider: string; reason?: string; costGhs?: number | null; eligible?: boolean }[] } | undefined;
    const cands = routing?.candidates ?? [];
    const dp = cands.find((c) => c.provider === 'dataplug');
    if (!dp || !/switched off right now|while DataPlug is off/i.test(dp.reason ?? '')) continue;
    const chosen = routing?.chosen ?? String(o.provider ?? '');
    if (!chosen || chosen === 'dataplug') continue;
    const chosenCost = num(o.actualCostGhs) ?? num(o.routedCostGhs) ?? num(cands.find((c) => c.provider === chosen)?.costGhs);
    const dpCost = num(dp.costGhs);
    out.push({ ref: String(o.ref ?? o.id), chosen, chosenCostGhs: chosenCost, dataplugCostGhs: dpCost, extraGhs: chosenCost !== null && dpCost !== null ? Math.round((chosenCost - dpCost) * 100) / 100 : null });
  }
  return out;
}

/** Paid orders a sale covered but charged in full. Pure, for tests. */
export function overchargedOrders(orders: Row[], service: 'data' | 'checkers', promos: Promotion[], serviceChargePercent: number): PromoRow[] {
  const out: PromoRow[] = [];
  for (const o of orders) {
    if (o.paymentStatus !== 'paid' && o.paymentStatus !== 'refunded') continue;
    if (o.promo || o.promoId) continue;
    const item = num(o.amountPesewas) ?? Math.round((num(o.sellPriceGhs) ?? num(o.priceGhs) ?? 0) * 100);
    if (item <= 0) continue;
    const at = Date.parse(String(o.createdAt ?? ''));
    const t = { service, pricePesewas: item, network: typeof o.network === 'string' ? o.network : undefined, bundleId: typeof o.bundleId === 'string' ? o.bundleId : undefined };
    let best: { p: Promotion; price: number } | null = null;
    for (const p of promos) {
      if (p.kind !== 'sale' || !promoCovers(p, t, at)) continue;
      const price = applyPromo(p, t).pricePesewas;
      if (price < item && (!best || price < best.price)) best = { p, price };
    }
    if (!best) continue;
    const paid = num(o.chargePesewas) ?? gatewayAmountPesewas(item, serviceChargePercent);
    const should = gatewayAmountPesewas(best.price, serviceChargePercent);
    out.push({ ref: String(o.ref ?? o.id), service, guest: o.guest === true, promoId: best.p.id, paidPesewas: paid, shouldPayPesewas: should, overpaidPesewas: paid - should, itemPricePesewas: item, promoItemPesewas: best.price });
  }
  return out;
}

export async function runIncidentReportOnce(env: Env): Promise<void> {
  if (!env.CACHE) return;
  if (await env.CACHE.get(FLAG).catch(() => 'error')) return;
  await env.CACHE.put(FLAG, new Date().toISOString(), { expirationTtl: 60 * 60 * 24 * 90 }).catch(() => undefined);

  const s = await getSettings(env);
  const promos = (s.promotions?.items ?? []) as Promotion[];
  for (const p of promos) {
    console.log(`[incident] promotion ${p.id} "${p.name}" kind=${p.kind} service=${p.service} ${p.discountType}=${p.value} active=${p.active} from=${p.startsAt} to=${p.endsAt ?? 'open'} perCustomer=${p.perCustomer} newOnly=${p.newCustomersOnly} allowLoss=${p.allowLoss} api=${p.applyToApi}`);
  }
  const since = promos.filter((p) => p.kind === 'sale').map((p) => p.startsAt).sort()[0];
  const from = [NIGHT_ROUTING_LIVE, since].filter(Boolean).sort()[0]!;
  const range = [{ field: 'createdAt', op: 'GREATER_THAN_OR_EQUAL' as const, value: from }];
  const [data, checkers] = await Promise.all([
    firestoreQuery(env, 'dataOrders', range, { limit: 1000 }),
    firestoreQuery(env, 'checkerOrders', range, { limit: 1000 }).catch(() => []),
  ]);
  const dataRows: Row[] = data.map((d) => ({ id: d.id, ...d.data }));
  const checkerRows: Row[] = checkers.map((d) => ({ id: d.id, ...d.data }));

  const night = nightRoutedOrders(dataRows.filter((o) => String(o.createdAt) >= NIGHT_ROUTING_LIVE));
  const extra = night.reduce((a, r) => a + (r.extraGhs ?? 0), 0);
  console.log(`[incident] night routing: ${night.length} order(s) sent past DataPlug since ${NIGHT_ROUTING_LIVE}; extra cost GH₵${extra.toFixed(2)} (data orders scanned: ${dataRows.length})`);
  for (const r of night) console.log(`[incident] night ${r.ref} went to ${r.chosen} cost=${r.chosenCostGhs ?? '?'} dataplug=${r.dataplugCostGhs ?? '?'} extra=${r.extraGhs ?? '?'}`);

  const pct = s.payments.serviceChargePercent;
  const over = [...overchargedOrders(dataRows, 'data', promos, pct), ...overchargedOrders(checkerRows, 'checkers', promos, pct)];
  const total = over.reduce((a, r) => a + r.overpaidPesewas, 0);
  console.log(`[incident] sale not applied: ${over.length} paid order(s); customers overpaid GH₵${ghs(total)} in total`);
  for (const r of over) {
    console.log(`[incident] overpaid ${r.ref} ${r.service} ${r.guest ? 'guest' : 'member'} promo=${r.promoId} item ${ghs(r.itemPricePesewas)}→${ghs(r.promoItemPesewas)} paid=${ghs(r.paidPesewas)} should=${ghs(r.shouldPayPesewas)} over=${ghs(r.overpaidPesewas)}`);
  }
}
