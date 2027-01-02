import { buyerPurchaseWrites, type OrderMarketing } from './buyers';
import { toCustomerPromo } from '@profjero/shared';
import { adminOrderLabel, displayOrderRef } from '@profjero/shared';
import { assertShownPrice, livePromotions, parseOrderPromo, promoUseWrites, quoteCheckout, rejectBadCode, saleFor, toOrderPromo } from './promotions';
import { invalidateReportMonth } from './profitReport';
/**
 * Results checkers (BECE, WASSCE): checkout, purchase from iDataGH, PIN
 * delivery, holds and refunds.
 *
 * Money and PIN safety:
 * - Nothing is bought until Paystack confirms a payment of the exact amount.
 * - A purchase run claims the order first (leaseUntil), so the webhook,
 *   the order page and the cron can't buy at the same time.
 * - Every line has its own client_reference (<order>-<n>); iDataGH returns
 *   the original PIN for a repeated reference, so a lost reply is settled
 *   by asking again, never by buying twice.
 * - PINs are stored only encrypted (checkerPins/<order>-<n>) and only once
 *   the payment is confirmed and the purchase succeeded. They are never
 *   logged, put in notifications, audit entries or admin emails.
 * - If iDataGH can't sell (out of stock, our balance, paused), the order is
 *   held and retried; it is refunded automatically after the hold window.
 *   An outcome that stayed unknown is never refunded automatically.
 * - An order is never both delivered and refunded: refund and purchase
 *   take the same lease, a refunded order is never bought, and a failed
 *   refund stops automatic purchases until an admin decides.
 */
import {
  CHECKER_DEFAULT_WEBSITES,
  CHECKER_EXAM_NAMES,
  gatewayAmountPesewas,
  type CheckerCatalog,
  type CheckerExam,
  type CheckerLine,
  type CheckerOrder,
  type CheckerPin,
  type CustomerCheckerOrder,
} from '@profjero/shared';
import { DomainError } from '../lib/domainError';
import {
  firestoreCreateDoc,
  firestoreGetDoc,
  firestoreBatchGet,
  firestoreQuery,
  firestoreUpdateDoc,
  runTransaction,
} from '../lib/firestore';
import { count } from '../lib/monitor';
import { isValidNormalizedPhone, normalizePhone } from '../lib/phone';
import { currentKeyId, open, pinKeyConfigured, seal, sha256Hex, type Sealed } from '../lib/pinCrypto';
import { subrequestsLeft, withReserve } from '../lib/subrequests';
import { constantTimeEqual, hmacSha256Hex } from '../providers/data/http';
import { initializeTransaction, refundTransaction, verifyTransaction } from '../providers/paystackClient';
import { sendAutoSms, checkerPinSms, checkerReturnedSms } from './autoSms';
import { logSend } from '../lib/sendLog';
import { buyChecker, getChecker, idataghConfigured, type CheckerPurchaseResult } from '../providers/vas/idatagh';
import { notifyAdmins, notifyAdminsBySms } from './adminNotify';
import { resetAlertsCache } from './alerts';
import { composeEmail } from './emailTemplate';
import { sendEmail } from './mailer';
import { notifyProject } from './notifications';
import { getSettings } from './settings';
import {
  acquireSupplierSlot,
  getSupplierState,
  logSupplierCall,
  noteBalance,
  pauseSupplier,
  supplierCheckerInfo,
} from './vasSupplier';
import type { Env } from '../types/env';
import { allocateOrderRef } from './orderRefs';

export const CHECKER_ORDER_PREFIX = 'pjk_';
export const CHECKER_ORDER_RE = /^pjk_[a-f0-9]{24}$/;
const ORDERS = 'checkerOrders';
const PINS = 'checkerPins';
const GUEST_PROJECT_ID = 'guest';
/** A purchase run holds the order this long. */
const LEASE_MS = 90_000;
/** Requests a purchase of one line may need (slot, purchase, log, PIN write, order write). */
const LINE_REQUESTS = 9;
const RESEND_GAP_MS = 10 * 60_000;
const ACCESS_LOCK_AFTER = 10;
const ACCESS_LOCK_MS = 60 * 60_000;

export function isCheckerOrderReference(reference: string): boolean {
  return reference.startsWith(CHECKER_ORDER_PREFIX);
}

function nowIso(): string {
  return new Date().toISOString();
}
function ms(fromNow: number): string {
  return new Date(Date.now() + fromNow).toISOString();
}
function localNumber(normalized: string): string {
  return normalized.startsWith('233') ? `0${normalized.slice(3)}` : normalized;
}
export function displayNumber(normalized: string): string {
  const l = localNumber(normalized);
  return l.length === 10 ? `${l.slice(0, 3)} ${l.slice(3, 6)} ${l.slice(6)}` : l;
}
function ghs(pesewas: number): string {
  return `GH₵${(pesewas / 100).toFixed(2)}`;
}
function hostOf(url: string | null): string {
  if (!url) return '';
  return url.replace(/^https?:\/\//, '').replace(/\/+$/, '');
}

// ─────────────────────────────────────────────────────────────────────
// Repository
// ─────────────────────────────────────────────────────────────────────

function fromDoc(id: string, d: Record<string, unknown>): CheckerOrder {
  return {
    id,
    ref: typeof d.ref === 'string' ? d.ref : null,
    projectId: String(d.projectId ?? ''),
    customerUid: String(d.customerUid ?? ''),
    guest: d.guest === true,
    exam: (d.exam as CheckerExam) ?? 'bece',
    examName: String(d.examName ?? ''),
    quantity: Number(d.quantity ?? 1),
    unitPriceGhs: Number(d.unitPriceGhs ?? 0),
    amountPesewas: Number(d.amountPesewas ?? 0),
    chargePesewas: Number(d.chargePesewas ?? d.amountPesewas ?? 0),
    serviceChargePesewas: Number(d.serviceChargePesewas ?? 0),
    promo: parseOrderPromo(d.promo),
    phone: String(d.phone ?? ''),
    customerEmail: (d.customerEmail as string) ?? null,
    accessFailures: Number(d.accessFailures ?? 0),
    accessLockedUntil: (d.accessLockedUntil as string) ?? null,
    paymentReference: String(d.paymentReference ?? id),
    paymentStatus: (d.paymentStatus as CheckerOrder['paymentStatus']) ?? 'pending',
    orderStatus: (d.orderStatus as CheckerOrder['orderStatus']) ?? 'pending_payment',
    lines: Array.isArray(d.lines) ? (d.lines as CheckerLine[]) : [],
    costGhs: Number(d.costGhs ?? 0),
    website: (d.website as string) ?? null,
    holdReason: (d.holdReason as string) ?? null,
    heldAt: (d.heldAt as string) ?? null,
    holdUntil: (d.holdUntil as string) ?? null,
    nextRetryAt: (d.nextRetryAt as string) ?? null,
    lastOutcome: (d.lastOutcome as CheckerOrder['lastOutcome']) ?? null,
    leaseUntil: (d.leaseUntil as string) ?? null,
    purchaseAttempts: Number(d.purchaseAttempts ?? 0),
    lastError: (d.lastError as string) ?? null,
    checkoutUrl: (d.checkoutUrl as string) ?? null,
    accessCode: (d.accessCode as string) ?? null,
    paymentConfirmedAt: (d.paymentConfirmedAt as string) ?? null,
    deliveredAt: (d.deliveredAt as string) ?? null,
    smsSentAt: (d.smsSentAt as string) ?? null,
    smsError: (d.smsError as string) ?? null,
    smsFailed: d.smsFailed === true,
    emailSentAt: (d.emailSentAt as string) ?? null,
    lastResendAt: (d.lastResendAt as string) ?? null,
    resendCount: Number(d.resendCount ?? 0),
    refundedAt: (d.refundedAt as string) ?? null,
    refundError: (d.refundError as string) ?? null,
    refundStatus: (d.refundStatus as string) ?? null,
    refundAlertedAt: (d.refundAlertedAt as string) ?? null,
    history: Array.isArray(d.history) ? (d.history as CheckerOrder['history']) : [],
    createdAt: String(d.createdAt ?? ''),
    updatedAt: String(d.updatedAt ?? ''),
  };
}

export async function getCheckerOrder(env: Env, id: string): Promise<CheckerOrder | null> {
  if (!CHECKER_ORDER_RE.test(id)) return null;
  const doc = await firestoreGetDoc(env, ORDERS, id);
  return doc ? fromDoc(doc.id, doc.data) : null;
}

async function update(env: Env, id: string, fields: Partial<CheckerOrder>): Promise<void> {
  await firestoreUpdateDoc(env, ORDERS, id, { ...fields, updatedAt: nowIso() } as Record<string, unknown>);
}

function withHistory(order: CheckerOrder, status: string, note: string, by = 'system'): CheckerOrder['history'] {
  return [...order.history, { at: nowIso(), status, note: note.slice(0, 240), by }].slice(-40);
}

export async function listCheckerOrdersForProject(env: Env, projectId: string, limit = 100): Promise<CheckerOrder[]> {
  const docs = await firestoreQuery(env, ORDERS, [{ field: 'projectId', op: 'EQUAL', value: projectId }], { limit: 300 });
  return docs.map((d) => fromDoc(d.id, d.data)).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit);
}

export async function listCheckerOrdersForPhone(env: Env, phone: string, limit = 10): Promise<CheckerOrder[]> {
  const docs = await firestoreQuery(env, ORDERS, [{ field: 'phone', op: 'EQUAL', value: phone }], { limit: 50 });
  return docs
    .map((d) => fromDoc(d.id, d.data))
    .filter((o) => o.paymentStatus === 'paid')
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, limit);
}

export async function listRecentCheckerOrders(env: Env, limit = 200): Promise<CheckerOrder[]> {
  const docs = await firestoreQuery(env, ORDERS, [], { orderBy: { field: 'createdAt', direction: 'DESCENDING' }, limit });
  return docs.map((d) => fromDoc(d.id, d.data));
}

/** Orders due a purchase attempt (held, stalled, or reaching the end of their hold). */
async function listDueCheckerOrders(env: Env, limit: number): Promise<CheckerOrder[]> {
  const docs = await firestoreQuery(env, ORDERS, [{ field: 'nextRetryAt', op: 'LESS_THAN_OR_EQUAL', value: nowIso() }], {
    orderBy: { field: 'nextRetryAt', direction: 'ASCENDING' },
    limit,
  });
  return docs.map((d) => fromDoc(d.id, d.data));
}

// ─────────────────────────────────────────────────────────────────────
// Customer views
// ─────────────────────────────────────────────────────────────────────

function customerStatusNote(o: CheckerOrder): string | null {
  if (o.orderStatus === 'on_hold' || (o.orderStatus === 'processing' && o.purchaseAttempts > 1)) {
    return 'Your checker is delayed: the supplier is temporarily unavailable. We\'ll deliver it as soon as we can, or refund you automatically.';
  }
  if (o.orderStatus === 'needs_attention') return 'Our team is checking this order. You\'ll get your checker or a full refund.';
  if (o.orderStatus === 'refunded') return 'This order was refunded in full.';
  return null;
}

export function toCustomerCheckerOrder(o: CheckerOrder): CustomerCheckerOrder {
  return {
    id: o.id,
    ref: o.ref ?? null,
    exam: o.exam,
    examName: o.examName,
    quantity: o.quantity,
    amountGhs: o.amountPesewas / 100,
    promo: toCustomerPromo(o.promo),
    phone: o.phone,
    orderStatus: o.orderStatus,
    paymentStatus: o.paymentStatus,
    website: o.website,
    statusNote: customerStatusNote(o),
    holdUntil: o.orderStatus === 'on_hold' ? o.holdUntil : null,
    canResend: o.orderStatus === 'delivered' && (!o.lastResendAt || Date.now() - Date.parse(o.lastResendAt) >= RESEND_GAP_MS),
    createdAt: o.createdAt,
    deliveredAt: o.deliveredAt,
  };
}

// ─────────────────────────────────────────────────────────────────────
// Catalogue
// ─────────────────────────────────────────────────────────────────────

export async function getCheckerCatalog(env: Env): Promise<CheckerCatalog> {
  const { checkers } = await getSettings(env);
  const anyOn = Object.values(checkers.products).some((p) => p.enabled && p.priceGhs !== null);
  const info = anyOn ? await supplierCheckerInfo(env) : null;
  const promos = await livePromotions(env);
  const items = (['bece', 'wassce'] as const).map((exam) => {
    const p = checkers.products[exam];
    const supplier = info?.items.find((i) => i.exam === exam) ?? null;
    const inStock = supplier ? supplier.inStock : null;
    return {
      exam,
      name: CHECKER_EXAM_NAMES[exam],
      priceGhs: p.priceGhs,
      inStock,
      available: p.enabled && p.priceGhs !== null && inStock === true && pinKeyConfigured(env) && idataghConfigured(env),
      website: supplier?.website ?? CHECKER_DEFAULT_WEBSITES[exam],
      sale: p.priceGhs !== null ? saleFor(promos, { service: 'checkers', pricePesewas: Math.round(p.priceGhs * 100) }) : null,
    };
  });
  return { items, banner: checkers.resultsBannerEnabled && checkers.resultsBannerMessage ? checkers.resultsBannerMessage : null };
}

// ─────────────────────────────────────────────────────────────────────
// Guest access (the private order link)
// ─────────────────────────────────────────────────────────────────────

/** The key in the buyer's private link. Derived, never stored. */
export async function checkerAccessKey(env: Env, orderId: string): Promise<string> {
  if (!pinKeyConfigured(env)) throw new DomainError('Results checkers are not available right now.', 503);
  return (await hmacSha256Hex(`profjero|checker-access|${env.CHECKER_PIN_KEY!.trim()}`, orderId)).slice(0, 32);
}

/** The buyer's private order page (the key stays after #, so it never reaches server logs). */
export async function checkerOrderLink(env: Env, orderId: string): Promise<string> {
  const base = (env.CUSTOMER_APP_URL ?? 'https://profjeroconnect.pages.dev').replace(/\/+$/, '');
  return `${base}/checkers/orders/${orderId}#k=${await checkerAccessKey(env, orderId)}`;
}

/**
 * Check a guest's access key. Wrong keys count towards a lock on the
 * order (10 → locked for an hour); callers also rate-limit by IP.
 */
/**
 * "Find my checker": the order ID plus the phone number used at purchase
 * opens the serial and PIN on a new device. A wrong number counts towards
 * the order's lock (10 wrong tries locks it for an hour), like a wrong link.
 * Returns the order's private key so the device keeps access.
 */
export async function findCheckerWithPhone(env: Env, order: CheckerOrder, phoneInput: string): Promise<string> {
  if (order.accessLockedUntil && Date.parse(order.accessLockedUntil) > Date.now()) {
    throw new DomainError('Too many wrong attempts for this order. Try again in an hour, or contact support.', 429);
  }
  const phone = normalizePhone(phoneInput);
  if (constantTimeEqual(phone, order.phone)) {
    if (order.accessFailures > 0) await update(env, order.id, { accessFailures: 0, accessLockedUntil: null });
    return checkerAccessKey(env, order.id);
  }
  const failures = order.accessFailures + 1;
  await update(env, order.id, {
    accessFailures: failures,
    ...(failures >= ACCESS_LOCK_AFTER ? { accessLockedUntil: ms(ACCESS_LOCK_MS) } : {}),
  });
  throw new DomainError("That phone number doesn't match this order. Use the number the checker was bought for.", 403);
}

/**
 * On sign-up: guest checkers bought with this (verified) email join the new
 * account, so they show under My checkers. Placeholder guest emails never
 * match a real address. Payment records are not changed.
 */
export async function linkGuestCheckerOrders(env: Env, email: string, projectId: string, customerUid: string): Promise<number> {
  const clean = email.trim().toLowerCase();
  if (!clean) return 0;
  const docs = await firestoreQuery(env, ORDERS, [{ field: 'customerEmail', op: 'EQUAL', value: clean }], { limit: 50 });
  const mine = docs.map((d) => fromDoc(d.id, d.data)).filter((o) => o.projectId === GUEST_PROJECT_ID && o.paymentStatus === 'paid');
  for (const o of mine) {
    await update(env, o.id, { projectId, customerUid, linkedFromGuestAt: nowIso() } as Partial<CheckerOrder>);
  }
  return mine.length;
}

export async function verifyCheckerAccess(env: Env, order: CheckerOrder, key: string): Promise<void> {
  if (order.accessLockedUntil && Date.parse(order.accessLockedUntil) > Date.now()) {
    throw new DomainError('Too many wrong attempts for this order. Try again in an hour, or contact support.', 429);
  }
  const expected = await checkerAccessKey(env, order.id);
  if (constantTimeEqual(key, expected)) {
    if (order.accessFailures > 0) await update(env, order.id, { accessFailures: 0, accessLockedUntil: null });
    return;
  }
  const failures = order.accessFailures + 1;
  await update(env, order.id, {
    accessFailures: failures,
    ...(failures >= ACCESS_LOCK_AFTER ? { accessLockedUntil: ms(ACCESS_LOCK_MS) } : {}),
  });
  throw new DomainError('This link is not valid for this order. Open the link from your SMS or email.', 403);
}

// ─────────────────────────────────────────────────────────────────────
// Checkout
// ─────────────────────────────────────────────────────────────────────

export function guestCheckerEmail(env: Env, phone: string): string {
  const domain = (env.GUEST_EMAIL_DOMAIN ?? 'profjeroconnect.pages.dev').replace(/^@/, '');
  return `buyer.${localNumber(phone)}@${domain}`;
}

export async function startCheckerCheckout(
  env: Env,
  args: {
    orderId: string;
    projectId: string;
    customerUid: string;
    guest: boolean;
    customerEmail: string | null;
    exam: CheckerExam;
    phone: string;
    callbackUrl?: string;
    channels?: string[];
    serviceChargePercent: number;
    /** A promo code the buyer typed. The price is always worked out here. */
    promoCode?: string | null;
    /** Customer-list details, applied when the order is paid. */
    marketing?: OrderMarketing | null;
    /** The price the buyer was shown (pesewas). Only compared, never charged. */
    expectedPricePesewas?: number;
  },
): Promise<{ order: CheckerOrder; checkoutUrl: string; accessCode: string | null; accessKey: string }> {
  if (!env.PAYSTACK_SECRET_KEY) throw new DomainError('Payments are not configured.', 500);
  const phone = normalizePhone(args.phone);
  if (!phone.startsWith('233') || phone.length !== 12 || !isValidNormalizedPhone(phone)) {
    throw new DomainError('Enter a valid Ghana mobile number, e.g. 024 123 4567.', 400);
  }

  const existing = await getCheckerOrder(env, args.orderId);
  if (existing) {
    if (existing.projectId !== args.projectId || existing.exam !== args.exam || existing.phone !== phone) {
      throw new DomainError('This Idempotency-Key was already used for a different purchase.', 409);
    }
    if (!existing.checkoutUrl) throw new DomainError('This checkout could not be started. Please try again.', 409);
    return { order: existing, checkoutUrl: existing.checkoutUrl, accessCode: existing.accessCode, accessKey: await checkerAccessKey(env, existing.id) };
  }

  const { checkers } = await getSettings(env);
  const product = checkers.products[args.exam];
  if (!product.enabled || product.priceGhs === null) throw new DomainError(`${CHECKER_EXAM_NAMES[args.exam]} checkers are not on sale right now.`, 409);
  if (!pinKeyConfigured(env) || !idataghConfigured(env)) throw new DomainError('Results checkers are temporarily unavailable.', 503);
  const supplier = await getSupplierState(env);
  if (supplier.paused) throw new DomainError('Results checkers are temporarily unavailable. Please try again later.', 503);

  // Don't take money for a checker the supplier can't sell right now.
  const info = await supplierCheckerInfo(env);
  const stock = info.items.find((i) => i.exam === args.exam);
  if (!stock) throw new DomainError('We couldn\'t confirm stock just now. Please try again in a minute.', 503);
  if (!stock.inStock) throw new DomainError(`${CHECKER_EXAM_NAMES[args.exam]} checkers are temporarily unavailable. Please check back soon.`, 409);

  const fullPricePesewas = Math.round(product.priceGhs * 100);
  // Sale price or promo code, worked out on the server (never from the browser).
  const quote = await quoteCheckout(
    env,
    { service: 'checkers', pricePesewas: fullPricePesewas },
    { customerUid: args.customerUid, guest: args.guest, phone, projectId: args.projectId },
    { code: args.promoCode, costGhs: stock.costGhs },
  );
  rejectBadCode(args.promoCode, quote);
  const promo = quote.effect ? toOrderPromo(quote.effect, fullPricePesewas, quote.customerKey) : null;
  const amountPesewas = quote.effect ? quote.effect.pricePesewas : fullPricePesewas;
  // Never charge a price the buyer wasn't shown.
  assertShownPrice(args.expectedPricePesewas, amountPesewas);
  const chargePesewas = gatewayAmountPesewas(amountPesewas, args.serviceChargePercent);
  const examName = CHECKER_EXAM_NAMES[args.exam];
  // Short reference for people (PJC-2612-0001), taken once the checkout is valid.
  const ref = await allocateOrderRef(env, 'checker');
  const init = await initializeTransaction(env, {
    email: args.customerEmail ?? guestCheckerEmail(env, phone),
    amountPesewas: chargePesewas,
    reference: args.orderId,
    currency: 'GHS',
    callbackUrl: args.callbackUrl,
    channels: args.channels,
    metadata: {
      ...(ref ? { orderRef: ref } : {}),
      kind: 'checker_order',
      orderId: args.orderId,
      projectId: args.projectId,
      custom_fields: [
        { display_name: 'Item', variable_name: 'item', value: `${examName} results checker` },
        { display_name: 'Phone', variable_name: 'phone', value: localNumber(phone) },
      ],
    },
  });

  const now = nowIso();
  const order: Omit<CheckerOrder, 'id'> = {
    projectId: args.projectId,
    ref,
    customerUid: args.customerUid,
    guest: args.guest,
    exam: args.exam,
    examName,
    quantity: 1,
    unitPriceGhs: product.priceGhs,
    amountPesewas,
    chargePesewas,
    serviceChargePesewas: chargePesewas - amountPesewas,
    promo,
    promoId: promo?.promotionId ?? null,
    ...(args.marketing ? { marketing: args.marketing } : {}),
    phone,
    customerEmail: args.customerEmail,
    accessFailures: 0,
    accessLockedUntil: null,
    paymentReference: args.orderId,
    paymentStatus: 'pending',
    orderStatus: 'pending_payment',
    lines: [{ n: 1, clientReference: `${args.orderId}-1`, status: 'pending', providerOrderId: null, costGhs: null, website: null, pinStored: false, lastError: null }],
    costGhs: 0,
    website: stock.website ?? CHECKER_DEFAULT_WEBSITES[args.exam],
    holdReason: null,
    heldAt: null,
    holdUntil: null,
    nextRetryAt: null,
    lastOutcome: null,
    leaseUntil: null,
    purchaseAttempts: 0,
    lastError: null,
    checkoutUrl: init.authorizationUrl,
    accessCode: init.accessCode || null,
    paymentConfirmedAt: null,
    deliveredAt: null,
    smsSentAt: null,
    smsError: null,
    emailSentAt: null,
    lastResendAt: null,
    resendCount: 0,
    refundedAt: null,
    refundError: null,
    refundStatus: null,
    refundAlertedAt: null,
    history: [{ at: now, status: 'pending_payment', note: 'Checkout started.', by: args.guest ? 'guest' : 'customer' }],
    createdAt: now,
    updatedAt: now,
  };
  try {
    await firestoreCreateDoc(env, ORDERS, { ...order }, { docId: args.orderId });
  } catch (err) {
    const again = await getCheckerOrder(env, args.orderId);
    if (again?.checkoutUrl) return { order: again, checkoutUrl: again.checkoutUrl, accessCode: again.accessCode, accessKey: await checkerAccessKey(env, again.id) };
    throw err;
  }
  count({ checker_checkouts: 1 });
  return { order: { id: args.orderId, ...order }, checkoutUrl: init.authorizationUrl, accessCode: order.accessCode, accessKey: await checkerAccessKey(env, args.orderId) };
}

// ─────────────────────────────────────────────────────────────────────
// Payment
// ─────────────────────────────────────────────────────────────────────

/** Paystack confirmed a payment (webhook or verify). Idempotent. */
export async function confirmCheckerPayment(
  env: Env,
  orderId: string,
  paid: { amountPesewas: number; currency: string },
  trigger = 'payment',
): Promise<CheckerOrder> {
  const order = await getCheckerOrder(env, orderId);
  if (!order) throw new DomainError('Order not found.', 404);
  if (order.orderStatus !== 'pending_payment') {
    // Already paid: make sure the purchase isn't stuck.
    if ((order.orderStatus === 'processing' || order.orderStatus === 'on_hold') && order.nextRetryAt && Date.parse(order.nextRetryAt) <= Date.now()) {
      return fulfilCheckerOrder(env, orderId, trigger);
    }
    return order;
  }
  const mismatch = paid.amountPesewas !== order.chargePesewas || paid.currency.toUpperCase() !== 'GHS';
  const claimed = await runTransaction(env, async (txn) => {
    const doc = await txn.get(ORDERS, orderId);
    if (!doc || doc.data.orderStatus !== 'pending_payment') return false;
    const now = nowIso();
    const o = fromDoc(doc.id, doc.data);
    txn.write({
      path: `${ORDERS}/${orderId}`,
      fields: mismatch
        ? { paymentStatus: 'paid', orderStatus: 'needs_attention', paymentConfirmedAt: now, lastError: `Amount mismatch: expected ${o.chargePesewas} GHS pesewas, gateway reported ${paid.amountPesewas} ${paid.currency}.`, history: withHistory(o, 'needs_attention', 'Paid amount did not match. Not bought; needs review.'), updatedAt: now }
        : { paymentStatus: 'paid', orderStatus: 'processing', paymentConfirmedAt: now, nextRetryAt: ms(60_000), history: withHistory(o, 'processing', 'Payment confirmed.'), updatedAt: now },
      updateFieldPaths: mismatch
        ? ['paymentStatus', 'orderStatus', 'paymentConfirmedAt', 'lastError', 'history', 'updatedAt']
        : ['paymentStatus', 'orderStatus', 'paymentConfirmedAt', 'nextRetryAt', 'history', 'updatedAt'],
      precondition: { updateTime: doc.updateTime! },
    });
    // The promo use is counted in this same commit: no extra request.
    if (!mismatch) for (const w of promoUseWrites(o.promo)) txn.write(w);
    if (!mismatch) for (const w of buyerPurchaseWrites(doc.data.marketing, 'checkers', o.amountPesewas)) txn.write(w);
    return true;
  });
  if (!claimed) return (await getCheckerOrder(env, orderId))!;
  count({ checker_paid: 1 });
  if (mismatch) {
    resetAlertsCache();
    await notifyAdmins(env, 'emailOnIncidents', `Checker order needs review: ${orderId}`,
      `The payment for results checker order ${orderId} did not match the order amount, so no checker was bought.\n\nOpen Admin → Checkers to review it.`);
    return (await getCheckerOrder(env, orderId))!;
  }
  return fulfilCheckerOrder(env, orderId, trigger);
}

export async function markCheckerPaymentUnsuccessful(env: Env, orderId: string, status: 'failed' | 'abandoned'): Promise<void> {
  const order = await getCheckerOrder(env, orderId);
  if (!order || order.orderStatus !== 'pending_payment') return;
  await update(env, orderId, { paymentStatus: status, orderStatus: 'cancelled', history: withHistory(order, 'cancelled', status === 'failed' ? 'Payment failed.' : 'Payment not completed.') });
}

/** The order page or tracking asked: confirm the payment, or continue a stalled purchase. */
export async function refreshCheckerOrder(env: Env, orderId: string): Promise<CheckerOrder> {
  const order = await getCheckerOrder(env, orderId);
  if (!order) throw new DomainError('Order not found.', 404);
  if (order.orderStatus === 'pending_payment') {
    const v = await verifyTransaction(env, order.paymentReference).catch(() => null);
    if (v?.success) return confirmCheckerPayment(env, orderId, { amountPesewas: v.amountPesewas, currency: v.currency }, 'status-check');
    if (v && (v.status === 'failed' || v.status === 'reversed')) await markCheckerPaymentUnsuccessful(env, orderId, 'failed');
    else if (v?.status === 'abandoned' && Date.now() - Date.parse(order.createdAt) > 60 * 60_000) await markCheckerPaymentUnsuccessful(env, orderId, 'abandoned');
    return (await getCheckerOrder(env, orderId))!;
  }
  // A paid order whose purchase run stopped (crash, request limit): continue it now.
  if ((order.orderStatus === 'processing' || order.orderStatus === 'on_hold') && order.nextRetryAt && Date.parse(order.nextRetryAt) <= Date.now() && !order.refundError) {
    return fulfilCheckerOrder(env, orderId, 'status-check');
  }
  return order;
}

// ─────────────────────────────────────────────────────────────────────
// Purchase
// ─────────────────────────────────────────────────────────────────────

const RETRY_AFTER: Record<string, number> = {
  unavailable: 5 * 60_000,
  account: 5 * 60_000,
  busy: 60_000,
  unknown: 2 * 60_000,
  blocked: 60_000,
  budget: 60_000,
};

/** Claim the order for one purchase run. Null when it isn't due or another run holds it. */
async function claimForPurchase(env: Env, orderId: string, opts: { admin?: boolean }): Promise<CheckerOrder | null> {
  return runTransaction(env, async (txn) => {
    const doc = await txn.get(ORDERS, orderId);
    if (!doc) return null;
    const o = fromDoc(doc.id, doc.data);
    if (o.orderStatus !== 'processing' && o.orderStatus !== 'on_hold' && !(opts.admin && o.orderStatus === 'needs_attention')) return null;
    if (o.paymentStatus !== 'paid') return null;
    if (o.refundError || o.refundedAt) return null; // a refund was attempted: a person decides
    if (o.leaseUntil && Date.parse(o.leaseUntil) > Date.now()) return null;
    const leaseUntil = ms(LEASE_MS);
    const nextRetryAt = ms(3 * 60_000); // if this run dies, the cron picks it up
    txn.write({
      path: `${ORDERS}/${orderId}`,
      fields: { leaseUntil, nextRetryAt, purchaseAttempts: o.purchaseAttempts + 1, updatedAt: nowIso() },
      updateFieldPaths: ['leaseUntil', 'nextRetryAt', 'purchaseAttempts', 'updatedAt'],
      precondition: { updateTime: doc.updateTime! },
    });
    return { ...o, leaseUntil, nextRetryAt, purchaseAttempts: o.purchaseAttempts + 1 };
  }, { maxAttempts: 3 }).catch(() => null);
}

function pinDocId(orderId: string, n: number): string {
  return `${orderId}-${n}`;
}

async function storePin(env: Env, order: CheckerOrder, line: CheckerLine, r: Extract<CheckerPurchaseResult, { kind: 'bought' }>): Promise<void> {
  const id = pinDocId(order.id, line.n);
  const sealed = await seal(env, 'checker-pin', `${PINS}/${id}`, JSON.stringify({ pin: r.pin, serial: r.serial }));
  await firestoreUpdateDoc(env, PINS, id, {
    orderId: order.id,
    n: line.n,
    exam: order.exam,
    providerOrderId: r.providerOrderId,
    website: r.website,
    sealed,
    keyId: sealed.keyId,
    storedAt: nowIso(),
  });
}

/**
 * Buy what's still unbought, within this run's request allowance.
 * Safe to call from anywhere and any number of times.
 */
export async function fulfilCheckerOrder(env: Env, orderId: string, trigger: string, opts: { admin?: boolean } = {}): Promise<CheckerOrder> {
  const order = await claimForPurchase(env, orderId, opts);
  if (!order) return (await getCheckerOrder(env, orderId))!;
  const { checkers } = await getSettings(env);
  const lines = order.lines.map((l) => ({ ...l }));
  let outcome: NonNullable<CheckerOrder['lastOutcome']> | 'budget' | null = null;
  let detail = '';
  let costGhs = order.costGhs;
  let website = order.website;

  for (const line of lines) {
    if (line.status !== 'pending') continue;
    if (subrequestsLeft() < LINE_REQUESTS + 6) { outcome = 'budget'; detail = 'Continuing in the next run (request limit per run).'; break; }
    const slot = await acquireSupplierSlot(env).catch(() => ({ ok: false as const, reason: 'rate' as const }));
    if (!slot.ok) { outcome = 'blocked'; detail = slot.reason === 'paused' ? 'iDataGH requests are paused.' : 'iDataGH request limit for this minute reached.'; break; }
    const t0 = Date.now();
    const r = await buyChecker(env, { exam: order.exam, clientReference: line.clientReference, phone: checkers.sendPhoneToSupplier ? localNumber(order.phone) : null });
    logSend({
      service: 'checker', ref: displayOrderRef(order), provider: 'idatagh', trigger,
      result: r.kind === 'bought' ? (r.duplicate ? 'bought_repeat' : 'bought') : r.kind === 'unavailable' ? `unavailable:${r.code}` : r.kind,
      httpStatus: r.kind === 'bought' ? 200 : r.kind === 'busy' ? 409 : (r as { status?: number | null }).status ?? null,
      costGhs: r.kind === 'bought' ? r.costGhs : null,
      ms: Date.now() - t0,
    });
    await logSupplierCall(env, {
      kind: 'purchase',
      orderId: order.id,
      trigger,
      httpStatus: r.kind === 'bought' ? 200 : r.kind === 'busy' ? 409 : (r as { status?: number | null }).status ?? null,
      outcome: r.kind === 'bought' ? (r.duplicate ? 'bought (repeat reply)' : 'bought') : r.kind === 'unavailable' ? r.code : r.kind,
      message: r.kind === 'bought' ? null : r.message,
      ms: Date.now() - t0,
    });
    if (r.kind === 'bought') {
      await storePin(env, order, line, r);
      line.status = 'bought';
      line.providerOrderId = r.providerOrderId;
      line.costGhs = r.costGhs;
      line.website = r.website;
      line.pinStored = true;
      line.lastError = null;
      costGhs = Math.round((costGhs + (r.costGhs ?? 0)) * 100) / 100;
      website = r.website ?? website;
      outcome = 'bought';
      if (r.balance !== null) await noteBalance(env, r.balance).catch(() => undefined);
      continue;
    }
    line.lastError = r.message.slice(0, 200);
    outcome = r.kind;
    detail = (r.kind === 'unavailable' ? `${r.code}: ${r.message}` : r.message).slice(0, 200);
    if (r.kind === 'account') await pauseSupplier(env, r.message);
    if (r.kind === 'rejected') line.status = 'failed';
    break;
  }

  const allBought = lines.every((l) => l.status === 'bought');
  const base: Partial<CheckerOrder> = { lines, costGhs, website, leaseUntil: null };

  if (allBought) {
    await update(env, order.id, {
      ...base,
      orderStatus: 'delivered',
      deliveredAt: nowIso(),
      nextRetryAt: null,
      lastOutcome: 'bought',
      lastError: null,
      holdReason: null,
      history: withHistory(order, 'delivered', 'Checker bought.'),
    });
    count({ checker_delivered: 1 });
    if (order.orderStatus === 'on_hold' || order.orderStatus === 'needs_attention') resetAlertsCache();
    const delivered = (await getCheckerOrder(env, order.id))!;
    // The order is complete whatever happens to the text or email.
    await deliverToBuyer(env, delivered, 'first').catch((err) => console.error(`[checkers] delivery message failed for ${order.id}: ${err instanceof Error ? err.name : 'error'}`));
    return (await getCheckerOrder(env, order.id))!;
  }

  if (outcome === 'rejected') {
    // Nothing was charged: the request itself was refused. Refund now.
    await update(env, order.id, { ...base, lastOutcome: 'rejected', lastError: detail, nextRetryAt: null, history: withHistory(order, order.orderStatus, `Supplier refused the request: ${detail}`) });
    await notifyAdmins(env, 'emailOnIncidents', `Checker order refused by iDataGH: ${displayOrderRef(order)}`,
      `iDataGH refused results checker order ${adminOrderLabel(order)}: ${detail}\n\nNothing was charged by iDataGH. The customer is being refunded automatically.`);
    return refundCheckerOrder(env, order.id, 'system', { reason: 'The supplier refused the request.' });
  }

  // Not bought (yet): hold and retry.
  const kind = outcome ?? 'unknown';
  const retryIn = RETRY_AFTER[kind] ?? 2 * 60_000;
  const first = order.orderStatus !== 'on_hold' && kind !== 'budget' && kind !== 'busy';
  const holdUntil = order.holdUntil ?? new Date(Date.parse(order.paymentConfirmedAt ?? nowIso()) + checkers.holdHours * 3600_000).toISOString();
  const holdReason = kind === 'unavailable'
    ? holdReasonText(detail)
    : kind === 'account' ? 'iDataGH refused our account.' : kind === 'blocked' ? detail : kind === 'unknown' ? `No clear answer from iDataGH: ${detail}` : detail;
  await update(env, order.id, {
    ...base,
    orderStatus: first ? 'on_hold' : order.orderStatus === 'needs_attention' ? 'needs_attention' : kind === 'budget' || kind === 'busy' ? order.orderStatus : 'on_hold',
    lastOutcome: kind === 'budget' ? order.lastOutcome : (kind as CheckerOrder['lastOutcome']),
    lastError: detail || null,
    holdReason,
    heldAt: order.heldAt ?? (first ? nowIso() : null),
    holdUntil: first || order.orderStatus === 'on_hold' ? holdUntil : order.holdUntil,
    nextRetryAt: ms(retryIn),
    history: first ? withHistory(order, 'on_hold', holdReason) : order.history,
  });
  if (first) {
    resetAlertsCache();
    await alertHeld(env, order, holdReason, holdUntil);
  }
  return (await getCheckerOrder(env, order.id))!;
}

function holdReasonText(detail: string): string {
  const d = detail.toLowerCase();
  if (d.startsWith('out_of_stock') || d.includes('stock')) return 'iDataGH is out of stock.';
  if (d.startsWith('low_balance') || d.includes('balance')) return 'Our iDataGH wallet balance is too low.';
  if (d.startsWith('api_paused') || d.includes('pause') || d.includes('maintenance')) return 'iDataGH is paused for maintenance.';
  return `iDataGH can't sell right now: ${detail}`;
}

async function alertHeld(env: Env, order: CheckerOrder, reason: string, holdUntil: string): Promise<void> {
  const when = new Date(holdUntil).toISOString().replace('T', ' ').slice(0, 16);
  await notifyAdmins(env, 'emailOnIncidents', `Checker order on hold: ${order.examName}, ${ghs(order.amountPesewas)}`,
    `Results checker order ${adminOrderLabel(order)} was paid but not bought yet.\n\nReason: ${reason}\n\n`
      + `It's retried every few minutes and refunded automatically at ${when} UTC if it still can't be bought. Open Admin → Checkers to retry or refund it now.`,
    { push: 'heldOrders', link: '/checkers' });
  await notifyAdminsBySms(env, `ProfJero: ${order.examName} checker ${adminOrderLabel(order)} on hold: ${reason.slice(0, 80)}`);
  await tellBuyer(env, order, {
    id: `checker_held__${order.id}`,
    title: `${order.examName} checker delayed`,
    body: `Your ${order.examName} results checker is delayed because our supplier is temporarily unavailable. We'll send it as soon as we can, or refund you in full automatically.`,
  });
}

/** In-app note for account holders (no PIN, ever). Guests get SMS/email from deliverToBuyer. */
async function tellBuyer(env: Env, order: CheckerOrder, n: { id: string; title: string; body: string }): Promise<void> {
  if (order.guest || order.projectId === GUEST_PROJECT_ID) return;
  await notifyProject(env, { projectId: order.projectId, id: n.id, type: 'payment', severity: 'info', title: n.title, body: n.body, link: `/checkers/orders/${order.id}` });
}

// ─────────────────────────────────────────────────────────────────────
// PINs: read, deliver, resend
// ─────────────────────────────────────────────────────────────────────

/** Decrypt an order's PINs. Only for a paid, bought order. */
export async function readCheckerPins(env: Env, order: CheckerOrder): Promise<CheckerPin[]> {
  if (order.paymentStatus !== 'paid') return [];
  const bought = order.lines.filter((l) => l.status === 'bought' && l.pinStored);
  if (bought.length === 0) return [];
  const docs = await firestoreBatchGet(env, PINS, bought.map((l) => pinDocId(order.id, l.n)));
  const byId = new Map(docs.map((d) => [d.id, d.data]));
  const out: CheckerPin[] = [];
  for (const l of bought) {
    const id = pinDocId(order.id, l.n);
    const d = byId.get(id);
    if (!d) continue;
    const plain = JSON.parse(await open(env, 'checker-pin', `${PINS}/${id}`, d.sealed as Sealed)) as { pin: string; serial: string };
    out.push({ n: l.n, pin: plain.pin, serial: plain.serial, website: (d.website as string) ?? l.website ?? order.website });
  }
  return out;
}

function smsText(order: CheckerOrder, pins: CheckerPin[]): string {
  const p = pins[0];
  const site = hostOf(p.website ?? order.website ?? CHECKER_DEFAULT_WEBSITES[order.exam]);
  return checkerPinSms({ examName: order.examName, serial: p.serial, pin: p.pin, site, orderId: displayOrderRef(order) });
}

/** Send the checker by SMS (our sender ID) and by email if one was given. Best-effort. */
async function deliverToBuyer(env: Env, order: CheckerOrder, why: 'first' | 'resend'): Promise<{ sms: boolean; email: boolean }> {
  const { checkers } = await getSettings(env);
  let pins: CheckerPin[] = [];
  try {
    pins = await readCheckerPins(env, order);
  } catch (err) {
    console.error(`[checkers] could not read PINs for ${order.id}: ${err instanceof Error ? err.name : 'error'}`);
    return { sms: false, email: false };
  }
  if (pins.length === 0) return { sms: false, email: false };
  const fields: Partial<CheckerOrder> = {};
  let smsOk = false;
  const sms = await sendAutoSms(env, { to: order.phone, message: smsText(order, pins), senderId: checkers.smsSenderId, template: 'checker_pin' });
  smsOk = sms.ok;
  if (smsOk) { fields.smsSentAt = nowIso(); fields.smsError = null; } else fields.smsError = sms.error;
  fields.smsFailed = !smsOk;
  let emailOk = false;
  if (why === 'first' && order.customerEmail) {
    const link = await checkerOrderLink(env, order.id);
    const site = pins[0].website ?? order.website ?? CHECKER_DEFAULT_WEBSITES[order.exam];
    const content = composeEmail({
      heading: `Your ${order.examName} results checker`,
      paragraphs: [
        ...pins.map((p) => `Serial: ${p.serial}\nPIN: ${p.pin}`),
        `Check results at ${site}. Enter the candidate's index number, the year, then the serial and PIN above.`,
        'Keep this email private: anyone with the PIN and serial can use the checker.',
      ],
      action: { label: 'View your order', href: link },
      footer: `You received this because this email address was given when buying a results checker on ProfJero Connect (order ${displayOrderRef(order)}).`,
    });
    const r = await withReserve(() => sendEmail(env, { to: [order.customerEmail!], subject: `Your ${order.examName} results checker`, ...content })).catch(() => ({ ok: false as const }));
    emailOk = r.ok;
    if (emailOk) fields.emailSentAt = nowIso();
  }
  if (Object.keys(fields).length) await withReserve(() => update(env, order.id, fields)).catch(() => undefined);
  if (smsOk && order.smsFailed) resetAlertsCache();
  if (!smsOk) {
    resetAlertsCache();
    if (why === 'first') {
      // Never the PIN or serial: the order and the reason only.
      await withReserve(() => notifyAdmins(env, 'emailOnIncidents', `Checker text not sent: ${displayOrderRef(order)}`,
        `The ${order.examName} checker for ${displayNumber(order.phone)} (order ${adminOrderLabel(order)}) was bought, but the text to the buyer failed` +
        ` (sender ID ${checkers.smsSenderId}): ${fields.smsError ?? 'unknown error'}.\n\n` +
        `The order is complete: the buyer sees the serial and PIN on the order page and through its link${order.customerEmail ? `, and by email (${emailOk ? 'sent' : 'not sent'})` : ''}.` +
        ` Check the sender ID in admin, Results Checkers, then use Resend SMS on the order.`)).catch(() => undefined);
    }
  }
  if (why === 'first') {
    await tellBuyer(env, order, { id: `checker_ready__${order.id}`, title: `${order.examName} checker ready`, body: `Your ${order.examName} results checker is ready. Open the order to see the serial and PIN.` });
  }
  return { sms: smsOk, email: emailOk };
}

/** Send the checker again to the original phone number, at most once per 10 minutes. */
export async function resendChecker(env: Env, orderId: string, by: string): Promise<{ sent: boolean; nextAllowedAt: string }> {
  const claimed = await runTransaction(env, async (txn) => {
    const doc = await txn.get(ORDERS, orderId);
    if (!doc) throw new DomainError('Order not found.', 404);
    const o = fromDoc(doc.id, doc.data);
    if (o.orderStatus !== 'delivered') throw new DomainError('This order has no checker to send yet.', 409);
    if (o.lastResendAt && Date.now() - Date.parse(o.lastResendAt) < RESEND_GAP_MS) {
      throw new DomainError(`You can resend once every 10 minutes. Try again after ${new Date(Date.parse(o.lastResendAt) + RESEND_GAP_MS).toISOString().slice(11, 16)} UTC.`, 429);
    }
    const now = nowIso();
    txn.write({
      path: `${ORDERS}/${orderId}`,
      fields: { lastResendAt: now, resendCount: o.resendCount + 1, history: withHistory(o, 'delivered', 'Checker sent again by SMS.', by), updatedAt: now },
      updateFieldPaths: ['lastResendAt', 'resendCount', 'history', 'updatedAt'],
      precondition: { updateTime: doc.updateTime! },
    });
    return { ...o, lastResendAt: now };
  });
  const r = await deliverToBuyer(env, claimed, 'resend');
  return { sent: r.sms, nextAllowedAt: new Date(Date.now() + RESEND_GAP_MS).toISOString() };
}

// ─────────────────────────────────────────────────────────────────────
// Refunds
// ─────────────────────────────────────────────────────────────────────

/** Refund a paid order that wasn't bought. Takes the purchase lease, so it can't race a purchase. */
export async function refundCheckerOrder(env: Env, orderId: string, actor: string, opts: { reason: string }): Promise<CheckerOrder> {
  const order = await runTransaction(env, async (txn) => {
    const doc = await txn.get(ORDERS, orderId);
    if (!doc) throw new DomainError('Order not found.', 404);
    const o = fromDoc(doc.id, doc.data);
    if (o.orderStatus === 'refunded') return null;
    if (o.paymentStatus !== 'paid') throw new DomainError('Only paid orders can be refunded.', 409);
    if (o.lines.some((l) => l.status === 'bought')) throw new DomainError('A checker was already bought for this order, so it can\'t be refunded here.', 409);
    if (o.leaseUntil && Date.parse(o.leaseUntil) > Date.now()) throw new DomainError('A purchase is in progress for this order. Try again in a minute.', 409);
    txn.write({
      path: `${ORDERS}/${orderId}`,
      fields: { leaseUntil: ms(LEASE_MS), nextRetryAt: null, updatedAt: nowIso() },
      updateFieldPaths: ['leaseUntil', 'nextRetryAt', 'updatedAt'],
      precondition: { updateTime: doc.updateTime! },
    });
    return o;
  });
  if (!order) return (await getCheckerOrder(env, orderId))!;

  const res = await refundTransaction(env, order.paymentReference);
  if (!res.ok) {
    const now = nowIso();
    const err = res.status.slice(0, 300);
    const alert = order.refundError !== err || !order.refundAlertedAt || Date.parse(order.refundAlertedAt) < Date.now() - 12 * 3600_000;
    await update(env, orderId, {
      leaseUntil: null,
      refundError: err,
      ...(alert ? { refundAlertedAt: now } : {}),
      history: withHistory(order, order.orderStatus, `Refund failed: ${err}`, actor),
    });
    resetAlertsCache();
    if (alert) {
      await notifyAdmins(env, 'emailOnIncidents', `Checker refund failed: ${ghs(order.chargePesewas)} for ${displayNumber(order.phone)}`,
        `The payment gateway refused the refund for results checker order ${orderId}.\n\n`
          + `Item: ${order.examName} results checker\nCustomer phone: ${displayNumber(order.phone)}${order.customerEmail ? ` · ${order.customerEmail}` : ''}\n`
          + `Amount: ${ghs(order.chargePesewas)} (payment ${order.paymentReference})\nGateway reply: ${err}\n\n`
          + 'In Admin → Checkers, click Refund to try again, or Mark refunded if you paid them back another way.',
        { push: 'refundFailed', link: '/checkers' });
    }
    return (await getCheckerOrder(env, orderId))!;
  }
  await update(env, orderId, {
    orderStatus: 'refunded',
    refundedAt: nowIso(),
    refundStatus: res.status,
    refundError: null,
    leaseUntil: null,
    nextRetryAt: null,
    history: withHistory(order, 'refunded', `Refunded in full. ${opts.reason}`, actor),
  });
  resetAlertsCache();
  count({ checker_refunded: 1 });
  await tellBuyerRefunded(env, order);
  return (await getCheckerOrder(env, orderId))!;
}

async function tellBuyerRefunded(env: Env, order: CheckerOrder): Promise<void> {
  // SMS filters block some words ("refund" among them), so the text avoids them.
  const { checkers } = await getSettings(env);
  await sendAutoSms(env, { to: order.phone, message: checkerReturnedSms({ examName: order.examName, orderId: displayOrderRef(order), amount: ghs(order.chargePesewas) }), senderId: checkers.smsSenderId, template: 'checker_returned' });
  if (order.customerEmail) {
    const content = composeEmail({
      heading: `${order.examName} checker refunded`,
      paragraphs: [`We couldn't get your ${order.examName} results checker, so your payment of ${ghs(order.chargePesewas)} has been refunded in full to the account you paid with. Refunds usually show within a few days.`],
      footer: `You received this because this email address was given when buying a results checker on ProfJero Connect (order ${displayOrderRef(order)}).`,
    });
    await withReserve(() => sendEmail(env, { to: [order.customerEmail!], subject: `${order.examName} checker refunded`, ...content })).catch(() => undefined);
  }
  await tellBuyer(env, order, { id: `checker_refunded__${order.id}`, title: `${order.examName} checker refunded`, body: `We couldn't get your ${order.examName} results checker, so your payment was refunded in full.` });
}

/** The admin refunded outside the platform (e.g. by MoMo). Recorded, never undone. */
export async function markCheckerRefundedManually(env: Env, orderId: string, note: string, actor: string): Promise<CheckerOrder> {
  const order = await getCheckerOrder(env, orderId);
  if (!order) throw new DomainError('Order not found.', 404);
  if (order.orderStatus === 'refunded') return order;
  if (order.paymentStatus !== 'paid') throw new DomainError('Only paid orders can be marked refunded.', 409);
  if (order.lines.some((l) => l.status === 'bought')) throw new DomainError('A checker was already bought for this order.', 409);
  await update(env, orderId, {
    orderStatus: 'refunded',
    refundedAt: nowIso(),
    refundStatus: 'manual',
    refundError: null,
    nextRetryAt: null,
    leaseUntil: null,
    history: withHistory(order, 'refunded', `Marked refunded manually: ${note}`, actor),
  });
  resetAlertsCache();
  await invalidateReportMonth(env, order.createdAt);
  return (await getCheckerOrder(env, orderId))!;
}

// ─────────────────────────────────────────────────────────────────────
// Background: retries, end of hold
// ─────────────────────────────────────────────────────────────────────

/**
 * Due orders, oldest first: buy what's still unbought; at the end of the
 * hold window, refund (or flag for review when the outcome stayed unknown).
 * Stops cleanly at the per-run request limit.
 */
export async function processCheckerQueue(env: Env, limit = 10): Promise<{ checked: number; delivered: number; refunded: number; review: number }> {
  const out = { checked: 0, delivered: 0, refunded: 0, review: 0 };
  if (subrequestsLeft() < 20) return out;
  const due = await listDueCheckerOrders(env, limit);
  for (const o of due) {
    if (subrequestsLeft() < 20) break;
    out.checked++;
    try {
      if (o.orderStatus !== 'processing' && o.orderStatus !== 'on_hold') {
        if (o.nextRetryAt && o.orderStatus !== 'needs_attention') await update(env, o.id, { nextRetryAt: null });
        continue;
      }
      if (o.refundError) { await update(env, o.id, { nextRetryAt: null }); continue; }
      const expired = o.holdUntil && Date.parse(o.holdUntil) <= Date.now();
      if (expired) {
        if (o.lastOutcome === 'unknown' || o.lines.some((l) => l.status === 'bought')) {
          await update(env, o.id, { orderStatus: 'needs_attention', nextRetryAt: null, history: withHistory(o, 'needs_attention', 'Hold window ended without a clear answer from iDataGH. Not refunded automatically: it may have been bought.') });
          resetAlertsCache();
          await notifyAdmins(env, 'emailOnIncidents', `Checker order needs review: ${displayOrderRef(o)}`,
            `Results checker order ${adminOrderLabel(o)} reached the end of its hold without a clear answer from iDataGH, so it was not refunded automatically.\n\nIn Admin → Checkers, click Retry (asks iDataGH again with the same reference, which never charges twice) or Refund.`);
          out.review++;
          continue;
        }
        const r = await refundCheckerOrder(env, o.id, 'system', { reason: 'Not available within the hold window.' });
        if (r.orderStatus === 'refunded') out.refunded++;
        continue;
      }
      const r = await fulfilCheckerOrder(env, o.id, 'retry');
      if (r.orderStatus === 'delivered') out.delivered++;
    } catch (err) {
      console.error(`[checkers] queue: ${o.id} failed: ${err instanceof Error ? err.message.slice(0, 160) : 'error'}`);
    }
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────
// Admin
// ─────────────────────────────────────────────────────────────────────

export async function adminRetryChecker(env: Env, orderId: string, actor: string): Promise<CheckerOrder> {
  const o = await getCheckerOrder(env, orderId);
  if (!o) throw new DomainError('Order not found.', 404);
  if (o.refundError) {
    // The refund failed: retrying the purchase is the admin's call. Clear the flag first.
    await update(env, orderId, { refundError: null, history: withHistory(o, o.orderStatus, 'Admin chose to retry the purchase after a failed refund.', actor) });
  }
  if (!['processing', 'on_hold', 'needs_attention'].includes(o.orderStatus)) throw new DomainError('Only paid orders that weren\'t delivered can be retried.', 409);
  return fulfilCheckerOrder(env, orderId, `admin:${actor}`, { admin: true });
}

/** Decrypt for an admin (super admin / admin only; the route records it in the audit log). */
export async function revealCheckerPins(env: Env, orderId: string): Promise<CheckerPin[]> {
  const o = await getCheckerOrder(env, orderId);
  if (!o) throw new DomainError('Order not found.', 404);
  return readCheckerPins(env, o);
}

// ─────────────────────────────────────────────────────────────────────
// Recovery: PINs stored with a key that is no longer set
// ─────────────────────────────────────────────────────────────────────

/**
 * Scan stored PINs a page at a time; any written with another key is
 * fetched again from iDataGH by its order_id and stored with the current
 * key. Returns where to continue. Never returns a PIN.
 */
export async function recoverCheckerPins(env: Env, cursor: string | null): Promise<{ scanned: number; recovered: number; failed: number; nextCursor: string | null }> {
  if (!pinKeyConfigured(env)) throw new DomainError('Set CHECKER_PIN_KEY on the API first.', 409);
  const keyId = await currentKeyId(env);
  const out = { scanned: 0, recovered: 0, failed: 0, nextCursor: null as string | null };
  const docs = await firestoreQuery(env, PINS, cursor ? [{ field: 'storedAt', op: 'GREATER_THAN', value: cursor }] : [], {
    orderBy: { field: 'storedAt', direction: 'ASCENDING' },
    limit: 25,
  });
  for (const d of docs) {
    if (subrequestsLeft() < 12) return out;
    out.scanned++;
    out.nextCursor = String(d.data.storedAt ?? '');
    if (d.data.keyId === keyId) continue;
    const providerOrderId = String(d.data.providerOrderId ?? '');
    if (!providerOrderId) { out.failed++; continue; }
    const slot = await acquireSupplierSlot(env).catch(() => ({ ok: false as const }));
    if (!slot.ok) return out;
    const t0 = Date.now();
    try {
      const got = await getChecker(env, providerOrderId);
      await logSupplierCall(env, { kind: 'status', orderId: String(d.data.orderId ?? ''), trigger: 'pin-recovery', httpStatus: got ? 200 : 404, outcome: got ? 'ok' : 'not found', message: null, ms: Date.now() - t0 });
      if (!got) { out.failed++; continue; }
      const sealed = await seal(env, 'checker-pin', `${PINS}/${d.id}`, JSON.stringify({ pin: got.pin, serial: got.serial }));
      await firestoreUpdateDoc(env, PINS, d.id, { sealed, keyId: sealed.keyId, recoveredAt: nowIso() });
      out.recovered++;
    } catch (err) {
      await logSupplierCall(env, { kind: 'status', orderId: String(d.data.orderId ?? ''), trigger: 'pin-recovery', httpStatus: (err as { status?: number }).status ?? null, outcome: 'error', message: (err instanceof Error ? err.message : 'error').slice(0, 160), ms: Date.now() - t0 });
      out.failed++;
    }
  }
  if (docs.length < 25) out.nextCursor = null;
  return out;
}

/** How many stored PINs the current key can't read (sampled; for the admin card). */
export async function pinKeyHealth(env: Env): Promise<{ keySet: boolean; keyId: string | null; sampled: number; unreadable: number }> {
  if (!pinKeyConfigured(env)) return { keySet: false, keyId: null, sampled: 0, unreadable: 0 };
  const keyId = await currentKeyId(env);
  const docs = await firestoreQuery(env, PINS, [], { orderBy: { field: 'storedAt', direction: 'DESCENDING' }, limit: 50 });
  return { keySet: true, keyId, sampled: docs.length, unreadable: docs.filter((d) => d.data.keyId !== keyId).length };
}

// ─────────────────────────────────────────────────────────────────────
// Webhook (a speed-up only: the purchase reply already carries the PIN)
// ─────────────────────────────────────────────────────────────────────

/**
 * iDataGH's order.* events for checkers carry no PIN, only order_id and
 * status. We only use them to note that iDataGH confirmed; nothing moves
 * money and nothing is bought from a webhook.
 */
export async function handleCheckerWebhookEvent(env: Env, ev: { orderId: string; status: string }): Promise<{ matched: boolean; orderId?: string }> {
  const docs = await firestoreQuery(env, PINS, [{ field: 'providerOrderId', op: 'EQUAL', value: ev.orderId }], { limit: 1 });
  const d = docs[0];
  if (!d) return { matched: false };
  const orderId = String(d.data.orderId ?? '');
  await firestoreUpdateDoc(env, PINS, d.id, { supplierStatus: ev.status.slice(0, 40), supplierStatusAt: nowIso() }).catch(() => undefined);
  return { matched: true, orderId };
}

/** Webhook de-duplication: (event + id + status) seen before → skip. */
export async function seenWebhookEvent(env: Env, key: string): Promise<boolean> {
  const id = (await sha256Hex(key)).slice(0, 40);
  try {
    await firestoreCreateDoc(env, 'vasWebhookEvents', { key: key.slice(0, 200), at: nowIso() }, { docId: id });
    return false;
  } catch {
    return true;
  }
}

/** Counts for the admin page (no PINs). */
export async function checkerOrderStats(env: Env): Promise<{ held: number; review: number; refundsFailed: number }> {
  const recent = await listRecentCheckerOrders(env, 300);
  return {
    held: recent.filter((o) => o.orderStatus === 'on_hold').length,
    review: recent.filter((o) => o.orderStatus === 'needs_attention').length,
    refundsFailed: recent.filter((o) => o.refundError && o.orderStatus !== 'refunded').length,
  };
}

