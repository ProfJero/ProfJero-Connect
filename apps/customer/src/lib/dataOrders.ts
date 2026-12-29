import type { BadgeTone } from '../components/ui/Badge';
import type { DataOrder } from './types';

/** One status label per order, in the customer's words. */
export function dataOrderStatus(o: DataOrder): { label: string; tone: BadgeTone } {
  switch (o.orderStatus) {
    case 'delivered':
      return { label: 'Delivered', tone: 'success' };
    case 'refunded':
      return { label: 'Refunded', tone: 'neutral' };
    case 'on_hold':
      return { label: 'Delivery delayed', tone: 'warning' };
    case 'awaiting_approval':
      return { label: 'Waiting for MTN approval', tone: 'warning' };
    case 'failed':
      return { label: 'Refund in progress', tone: 'danger' };
    case 'processing':
      if ((o as { verificationSince?: string | null }).verificationSince) return { label: 'Waiting for MTN verification', tone: 'warning' };
      return { label: 'Pending', tone: 'warning' };
    case 'payment_confirmed':
      // Paid and handed to the network: nothing for the buyer to wait on.
      return { label: 'Pending', tone: 'warning' };
    case 'pending_payment':
      if (o.paymentStatus === 'failed') return { label: 'Payment failed', tone: 'danger' };
      if (o.paymentStatus === 'abandoned') return { label: 'Not paid', tone: 'neutral' };
      return { label: 'Awaiting payment', tone: 'warning' };
  }
}
