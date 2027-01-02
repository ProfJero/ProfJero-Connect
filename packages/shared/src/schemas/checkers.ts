import { CheckoutMarketingSchema } from './marketing';
import type { CustomerPromo, OrderPromo } from './promotions';
import { z } from 'zod';

/**
 * WAEC results checkers (BECE, WASSCE), bought from iDataGH.
 *
 * PINs and serials never appear in these shapes except CheckerPinSchema,
 * which only travels to the buyer (after payment and purchase) or to an
 * admin who used the audited "Reveal".
 */

export const CHECKER_EXAMS = ['bece', 'wassce'] as const;
export const CheckerExamSchema = z.enum(CHECKER_EXAMS);
export type CheckerExam = z.infer<typeof CheckerExamSchema>;

export const CHECKER_EXAM_NAMES: Record<CheckerExam, string> = { bece: 'BECE', wassce: 'WASSCE' };
/** Where results are checked, used until the supplier tells us (it sends `website`). */
export const CHECKER_DEFAULT_WEBSITES: Record<CheckerExam, string> = {
  bece: 'https://eresults.waecgh.org/',
  wassce: 'https://ghana.waecdirect.org/',
};

const ExamProductSchema = z.object({
  /** On sale to customers. */
  enabled: z.boolean().default(false),
  /** Our selling price for one checker (GHS). Null = not priced yet (cannot be sold). */
  priceGhs: z.number().min(1).max(1000).nullable().default(null),
});
export type CheckerExamProduct = z.infer<typeof ExamProductSchema>;

export const CheckerSettingsSchema = z.object({
  products: z.object({
    bece: ExamProductSchema.default({ enabled: false, priceGhs: null }),
    wassce: ExamProductSchema.default({ enabled: false, priceGhs: null }),
  }).default({ bece: { enabled: false, priceGhs: null }, wassce: { enabled: false, priceGhs: null } }),
  /** Paid but not bought (supplier out of stock, low balance, paused): refunded automatically after this many hours. */
  holdHours: z.number().min(0.25).max(72).default(2),
  /** Pass the buyer's phone to the supplier (it may then send its own SMS). Off: we send the PIN ourselves. */
  sendPhoneToSupplier: z.boolean().default(false),
  /** Sender ID for PIN texts. Must be approved at the SMS provider. */
  smsSenderId: z.string().trim().min(1).max(11).default('PJ-Connect'),
  /** Alert when the supplier wallet falls below this (GHS). Null = off. */
  lowBalanceGhs: z.number().min(0).max(100000).nullable().default(50),
  /** Results-day banner on the home and checkers pages. */
  resultsBannerEnabled: z.boolean().default(false),
  resultsBannerMessage: z.string().trim().max(160).nullable().default(null),
});
export type CheckerSettings = z.infer<typeof CheckerSettingsSchema>;

export const DEFAULT_CHECKER_SETTINGS: CheckerSettings = {
  products: { bece: { enabled: false, priceGhs: null }, wassce: { enabled: false, priceGhs: null } },
  holdHours: 2,
  sendPhoneToSupplier: false,
  smsSenderId: 'PJ-Connect',
  lowBalanceGhs: 50,
  resultsBannerEnabled: false,
  resultsBannerMessage: null,
};

// ─────────────────────────────────────────────────────────────────────
// Orders
// ─────────────────────────────────────────────────────────────────────

export const CheckerOrderStatusSchema = z.enum([
  'pending_payment',
  /** Paid; buying from the supplier. */
  'processing',
  /** Paid but the supplier couldn't sell (out of stock, our balance, paused). Retried; refunded after the hold window. */
  'on_hold',
  'delivered',
  'refunded',
  /** Payment failed or abandoned. */
  'cancelled',
  /** Something needs a person (amount mismatch, unknown outcome that couldn't be settled). Never refunded automatically. */
  'needs_attention',
]);
export type CheckerOrderStatus = z.infer<typeof CheckerOrderStatusSchema>;

export const CheckerLineSchema = z.object({
  n: z.number().int().min(1),
  /** Sent to the supplier; retrying with it returns the same PIN. */
  clientReference: z.string(),
  status: z.enum(['pending', 'bought', 'failed']),
  providerOrderId: z.string().nullable(),
  costGhs: z.number().nullable(),
  website: z.string().nullable(),
  /** The encrypted PIN/serial is stored (checkerPins/<orderId>-<n>). */
  pinStored: z.boolean(),
  lastError: z.string().nullable(),
});
export type CheckerLine = z.infer<typeof CheckerLineSchema>;

export const CheckerHistorySchema = z.object({ at: z.string(), status: z.string(), note: z.string(), by: z.string() });
export type CheckerHistoryEntry = z.infer<typeof CheckerHistorySchema>;

export interface CheckerOrder {
  id: string;
  /** Short reference shown to people (PJC-2612-0001); absent on older orders. */
  ref?: string | null;
  projectId: string;
  customerUid: string;
  guest: boolean;
  exam: CheckerExam;
  examName: string;
  quantity: number;
  unitPriceGhs: number;
  amountPesewas: number;
  chargePesewas: number;
  serviceChargePesewas: number;
  /** The promotion used, if any (amountPesewas is already the promo price). */
  promo?: OrderPromo | null;
  promoId?: string | null;
  /** Buyer's phone (233…), for the PIN text and "Resend". Never sent to the supplier unless the setting is on. */
  phone: string;
  customerEmail: string | null;
  /** Wrong access keys tried for this order (guest link); locked for an hour at 10. */
  accessFailures: number;
  accessLockedUntil: string | null;
  paymentReference: string;
  paymentStatus: 'pending' | 'paid' | 'failed' | 'abandoned';
  orderStatus: CheckerOrderStatus;
  lines: CheckerLine[];
  /** Supplier cost of the lines bought (GHS). */
  costGhs: number;
  website: string | null;
  holdReason: string | null;
  heldAt: string | null;
  /** Refunded automatically if still not bought by then. */
  holdUntil: string | null;
  nextRetryAt: string | null;
  /** What the last purchase attempt led to (decides refund vs. review at the end of the hold). */
  lastOutcome: 'bought' | 'unavailable' | 'busy' | 'unknown' | 'account' | 'rejected' | 'blocked' | null;
  /** A purchase run holds the order until then (no two runs buy at once). */
  leaseUntil: string | null;
  purchaseAttempts: number;
  lastError: string | null;
  checkoutUrl: string | null;
  accessCode: string | null;
  paymentConfirmedAt: string | null;
  deliveredAt: string | null;
  smsSentAt: string | null;
  smsError: string | null;
  /** The latest text to the buyer failed (cleared when one gets through). Raises an admin alert. */
  smsFailed?: boolean;
  emailSentAt: string | null;
  lastResendAt: string | null;
  resendCount: number;
  refundedAt: string | null;
  refundError: string | null;
  refundStatus: string | null;
  refundAlertedAt: string | null;
  history: CheckerHistoryEntry[];
  createdAt: string;
  updatedAt: string;
}

/** What a buyer (or tracking) sees: no PINs, costs, keys or provider details. */
export interface CustomerCheckerOrder {
  id: string;
  /** Short reference shown to people (PJC-2612-0001); absent on older orders. */
  ref?: string | null;
  exam: CheckerExam;
  examName: string;
  quantity: number;
  amountGhs: number;
  promo?: CustomerPromo | null;
  phone: string;
  orderStatus: CheckerOrderStatus;
  paymentStatus: CheckerOrder['paymentStatus'];
  website: string | null;
  /** Why it is on hold, in customer words. */
  statusNote: string | null;
  /** When an order on hold is refunded if still not delivered. */
  holdUntil: string | null;
  canResend: boolean;
  createdAt: string;
  deliveredAt: string | null;
}

export const CheckerPinSchema = z.object({ n: z.number(), pin: z.string(), serial: z.string(), website: z.string().nullable() });
export type CheckerPin = z.infer<typeof CheckerPinSchema>;

export interface CheckerCatalogItem {
  exam: CheckerExam;
  name: string;
  priceGhs: number | null;
  /** On sale, priced and in stock: can be bought now. */
  available: boolean;
  inStock: boolean | null;
  website: string;
  /** On sale now (limits are checked at checkout). */
  sale?: { promotionId: string; badge: string | null; priceGhs: number; wasGhs: number; bonusUnits: number } | null;
}
export interface CheckerCatalog {
  items: CheckerCatalogItem[];
  banner: string | null;
}

export const CreateCheckerOrderInputSchema = z.object({
  exam: CheckerExamSchema,
  /** A promo code the buyer typed (the server works out the price). */
  promoCode: z.string().trim().max(24).optional(),
  /** The price (pesewas, before the gateway) the buyer was shown; only compared, never charged. */
  expectedPricePesewas: z.number().int().positive().max(10_000_000).optional(),
  phone: z.string().min(9).max(20),
  method: z.enum(['mobile_money', 'card']).optional(),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .max(200)
    .email('Enter a valid email address, or leave it empty.')
    .optional()
    .or(z.literal('').transform(() => undefined)),
  /** The (unticked by default) offers box. */
  marketing: CheckoutMarketingSchema.optional(),
});
export type CreateCheckerOrderInput = z.infer<typeof CreateCheckerOrderInputSchema>;

export const CheckerAccessInputSchema = z.object({ key: z.string().min(16).max(128) });

/** "Find my checker": the order ID plus the phone number used at purchase. */
export const FindCheckerInputSchema = z.object({
  /** The long order ID or the short reference (PJC-2612-0001). */
  orderId: z.string().trim().max(40),
  phone: z.string().trim().min(9).max(20),
});
