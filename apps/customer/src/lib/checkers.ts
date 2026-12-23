import type { BadgeTone } from '../components/ui/Badge';
import type { CheckerCatalog, CheckerPin, CustomerCheckerOrder } from '@profjero/shared';

export type { CheckerCatalog, CheckerPin, CustomerCheckerOrder };

/**
 * The private key that opens a checker order's serial and PIN. It's in the
 * link we text and email (#k=…), and kept on this device after checkout, so
 * the buyer can come back without an account. Never sent in a URL query.
 */
const KEY_PREFIX = 'pjk:key:';
export function saveCheckerKey(orderId: string, key: string): void {
  try { localStorage.setItem(`${KEY_PREFIX}${orderId}`, key); } catch { /* private mode */ }
}
export function loadCheckerKey(orderId: string): string | null {
  try { return localStorage.getItem(`${KEY_PREFIX}${orderId}`); } catch { return null; }
}

/** One status label per order, in the buyer's words. */
export function checkerStatus(o: CustomerCheckerOrder): { label: string; tone: BadgeTone } {
  switch (o.orderStatus) {
    case 'delivered': return { label: 'Ready', tone: 'success' };
    case 'refunded': return { label: 'Refunded', tone: 'neutral' };
    case 'on_hold': return { label: 'Delayed', tone: 'warning' };
    case 'needs_attention': return { label: 'Being checked', tone: 'warning' };
    case 'processing': return { label: 'Getting your checker', tone: 'warning' };
    case 'cancelled': return { label: 'Not paid', tone: 'neutral' };
    case 'pending_payment':
      if (o.paymentStatus === 'failed') return { label: 'Payment failed', tone: 'danger' };
      if (o.paymentStatus === 'abandoned') return { label: 'Not paid', tone: 'neutral' };
      return { label: 'Awaiting payment', tone: 'warning' };
  }
}

export const EXAM_BLURB: Record<string, string> = {
  bece: 'Basic Education Certificate Examination (JHS).',
  wassce: 'West African Senior School Certificate Examination (SHS), May/June school candidates.',
};
