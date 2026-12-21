import type { BadgeTone } from '../components/ui/Badge';
import type { BatchStatus, PaymentStatus, RecordStatus, SenderIdStatus } from './types';

/**
 * Customer wording for SMS states. "Sent" means the network accepted the
 * message — not that the phone received it. "Delivered" is only shown when
 * a delivery receipt confirms it (state.md §7 "SMS statuses").
 */
export const BATCH_STATUS: Record<BatchStatus, { label: string; tone: BadgeTone }> = {
  queued: { label: 'Queued', tone: 'neutral' },
  submitting: { label: 'Sending', tone: 'info' },
  submitted: { label: 'Sent', tone: 'info' },
  completed: { label: 'Sent', tone: 'success' },
  partial: { label: 'Partially sent', tone: 'warning' },
  failed: { label: 'Failed', tone: 'danger' },
};

export const RECORD_STATUS: Record<RecordStatus, { label: string; tone: BadgeTone; hint: string }> = {
  queued: { label: 'Queued', tone: 'neutral', hint: 'Waiting to be sent.' },
  submitting: { label: 'Sending', tone: 'info', hint: 'Being handed to the network.' },
  submitted: { label: 'Sent', tone: 'info', hint: 'Accepted by the network. Delivery not yet confirmed.' },
  delivered: { label: 'Delivered', tone: 'success', hint: 'Delivery confirmed by the network.' },
  failed: { label: 'Failed', tone: 'danger', hint: 'Not sent. Units were returned to your wallet.' },
  unknown: { label: 'Confirming', tone: 'warning', hint: 'Awaiting confirmation. Units stay reserved until it resolves.' },
  released: { label: 'Not sent', tone: 'neutral', hint: 'Units were returned to your wallet.' },
};

export const SENDER_ID_STATUS: Record<SenderIdStatus, { label: string; tone: BadgeTone }> = {
  approved: { label: 'Approved', tone: 'success' },
  pending: { label: 'In review', tone: 'warning' },
  rejected: { label: 'Not approved', tone: 'danger' },
  revoked: { label: 'Inactive', tone: 'neutral' },
};

export const PAYMENT_STATUS: Record<PaymentStatus, { label: string; tone: BadgeTone }> = {
  pending: { label: 'Pending', tone: 'warning' },
  success: { label: 'Paid', tone: 'success' },
  failed: { label: 'Failed', tone: 'danger' },
  abandoned: { label: 'Not completed', tone: 'neutral' },
  expired: { label: 'Expired — not paid', tone: 'neutral' },
  refunded: { label: 'Refunded', tone: 'purple' },
};

/** Our SMS provider's verification of an approved Sender ID (starts on first send). */
export const SENDER_ID_PROVIDER_STATUS: Record<'review' | 'not_sent' | 'pending' | 'verified' | 'rejected', { label: string; tone: BadgeTone; hint: string }> = {
  review: { label: 'Awaiting network approval', tone: 'warning', hint: 'The mobile networks are reviewing this name (usually within 1 business day). You can send with it once approved — we will notify you.' },
  not_sent: { label: 'Send first message', tone: 'info', hint: 'Our provider verifies it with the networks when you send your first message.' },
  pending: { label: 'Provider verifying', tone: 'warning', hint: 'Our provider is verifying it with the networks. Early messages may arrive with a delay.' },
  verified: { label: 'Verified by provider', tone: 'success', hint: 'Messages from this Sender ID are being delivered.' },
  rejected: { label: 'Not approved by networks', tone: 'danger', hint: 'The mobile networks did not approve this name. Request a different Sender ID or contact support.' },
};
