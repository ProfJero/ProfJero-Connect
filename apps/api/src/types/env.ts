import type { Admin, Customer } from '@profjero/shared';

export interface Env {
  ENVIRONMENT: 'development' | 'staging' | 'production';
  FIREBASE_PROJECT_ID: string;
  FIREBASE_CLIENT_EMAIL: string;
  FIREBASE_PRIVATE_KEY: string;

  /**
   * Which SMS provider to use. Defaults to "mock" when unset, so a
   * misconfigured environment can never accidentally spend real credits.
   */
  /** Shared cache (KV). Optional: without it, caches are per server only. */
  CACHE?: KVNamespace;
  SMS_PROVIDER?: 'mock' | 'arkesel';

  /** Arkesel v2 API key. Required when SMS_PROVIDER=arkesel. */
  ARKESEL_API_KEY?: string;

  /**
   * When "true", Arkesel messages are sent in sandbox mode:
   * validated by Arkesel but not delivered and not billed. Only matters
   * when SMS_PROVIDER=arkesel.
   */
  ARKESEL_SANDBOX?: string;

  /**
   * Public URL that Arkesel should POST delivery status to.
   * Example: "https://api.profjero.com/webhooks/arkesel"
   * Leave unset in local dev — Arkesel can't reach localhost anyway.
   */
  ARKESEL_WEBHOOK_URL?: string;

  /**
   * Shared secret for the delivery-status webhook. The provider doesn't
   * sign callbacks, so when this is set we append `token=<secret>` to the
   * callback URL and reject callbacks that don't carry it. Strongly
   * recommended in production (see System → Configuration).
   */
  ARKESEL_WEBHOOK_SECRET?: string;

  /**
   * Paystack secret key. Required for payment initiation and webhook
   * signature verification. Use sk_test_* in development, sk_live_* in
   * production. Never expose to a browser.
   */
  PAYSTACK_SECRET_KEY?: string;

  /**
   * Which provider record to log sends against. Defaults to sms_gw_01.
   * This is an internal ID; the admin UI never sees the driver behind it.
   */
  DEFAULT_SMS_PROVIDER_ID?: string;

  /**
   * Resend API key for transactional customer email (payment receipts,
   * Sender ID decisions, low balance). When unset, email is skipped and
   * only in-app notifications are created — safe to deploy unconfigured.
   */
  RESEND_API_KEY?: string;

  /**
   * Send email from a Gmail account (preferred until there is a custom
   * domain): the address, and a Google "app password" for it (Google
   * Account → Security → 2-Step Verification → App passwords).
   */
  GMAIL_USER?: string;
  GMAIL_APP_PASSWORD?: string;

  /** From header for customer email, e.g. "ProfJero Connect <hello@profjeroconnect.com>". */
  EMAIL_FROM?: string;

  /**
   * Public URL of the customer platform, e.g. "https://profjeroconnect-customer.pages.dev".
   * Used for payment return URLs (when the request has no allowed Origin)
   * and for links in notification emails.
   */
  CUSTOMER_APP_URL?: string;
  /** Admin site, linked from operator alert emails. */
  ADMIN_APP_URL?: string;
  /** Web Push (VAPID) keys for admin push notifications, base64url. Secrets. */
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  /** ProfJero HQ summary key (GET /hq/summary). Unset or under 32 characters: the address is off. */
  HQ_SUMMARY_KEY?: string;
  /** VAPID contact (https URL or mailto:), sent to push services. */
  VAPID_SUBJECT?: string;
  /** The API's own public address, for webhook URLs (default: the workers.dev address). */
  API_PUBLIC_URL?: string;
  /** Outside requests allowed per invocation (default 50, the Workers Free limit; e.g. 10000 on Workers Paid). */
  SUBREQUEST_LIMIT?: string;

  // ─────────────────────────────────────────────────────────────────
  // Data bundles (EliteData)
  // ─────────────────────────────────────────────────────────────────

  /**
   * EliteData API token. Sent as `Authorization: Bearer <token>` on
   * every request. Required for any data-bundle operation (balance,
   * bundle list, purchase, verify number, order status).
   */
  ELITEDATA_API_KEY?: string;

  /**
   * EliteData base URL. Defaults to https://elitedatagh.com when unset.
   * Only override this if they issue you a different host (staging,
   * alternate region) or you're pointing at a mock during development.
   */
  ELITEDATA_BASE_URL?: string;

  /**
   * Shared secret appended to the EliteData webhook URL as ?token=...
   * so we can reject forged webhook requests. EliteData does not sign
   * payloads (same gap as Arkesel). Without this, anyone who knows the
   * webhook path can POST a fake "DELIVERED" event.
   *
   * Webhook URL to give the provider:
   *   https://<api-host>/webhooks/elitedata?token=<this secret>
   */
  ELITEDATA_WEBHOOK_SECRET?: string;

  /**
   * OrderMart (ordermartgh.com). omk_test_… keys simulate orders, omk_live_…
   * keys spend real money. Webhooks: POST
   *   https://<api-host>/webhooks/data/ordermart/<ORDERMART_WEBHOOK_TOKEN>
   * signed with ORDERMART_WEBHOOK_SECRET (the whsec_… OrderMart shows once).
   */
  ORDERMART_API_KEY?: string;
  ORDERMART_WEBHOOK_SECRET?: string;
  ORDERMART_WEBHOOK_TOKEN?: string;
  /** Defaults to https://ordermartgh.com/api/v1. */
  ORDERMART_BASE_URL?: string;

  /**
   * DataPlug / JustBuy cheap data API (api.dataplug.store). No sandbox.
   * Webhooks: POST https://<api-host>/webhooks/data/dataplug/<DATAPLUG_WEBHOOK_TOKEN>
   * signed with DATAPLUG_WEBHOOK_SECRET.
   */
  DATAPLUG_API_KEY?: string;
  DATAPLUG_WEBHOOK_SECRET?: string;
  DATAPLUG_WEBHOOK_TOKEN?: string;
  /** Defaults to https://api.dataplug.store/functions/v1. */
  DATAPLUG_BASE_URL?: string;
  /** DataPlug Delivery Progress key (dpk_…): live delivery estimates. Read-only and browser-safe, but kept on the server. */
  DATAPLUG_PROGRESS_KEY?: string;

  /**
   * iDataGH (idatagh.com): results checkers and airtime. No sandbox: every
   * order spends real money. Webhooks: POST
   *   https://<api-host>/webhooks/vas/idatagh/<IDATAGH_WEBHOOK_TOKEN>
   * signed (X-Tera-Signature) with the secret iDataGH returns when the
   * webhook is registered. That secret is kept encrypted in the database;
   * IDATAGH_WEBHOOK_SECRET, when set, is used instead.
   */
  IDATAGH_API_KEY?: string;
  IDATAGH_WEBHOOK_TOKEN?: string;
  IDATAGH_WEBHOOK_SECRET?: string;
  /** Defaults to https://idatagh.com/wp-json/custom/v1. */
  IDATAGH_BASE_URL?: string;
  /**
   * Encrypts results-checker PINs at rest (AES-256-GCM). At least 16
   * characters; 32 random bytes recommended. Keep a copy: if it is lost,
   * PINs must be fetched again from iDataGH (Admin → Checkers → Recovery).
   */
  CHECKER_PIN_KEY?: string;

  /**
   * Domain for the placeholder email sent to the payment gateway when a
   * guest buys data without giving an email (the gateway requires one).
   * Defaults to profjeroconnect.pages.dev.
   */
  GUEST_EMAIL_DOMAIN?: string;

  /**
   * Temporary token for a one-off, operator-approved provider test
   * (POST /webhooks/diag/provider-test with X-Diag-Token). Unset normally:
   * the route answers 404 when it is missing.
   */
  DIAG_TOKEN?: string;

  /**
   * Provider record ID for logging data bundle calls. Defaults to
   * data_gw_01. Internal — never exposed in customer API responses.
   */
  DEFAULT_DATA_PROVIDER_ID?: string;
}

/**
 * Variables attached to the Hono context by middleware.
 *
 * Both admin and customer middlewares write into this same shape. A given
 * request is one or the other:
 *   - admin routes    → requireAuth  sets `admin`
 *   - customer routes → customerAuth sets `customer` + `projectId`
 *
 * `admin` is typed as required for backward compatibility with existing
 * admin handlers (making it optional would force non-null assertions in
 * ~20 places). It is only actually set on admin routes; customer routes
 * never read it.
 *
 * `customer` and `projectId` are optional from the other side, for the
 * same reason.
 */
export interface AuthVariables {
  requestId: string;
  /**
   * Set when a 403 is a normal sign-up step (not yet a customer, email not
   * confirmed, sign-ups paused) so Monitoring doesn't log it as a
   * security event.
   */
  onboarding?: boolean;
  admin: Admin;
  customer?: Customer;
  projectId?: string;
}