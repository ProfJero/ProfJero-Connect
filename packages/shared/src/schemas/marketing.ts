import { z } from 'zod';

/**
 * Customer list and marketing consent.
 *
 * The exact wording people see next to the (unticked) box. It is saved with
 * every consent, with its version, so we can always show what someone agreed to.
 * Change the wording only together with a new version.
 */
export const MARKETING_WORDING = 'Send me offers and updates from ProfJero Connect and other ProfJero services.';
export const MARKETING_WORDING_VERSION = 'v1';

/** Where someone gave (or took back) their consent. */
export const ConsentSourceSchema = z.enum(['checkout_data', 'checkout_checker', 'checkout_sms', 'account', 'prompt', 'order_page']);
export type ConsentSource = z.infer<typeof ConsentSourceSchema>;
export const OptOutSourceSchema = z.enum(['stop_link', 'account', 'prompt', 'admin']);
export type OptOutSource = z.infer<typeof OptOutSourceSchema>;

/** Sent with a checkout. Absent or false = no change to anyone's consent. */
export const CheckoutMarketingSchema = z.object({
  /** The buyer ticked the box (it starts unticked). */
  optIn: z.boolean().default(false),
  /**
   * Guest data checkout only: the buyer said the recipient number is their own.
   * Without it, a data bundle's recipient number never goes on the list.
   */
  ownNumber: z.boolean().optional(),
});
export type CheckoutMarketing = z.infer<typeof CheckoutMarketingSchema>;

export const MarketingSettingsSchema = z.object({
  /** Offers are only sent from this hour (Ghana time)… */
  sendFromHour: z.number().int().min(0).max(23),
  /** …until this hour (exclusive). */
  sendUntilHour: z.number().int().min(1).max(24),
  /** How many times a day each group can be sent to. */
  groupSendsPerDay: z.number().int().min(1).max(10),
  /** The most offers one person gets in a day, across all groups. */
  offersPerPersonPerDay: z.number().int().min(1).max(5),
  /** The account whose SMS units pay for offers (your own PROFJERO account). */
  defaultProjectId: z.string().trim().max(60).nullable(),
  defaultSenderId: z.string().trim().max(11).nullable(),
});
export type MarketingSettings = z.infer<typeof MarketingSettingsSchema>;
export const DEFAULT_MARKETING_SETTINGS: MarketingSettings = {
  sendFromHour: 8,
  sendUntilHour: 20,
  groupSendsPerDay: 1,
  offersPerPersonPerDay: 1,
  defaultProjectId: null,
  defaultSenderId: 'PROFJERO',
};

export const BuyerServiceSchema = z.enum(['data', 'sms', 'checkers']);
export type BuyerService = z.infer<typeof BuyerServiceSchema>;

export const ConsentStatusSchema = z.enum(['opted_in', 'opted_out', 'said_no', 'not_asked']);
export type ConsentStatus = z.infer<typeof ConsentStatusSchema>;

/** The filters of a group (and of the admin list). All optional. */
export const BuyerFilterSchema = z.object({
  service: BuyerServiceSchema.nullable().default(null),
  /** Bought in the last N days. */
  boughtWithinDays: z.number().int().min(1).max(3650).nullable().default(null),
  /** No purchase in the last N days. */
  notBoughtForDays: z.number().int().min(1).max(3650).nullable().default(null),
  /** Paid at least this much in total (GH₵). */
  minSpentGhs: z.number().min(0).max(1_000_000).nullable().default(null),
  consent: ConsentStatusSchema.nullable().default(null),
});
export type BuyerFilter = z.infer<typeof BuyerFilterSchema>;

export const BuyerGroupInputSchema = z.object({
  name: z.string().trim().min(2).max(60),
  filter: BuyerFilterSchema,
});

export interface BuyerGroup {
  id: string;
  name: string;
  filter: BuyerFilter;
  /** Built in: can't be deleted. */
  builtIn: boolean;
  /** Opted-in people with an SMS number in this group. */
  count?: number;
  lastSentAt: string | null;
}

/** One row of the admin Customers list. */
export interface AdminBuyer {
  id: string;
  kind: 'member' | 'guest';
  name: string | null;
  /** Masked (024 ••• 4567) unless the admin may see full numbers. */
  phone: string | null;
  email: string | null;
  services: BuyerService[];
  orders: number;
  totalPaidGhs: number;
  lastPurchaseAt: string | null;
  consent: ConsentStatus;
  consentSource: string | null;
  consentAt: string | null;
}

export const GroupSendInputSchema = z.object({
  projectId: z.string().trim().min(1).max(60),
  senderId: z.string().trim().min(3).max(11),
  message: z.string().trim().min(5).max(600),
  /** Send one text to this number only (not counted against any limit). */
  testNumber: z.string().trim().min(9).max(20).optional(),
});
export type GroupSendInput = z.infer<typeof GroupSendInputSchema>;

export const StopOffersInputSchema = z.object({ contact: z.string().trim().min(5).max(200) });

export const MemberMarketingInputSchema = z.object({
  optIn: z.boolean(),
  source: z.enum(['account', 'prompt']).default('account'),
});

export interface MemberMarketing {
  optIn: boolean;
  /** The one-time dashboard question has been answered (or there is already a choice). */
  promptAnswered: boolean;
  consentAt: string | null;
  consentSource: string | null;
  wording: string;
}

/** The second chance on a guest's order page, when the box wasn't ticked at checkout. */
export const OrderOffersKindSchema = z.enum(['data', 'checker']);
export type OrderOffersKind = z.infer<typeof OrderOffersKindSchema>;
export const OrderOffersAnswerSchema = z.object({
  kind: OrderOffersKindSchema,
  order: z.string().regex(/^pj[dk]_[a-f0-9]{24}$/),
  yes: z.boolean(),
  /** Data orders: is the number the data went to the guest's own? */
  ownNumber: z.boolean().optional(),
});
export type OrderOffersAnswer = z.infer<typeof OrderOffersAnswerSchema>;
export interface OrderOffersAsk {
  ask: boolean;
  /** Data orders: ask whether this number (as shown) is theirs. */
  ownNumberFor: string | null;
  hasEmail: boolean;
}
