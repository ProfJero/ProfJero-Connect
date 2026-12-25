import type { OrderPromoInfo } from './types';
import { formatGhs } from './format';

/** "Christmas offer (XMAS10): −GH₵2.40" on receipts and order history. */
export function promoText(p: OrderPromoInfo | null | undefined): string | null {
  if (!p) return null;
  const what = p.code ? `${p.badge ?? p.name} (${p.code})` : p.badge ?? p.name;
  const parts = [p.discountGhs > 0 ? `\u2212${formatGhs(p.discountGhs)}` : null, p.bonusUnits > 0 ? `+${p.bonusUnits.toLocaleString()} bonus units` : null].filter(Boolean);
  return `${what}: ${parts.join(', ')}`;
}
