import type { PaymentStatus } from '@profjero/shared';

export const PAYMENT_STATUS_STYLES: Record<PaymentStatus, string> = {
  success: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  pending: 'bg-amber-50 text-amber-800 border-amber-200',
  failed: 'bg-rose-50 text-rose-700 border-rose-200',
  abandoned: 'bg-slate-100 text-slate-700 border-slate-300',
  expired: 'bg-slate-100 text-slate-700 border-slate-300',
  refunded: 'bg-purple-50 text-purple-700 border-purple-200',
};

export const PAYMENT_STATUS_LABELS: Record<PaymentStatus, string> = {
  success: 'Successful',
  pending: 'Pending',
  failed: 'Failed',
  abandoned: 'Abandoned',
  expired: 'Expired',
  refunded: 'Refunded',
};

/** Payments an admin can re-check or close: never paid ones that were credited, never refunds. */
export function isResolvable(p: { status: PaymentStatus; walletCreditedAt: string | null }): boolean {
  return !p.walletCreditedAt && p.status !== 'success' && p.status !== 'refunded';
}

export type RecheckOutcome =
  | 'credited'
  | 'already_credited'
  | 'failed'
  | 'abandoned'
  | 'expired'
  | 'still_pending'
  | 'not_found'
  | 'unchanged';

export function describeOutcome(outcome: string): string {
  switch (outcome) {
    case 'credited':
      return 'Paystack confirmed the payment — the wallet has been credited.';
    case 'already_credited':
      return 'Already paid and credited. Nothing changed.';
    case 'failed':
      return 'Paystack reports this payment failed. Marked as failed.';
    case 'abandoned':
      return 'The customer never finished checkout. Marked as abandoned.';
    case 'expired':
      return 'Not paid. Marked as expired.';
    case 'still_pending':
      return 'Paystack has not confirmed it yet — the checkout may still be open. Left as pending.';
    case 'not_found':
      return 'Paystack has no record of this checkout (it was never opened). You can mark it expired.';
    default:
      return 'Nothing changed.';
  }
}
