import { z } from 'zod';
import type { AdminRole } from './admin';

/** What an admin can get pushed to a device. */
export const PUSH_KINDS = ['lowBalance', 'refundFailed', 'stuckOrders', 'heldOrders', 'requestLimit', 'emailFailing', 'textRefused', 'incidents', 'recovered'] as const;
export type PushKind = (typeof PUSH_KINDS)[number];

export const PUSH_KIND_LABELS: Record<PushKind, string> = {
  lowBalance: 'Low provider balances',
  refundFailed: 'Failed refunds',
  stuckOrders: 'Stuck or questioned orders',
  heldOrders: 'Orders on hold',
  requestLimit: 'Request limit reached',
  emailFailing: 'Email failing',
  textRefused: 'Automatic text refused',
  incidents: 'Other problems (providers stopped, database use…)',
  recovered: '"Back to normal" updates',
};

/** Finance only gets money alerts; support and viewer can't use push. */
export function pushKindsForRole(role: AdminRole): PushKind[] {
  if (role === 'super_admin' || role === 'admin') return [...PUSH_KINDS];
  if (role === 'finance') return ['lowBalance', 'refundFailed', 'recovered'];
  return [];
}

export const PushSubscriptionSchema = z.object({
  endpoint: z.string().url().max(1000).refine((u) => u.startsWith('https://'), 'must be https'),
  keys: z.object({
    p256dh: z.string().regex(/^[A-Za-z0-9_-]{80,100}$/),
    auth: z.string().regex(/^[A-Za-z0-9_-]{16,32}$/),
  }),
});

export const PushDeviceInputSchema = z.object({
  subscription: PushSubscriptionSchema,
  kinds: z.array(z.enum(PUSH_KINDS)).max(PUSH_KINDS.length).optional(),
  label: z.string().trim().max(60).optional(),
});
export type PushDeviceInput = z.infer<typeof PushDeviceInputSchema>;

export const PushDeviceUpdateSchema = z.object({ kinds: z.array(z.enum(PUSH_KINDS)).max(PUSH_KINDS.length) });

export interface AdminPushDevice {
  id: string;
  label: string;
  kinds: PushKind[];
  createdAt: string;
  lastOkAt: string | null;
  lastError: string | null;
  /** This browser's own subscription (matched by endpoint). */
  thisDevice?: boolean;
}

export interface AdminPushState {
  /** Null until the VAPID keys are saved on the API Worker. */
  publicKey: string | null;
  /** The kinds this admin's role may receive. */
  allowedKinds: PushKind[];
  devices: AdminPushDevice[];
}
