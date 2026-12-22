import { z } from 'zod';

/**
 * Data bundle providers and how orders are routed between them.
 *
 * Every provider sits behind one adapter interface in the API; these are
 * the shapes shared with the admin app.
 */

export const DATA_PROVIDER_IDS = ['elitedata', 'ordermart', 'dataplug'] as const;
export const DataProviderIdSchema = z.enum(DATA_PROVIDER_IDS);
export type DataProviderId = z.infer<typeof DataProviderIdSchema>;

export const DATA_PROVIDER_NAMES: Record<DataProviderId, string> = {
  elitedata: 'EliteDataGH',
  ordermart: 'OrderMart',
  dataplug: 'DataPlug',
};

const ProviderConfigSchema = z.object({
  /** Off: the router never sends this provider an order. */
  enabled: z.boolean(),
  /** Wallet level (GH₵) that raises a low-balance alert. null = no alert. */
  lowBalanceGhs: z.number().min(0).max(1_000_000).nullable(),
  /** Most requests of any kind per minute (kept below the provider's own limit). */
  maxPerMinute: z.number().int().min(1).max(500),
});
export type DataProviderConfig = z.infer<typeof ProviderConfigSchema>;

/**
 * Settings → Data providers (settings/dataRouting).
 *
 * mode:
 * - legacy: every order goes to EliteDataGH exactly as before (default).
 * - priority: orders go to the first eligible provider in `priority`;
 *   another provider is tried only when the current one definitely did
 *   not take the order.
 */
export const DataRoutingSettingsSchema = z.object({
  mode: z.enum(['legacy', 'priority']).default('legacy'),
  priority: z.array(DataProviderIdSchema).min(1).max(3)
    .refine((a) => new Set(a).size === a.length, { message: 'Each provider once.' })
    .default(['ordermart', 'dataplug', 'elitedata']),
  /** Different providers one order may be sent to before the hold → auto-refund rules apply. */
  maxProvidersPerOrder: z.number().int().min(1).max(3).default(2),
  providers: z.object({
    elitedata: ProviderConfigSchema,
    ordermart: ProviderConfigSchema,
    dataplug: ProviderConfigSchema,
  }).default({
    elitedata: { enabled: false, lowBalanceGhs: null, maxPerMinute: 20 },
    ordermart: { enabled: false, lowBalanceGhs: 50, maxPerMinute: 300 },
    dataplug: { enabled: false, lowBalanceGhs: 50, maxPerMinute: 50 },
  }),
  /** DataPlug sells MTN as `mtn` and `mtn_express`: which one our MTN bundles use. */
  dataplugMtnNetwork: z.enum(['mtn', 'mtn_express']).default('mtn'),
  /** OrderMart sells AirtelTigo as iShare (AIRTELTIGO) and BigTime (AT_BIGTIME). */
  ordermartAirtelTigoNetwork: z.enum(['AIRTELTIGO', 'AT_BIGTIME']).default('AIRTELTIGO'),
  /** After a lost reply from a provider without our reference (DataPlug): minutes to look for the order before it needs attention. */
  reconcileWindowMin: z.number().int().min(3).max(60).default(10),
  /** How often provider price lists and balances are refreshed (the job runs every 15 min). */
  priceSyncMinutes: z.number().int().min(15).max(360).default(15),
  /** A provider order that failed but whose cost the provider hasn't refunded to us after this long raises an alert. */
  providerRefundAlertHours: z.number().int().min(6).max(240).default(48),
  /**
   * MTN numbers MTN hasn't approved yet, found by the number check at
   * checkout: block the sale, or allow it with a warning that delivery may
   * fail (refunded automatically). OrderMart is always sent approved_only.
   */
  mtnNotApprovedPolicy: z.enum(['block', 'allow_with_warning']).default('block'),
  /**
   * Check MTN numbers for MTN's data approval before taking payment (via
   * OrderMart's number check; needs its live key). Off: no check at checkout.
   */
  mtnPrecheck: z.boolean().default(true),
});
export type DataRoutingSettings = z.infer<typeof DataRoutingSettingsSchema>;

export const DEFAULT_DATA_ROUTING: DataRoutingSettings = DataRoutingSettingsSchema.parse({});

/** Where one provider attempt of an order stands. */
export const DataAttemptStatusSchema = z.enum([
  /** Request being sent (or sent and the reply not saved yet). */
  'sending',
  /** The provider took it; being delivered. */
  'processing',
  'delivered',
  /** The provider took it and could not deliver it. Final. */
  'failed',
  /** The provider definitely did not take it (balance, package, paused…). Nothing charged. */
  'not_accepted',
  /** The provider refused it for a reason that rules out every provider (bad number…). Final. */
  'rejected',
  /** Reply lost: we don't know yet whether it was placed. */
  'unknown',
  /** Proven not placed after a lost reply. */
  'not_placed',
  /** Couldn't be settled automatically: an operator decides. */
  'needs_attention',
]);
export type DataAttemptStatus = z.infer<typeof DataAttemptStatusSchema>;

/** dataOrderAttempts/{orderId}_{n}: one request to one provider for one order. */
export const DataOrderAttemptSchema = z.object({
  id: z.string(),
  orderId: z.string(),
  n: z.number().int().positive(),
  provider: DataProviderIdSchema,
  /** Our reference for this attempt (sent where the provider accepts one). */
  reference: z.string(),
  providerOrderId: z.string().nullable(),
  /** The provider's package (e.g. MTN-1GB, mtn:1). */
  packageCode: z.string(),
  recipientNumber: z.string(),
  network: z.string(),
  sizeGb: z.number().nullable(),
  /** Listed cost when sent, and what the provider actually charged. */
  expectedCostGhs: z.number().nullable(),
  chargedGhs: z.number().nullable(),
  status: DataAttemptStatusSchema,
  providerStatus: z.string().nullable(),
  failureCode: z.string().nullable(),
  message: z.string().nullable(),
  trigger: z.string(),
  sentAt: z.string(),
  acceptedAt: z.string().nullable(),
  deliveredAt: z.string().nullable(),
  failedAt: z.string().nullable(),
  /** Time of the newest provider event applied (older ones are ignored). */
  lastEventAt: z.string().nullable(),
  lastCheckedAt: z.string().nullable(),
  /** For failed attempts the provider charged: has it returned the money to our wallet? */
  providerRefunded: z.boolean().nullable(),
  providerRefundedAt: z.string().nullable(),
  refundAlertedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type DataOrderAttempt = z.infer<typeof DataOrderAttemptSchema>;

/** Why the router picked (or skipped) each provider for an order. */
export const RoutingCandidateSchema = z.object({
  provider: DataProviderIdSchema,
  eligible: z.boolean(),
  reason: z.string(),
  packageCode: z.string().nullable(),
  costGhs: z.number().nullable(),
});
export type RoutingCandidate = z.infer<typeof RoutingCandidateSchema>;

export const RoutingDecisionSchema = z.object({
  mode: z.string(),
  at: z.string(),
  chosen: DataProviderIdSchema.nullable(),
  candidates: z.array(RoutingCandidateSchema),
});
export type RoutingDecision = z.infer<typeof RoutingDecisionSchema>;

/** One package from a provider's live price list. */
export const ProviderPackageSchema = z.object({
  code: z.string(),
  network: z.string(),
  sizeGb: z.number().nullable(),
  sizeText: z.string().nullable(),
  costGhs: z.number(),
});
export type ProviderPackage = z.infer<typeof ProviderPackageSchema>;

/** Result of the MTN number check at checkout. */
export const NumberCheckStatusSchema = z.enum([
  /** MTN has approved the number for data. */
  'approved',
  /** MTN hasn't approved it yet: delivery would likely fail. */
  'not_approved',
  /** Not a valid Ghana mobile number. */
  'invalid',
  /** Not an MTN bundle: no approval needed. */
  'not_needed',
  /** The check couldn't run (switched off, no live key, provider unavailable). Checkout continues. */
  'not_checked',
]);
export type NumberCheckStatus = z.infer<typeof NumberCheckStatusSchema>;
