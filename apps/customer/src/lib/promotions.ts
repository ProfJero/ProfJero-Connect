import { bestSale, promoLabel, type Promotion, type PromoBlock, type PromoEffect } from '@profjero/shared';
import { useApi } from './useApi';

interface PublicSale {
  id: string;
  name: string;
  badge: string | null;
  discountType: Promotion['discountType'];
  value: number;
  service: Promotion['service'];
  networks: string[];
  bundleIds: string[];
  minPurchaseGhs: number;
  endsAt: string | null;
  newCustomersOnly?: boolean;
}
interface PublicPromotions {
  sales: PublicSale[];
  codesAvailable: boolean;
}

/** Live sale offers and whether any code is live. Served from the settings cache. */
export function usePublicPromotions(): PublicPromotions {
  const r = useApi<PublicPromotions>('/public/promotions');
  return r.data ?? { sales: [], codesAvailable: false };
}

/** Whether any promo code is live, so checkouts only show the box when there's something to type. */
export function usePromoCodesAvailable(): boolean {
  return usePublicPromotions().codesAvailable;
}

/**
 * The sale an SMS top-up gets, for showing the price before checkout. The
 * checkout works it out again on the server (and checks per-customer limits).
 */
export function smsSale(sales: PublicSale[], priceGhs: number, units: number): PromoEffect | null {
  const promos = sales.map(
    (s) =>
      ({
        ...s,
        kind: 'sale',
        code: null,
        networks: s.networks as Promotion['networks'],
        startsAt: new Date(0).toISOString(),
        maxUses: null,
        perCustomer: 1,
        newCustomersOnly: s.newCustomersOnly === true,
        applyToApi: false,
        allowLoss: true,
        active: true,
        createdAt: '',
        createdBy: '',
        updatedAt: '',
      }) as Promotion,
  );
  const e = bestSale(promos, { service: 'sms', pricePesewas: Math.round(priceGhs * 100), units });
  if (!e) return null;
  return e;
}

/**
 * Live offers this signed-in customer can't have, and why (same rules as
 * checkout). Guests get nothing here: their offer shows with its label and
 * checkout confirms it. Pass false when signed out.
 */
export function usePromoStanding(signedIn: boolean): Record<string, PromoBlock> {
  const r = useApi<{ standing: Record<string, PromoBlock> }>(signedIn ? '/customer/promotions/standing' : null);
  return r.data?.standing ?? {};
}

/**
 * What to show for an item's offer: the offer (or null when this customer
 * can't have it, so the normal price shows) and the label that explains it.
 */
export function offerFor<T extends { promotionId: string; newCustomersOnly?: boolean }>(sale: T | null | undefined, standing: Record<string, PromoBlock>): { sale: T | null; label: string | null; blocked: boolean } {
  if (!sale) return { sale: null, label: null, blocked: false };
  const block = standing[sale.promotionId] ?? null;
  return { sale: block ? null : sale, label: promoLabel(block, sale.newCustomersOnly), blocked: block !== null };
}
