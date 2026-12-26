import type { OrderPromoInfo } from '../../lib/types';
import { formatGhs } from '../../lib/format';
import { promoText } from '../../lib/promoText';

/** Two cells for a receipt's <dl>: the discount, and the full price before it. */
export function PromoRows({ promo, dt, dd }: { promo: OrderPromoInfo | null | undefined; dt: string; dd: string }) {
  if (!promo) return null;
  return (
    <>
      <dt className={dt}>Discount</dt>
      <dd className={dd} data-testid="receipt-discount">{promoText(promo)}</dd>
      {promo.discountGhs > 0 && (
        <>
          <dt className={dt}>Full price</dt>
          <dd className={dd}><s>{formatGhs(promo.fullPriceGhs)}</s></dd>
        </>
      )}
    </>
  );
}
