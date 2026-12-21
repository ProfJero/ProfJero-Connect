/**
 * One network status per Sender ID for a given account, folded from the
 * two layers we track:
 *  - the provider's review of the name (registration, shared by every
 *    account using it; an admin can set it by hand);
 *  - this account's own sending history (a message accepted from it).
 *
 * Rules, in order:
 *  1. The provider (or an admin) rejected or blocked the name → rejected.
 *  2. A message from it was accepted, or the name is approved → verified.
 *  3. The provider is still reviewing it → review.
 *  4. The provider refused this account's messages for a sender reason → rejected.
 *  5. Otherwise it hasn't been used yet → not_sent.
 */
export type SenderIdNetworkStatus = 'review' | 'not_sent' | 'verified' | 'rejected';

export interface NetworkStatusInputs {
  registration?: { status: string } | null;
  /** The account's assignment providerStatus (not_sent | pending | verified | rejected). */
  assignmentStatus?: string | null;
}

export function senderIdNetworkStatus(i: NetworkStatusInputs): SenderIdNetworkStatus {
  const reg = i.registration?.status ?? null;
  const own = i.assignmentStatus ?? null;
  if (reg === 'rejected' || reg === 'block') return 'rejected';
  if (reg === 'approved') return 'verified';
  if (reg === 'pending' || reg === 'portal') return own === 'verified' || own === 'pending' ? 'verified' : 'review';
  // "pending" was the old "first message accepted, waiting for a receipt"
  // state: an accepted message already proves the name works.
  if (own === 'verified' || own === 'pending') return 'verified';
  if (own === 'rejected') return 'rejected';
  return 'not_sent';
}
