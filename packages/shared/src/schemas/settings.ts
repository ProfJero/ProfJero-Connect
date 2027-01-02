import { DataRoutingSettingsSchema, DEFAULT_DATA_ROUTING, type DataRoutingSettings } from './dataProviders';
import { CheckerSettingsSchema, DEFAULT_CHECKER_SETTINGS, type CheckerSettings } from './checkers';
import { DEFAULT_SERVICE_SETTINGS, ServiceSettingsSchema, type ServiceSettings } from './services';
import { AppearanceSettingsSchema, DEFAULT_APPEARANCE_SETTINGS, type AppearanceSettings } from './themes';
import { AnnouncementSettingsSchema, DEFAULT_ANNOUNCEMENT_SETTINGS, type AnnouncementSettings } from './announcements';
import { PromotionSettingsSchema, DEFAULT_PROMOTION_SETTINGS, type PromotionSettings } from './promotions';
import { MarketingSettingsSchema, DEFAULT_MARKETING_SETTINGS, type MarketingSettings } from './marketing';
import { DEFAULT_WHATSAPP_CHANNEL, WHATSAPP_CHANNEL_RE, tidyAddress } from '../lib/business';
import { z } from 'zod';
import { AdminRoleSchema, AdminStatusSchema } from './admin';
import { ContentRulesSchema, DEFAULT_CONTENT_RULES } from '../lib/contentRules';

/**
 * Platform settings, stored as fixed-ID docs in the `settings` collection
 * (settings/general, settings/sms, …). Every field has a default so a
 * fresh deployment works with no settings written; the API merges stored
 * values over these defaults on read.
 *
 * Each section is enforced somewhere real — see the comments.
 */

export const GeneralSettingsSchema = z.object({
  /** Shown in the admin + customer UI and in emails. */
  platformName: z.string().trim().min(1).max(60),
  /** Customer-facing support contact (customer sidebar, emails, signup). */
  supportEmail: z.string().trim().email().max(200).nullable(),
  supportPhone: z.string().trim().max(30).nullable(),
  address: z.string().trim().max(200).transform((v) => tidyAddress(v)).nullable(),
  /** Registered business name; the platform name is the trading name. Shown on Terms, Privacy and the footer. */
  legalName: z.string().trim().min(1).max(120).default('ProfJero Digital Studio'),
  /** Business registration number. Empty = not shown anywhere; once set it appears on Terms, Privacy and the footer. */
  registrationNumber: z.string().trim().max(60).nullable().default(null),
  /** IANA zone used for daily report boundaries in the admin UI. */
  timezone: z.string().trim().min(1).max(60),
  /** WhatsApp number for the public "Chat on WhatsApp" link. Empty = use the support phone. */
  whatsappNumber: z.string().trim().max(30).nullable().default(null),
  /** "Follow our WhatsApp Channel" link (dashboard card, receipts, home page, footer). Empty = hidden everywhere. */
  whatsappChannelUrl: z
    .string()
    .trim()
    .max(200)
    .regex(WHATSAPP_CHANNEL_RE, 'Use a WhatsApp Channel link, like https://whatsapp.com/channel/…')
    .nullable()
    .default(DEFAULT_WHATSAPP_CHANNEL),
  /** Show the live "messages delivered / bundles delivered" strip on the home page. Off until the numbers look credible. */
  homeShowStats: z.boolean().default(false),
  /** Real customer testimonials. The home page section stays hidden while this is empty. */
  homeTestimonials: z
    .array(
      z.object({
        quote: z.string().trim().min(10).max(400),
        name: z.string().trim().min(2).max(80),
        role: z.string().trim().max(80).nullable().default(null),
      }),
    )
    .max(6)
    .default([]),
});
export type GeneralSettings = z.infer<typeof GeneralSettingsSchema>;

export const SmsSettingsSchema = z.object({
  /** Units credited to every new customer signup. 0 = no free credit. */
  starterUnits: z.number().int().min(0).max(1000),
  /** Low-balance alert level given to new customer wallets. null = off. */
  defaultLowBalanceThreshold: z.number().int().min(1).max(10_000_000).nullable(),
  /** Hard cap on unique recipients per customer send. */
  maxRecipientsPerSend: z.number().int().min(1).max(10000),
  /** Shown to customers when they request a Sender ID. */
  senderIdReviewSla: z.string().trim().min(1).max(80),
  /**
   * Approve Sender IDs that pass the automatic screen immediately.
   * Off = every request waits for an admin.
   */
  senderIdAutoApproval: z.boolean().default(true),
  /**
   * Default most Sender IDs (approved + pending) one account may hold.
   * null = no limit. Each account can be given its own limit in admin.
   */
  maxSenderIdsPerAccount: z.number().int().min(1).max(1000).nullable().default(5),
  /**
   * Ask the SMS provider about a message after this many minutes without a
   * delivery receipt (background job, every 30 minutes).
   */
  receiptPollAfterMinutes: z.number().int().min(5).max(1440).default(30),
  /** ProfJero's own content rules (block or warn), checked before sending. */
  contentRules: ContentRulesSchema.default(DEFAULT_CONTENT_RULES),
});
export type SmsSettings = z.infer<typeof SmsSettingsSchema>;

export const PaymentSettingsSchema = z.object({
  /** Kill switch for customer top-ups (admin-initiated payments unaffected). */
  customerTopupsEnabled: z.boolean(),
  /** Shown on Add Funds while top-ups are disabled. */
  topupsDisabledMessage: z.string().trim().max(200).nullable(),
  /**
   * Added to the amount charged at the payment gateway for customer
   * purchases (data bundles and SMS top-ups). Never shown in our apps:
   * customers see the plain price; only the payment page shows the total.
   */
  serviceChargePercent: z.number().min(0).max(10).default(2),
  /** Kept by the payment gateway per charge — used for profit reports only. */
  gatewayFeePercent: z.number().min(0).max(10).default(1.98),
  /** Fee for topping up the data provider wallet — used for profit reports only. */
  providerDepositFeePercent: z.number().min(0).max(20).default(3),
  /**
   * A paid data order that can't be delivered (provider balance low, or
   * delivery failed) is held this long for a retry before it is refunded
   * automatically.
   */
  dataHoldHours: z.number().int().min(1).max(168).default(24),
  /** Retry held orders by themselves once the provider balance covers them (oldest first). */
  dataAutoRetryOnBalance: z.boolean().default(true),
  /** Stop new data bundle orders (customers see dataSalesPausedMessage). Paid orders still finish. */
  dataSalesPaused: z.boolean().default(false),
  dataSalesPausedMessage: z.string().trim().max(200).nullable().default(null),
  /** Night-time notice at data checkout, the home quick-buy and the order page (Ghana time = UTC). */
  dataNightNoticeEnabled: z.boolean().default(true),
  dataNightNoticeStart: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM (24-hour)').default('22:00'),
  dataNightNoticeEnd: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM (24-hour)').default('06:00'),
  dataNightNoticeMessage: z.string().trim().min(1).max(200).default('Orders placed late at night may be delivered in the morning.'),
  /** Retries of a temporary failure per order (provider rejections are never retried). */
  dataMaxRetries: z.number().int().min(0).max(3).default(3),
  /** Most requests of any kind sent to the data provider per minute. */
  dataProviderMaxPerMinute: z.number().int().min(1).max(120).default(20),
  /** Failed or rejected orders in a row that stop all provider sends until an admin resumes. */
  dataCircuitThreshold: z.number().int().min(2).max(20).default(3),
});
export type PaymentSettings = z.infer<typeof PaymentSettingsSchema>;

export const NotificationSettingsSchema = z.object({
  /** Operators who receive admin alert emails. */
  adminAlertEmails: z.array(z.string().trim().email()).max(10),
  emailOnSenderIdRequest: z.boolean(),
  emailOnNewCustomer: z.boolean(),
  emailOnPaymentReceived: z.boolean(),
  emailOnProviderLowBalance: z.boolean(),
  /** Error spikes, abuse spikes, crashing screens (Monitoring). */
  emailOnIncidents: z.boolean().default(true),
  /** A paid data order was put on hold (not delivered yet). */
  emailOnDataOrderHeld: z.boolean().default(true),
  /**
   * Optional SMS alerts to an operator phone (held data orders), sent
   * through our SMS provider from this Sender ID. Both needed.
   */
  adminAlertPhone: z.string().trim().max(20).nullable().default(null),
  adminAlertSenderId: z.string().trim().max(11).nullable().default(null),
  /** Provider credit level that raises an alert. null = no balance alert. */
  providerLowBalanceCredits: z.number().int().min(0).max(100_000_000).nullable(),
});
export type NotificationSettings = z.infer<typeof NotificationSettingsSchema>;

export const SecuritySettingsSchema = z.object({
  /** Kill switch for new customer registrations. */
  customerSignupsEnabled: z.boolean(),
  /** Customer SMS sends (requests) allowed per minute, per account. */
  customerSendsPerMinute: z.number().int().min(1).max(600),
  /** Customer API calls allowed per minute, per account (all endpoints). */
  customerRequestsPerMinute: z.number().int().min(10).max(6000),
});
export type SecuritySettings = z.infer<typeof SecuritySettingsSchema>;

export const SETTINGS_SECTIONS = ['general', 'sms', 'payments', 'notifications', 'security', 'dataRouting', 'checkers', 'services', 'announcements', 'promotions', 'appearance', 'marketing'] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

export const SettingsSchemas = {
  general: GeneralSettingsSchema,
  sms: SmsSettingsSchema,
  payments: PaymentSettingsSchema,
  notifications: NotificationSettingsSchema,
  security: SecuritySettingsSchema,
  dataRouting: DataRoutingSettingsSchema,
  checkers: CheckerSettingsSchema,
  services: ServiceSettingsSchema,
  announcements: AnnouncementSettingsSchema,
  promotions: PromotionSettingsSchema,
  appearance: AppearanceSettingsSchema,
  marketing: MarketingSettingsSchema,
} as const;

export interface PlatformSettings {
  general: GeneralSettings;
  sms: SmsSettings;
  payments: PaymentSettings;
  notifications: NotificationSettings;
  security: SecuritySettings;
  dataRouting: DataRoutingSettings;
  checkers: CheckerSettings;
  services: ServiceSettings;
  announcements: AnnouncementSettings;
  promotions: PromotionSettings;
  appearance: AppearanceSettings;
  marketing: MarketingSettings;
}

export const DEFAULT_SETTINGS: PlatformSettings = {
  general: {
    platformName: 'ProfJero Connect',
    legalName: 'ProfJero Digital Studio',
    registrationNumber: null,
    supportEmail: null,
    supportPhone: null,
    address: null,
    timezone: 'Africa/Accra',
    whatsappNumber: null,
    whatsappChannelUrl: DEFAULT_WHATSAPP_CHANNEL,
    homeShowStats: false,
    homeTestimonials: [],
  },
  sms: {
    starterUnits: 3,
    defaultLowBalanceThreshold: null,
    maxRecipientsPerSend: 1000,
    senderIdReviewSla: 'up to 1 business day',
    senderIdAutoApproval: true,
    maxSenderIdsPerAccount: 5,
    receiptPollAfterMinutes: 30,
    contentRules: DEFAULT_CONTENT_RULES,
  },
  payments: {
    customerTopupsEnabled: true,
    topupsDisabledMessage: null,
    serviceChargePercent: 2,
    gatewayFeePercent: 1.98,
    providerDepositFeePercent: 3,
    dataHoldHours: 24,
    dataAutoRetryOnBalance: true,
    dataSalesPaused: false,
    dataNightNoticeEnabled: true,
    dataNightNoticeStart: '22:00',
    dataNightNoticeEnd: '06:00',
    dataNightNoticeMessage: 'Orders placed late at night may be delivered in the morning.',
    dataSalesPausedMessage: null,
    dataMaxRetries: 3,
    dataProviderMaxPerMinute: 20,
    dataCircuitThreshold: 3,
  },
  notifications: {
    adminAlertEmails: [],
    emailOnSenderIdRequest: true,
    emailOnNewCustomer: true,
    emailOnPaymentReceived: false,
    emailOnProviderLowBalance: true,
    emailOnIncidents: true,
    emailOnDataOrderHeld: true,
    adminAlertPhone: null,
    adminAlertSenderId: null,
    providerLowBalanceCredits: null,
  },
  security: {
    customerSignupsEnabled: true,
    customerSendsPerMinute: 30,
    customerRequestsPerMinute: 300,
  },
  dataRouting: DEFAULT_DATA_ROUTING,
  checkers: DEFAULT_CHECKER_SETTINGS,
  services: DEFAULT_SERVICE_SETTINGS,
  announcements: DEFAULT_ANNOUNCEMENT_SETTINGS,
  promotions: DEFAULT_PROMOTION_SETTINGS,
  appearance: DEFAULT_APPEARANCE_SETTINGS,
  marketing: DEFAULT_MARKETING_SETTINGS,
};

// ─────────────────────────────────────────────────────────────────────
// Team (admins)
// ─────────────────────────────────────────────────────────────────────

export const CreateAdminInputSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(200),
  displayName: z.string().trim().min(1).max(100),
  role: AdminRoleSchema,
});
export type CreateAdminInput = z.infer<typeof CreateAdminInputSchema>;

export const UpdateAdminInputSchema = z
  .object({
    displayName: z.string().trim().min(1).max(100).optional(),
    role: AdminRoleSchema.optional(),
    status: AdminStatusSchema.optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: 'Nothing to update.' });
export type UpdateAdminInput = z.infer<typeof UpdateAdminInputSchema>;

export const UpdateMeInputSchema = z.object({
  displayName: z.string().trim().min(1).max(100),
});

// ─────────────────────────────────────────────────────────────────────
// Audit log
// ─────────────────────────────────────────────────────────────────────

export const AuditLogSchema = z.object({
  id: z.string(),
  actorUid: z.string(),
  actorEmail: z.string().nullable(),
  actorRole: z.string().nullable(),
  action: z.string(),
  category: z.string(),
  targetId: z.string().nullable(),
  method: z.string(),
  path: z.string(),
  status: z.number().int(),
  summary: z.string(),
  details: z.record(z.unknown()).nullable(),
  requestId: z.string().nullable(),
  createdAt: z.string(),
});
export type AuditLog = z.infer<typeof AuditLogSchema>;

// ─────────────────────────────────────────────────────────────────────
// Admin alerts (bell)
// ─────────────────────────────────────────────────────────────────────

export const AdminAlertSchema = z.object({
  id: z.string(),
  type: z.enum([
    'sender_id_requests',
    'database_usage',
    'low_balance_wallets',
    'provider_balance',
    'provider_error',
    'failed_payments',
    'stuck_messages',
    'new_customers',
    'cron_stale',
    'error_spike',
    'security_spike',
    'client_errors',
    'data_orders_review',
    'data_orders_held',
    'data_verification_long',
    'email_failing',
    'subrequest_limit',
    'data_provider_paused',
    'data_refunds_failed',
    'payments_pending',
    'data_provider_low',
    'data_provider_refunds_due',
    'checker_orders_held',
    'checker_orders_review',
    'checker_refunds_failed',
    'checker_supplier_low',
    'checker_sms_failed', 'data_delivery_disputed', 'promo_loss', 'theme_eid', 'sms_content_refused',
    'data_complaints',
  ]),
  severity: z.enum(['info', 'warning', 'error']),
  title: z.string(),
  body: z.string(),
  link: z.string(),
  count: z.number().int().nonnegative(),
  /** Time of the newest event behind this alert. */
  latestAt: z.string(),
  unread: z.boolean(),
  /** A serious problem that is still happening: stays listed (even when read) until it's resolved. */
  ongoing: z.boolean().optional(),
});
export type AdminAlert = z.infer<typeof AdminAlertSchema>;
