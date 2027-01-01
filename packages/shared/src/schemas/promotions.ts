import { z } from 'zod';

/**
 * Promotions: automatic sale prices and promo codes, set in admin →
 * Promotions. Stored in the `promotions` settings section and served from
 * the shared settings cache, so showing a sale price costs no database
 * read per page view. The server always works out the price itself; the
 * browser only says which bundle, number and code.
 */
export const PROMO_KINDS = ['sale', 'code'] as const;
export type PromoKind = (typeof PROMO_KINDS)[number];
export const PROMO_DISCOUNTS = ['percent', 'fixed', 'bonus_units'] as const;
export type PromoDiscount = (typeof PROMO_DISCOUNTS)[number];
export const PROMO_SERVICES = ['all', 'data', 'checkers', 'sms'] as const;
export type PromoService = (typeof PROMO_SERVICES)[number];
export const PROMO_NETWORKS = ['MTN', 'TELECEL', 'AIRTELTIGO'] as const;
export const MAX_PROMOTIONS = 50;
export const DEFAULT_PER_CUSTOMER_LIMIT = 5;

const iso = z.string().refine((v) => !Number.isNaN(Date.parse(v)), 'Enter a valid date and time.');

/** Letters, digits and dashes; stored in capitals so codes aren't case-sensitive. */
export const PromoCodeSchema = z
  .string()
  .trim()
  .min(3, 'Codes have at least 3 characters.')
  .max(24)
  .regex(/^[A-Za-z0-9-]+$/, 'Use letters, digits and dashes only.')
  .transform((v) => v.toUpperCase());

export const PromotionInputSchema = z
  .object({
    name: z.string().trim().min(1, 'Enter a name.').max(60),
    kind: z.enum(PROMO_KINDS),
    code: PromoCodeSchema.nullable().optional(),
    /** Shown next to the price, e.g. "Christmas offer". */
    badge: z.string().trim().max(24).nullable().optional(),
    discountType: z.enum(PROMO_DISCOUNTS),
    /** Percent (1–90), GH₵ off, or bonus SMS units. */
    value: z.number().positive().max(100_000),
    service: z.enum(PROMO_SERVICES),
    networks: z.array(z.enum(PROMO_NETWORKS)).max(3).default([]),
    bundleIds: z.array(z.string().min(1).max(100)).max(100).default([]),
    startsAt: iso,
    endsAt: iso.nullable().optional(),
    /** Total uses across everyone; null = no limit. */
    maxUses: z.number().int().positive().max(1_000_000).nullable().optional(),
    /** Uses per customer (the account when signed in, otherwise the phone number). */
    perCustomer: z.number().int().positive().max(1000).default(DEFAULT_PER_CUSTOMER_LIMIT),
    minPurchaseGhs: z.number().min(0).max(100_000).default(0),
    newCustomersOnly: z.boolean().default(false),
    /** Off by default, so resellers can't bulk-buy at promo prices through the API. */
    applyToApi: z.boolean().default(false),
    /** Allow a price below cost. Without it, a promo that would lose money isn't saved or applied. */
    allowLoss: z.boolean().default(false),
    active: z.boolean().default(true),
  })
  .superRefine((p, ctx) => {
    if (p.kind === 'code' && !p.code) ctx.addIssue({ code: 'custom', path: ['code'], message: 'Enter the code customers type.' });
    if (p.discountType === 'percent' && p.value > 90) ctx.addIssue({ code: 'custom', path: ['value'], message: 'A percentage discount can be at most 90%.' });
    if (p.discountType === 'bonus_units' && p.service !== 'sms') {
      ctx.addIssue({ code: 'custom', path: ['discountType'], message: 'Bonus units only apply to SMS top-ups.' });
    }
    if (p.discountType === 'bonus_units' && !Number.isInteger(p.value)) ctx.addIssue({ code: 'custom', path: ['value'], message: 'Bonus units are whole numbers.' });
    if (p.endsAt && Date.parse(p.endsAt) <= Date.parse(p.startsAt)) ctx.addIssue({ code: 'custom', path: ['endsAt'], message: 'The end must be after the start.' });
    if ((p.networks.length || p.bundleIds.length) && p.service !== 'data') {
      ctx.addIssue({ code: 'custom', path: ['service'], message: 'Networks and bundles only apply to data bundles.' });
    }
  });
export type PromotionInput = z.input<typeof PromotionInputSchema>;

export const PromotionSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(PROMO_KINDS),
  code: z.string().nullable(),
  badge: z.string().nullable(),
  discountType: z.enum(PROMO_DISCOUNTS),
  value: z.number(),
  service: z.enum(PROMO_SERVICES),
  networks: z.array(z.string()),
  bundleIds: z.array(z.string()),
  startsAt: z.string(),
  endsAt: z.string().nullable(),
  maxUses: z.number().nullable(),
  perCustomer: z.number(),
  minPurchaseGhs: z.number(),
  newCustomersOnly: z.boolean(),
  applyToApi: z.boolean(),
  allowLoss: z.boolean(),
  active: z.boolean(),
  createdAt: z.string(),
  createdBy: z.string(),
  updatedAt: z.string(),
});
export type Promotion = z.infer<typeof PromotionSchema>;

export const PromotionSettingsSchema = z.object({ items: z.array(PromotionSchema).max(MAX_PROMOTIONS) });
export type PromotionSettings = z.infer<typeof PromotionSettingsSchema>;
export const DEFAULT_PROMOTION_SETTINGS: PromotionSettings = { items: [] };

/** The item a price is being worked out for. */
export interface PromoTarget {
  service: 'data' | 'checkers' | 'sms';
  /** Full price in pesewas, before any promo. */
  pricePesewas: number;
  /** Units bought (SMS only). */
  units?: number;
  network?: string;
  bundleId?: string;
  viaApi?: boolean;
}

/** What a promo does to one item. */
export interface PromoEffect {
  promotionId: string;
  name: string;
  badge: string | null;
  code: string | null;
  /** Price after the promo, in pesewas (never below GH₵1). */
  pricePesewas: number;
  discountPesewas: number;
  bonusUnits: number;
}

export function promoIsLive(p: Promotion, now = Date.now()): boolean {
  return p.active && Date.parse(p.startsAt) <= now && (!p.endsAt || Date.parse(p.endsAt) > now);
}

/** Does this promo cover this item? (dates, scope, API, minimum; not use limits) */
export function promoCovers(p: Promotion, t: PromoTarget, now = Date.now()): boolean {
  if (!promoIsLive(p, now)) return false;
  if (t.viaApi && !p.applyToApi) return false;
  if (p.service !== 'all' && p.service !== t.service) return false;
  if (p.discountType === 'bonus_units' && t.service !== 'sms') return false;
  if (p.networks.length && (!t.network || !p.networks.includes(t.network.toUpperCase()))) return false;
  if (p.bundleIds.length && (!t.bundleId || !p.bundleIds.includes(t.bundleId))) return false;
  if (t.pricePesewas < Math.round(p.minPurchaseGhs * 100)) return false;
  return true;
}

/** The price after one promo. Floors at GH₵1 so a checkout can always be paid. */
export function applyPromo(p: Promotion, t: PromoTarget): PromoEffect {
  let price = t.pricePesewas;
  let bonusUnits = 0;
  if (p.discountType === 'percent') price = Math.round(t.pricePesewas * (1 - p.value / 100));
  else if (p.discountType === 'fixed') price = t.pricePesewas - Math.round(p.value * 100);
  else bonusUnits = Math.floor(p.value);
  price = Math.max(Math.min(100, t.pricePesewas), price);
  return { promotionId: p.id, name: p.name, badge: p.badge, code: p.code, pricePesewas: price, discountPesewas: t.pricePesewas - price, bonusUnits };
}

/**
 * The best automatic sale for an item, or null. When several cover it, the
 * lowest price wins; for SMS bonus units, the most units.
 */
export function bestSale(promos: Promotion[], t: PromoTarget, now = Date.now()): PromoEffect | null {
  let best: PromoEffect | null = null;
  for (const p of promos) {
    if (p.kind !== 'sale' || !promoCovers(p, t, now)) continue;
    const e = applyPromo(p, t);
    if (!best || e.pricePesewas < best.pricePesewas || (e.pricePesewas === best.pricePesewas && e.bonusUnits > best.bonusUnits)) best = e;
  }
  return best;
}

/** What the public catalogue shows for an item on sale (no codes, no limits). */
export interface PublicSale {
  promotionId: string;
  /** The offer is for first-time buyers only: shown as a "New customers only" label. */
  newCustomersOnly?: boolean;
  badge: string | null;
  priceGhs: number;
  wasGhs: number;
  bonusUnits: number;
}

/** Stored on an order or payment that used a promo. */
export const OrderPromoSchema = z.object({
  promotionId: z.string(),
  name: z.string(),
  code: z.string().nullable(),
  badge: z.string().nullable(),
  /** Price before the promo, in pesewas. */
  fullPricePesewas: z.number(),
  discountPesewas: z.number(),
  bonusUnits: z.number(),
  /** Who the use counts against: u_{uid} or p_{phone}. */
  customerKey: z.string(),
});
export type OrderPromo = z.infer<typeof OrderPromoSchema>;

/** What a customer sees about the promo on their order or receipt. */
export const CustomerPromoSchema = z.object({
  name: z.string(),
  badge: z.string().nullable(),
  code: z.string().nullable(),
  fullPriceGhs: z.number(),
  discountGhs: z.number(),
  bonusUnits: z.number(),
});
export type CustomerPromo = z.infer<typeof CustomerPromoSchema>;

export function toCustomerPromo(p: OrderPromo | null | undefined): CustomerPromo | null {
  if (!p) return null;
  return { name: p.name, badge: p.badge, code: p.code, fullPriceGhs: p.fullPricePesewas / 100, discountGhs: p.discountPesewas / 100, bonusUnits: p.bonusUnits };
}

/** Why a signed-in customer can't have a live offer (shown as a label instead of the offer price). */
export type PromoBlock = 'new_customers_only' | 'limit_reached' | 'used_up';

/** The label for an offer's rule, or for why this customer can't have it. */
export function promoLabel(block: PromoBlock | null | undefined, newCustomersOnly?: boolean): string | null {
  if (block === 'new_customers_only') return 'New customers only';
  if (block === 'limit_reached') return 'Limit reached';
  if (block === 'used_up') return 'Offer used up';
  return newCustomersOnly ? 'New customers only' : null;
}
