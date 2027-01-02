import { CheckoutMarketingSchema } from './marketing';
import { CustomerPromoSchema, OrderPromoSchema } from './promotions';
import { z } from 'zod';

// ─────────────────────────────────────────────────────────────────────
// Internal records (Firestore shapes)
// ─────────────────────────────────────────────────────────────────────

export const DataBundleSchema = z.object({
  id: z.string(),                     // EliteData's bundleId
  network: z.string(),                // 'MTN', 'Telecel', etc — string so provider drift doesn't break us
  size: z.string(),                   // '1GB'
  label: z.string(),                  // 'MTN 1GB Data'
  providerCostGhs: z.number().nonnegative(),     // what we pay (API price)
  sellPriceGhs: z.number().nonnegative(),
  markupPercent: z.number().nonnegative(),
  /** Price the provider's bundle list reported (kept for comparison). */
  providerListedPriceGhs: z.number().nonnegative().nullable().optional(),
  /** Provider's public guest price — our price should stay at or below it. */
  guestPriceGhs: z.number().nonnegative().nullable().optional(),
  availableToCustomers: z.boolean(),  // curated toggle
  active: z.boolean(),                // false when provider stops offering it
  displayOrder: z.number().int(),
  syncedAt: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type DataBundle = z.infer<typeof DataBundleSchema>;

export const DataOrderStatusSchema = z.enum([
  'pending_payment',
  'payment_confirmed',
  'processing',
  /** Paid but not delivered yet (provider balance low or delivery failed): retried, or refunded after the hold window. */
  'on_hold',
  /** Paid for an MTN number MTN hasn't approved yet: held, rechecked, sent once approved, or refunded after the waiting window. */
  'awaiting_approval',
  'delivered',
  'failed',
  'refunded',
]);

/**
 * provider_balance / provider_paused / provider_busy are temporary and
 * retried. provider_refused / delivery_failed are only on older orders:
 * provider rejections are now final and refunded at once.
 */
export const DataHoldReasonSchema = z.enum(['provider_balance', 'provider_refused', 'delivery_failed', 'provider_paused', 'provider_busy']);
export type DataHoldReason = z.infer<typeof DataHoldReasonSchema>;
export type DataOrderStatus = z.infer<typeof DataOrderStatusSchema>;

export const DataPaymentStatusSchema = z.enum([
  'pending',
  'paid',
  'failed',
  'abandoned',
]);
export type DataPaymentStatus = z.infer<typeof DataPaymentStatusSchema>;

export const DataOrderSchema = z.object({
  id: z.string(),
  /** Short reference shown to people (PJD-2612-0001); absent on older orders. */
  ref: z.string().nullable().optional(),
  projectId: z.string(),
  customerUid: z.string(),
  bundleId: z.string(),
  bundleLabel: z.string(),
  network: z.string(),
  size: z.string(),
  recipientNumber: z.string(),
  providerCostGhs: z.number().nonnegative(),
  sellPriceGhs: z.number().nonnegative(),
  paymentReference: z.string().nullable(),
  paymentStatus: DataPaymentStatusSchema,
  orderStatus: DataOrderStatusSchema,
  providerOrderId: z.string().nullable(),
  providerReference: z.string(),      // our clientReference sent to EliteData
  providerStatus: z.string().nullable(),  // raw status string from provider
  providerError: z.string().nullable(),
  idempotencyKey: z.string(),
  paymentConfirmedAt: z.string().nullable(),
  providerSubmittedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  /** Bundle price the customer saw, in pesewas (sellPriceGhs × 100). */
  amountPesewas: z.number().int().nonnegative().optional(),
  /**
   * What the gateway actually charged: price + service charge. Older
   * orders have none (then it equals amountPesewas).
   */
  chargePesewas: z.number().int().nonnegative().optional(),
  serviceChargePesewas: z.number().int().nonnegative().optional(),
  /** The promotion used, if any (amountPesewas is already the promo price). */
  promo: OrderPromoSchema.nullable().optional(),
  /** The promotion's ID on its own, for finding its orders. */
  promoId: z.string().nullable().optional(),
  /** Gateway access code for the in-page payment window. */
  accessCode: z.string().nullable().optional(),
  /** Bought without an account (tracked by order ID or phone number). */
  guest: z.boolean().optional(),
  /** Last time we asked the provider about this order. */
  providerCheckedAt: z.string().nullable().optional(),
  /** On hold: why, since when, and when it is refunded automatically. */
  holdReason: DataHoldReasonSchema.nullable().optional(),
  holdDetail: z.string().nullable().optional(),
  heldAt: z.string().nullable().optional(),
  holdUntil: z.string().nullable().optional(),
  /** Delivery attempts made (1 = the first submission). */
  attempts: z.number().int().nonnegative().optional(),
  /** Purchase requests actually sent to the provider for this order. */
  purchaseCalls: z.number().int().nonnegative().optional(),
  lastAttemptAt: z.string().nullable().optional(),
  /** Earliest time an automatic retry may run (backoff). */
  nextRetryAt: z.string().nullable().optional(),
  /** The provider rejected the order: final, never sent again. */
  rejectedAt: z.string().nullable().optional(),
  /** Customer-safe reason for a rejection. */
  rejectionReason: z.string().nullable().optional(),
  /** 'manual': the operator refunded outside the platform and recorded it. */
  refundMethod: z.enum(['gateway', 'manual']).nullable().optional(),
  refundNote: z.string().nullable().optional(),
  /** 'replaced_manually': not refunded; the operator gave the customer the data another way. */
  resolution: z.enum(['replaced_manually']).nullable().optional(),
  resolutionNote: z.string().nullable().optional(),
  resolvedBy: z.string().nullable().optional(),
  resolvedAt: z.string().nullable().optional(),
  refundedBy: z.string().nullable().optional(),
  /** When admins were last emailed that this order's refund failed. */
  refundAlertedAt: z.string().nullable().optional(),
  /** Set when a refund is claimed (lock: a refunded order is never delivered). */
  refundClaimedAt: z.string().nullable().optional(),
  /** Hosted checkout link, kept so a retried request reopens the same checkout. */
  checkoutUrl: z.string().nullable().optional(),
  customerEmail: z.string().nullable().optional(),
  /** Set when the outcome is unclear and an operator has to look. */
  needsReview: z.boolean().optional(),
  refundedAt: z.string().nullable().optional(),
  refundError: z.string().nullable().optional(),
  /** Provider of the current attempt (older orders: none = EliteDataGH). */
  provider: z.enum(['elitedata', 'ordermart', 'dataplug']).optional(),
  /** dataOrderAttempts id of the attempt in progress (null between attempts). */
  activeAttemptId: z.string().nullable().optional(),
  /** Providers this order has been sent to, in order. */
  providersTried: z.array(z.string()).optional(),
  /** What the provider that delivered it actually charged us. */
  actualCostGhs: z.number().nullable().optional(),
  /** Expected cost at the provider the order was last sent to (until the actual charge is known). */
  routedCostGhs: z.number().nullable().optional(),
  /** Handed over to a fresh run before trying the next provider (per-run request limit). */
  continueAt: z.string().nullable().optional(),
  continueSkip: z.array(z.string()).optional(),
  continueFailMessage: z.string().nullable().optional(),
  /** Why the router chose the provider (admin only). */
  routing: z.record(z.unknown()).nullable().optional(),
  /** MTN number check at checkout: what was found and whether the buyer accepted the risk. */
  numberCheck: z.object({ status: z.string(), checkedAt: z.string().nullable(), acceptedRisk: z.boolean(), hold: z.boolean().optional(), verify: z.boolean().optional() }).nullable().optional(),
  /**
   * DataPlug holds the order while MTN verifies the number ("waiting" /
   * "unverified"). Not final: only DataPlug's delivered / failed / refunded /
   * cancelled close it. Checked about every 6 hours; the webhook is primary.
   */
  mtnVerification: z
    .object({ since: z.string(), providerStatus: z.string(), checkedAt: z.string().nullable(), alertedAt: z.string().nullable().optional() })
    .nullable()
    .optional(),
  /** NUMBER_BLOCKED: the "sent for MTN verification" text to the buyer. */
  verifySms: z.object({ pendingAt: z.string().nullable(), sentAt: z.string().nullable(), error: z.string().nullable().optional() }).nullable().optional(),
  /** The text above still has to go out (the hourly job sends it). */
  verifySmsPending: z.boolean().optional(),
  /**
   * Waiting for MTN to approve the number ("hold until approved"). One
   * trial purchase is allowed, through one provider, once only; after that
   * it is only sent once a fresh number check says approved.
   */
  approvalWait: z
    .object({
      startedAt: z.string(),
      deadline: z.string(),
      trialAt: z.string().nullable(),
      trialProvider: z.string().nullable(),
      trialOutcome: z.string().nullable(),
      lastCheckAt: z.string().nullable(),
      checks: z.number().int(),
      approvedAt: z.string().nullable(),
    })
    .nullable()
    .optional(),
  /** Marked delivered by an operator on the customer's word (provider hadn't confirmed). */
  manualDelivery: z.object({ by: z.string(), at: z.string(), note: z.string() }).nullable().optional(),
  /** A "Report a problem" complaint exists on this order. */
  complaintOpen: z.boolean().optional(),
  /** The provider confirmed (after a complaint) that the data didn't arrive, and refunded us. */
  providerConfirmedNotReceived: z.boolean().optional(),
  /** Still asking the provider to confirm a manual delivery. */
  providerConfirmPending: z.boolean().optional(),
  providerConfirmedAt: z.string().nullable().optional(),
  /** The provider later reported failure/refund for a manual delivery: an operator must check. */
  manualDeliveryDisputed: z.object({ at: z.string(), providerStatus: z.string() }).nullable().optional(),
  deliveryDisputeOpen: z.boolean().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type DataOrder = z.infer<typeof DataOrderSchema>;

/** What a customer sees about their order (no costs or provider details). */
export const CustomerDataOrderSchema = z.object({
  id: z.string(),
  /** Short reference shown to people (PJD-2612-0001); absent on older orders. */
  ref: z.string().nullable().optional(),
  bundleId: z.string(),
  bundleLabel: z.string(),
  network: z.string(),
  size: z.string(),
  recipientNumber: z.string(),
  amountGhs: z.number().nonnegative(),
  /** The offer applied (amountGhs is already the discounted price). */
  promo: CustomerPromoSchema.nullable().optional(),
  paymentStatus: DataPaymentStatusSchema,
  orderStatus: DataOrderStatusSchema,
  /** Customer-safe explanation for failed / refunded / delayed orders. */
  message: z.string().nullable(),
  /** On hold: when it will be refunded automatically if still not delivered. */
  holdUntil: z.string().nullable().optional(),
  /** Waiting for MTN approval: when it will be refunded automatically if still not approved. */
  approvalDeadline: z.string().nullable().optional(),
  /** Waiting for MTN to verify the number (since when). */
  verificationSince: z.string().nullable().optional(),
  refundedAt: z.string().nullable(),
  paidAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  createdAt: z.string(),
  /** A "Report a problem" complaint exists on this order. */
  complaintOpen: z.boolean().optional(),
});
export type CustomerDataOrder = z.infer<typeof CustomerDataOrderSchema>;

export const CreateDataOrderInputSchema = z.object({
  bundleId: z.string().min(1).max(100),
  recipientNumber: z.string().min(9).max(20),
  method: z.enum(['mobile_money', 'card']).optional(),
  /**
   * The buyer saw that MTN hasn't approved this number yet and still wants
   * to buy (only when admin allows that; delivery may fail and is refunded),
   * or agreed to wait for MTN's approval ("hold until approved").
   */
  acceptDeliveryRisk: z.boolean().optional(),
  /** A promo code the buyer typed (the server works out the price). */
  promoCode: z.string().trim().max(24).optional(),
  /**
   * The price (in pesewas, before the gateway) the buyer was shown. Never used
   * to charge: if the server's price differs, the checkout stops with
   * 409 price_changed so nobody pays more (or less) than they saw.
   */
  expectedPricePesewas: z.number().int().positive().max(10_000_000).optional(),
  /** The (unticked by default) offers box. Only the buyer's own contact is ever listed. */
  marketing: CheckoutMarketingSchema.optional(),
});
export type CreateDataOrderInput = z.infer<typeof CreateDataOrderInputSchema>;

/** Buying without an account: same as above plus an optional email for receipts. */
export const GuestDataOrderInputSchema = CreateDataOrderInputSchema.extend({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .max(200)
    .email('Enter a valid email address, or leave it empty.')
    .optional()
    .or(z.literal('').transform(() => undefined)),
});
export type GuestDataOrderInput = z.infer<typeof GuestDataOrderInputSchema>;

/** One line of "track my order" results (no payment or provider details). */
export const TrackedDataOrderSchema = z.object({
  id: z.string(),
  /** Short reference shown to people (PJD-2612-0001); absent on older orders. */
  ref: z.string().nullable().optional(),
  bundleLabel: z.string(),
  network: z.string(),
  size: z.string(),
  recipientNumber: z.string(),
  orderStatus: DataOrderStatusSchema,
  paymentStatus: DataPaymentStatusSchema,
  createdAt: z.string(),
  completedAt: z.string().nullable(),
});
export type TrackedDataOrder = z.infer<typeof TrackedDataOrderSchema>;

// ─────────────────────────────────────────────────────────────────────
// EliteData API response shapes (what the provider sends back)
// ─────────────────────────────────────────────────────────────────────

export const EliteDataBalanceResponseSchema = z.object({
  success: z.literal(true),
  data: z.object({
    username: z.string(),
    balance: z.number(),
    currency: z.string(),
    status: z.string(),
  }),
});
export type EliteDataBalanceResponse = z.infer<typeof EliteDataBalanceResponseSchema>;

export const EliteDataBundleSchema = z.object({
  bundleId: z.union([z.string(), z.number()]).transform((v) => String(v)),
  network: z.string(),
  size: z.union([z.string(), z.number()]).transform((v) => String(v)),
  price: z.coerce.number(),
  label: z.string().nullish().transform((v) => v ?? ''),
});
export type EliteDataBundle = z.infer<typeof EliteDataBundleSchema>;

export const EliteDataBundleListResponseSchema = z.object({
  success: z.literal(true),
  bundles: z.array(EliteDataBundleSchema),
});

/**
 * The provider's order object. Its documentation and its live API differ
 * (the live API sends a numeric `id` and leaves out bundleSize, pricePaid,
 * recipientNumber and createdAt), so only the fields we act on are read,
 * every one is optional, and ids are accepted as strings or numbers.
 * A reply that can't be read must never be mistaken for a failure.
 */
const idLike = z.union([z.string(), z.number()]).transform((v) => String(v));
const optStr = z.union([z.string(), z.number()]).transform((v) => String(v)).nullish();

export const EliteDataOrderSchema = z
  .object({
    id: idLike.nullish(),
    orderId: idLike.nullish(),
    clientReference: optStr,
    apiReference: optStr,
    reference: optStr,
    status: optStr,
    bundleSize: optStr,
    pricePaid: z.union([z.number(), z.string()]).nullish(),
    recipientNumber: optStr,
    createdAt: optStr,
  })
  .passthrough()
  .transform((o) => ({
    ...o,
    id: o.id ?? o.orderId ?? null,
    clientReference: o.clientReference ?? o.apiReference ?? o.reference ?? null,
    status: o.status ?? null,
  }));
export type EliteDataOrder = z.infer<typeof EliteDataOrderSchema>;

export const EliteDataPurchaseResponseSchema = z
  .object({
    success: z.boolean().optional(),
    order: EliteDataOrderSchema.optional(),
    data: EliteDataOrderSchema.optional(),
  })
  .passthrough();
export type EliteDataPurchaseResponse = z.infer<typeof EliteDataPurchaseResponseSchema>;

export const EliteDataVerifyNumberResponseSchema = z.object({
  success: z.literal(true),
  status: z.string(),
  message: z.string(),
});
export type EliteDataVerifyNumberResponse = z.infer<typeof EliteDataVerifyNumberResponseSchema>;

export const EliteDataOrderStatusResponseSchema = z
  .object({
    success: z.boolean().optional(),
    order: EliteDataOrderSchema.optional(),
    data: z.union([EliteDataOrderSchema, z.array(EliteDataOrderSchema)]).optional(),
    orders: z.array(EliteDataOrderSchema).optional(),
  })
  .passthrough();

/** Webhook body the provider POSTs when an order's status changes. */
export const EliteDataWebhookSchema = z
  .object({
    orderId: idLike.nullish(),
    id: idLike.nullish(),
    apiReference: optStr,
    clientReference: optStr,
    reference: optStr,
    status: optStr,
    phone: optStr,
    network: optStr,
    size: optStr,
  })
  .passthrough();
export type EliteDataWebhook = z.infer<typeof EliteDataWebhookSchema>;

// ─────────────────────────────────────────────────────────────────────
// Customer-facing shapes (safe projections — no provider cost)
// ─────────────────────────────────────────────────────────────────────

export const CustomerDataBundleSchema = z.object({
  id: z.string(),
  network: z.string(),
  size: z.string(),
  label: z.string(),
  sellPriceGhs: z.number().nonnegative(),
  displayOrder: z.number().int(),
  /** On sale now: the sale price and badge (limits are checked at checkout). */
  sale: z.object({ promotionId: z.string(), badge: z.string().nullable(), priceGhs: z.number(), wasGhs: z.number(), bonusUnits: z.number(), newCustomersOnly: z.boolean().optional() }).nullable().optional(),
});
export type CustomerDataBundle = z.infer<typeof CustomerDataBundleSchema>;

export const DataNumberVerificationSchema = z.object({
  phone: z.string(),
  status: z.enum(['verified', 'unverified', 'invalid']),
  message: z.string(),
  verifiedAt: z.string(),
  expiresAt: z.string(),
});
export type DataNumberVerification = z.infer<typeof DataNumberVerificationSchema>;

export const DataPricingConfigSchema = z.object({
  markupPercent: z.number().min(0).max(100),
  minPurchaseGhs: z.number().nonnegative().nullable(),
  updatedAt: z.string(),
  updatedBy: z.string(),
});
export type DataPricingConfig = z.infer<typeof DataPricingConfigSchema>;

// ─────────────────────────────────────────────────────────────────────
// Admin inputs
// ─────────────────────────────────────────────────────────────────────

export const SetBundleAvailabilityInputSchema = z.object({
  available: z.boolean(),
});
export type SetBundleAvailabilityInput = z.infer<
  typeof SetBundleAvailabilityInputSchema
>;

export const SetBundlePriceInputSchema = z.object({
  sellPriceGhs: z.number().positive().max(10_000),
});
export type SetBundlePriceInput = z.infer<typeof SetBundlePriceInputSchema>;

export const UpdateBundleInputSchema = z
  .object({
    label: z.string().trim().min(1).max(120).optional(),
    sellPriceGhs: z.number().positive().max(10_000).optional(),
    displayOrder: z.number().int().min(0).max(99_999).optional(),
    availableToCustomers: z.boolean().optional(),
    active: z.boolean().optional(),
  })
  .refine((d) => Object.keys(d).length > 0, {
    message: 'At least one field must be provided.',
  });
export type UpdateBundleInput = z.infer<typeof UpdateBundleInputSchema>;

export const SetGlobalMarkupInputSchema = z.object({
  markupPercent: z.number().min(0).max(200),
});
export type SetGlobalMarkupInput = z.infer<typeof SetGlobalMarkupInputSchema>;