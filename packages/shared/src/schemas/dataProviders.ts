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
  /** Fee (%) paid when topping up this provider's wallet. null/absent = the general setting in Settings → Payments. */
  depositFeePercent: z.number().min(0).max(20).nullable().optional(),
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
 * - smart: eligible providers are ranked by expected cost: price, plus a
 *   penalty for each one's recent failure rate and delivery time.
 *   Same eligibility and safety rules as priority.
 */
export const DataRoutingSettingsSchema = z.object({
  mode: z.enum(['legacy', 'priority', 'smart']).default('legacy'),
  /** In priority mode, also work out what smart routing would pick (recorded only; nothing changes). */
  smartShadow: z.boolean().default(true),
  /** What a failed delivery costs us (delay, handover, a worried customer), in GH₵. */
  smartFailurePenaltyGhs: z.number().min(0).max(50).default(3),
  /** What each minute of typical delivery time costs, in GH₵. */
  smartMinutePenaltyGhs: z.number().min(0).max(1).default(0.02),
  /** Attempts before a provider's own record outweighs the starting assumption (90% success). */
  smartMinSamples: z.number().int().min(1).max(500).default(20),
  /** How far back delivery performance is measured. */
  smartWindowDays: z.number().int().min(1).max(60).default(7),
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
  /** "Report a problem": days after delivery a customer may report (OrderMart allows 3 at most). */
  complaintWindowDays: z.number().int().min(1).max(30).default(7),
  /** Alert admins when a complaint has had no answer for this long. */
  complaintAlertHours: z.number().int().min(6).max(240).default(48),
  /**
   * MTN numbers MTN hasn't approved yet, found by the number check at
   * checkout: block the sale, allow it with a warning that delivery may
   * fail (refunded automatically), or take payment and hold the order until
   * MTN approves the number (refunded after approvalWaitHours).
   * OrderMart is always sent approved_only. dataplug_verification: pay,
   * then send only to DataPlug's normal "mtn" network, which holds the
   * order (waiting / unverified) until MTN verifies the number; refunded
   * only when DataPlug reports failed, refunded or cancelled.
   */
  mtnNotApprovedPolicy: z.enum(['block', 'allow_with_warning', 'hold_until_approved', 'dataplug_verification']).default('block'),
  /** Alert admins about orders waiting for MTN verification longer than this. */
  verificationAlertDays: z.number().int().min(1).max(90).default(14),
  /** Customers and admins may cancel a waiting order (needs DataPlug's cancel API; off until it exists). */
  verificationCancelEnabled: z.boolean().default(false),
  /** Hold until approved: refund automatically if MTN hasn't approved the number by then. */
  approvalWaitHours: z.number().int().min(6).max(240).default(72),
  /** Trial attempts for waiting numbers, per provider (DataPlug first; EliteDataGH only while DataPlug is paused). Over the cap, trials wait for the next window. */
  trialMaxPerHour: z.number().int().min(1).max(50).default(5),
  trialMaxPerDay: z.number().int().min(1).max(200).default(20),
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
  /** Monday of the delivery week (YYYY-MM-DD), for the weekly count. */
  deliveredWeek: z.string().optional(),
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
  /** Cost used for routing: the provider's recent actual charges for this package when known, else its list price. */
  costGhs: z.number().nullable(),
  /** The provider's list price for the package. */
  listCostGhs: z.number().nullable().optional(),
  costSource: z.enum(['observed', 'list']).optional(),
});
export type RoutingCandidate = z.infer<typeof RoutingCandidateSchema>;

/** A provider's expected cost for one order under smart routing (lower is better). */
export const RoutingScoreSchema = z.object({
  provider: DataProviderIdSchema,
  score: z.number(),
  costGhs: z.number(),
  successRate: z.number(),
  medianMinutes: z.number().nullable(),
  samples: z.number(),
});
export type RoutingScore = z.infer<typeof RoutingScoreSchema>;

export const RoutingDecisionSchema = z.object({
  mode: z.string(),
  at: z.string(),
  chosen: DataProviderIdSchema.nullable(),
  candidates: z.array(RoutingCandidateSchema),
  /** Smart-routing scores of the eligible providers (smart mode, or priority with shadow on). */
  scores: z.array(RoutingScoreSchema).optional(),
  /** Priority mode with shadow on: what smart routing would have picked. */
  shadowChosen: DataProviderIdSchema.nullable().optional(),
});

/** Recent delivery performance of one provider on one network. */
export const ProviderPerformanceSchema = z.object({
  provider: DataProviderIdSchema,
  network: z.string(),
  attempts: z.number(),
  delivered: z.number(),
  failed: z.number(),
  notAccepted: z.number(),
  /** Delivered ÷ (delivered + failed), before smoothing. Null with no finished attempts. */
  rawSuccessRate: z.number().nullable(),
  /** Smoothed towards 90% until there are enough attempts. */
  successRate: z.number(),
  medianMinutes: z.number().nullable(),
});
export type ProviderPerformance = z.infer<typeof ProviderPerformanceSchema>;

/**
 * Expected cost of sending an order to a provider: its price plus the
 * penalty for failing (weighted by its failure rate) and for slowness.
 * Pure and shared so admin screens show the same maths.
 */
export function smartScore(costGhs: number, successRate: number, medianMinutes: number | null, s: Pick<DataRoutingSettings, 'smartFailurePenaltyGhs' | 'smartMinutePenaltyGhs'>): number {
  const score = costGhs + (1 - successRate) * s.smartFailurePenaltyGhs + (medianMinutes ?? 0) * s.smartMinutePenaltyGhs;
  return Math.round(score * 10000) / 10000;
}

/** Success rate smoothed towards a 90% starting assumption until `minSamples` finished attempts. */
export function smoothedSuccessRate(delivered: number, failed: number, minSamples: number): number {
  const prior = 0.9;
  return (delivered + prior * minSamples) / (delivered + failed + minSamples);
}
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
