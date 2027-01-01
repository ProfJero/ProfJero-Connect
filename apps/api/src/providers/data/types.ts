import type { DataProviderId, ProviderPackage } from '@profjero/shared';
import type { Env } from '../../types/env';

/**
 * One interface for every data bundle provider. Order and routing code
 * only ever talks to these types; provider quirks stay in the adapters.
 */

export interface ProviderCaps {
  /** Purchase takes our reference and replays the same order for it. */
  idempotentRef: boolean;
  /** Orders can be looked up by our reference (a miss proves "not placed"). */
  lookupByRef: boolean;
  precheck: boolean;
  signedWebhooks: boolean;
  sandbox: boolean;
}

export interface PurchaseRequest {
  /** Our reference for this attempt. */
  reference: string;
  /** Normalised 233XXXXXXXXX. */
  phone: string;
  packageCode: string;
  /** OrderMart: allow the same number + bundle again within 30 min (our earlier order for it is finished). */
  allowDuplicate?: boolean;
}

/**
 * - accepted: the provider took the order (track it).
 * - not_accepted: definitely not taken, nothing charged; another provider may try.
 *   `trip` opens this provider's circuit (account problem, rate-limited).
 * - number_problem: the number can't get this bundle from anyone (invalid,
 *   blocked, not approved by MTN). Refund; never try another provider.
 * - rejected: refused for a reason we can't classify further. Final, no handover
 *   (EliteDataGH's rejections, kept as they were).
 * - unknown: reply lost or unreadable; it may have been placed. Never hand over.
 */
export type PurchaseResult =
  | { kind: 'accepted'; providerOrderId: string | null; status: AttemptState; providerStatus: string | null; chargedGhs: number | null; balanceAfter: number | null; httpStatus: number }
  | { kind: 'not_accepted'; reason: 'balance' | 'package' | 'paused' | 'rate' | 'account' | 'invalid_request'; trip?: 'account' | 'throttled'; httpStatus: number | null; message: string }
  | { kind: 'number_problem'; reason: 'invalid' | 'not_approved' | 'blocked'; httpStatus: number | null; message: string }
  | { kind: 'rejected'; blameNumber: boolean; httpStatus: number | null; message: string }
  | { kind: 'unknown'; httpStatus: number | null; message: string }
  /** Refused in a way that needs a person (duplicate guard, reference clash). Nothing resent automatically. */
  | { kind: 'needs_attention'; httpStatus: number | null; message: string; code?: string };

export type AttemptState = 'processing' | 'delivered' | 'failed' | 'needs_attention';

/** What the provider says about one attempt. */
export interface ProviderOrderStatus {
  providerOrderId: string | null;
  state: AttemptState;
  providerStatus: string | null;
  failureCode: string | null;
  /** On failure: may another provider try (true), or is it final for this order (false)? */
  handover: boolean;
  /** On failure: is the number to blame (blocked for 24 h)? */
  blameNumber: boolean;
  chargedGhs: number | null;
  /** Provider returned the cost to our wallet (failed orders). null = not said. */
  refunded: boolean | null;
  /** When the provider says this state was reached (for ordering events). */
  at: string | null;
}

export interface StatusLookup {
  reference: string;
  providerOrderId: string | null;
  phone: string;
  packageCode: string;
  sentAt: string;
  /** Per-run cache an adapter may use (e.g. one recent-orders list for many lookups). */
  memo?: Record<string, unknown>;
}

export interface WebhookEvent {
  eventId: string;
  type: string;
  reference: string | null;
  providerOrderId: string | null;
  status: ProviderOrderStatus | null;
  /** For number-approval events: the number now approved. */
  approvedNumber?: string | null;
  /** The provider's delivery id (same on its retries of this event). */
  deliveryId?: string | null;
  /** DataPlug complaint.updated: which complaint changed (the reply text is fetched separately). */
  complaint?: { complaintId: string; status: string | null; change: string | null } | null;
  /** OrderMart order events carry the order's "not received" report, once there is one. */
  report?: { status: string; statusText: string | null } | null;
}

export interface DataProviderAdapter {
  id: DataProviderId;
  caps: ProviderCaps;
  configured(env: Env): boolean;
  testMode(env: Env): boolean;
  listPackages(env: Env): Promise<ProviderPackage[]>;
  balance(env: Env): Promise<number>;
  purchase(env: Env, req: PurchaseRequest): Promise<PurchaseResult>;
  /** null: the provider has no such order (only meaningful with lookupByRef or an id). Throws when it can't be asked. */
  status(env: Env, q: StatusLookup): Promise<ProviderOrderStatus | null>;
  /** After a lost reply (no reference support): look for a matching order placed around sentAt. */
  reconcile?(env: Env, q: StatusLookup, excludeIds: string[]): Promise<ProviderOrderStatus | null>;
  /** Signed webhooks: verified events, or why they were refused. */
  verifyWebhook?(env: Env, raw: string, headers: Headers): Promise<WebhookEvent | 'bad_signature' | 'stale' | 'not_configured'>;
}

/** Thrown when a provider request couldn't complete (network, timeout, 5xx, unreadable). */
export class ProviderHttpError extends Error {
  constructor(readonly status: number | null, message: string, readonly body: unknown = null, readonly retryAfter: number | null = null) {
    super(message);
    this.name = 'ProviderHttpError';
  }
}
