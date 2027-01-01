import {
  MAX_PROMOTIONS,
  PromotionInputSchema,
  applyPromo,
  bestSale,
  dataProfit,
  promoCovers,
  promoIsLive,
  type FeeModel,
  type Promotion,
  type PromoEffect,
  type PromoTarget,
  type PromotionInput,
  type OrderPromo,
  type PublicSale,
  type PromoBlock,
} from '@profjero/shared';
import { DomainError } from '../lib/domainError';
import { firestoreGetDoc as firestoreGet, firestoreQuery, firestoreUpdateDoc, type FirestoreWrite } from '../lib/firestore';
import { getSettings, getSettingsWithMeta, writeSettingsSection } from './settings';
import { feesFor } from './dataCost';
import type { Env } from '../types/env';

/**
 * Promotions live in the `promotions` settings section (shared settings
 * cache), so showing a sale price costs no database read. Use counts live
 * in `promoUses/{promotionId}` and `promoUses/{promotionId}__{customer}`,
 * and are added in the same database commit that marks an order paid.
 */

const USES = 'promoUses';

export type { OrderPromo };

function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return 'promo_' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The account when signed in, otherwise the phone number. */
export function promoCustomerKey(args: { customerUid?: string | null; guest?: boolean; phone?: string | null; projectId?: string }): string {
  if (!args.guest && args.customerUid) return `u_${args.customerUid}`;
  if (args.phone) return `p_${args.phone.replace(/\D/g, '')}`;
  return `j_${args.projectId ?? 'unknown'}`;
}

const usesPath = (id: string, customerKey?: string) => `${USES}/${customerKey ? `${id}__${customerKey}` : id}`;

/** Live promos from the shared cache (no database read). */
export async function livePromotions(env: Env): Promise<Promotion[]> {
  const s = await getSettings(env);
  const now = Date.now();
  return (s.promotions?.items ?? []).filter((p) => promoIsLive(p, now));
}

/** Sale price shown in catalogues: no limits checked (those are checked at checkout). */
export function saleFor(promos: Promotion[], t: PromoTarget): PublicSale | null {
  const e = bestSale(promos, t);
  if (!e || (e.discountPesewas <= 0 && e.bonusUnits <= 0)) return null;
  const p = promos.find((x) => x.id === e.promotionId);
  return { promotionId: e.promotionId, badge: e.badge ?? e.name, priceGhs: e.pricePesewas / 100, wasGhs: t.pricePesewas / 100, bonusUnits: e.bonusUnits, ...(p?.newCustomersOnly ? { newCustomersOnly: true } : {}) };
}

// ---------- Margin ----------

export interface ItemCost {
  /** What the item costs us at the provider, in GH₵ (SMS: per unit). Null when unknown. */
  costGhs: number | null;
  fees: FeeModel;
}

/** Profit in GH₵ after the gateway fee and provider costs, for a price after the promo. */
export function promoProfitGhs(t: PromoTarget, e: { pricePesewas: number; bonusUnits: number }, cost: ItemCost): number | null {
  if (cost.costGhs === null) return null;
  const totalCost = t.service === 'sms' ? cost.costGhs * ((t.units ?? 0) + e.bonusUnits) : cost.costGhs;
  const fees = t.service === 'data' ? cost.fees : { ...cost.fees, providerDepositFeePercent: 0 };
  return dataProfit({ priceGhs: e.pricePesewas / 100, providerCostGhs: totalCost, fees }).profitGhs;
}

async function smsCostPerUnit(env: Env): Promise<number | null> {
  const doc = await firestoreGet(env, 'providers', env.DEFAULT_SMS_PROVIDER_ID ?? 'sms_gw_01').catch(() => null);
  const v = doc?.data?.costPerUnitGhs;
  return typeof v === 'number' && v > 0 ? v : null;
}

/** Cost of one item, for the margin check at checkout. */
export async function itemCost(env: Env, t: PromoTarget, known: { costGhs?: number | null } = {}): Promise<ItemCost> {
  const s = await getSettings(env);
  const fees = feesFor(s, null);
  if (t.service === 'sms') return { costGhs: await smsCostPerUnit(env), fees };
  return { costGhs: known.costGhs ?? null, fees };
}

// ---------- Checkout ----------

export interface PromoQuote {
  effect: PromoEffect | null;
  /** Set when a code was given but can't be used: the reason, for the customer. */
  codeError: string | null;
}

async function usesOf(env: Env, id: string, customerKey: string): Promise<{ total: number; mine: number }> {
  const [t, m] = await Promise.all([firestoreGet(env, USES, id), firestoreGet(env, USES, `${id}__${customerKey}`)]);
  return { total: Number(t?.data?.count ?? 0), mine: Number(m?.data?.count ?? 0) };
}

async function isNewCustomer(env: Env, who: { customerUid?: string | null; guest?: boolean; phone?: string | null; projectId: string }): Promise<boolean> {
  const checks: Promise<unknown[]>[] = [];
  if (!who.guest && who.projectId) {
    checks.push(firestoreQuery(env, 'dataOrders', [{ field: 'projectId', op: 'EQUAL', value: who.projectId }, { field: 'paymentStatus', op: 'EQUAL', value: 'paid' }], { limit: 1 }));
    checks.push(firestoreQuery(env, 'checkerOrders', [{ field: 'projectId', op: 'EQUAL', value: who.projectId }, { field: 'paymentStatus', op: 'EQUAL', value: 'paid' }], { limit: 1 }));
    checks.push(firestoreQuery(env, 'payments', [{ field: 'projectId', op: 'EQUAL', value: who.projectId }, { field: 'status', op: 'EQUAL', value: 'success' }], { limit: 1 }));
  } else if (who.phone) {
    checks.push(firestoreQuery(env, 'dataOrders', [{ field: 'recipientNumber', op: 'EQUAL', value: who.phone }, { field: 'paymentStatus', op: 'EQUAL', value: 'paid' }], { limit: 1 }));
  }
  const found = await Promise.all(checks);
  return found.every((r) => r.length === 0);
}

export interface PromoLossStatus {
  promotionId: string | null;
  name: string | null;
  service: string | null;
  priceGhs: number | null;
  profitGhs: number | null;
  lastAt: string | null;
}

export async function getPromoLossStatus(env: Env): Promise<PromoLossStatus> {
  const d = (await firestoreGet(env, 'systemStatus', 'promoLoss'))?.data ?? {};
  return {
    promotionId: (d.promotionId as string) ?? null,
    name: (d.name as string) ?? null,
    service: (d.service as string) ?? null,
    priceGhs: d.priceGhs === undefined ? null : Number(d.priceGhs),
    profitGhs: d.profitGhs === undefined ? null : Number(d.profitGhs),
    lastAt: (d.lastAt as string) ?? null,
  };
}

/** Recorded for the admin bell (at most one write per isolate per 10 minutes). */
let lossNotedAt = 0;
async function alertLoss(env: Env, p: Promotion, t: PromoTarget, profit: number): Promise<void> {
  if (Date.now() - lossNotedAt < 10 * 60_000) return;
  lossNotedAt = Date.now();
  await firestoreUpdateDoc(env, 'systemStatus', 'promoLoss', {
    promotionId: p.id,
    name: p.name,
    service: t.service,
    priceGhs: t.pricePesewas / 100,
    profitGhs: Math.round(profit * 100) / 100,
    lastAt: new Date().toISOString(),
  }).catch((err) => console.error('[promotions] could not record the loss alert:', err));
}

/**
 * Which live sales a signed-in customer can't have, and why, so our pages
 * show the normal price with a label instead of an offer checkout would
 * refuse. Same rules as checkout (new customers only, per-customer and total
 * limits). About 2 reads per live sale, plus up to 3 queries once when an
 * offer is for new customers only; kept for 30 seconds per customer, and
 * forgotten as soon as this server counts one of their uses.
 */
const standingMemo = new Map<string, { at: number; projectKey: string; value: Record<string, PromoBlock> }>();
export function resetPromoStanding(): void {
  standingMemo.clear();
}
export async function promoStanding(env: Env, who: { customerUid: string; projectId: string }): Promise<Record<string, PromoBlock>> {
  const sales = (await livePromotions(env)).filter((p) => p.kind === 'sale');
  if (sales.length === 0) return {};
  const customerKey = promoCustomerKey({ customerUid: who.customerUid, projectId: who.projectId });
  const projectKey = promoCustomerKey({ projectId: who.projectId });
  const key = `${customerKey}|${sales.map((p) => `${p.id}:${p.updatedAt}`).join(',')}`;
  const hit = standingMemo.get(key);
  if (hit && Date.now() - hit.at < 30_000) return hit.value;
  const out: Record<string, PromoBlock> = {};
  let isNew: boolean | null = null;
  for (const p of sales) {
    // SMS top-ups count uses per account (project), data and checkers per person: same keys as checkout.
    const uses = await usesOf(env, p.id, p.service === 'sms' ? projectKey : customerKey);
    const mine = p.service === 'all' ? Math.max(uses.mine, (await usesOf(env, p.id, projectKey)).mine) : uses.mine;
    if (p.maxUses !== null && uses.total >= p.maxUses) { out[p.id] = 'used_up'; continue; }
    if (mine >= p.perCustomer) { out[p.id] = 'limit_reached'; continue; }
    if (p.newCustomersOnly) {
      isNew ??= await isNewCustomer(env, { customerUid: who.customerUid, projectId: who.projectId });
      if (!isNew) out[p.id] = 'new_customers_only';
    }
  }
  if (standingMemo.size > 2000) standingMemo.clear();
  standingMemo.set(key, { at: Date.now(), projectKey, value: out });
  return out;
}

/**
 * The price a checkout charges: the best sale, or the code if it's cheaper.
 * Checks dates, scope, API use, minimum, total and per-customer limits, new
 * customers and the margin. Never trusts a price from the browser.
 */
export async function quoteCheckout(
  env: Env,
  t: PromoTarget,
  who: { customerUid?: string | null; guest?: boolean; phone?: string | null; projectId: string },
  opts: { code?: string | null; costGhs?: number | null } = {},
): Promise<PromoQuote & { customerKey: string }> {
  const customerKey = promoCustomerKey(who);
  const promos = await livePromotions(env);
  const code = opts.code?.trim().toUpperCase() || null;
  if (promos.length === 0) return { effect: null, codeError: code ? "That code isn't valid." : null, customerKey };

  let codeError: string | null = null;
  const candidates: Promotion[] = [];
  if (code) {
    const p = promos.find((x) => x.kind === 'code' && x.code === code);
    if (!p) codeError = "That code isn't valid.";
    else if (!promoCovers(p, t)) {
      codeError = t.viaApi && !p.applyToApi ? "That code can't be used through the API." : t.pricePesewas < Math.round(p.minPurchaseGhs * 100) ? `That code needs a purchase of at least GH₵${p.minPurchaseGhs.toFixed(2)}.` : "That code doesn't apply to this purchase.";
    } else candidates.push(p);
  }
  candidates.push(...promos.filter((p) => p.kind === 'sale' && promoCovers(p, t)));
  if (candidates.length === 0) return { effect: null, codeError, customerKey };

  let cost: ItemCost | null = null;
  /** Why this promo can't be used by this customer on this item (null: it can). */
  const blocker = async (p: Promotion, e: PromoEffect): Promise<string | null> => {
    const uses = await usesOf(env, p.id, customerKey);
    if (p.maxUses !== null && uses.total >= p.maxUses) return 'That code has been used up.';
    if (uses.mine >= p.perCustomer) return "You've already used this offer the maximum number of times.";
    if (p.newCustomersOnly && !(await isNewCustomer(env, who))) return 'That code is for new customers only.';
    if (!p.allowLoss) {
      cost ??= await itemCost(env, t, { costGhs: opts.costGhs });
      const profit = promoProfitGhs(t, e, cost);
      if (profit !== null && profit < 0) {
        await alertLoss(env, p, t, profit);
        return "That code can't be used on this purchase right now.";
      }
    }
    return null;
  };
  const useful = (e: PromoEffect) => e.discountPesewas > 0 || e.bonusUnits > 0;

  // The typed code first, so the customer hears the real reason it fails.
  let codeEffect: PromoEffect | null = null;
  const codePromo = candidates.find((p) => p.kind === 'code') ?? null;
  if (codePromo) {
    const e = applyPromo(codePromo, t);
    if (!useful(e)) codeError = "That code doesn't apply to this purchase.";
    else {
      codeError = await blocker(codePromo, e);
      if (!codeError) codeEffect = e;
    }
  }

  // Then the best sale the customer can have; the code wins only if cheaper.
  const sales = candidates
    .filter((p) => p.kind === 'sale')
    .map((p) => ({ p, e: applyPromo(p, t) }))
    .filter((x) => useful(x.e))
    .sort((a, b) => a.e.pricePesewas - b.e.pricePesewas || b.e.bonusUnits - a.e.bonusUnits);
  for (const { p, e } of sales) {
    if (codeEffect && (codeEffect.pricePesewas < e.pricePesewas || (codeEffect.pricePesewas === e.pricePesewas && codeEffect.bonusUnits >= e.bonusUnits))) break;
    if (await blocker(p, e)) continue;
    const note = codeEffect ? 'Your code gives a smaller discount than the current offer, so the offer is used.' : codeError;
    return { effect: e, codeError: note, customerKey };
  }
  return { effect: codeEffect, codeError, customerKey };
}

/**
 * The buyer's screen showed `expected`; the server worked out `actual`. Any
 * difference stops the checkout before payment (a sale that ended, a limit
 * reached, a price change), so what is charged always matches what was shown.
 */
export function assertShownPrice(expected: number | undefined | null, actual: number): void {
  if (expected === undefined || expected === null || expected === actual) return;
  throw new DomainError(
    `The price of this item is now GH₵${(actual / 100).toFixed(2)}${expected > actual ? '' : ` (you were shown GH₵${(expected / 100).toFixed(2)})`}. Nothing was charged. Check the price and tap Pay again.`,
    409,
    'price_changed',
  );
}

/** A typed code that can't be used stops the checkout with the reason (no surprise full price). */
export function rejectBadCode(code: string | null | undefined, q: PromoQuote): void {
  if (!code?.trim() || !q.codeError) return;
  if (q.effect && q.effect.code === null && q.codeError.startsWith('Your code gives a smaller discount')) return;
  throw new DomainError(q.codeError, 400, 'promo_code');
}

export function toOrderPromo(e: PromoEffect, fullPricePesewas: number, customerKey: string): OrderPromo {
  return { promotionId: e.promotionId, name: e.name, code: e.code, badge: e.badge, fullPricePesewas, discountPesewas: e.discountPesewas, bonusUnits: e.bonusUnits, customerKey };
}

/** Use-count writes to put in the commit that marks the order paid (no extra request). */
export function promoUseWrites(promo: OrderPromo | null | undefined): FirestoreWrite[] {
  if (!promo?.promotionId) return [];
  // Their standing may change with this use (limit reached, no longer new).
  for (const [k, v] of standingMemo) if (k.startsWith(`${promo.customerKey}|`) || v.projectKey === promo.customerKey) standingMemo.delete(k);
  const now = new Date().toISOString();
  return [
    { path: usesPath(promo.promotionId), fields: { promotionId: promo.promotionId, updatedAt: now }, increments: { count: 1, discountPesewas: promo.discountPesewas } },
    { path: usesPath(promo.promotionId, promo.customerKey), fields: { promotionId: promo.promotionId, updatedAt: now }, increments: { count: 1 } },
  ];
}

export function parseOrderPromo(raw: unknown): OrderPromo | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.promotionId !== 'string') return null;
  return {
    promotionId: r.promotionId,
    name: String(r.name ?? ''),
    code: typeof r.code === 'string' ? r.code : null,
    badge: typeof r.badge === 'string' ? r.badge : null,
    fullPricePesewas: Number(r.fullPricePesewas ?? 0),
    discountPesewas: Number(r.discountPesewas ?? 0),
    bonusUnits: Number(r.bonusUnits ?? 0),
    customerKey: String(r.customerKey ?? ''),
  };
}

// ---------- Admin ----------

export async function listPromotions(env: Env) {
  const { settings } = await getSettingsWithMeta(env, { fresh: true });
  const now = Date.now();
  const items = [...settings.promotions.items].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const uses = await Promise.all(items.map((p) => firestoreGet(env, USES, p.id).catch(() => null)));
  return items.map((p, i) => ({
    ...p,
    status: !p.active ? 'off' : Date.parse(p.startsAt) > now ? 'scheduled' : p.endsAt && Date.parse(p.endsAt) <= now ? 'ended' : 'live',
    uses: Number(uses[i]?.data?.count ?? 0),
    discountGivenGhs: Number(uses[i]?.data?.discountPesewas ?? 0) / 100,
  }));
}

function fromInput(i: ReturnType<typeof PromotionInputSchema.parse>) {
  return {
    name: i.name,
    kind: i.kind,
    code: i.kind === 'code' ? (i.code ?? null) : null,
    badge: i.badge || null,
    discountType: i.discountType,
    value: i.value,
    service: i.service,
    networks: i.service === 'data' ? [...new Set(i.networks)] : [],
    bundleIds: i.service === 'data' ? [...new Set(i.bundleIds)] : [],
    startsAt: new Date(i.startsAt).toISOString(),
    endsAt: i.endsAt ? new Date(i.endsAt).toISOString() : null,
    maxUses: i.maxUses ?? null,
    perCustomer: i.perCustomer,
    minPurchaseGhs: i.minPurchaseGhs,
    newCustomersOnly: i.newCustomersOnly,
    applyToApi: i.applyToApi,
    allowLoss: i.allowLoss,
    active: i.active,
  };
}

/** Loss check: the items a promo covers that would sell below cost. */
export type MarginRow = { item: string; service: 'data' | 'checkers' | 'sms'; priceGhs: number; promoPriceGhs: number; bonusUnits: number; profitGhs: number | null };

export async function promoMargins(env: Env, p: Pick<Promotion, 'discountType' | 'value' | 'service' | 'networks' | 'bundleIds' | 'minPurchaseGhs'>): Promise<MarginRow[]> {
  const fake: Promotion = { ...(p as Promotion), id: 'check', name: 'check', kind: 'sale', code: null, badge: null, startsAt: new Date(0).toISOString(), endsAt: null, maxUses: null, perCustomer: 1, newCustomersOnly: false, applyToApi: true, allowLoss: false, active: true, createdAt: '', createdBy: '', updatedAt: '' };
  const rows: MarginRow[] = [];
  const s = await getSettings(env);
  const fees = feesFor(s, null);
  const add = (item: string, t: PromoTarget, costGhs: number | null) => {
    if (!promoCovers(fake, t)) return;
    const e = applyPromo(fake, t);
    rows.push({ item, service: t.service, priceGhs: t.pricePesewas / 100, promoPriceGhs: e.pricePesewas / 100, bonusUnits: e.bonusUnits, profitGhs: promoProfitGhs(t, e, { costGhs, fees }) });
  };
  if (p.service === 'all' || p.service === 'data') {
    const { listAllBundles } = await import('../repositories/dataBundles');
    for (const b of (await listAllBundles(env)).filter((x) => x.active && x.availableToCustomers)) {
      add(b.label, { service: 'data', pricePesewas: Math.round(b.sellPriceGhs * 100), network: b.network, bundleId: b.id }, b.providerCostGhs);
    }
  }
  if (p.service === 'all' || p.service === 'checkers') {
    for (const x of await checkerPrices(env)) {
      add(`${x.name} results checker`, { service: 'checkers', pricePesewas: Math.round(x.priceGhs * 100) }, x.costGhs);
    }
  }
  if (p.service === 'all' || p.service === 'sms') {
    const { listPackagesForService } = await import('../repositories/pricing');
    const cpu = await smsCostPerUnit(env);
    for (const pkg of (await listPackagesForService(env, 'sms')).filter((x) => x.active)) {
      add(`SMS ${pkg.name} (${pkg.units} units)`, { service: 'sms', pricePesewas: Math.round(pkg.priceGhs * 100), units: pkg.units }, cpu);
    }
  }
  return rows;
}

async function checkMargins(env: Env, p: ReturnType<typeof fromInput>): Promise<void> {
  if (p.allowLoss) return;
  const losing = (await promoMargins(env, p)).filter((r) => r.profitGhs !== null && r.profitGhs < 0);
  if (losing.length) {
    const list = losing.slice(0, 5).map((r) => `${r.item} (GH₵${r.profitGhs!.toFixed(2)})`).join(', ');
    throw new DomainError(`This promotion sells below cost on ${losing.length} item(s): ${list}. Lower the discount, narrow it, or tick "Allow loss-leader".`, 422, 'below_cost');
  }
}

/** Our checker prices with iDataGH's cost (cached supplier info). */
export async function checkerPrices(env: Env): Promise<{ exam: 'bece' | 'wassce'; name: string; priceGhs: number; costGhs: number | null }[]> {
  const { checkers } = await getSettings(env);
  const { supplierCheckerInfo } = await import('./vasSupplier');
  const info = await supplierCheckerInfo(env).catch(() => null);
  return (['bece', 'wassce'] as const)
    .filter((e) => checkers.products[e].priceGhs !== null)
    .map((e) => ({ exam: e, name: e.toUpperCase(), priceGhs: checkers.products[e].priceGhs!, costGhs: info?.items.find((i) => i.exam === e)?.costGhs ?? null }));
}

async function save(env: Env, items: Promotion[], actor: string) {
  await writeSettingsSection(env, 'promotions', { items }, actor);
}

function ensureUniqueCode(items: Promotion[], code: string | null, exceptId?: string) {
  if (!code) return;
  const clash = items.find((x) => x.id !== exceptId && x.code === code && x.active && (!x.endsAt || Date.parse(x.endsAt) > Date.now()));
  if (clash) throw new DomainError(`The code ${code} is already used by "${clash.name}".`, 409, 'code_taken');
}

export async function createPromotion(env: Env, raw: PromotionInput, actor: string): Promise<Promotion> {
  const input = fromInput(PromotionInputSchema.parse(raw));
  const { settings } = await getSettingsWithMeta(env, { fresh: true });
  const items = settings.promotions.items;
  ensureUniqueCode(items, input.code);
  await checkMargins(env, input);
  const now = new Date().toISOString();
  const p: Promotion = { id: newId(), ...input, createdAt: now, createdBy: actor, updatedAt: now };
  let next = [...items, p];
  if (next.length > MAX_PROMOTIONS) {
    const ended = next.filter((x) => !promoIsLive(x) && Date.parse(x.startsAt) <= Date.now()).sort((a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt));
    const drop = new Set(ended.slice(0, next.length - MAX_PROMOTIONS).map((x) => x.id));
    next = next.filter((x) => !drop.has(x.id));
    if (next.length > MAX_PROMOTIONS) throw new DomainError(`There are already ${MAX_PROMOTIONS} promotions. End some first.`, 409, 'too_many');
  }
  await save(env, next, actor);
  return p;
}

export async function updatePromotion(env: Env, id: string, raw: PromotionInput, actor: string): Promise<Promotion> {
  const input = fromInput(PromotionInputSchema.parse(raw));
  const { settings } = await getSettingsWithMeta(env, { fresh: true });
  const items = settings.promotions.items;
  const cur = items.find((x) => x.id === id);
  if (!cur) throw new DomainError('Promotion not found.', 404);
  ensureUniqueCode(items, input.code, id);
  await checkMargins(env, input);
  const p: Promotion = { ...cur, ...input, updatedAt: new Date().toISOString() };
  await save(env, items.map((x) => (x.id === id ? p : x)), actor);
  return p;
}

export async function endPromotion(env: Env, id: string, actor: string): Promise<Promotion> {
  const { settings } = await getSettingsWithMeta(env, { fresh: true });
  const cur = settings.promotions.items.find((x) => x.id === id);
  if (!cur) throw new DomainError('Promotion not found.', 404);
  const now = new Date().toISOString();
  const p: Promotion = { ...cur, endsAt: cur.endsAt && Date.parse(cur.endsAt) < Date.now() ? cur.endsAt : now, updatedAt: now };
  await save(env, settings.promotions.items.map((x) => (x.id === id ? p : x)), actor);
  return p;
}

/** Sales and profit of each promo (orders that used it), for Reports. */
export async function promoReport(env: Env, id: string) {
  const [data, checkers, payments] = await Promise.all([
    firestoreQuery(env, 'dataOrders', [{ field: 'promoId', op: 'EQUAL', value: id }], { limit: 1000 }),
    firestoreQuery(env, 'checkerOrders', [{ field: 'promoId', op: 'EQUAL', value: id }], { limit: 1000 }),
    firestoreQuery(env, 'payments', [{ field: 'promoId', op: 'EQUAL', value: id }], { limit: 1000 }),
  ]);
  const s = await getSettings(env);
  const fees = feesFor(s, null);
  const cpu = await smsCostPerUnit(env);
  let uses = 0;
  let sales = 0;
  let discount = 0;
  let profit = 0;
  let profitKnown = true;
  for (const d of data) {
    if (d.data.paymentStatus !== 'paid' || d.data.orderStatus === 'refunded') continue;
    uses += 1;
    const price = Number(d.data.amountPesewas ?? 0) / 100;
    sales += price;
    discount += Number((d.data.promo as Record<string, unknown>)?.discountPesewas ?? 0) / 100;
    const cost = Number(d.data.actualCostGhs ?? d.data.routedCostGhs ?? d.data.providerCostGhs ?? 0);
    profit += dataProfit({ priceGhs: price, providerCostGhs: cost, fees, chargedPesewas: Number(d.data.chargePesewas ?? d.data.amountPesewas ?? 0) }).profitGhs;
  }
  for (const d of checkers) {
    if (d.data.paymentStatus !== 'paid' || d.data.status === 'refunded') continue;
    uses += 1;
    const price = Number(d.data.amountPesewas ?? 0) / 100;
    sales += price;
    discount += Number((d.data.promo as Record<string, unknown>)?.discountPesewas ?? 0) / 100;
    const cost = Number(d.data.costGhs ?? 0);
    profit += dataProfit({ priceGhs: price, providerCostGhs: cost, fees: { ...fees, providerDepositFeePercent: 0 }, chargedPesewas: Number(d.data.chargePesewas ?? d.data.amountPesewas ?? 0) }).profitGhs;
  }
  for (const d of payments) {
    if (d.data.status !== 'success') continue;
    uses += 1;
    const price = Number(d.data.amountPesewas ?? 0) / 100;
    sales += price;
    discount += Number((d.data.promo as Record<string, unknown>)?.discountPesewas ?? 0) / 100;
    if (cpu === null) profitKnown = false;
    else {
      const units = Number(d.data.units ?? 0);
      profit += dataProfit({ priceGhs: price, providerCostGhs: cpu * units, fees: { ...fees, providerDepositFeePercent: 0 }, chargedPesewas: Number(d.data.chargePesewas ?? d.data.amountPesewas ?? 0) }).profitGhs;
    }
  }
  const r2 = (n: number) => Math.round(n * 100) / 100;
  return { uses, salesGhs: r2(sales), discountGivenGhs: r2(discount), profitGhs: profitKnown ? r2(profit) : null };
}
