import { toCustomerPromo } from '@profjero/shared';
import { adminOrderLabel, displayOrderRef } from '@profjero/shared';
import { logSend } from '../lib/sendLog';
import { buyerPurchaseWrites, type OrderMarketing } from './buyers';
import { assertShownPrice, promoUseWrites, quoteCheckout, rejectBadCode, toOrderPromo } from './promotions';
import { marginCostGhs } from './dataRouting';
import { invalidateReportMonth } from './profitReport';
import { currentBudget, subrequestsLeft, withReserve } from '../lib/subrequests';
import { gatewayAmountPesewas, type CustomerDataOrder, type DataOrder, type DataOrderStatus, type EliteDataOrder, type EliteDataWebhook } from '@profjero/shared';
import { elitedata, EliteDataError } from '../providers/elitedataClient';
import { initializeTransaction, refundTransaction, verifyTransaction } from '../providers/paystackClient';
import { getBundle } from '../repositories/dataBundles';
import { getOrder, parseOrderDoc, getOrderByProviderOrderId, getOrderByReference, listAwaitingApproval, listHeldOrders, listOrdersForRecipient, listOrdersPendingReconciliation, listOrdersToContinue, updateOrder } from '../repositories/dataOrders';
import { getSettings } from './settings';
import { notifyAdminsBySms } from './adminNotify';
import { firestoreCreateDoc, firestoreDeleteDoc, firestoreGetDoc, firestoreQuery, runTransaction } from '../lib/firestore';
import type { DataHoldReason } from '@profjero/shared';
import { DomainError } from '../lib/domainError';
import { isValidNormalizedPhone, normalizePhone } from '../lib/phone';
import { count } from '../lib/monitor';
import {
  ProviderBlockedError,
  acquireProviderSlot,
  getProviderGuardState,
  logProviderCall,
  markRejectedNumber,
  recentRejection,
  recordPurchaseOutcome,
  requireProviderSlot,
  type ProviderCallKind,
  type PurchaseOutcome,
} from './dataProviderGuard';
import { emailAddress, notifyProject, type NotifyArgs } from './notifications';
import { checkNumberForNetwork, requireNumberCanReceive, waitingOrderFor } from './numberCheck';
import { DATA_PROVIDER_NAMES, type DataProviderId } from '@profjero/shared';
import { adapterFor, ProviderHttpError, type ProviderOrderStatus, type PurchaseResult, type WebhookEvent } from '../providers/data';
import {
  adoptedProviderOrderIds,
  attemptId,
  chooseProviders,
  createAttempt,
  findAttemptByProviderOrderId,
  findAttemptByReference,
  getAttempt,
  listAttemptsForOrder,
  providersTriedOf,
  updateAttempt,
  type EligibleProvider,
} from './dataRouting';
import { availableProviders, getProviderGuardState as guardOf, setCachedBalance } from './dataProviderGuard';
import { firestoreUpdateDoc } from '../lib/firestore';
import { notifyAdmins } from './adminNotify';
import { resetAlertsCache } from './alerts';
import { sendAutoSms, mtnApprovedSms, mtnNotApprovedSms, type AutoSmsTemplate } from './autoSms';
import { isVerificationWait, noteVerifyNumber, sendVerifySms, VERIFY_SMS } from './mtnVerification';
import type { Env } from '../types/env';
import { allocateOrderRef } from './orderRefs';

/**
 * Data bundle purchases (DB3): pay → deliver → track → refund.
 *
 *   pending_payment ──paid──▶ payment_confirmed ──submitted──▶ processing ──▶ delivered
 *          │                         │                             │
 *     (abandoned)              rejected by provider           provider failed
 *                                    └────────▶ failed ──refund──▶ refunded
 *
 * The customer pays exactly the bundle price at checkout; nothing comes
 * out of the SMS wallet. Each order ID doubles as the payment reference
 * and as the provider's clientReference, so retries at any step find the
 * same order instead of creating a second one.
 *
 * Money safety:
 * - Only a confirmed payment of the exact amount moves an order forward.
 * - Submission is claimed in a transaction, so the webhook and the return
 *   page racing each other can't buy the bundle twice.
 * - If the provider's answer is lost (timeout, 5xx), we can't know whether
 *   the bundle went out: the order is flagged for review, not refunded.
 * - A definite rejection is refunded in full automatically.
 */

const ORDER_PREFIX = 'pjd_';

/** Orders bought without an account belong to this pseudo-project. */
export const GUEST_PROJECT_ID = 'guest';

/** Placeholder email for the gateway when a guest gives none (it requires one). */
export function guestCheckoutEmail(env: Env, recipient: string): string {
  const domain = (env.GUEST_EMAIL_DOMAIN ?? 'profjeroconnect.pages.dev').replace(/^@/, '');
  return `buyer.${localNumber(recipient)}@${domain}`;
}

/**
 * Tell the buyer: in-app for account holders, by email for guests who
 * gave one. Best-effort (both helpers swallow errors).
 */
async function tellBuyer(env: Env, order: DataOrder, n: Omit<NotifyArgs, 'projectId'>): Promise<void> {
  if (order.guest || order.projectId === GUEST_PROJECT_ID) {
    if (n.email !== false && order.customerEmail) {
      await emailAddress(env, { to: order.customerEmail, title: n.title, body: n.body, link: `/data/orders/${order.id}` });
    }
    return;
  }
  await notifyProject(env, { projectId: order.projectId, ...n });
}

export function isDataOrderReference(reference: string): boolean {
  return reference.startsWith(ORDER_PREFIX);
}

/** Customer-safe projection: no costs, provider IDs or provider wording. */
export function toCustomerOrder(o: DataOrder): CustomerDataOrder {
  return {
    id: o.id,
    ref: o.ref ?? null,
    bundleId: o.bundleId,
    bundleLabel: o.bundleLabel,
    network: o.network,
    size: o.size,
    recipientNumber: o.recipientNumber,
    amountGhs: (o.amountPesewas ?? Math.round(o.sellPriceGhs * 100)) / 100,
    promo: toCustomerPromo(o.promo),
    paymentStatus: o.paymentStatus,
    orderStatus: o.orderStatus,
    message: customerMessage(o),
    refundedAt: o.refundedAt ?? null,
    holdUntil: o.orderStatus === 'on_hold' ? (o.holdUntil ?? null) : null,
    approvalDeadline: o.orderStatus === 'awaiting_approval' ? (o.approvalWait?.deadline ?? null) : null,
    verificationSince: o.orderStatus === 'processing' && o.mtnVerification ? o.mtnVerification.since : null,
    paidAt: o.paymentConfirmedAt,
    completedAt: o.completedAt,
    createdAt: o.createdAt,
    ...(o.complaintOpen ? { complaintOpen: true } : {}),
  };
}

function accraTime(iso: string): string {
  return new Date(iso).toLocaleString('en-GB', { timeZone: 'Africa/Accra', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function customerMessage(o: DataOrder): string | null {
  switch (o.orderStatus) {
    case 'pending_payment':
      return o.paymentStatus === 'abandoned' || o.paymentStatus === 'failed'
        ? 'Payment was not completed. Nothing was charged for this order.'
        : null;
    case 'payment_confirmed':
    case 'processing':
      if (o.orderStatus === 'processing' && o.mtnVerification && !o.needsReview) {
        return 'Waiting for MTN verification. MTN verifies numbers in batches, so this can take several weeks. Your bundle will be delivered once the number is verified, or you\'ll get a full refund if it can\'t be delivered.';
      }
      return o.needsReview
        ? 'Payment received and your order is pending. We are confirming delivery with the network — this can take a little longer than usual.'
        : null;
    case 'on_hold': {
      const by = o.holdUntil ? new Date(o.holdUntil).toLocaleString('en-GB', { timeZone: 'Africa/Accra', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : null;
      return `Delivery delayed. We'll deliver your bundle or refund you automatically${by ? ` by ${by}` : ' within 24 hours'}.`;
    }
    case 'awaiting_approval': {
      const by = o.approvalWait?.deadline ? accraTime(o.approvalWait.deadline) : null;
      return `Paid. MTN hasn't approved this number for data bundles yet. We check regularly and send your bundle as soon as it's approved${by ? `, or refund you in full automatically by ${by}` : ', or refund you in full automatically'}.`;
    }
    case 'failed': {
      const why = o.rejectionReason ? `${o.rejectionReason} ` : 'The bundle could not be delivered. ';
      return o.refundError
        ? `${why}Your refund is being processed by our team.`
        : `${why}A full refund is on its way.`;
    }
    case 'refunded':
      return o.rejectionReason
        ? `${o.rejectionReason} Your payment was refunded in full. Mobile money refunds can take 1–3 working days.`
        : 'The bundle could not be delivered, so your payment was refunded in full. Mobile money refunds can take 1–3 working days.';
    default:
      return null;
  }
}

// ─────────────────────────────────────────────────────────────────────
// Checkout
// ─────────────────────────────────────────────────────────────────────

export async function startDataCheckout(
  env: Env,
  args: {
    orderId: string;
    projectId: string;
    customerUid: string;
    /** Null for a guest who gave no email (a placeholder is sent to the gateway). */
    customerEmail: string | null;
    guest?: boolean;
    bundleId: string;
    recipientNumber: string;
    callbackUrl?: string;
    channels?: string[];
    /** Added to the gateway amount only (see PaymentSettings.serviceChargePercent). */
    serviceChargePercent?: number;
    /** Buyer accepted that MTN hasn't approved the number (only when admin allows it). */
    acceptDeliveryRisk?: boolean;
    /** A promo code the buyer typed. The price is always worked out here. */
    promoCode?: string | null;
    /** Customer-list details, applied when the order is paid. */
    marketing?: OrderMarketing | null;
    /** The price the buyer was shown (pesewas). Only compared, never charged. */
    expectedPricePesewas?: number;
  },
): Promise<{ order: DataOrder; checkoutUrl: string; accessCode: string | null }> {
  if (!env.PAYSTACK_SECRET_KEY) throw new DomainError('Payments are not configured.', 500);
  const recipient = normalizePhone(args.recipientNumber);
  if (!recipient.startsWith('233') || recipient.length !== 12 || !isValidNormalizedPhone(recipient)) {
    throw new DomainError('Enter a valid Ghana mobile number, e.g. 024 123 4567.', 400);
  }

  const existing = await getOrder(env, args.orderId);
  if (existing) {
    if (existing.projectId !== args.projectId || existing.bundleId !== args.bundleId || existing.recipientNumber !== recipient) {
      throw new DomainError('This Idempotency-Key was already used for a different purchase.', 409);
    }
    if (!existing.checkoutUrl) throw new DomainError('This checkout could not be started. Please try again.', 409);
    return { order: existing, checkoutUrl: existing.checkoutUrl, accessCode: existing.accessCode ?? null };
  }

  // Don't take money for a number the network just rejected: it would only be refunded.
  if (await recentRejection(env, recipient)) {
    throw new DomainError('The network rejected this number in the last 24 hours, so we can\'t send it a bundle right now. Check the number, or try again tomorrow.', 409);
  }

  const bundle = await getBundle(env, args.bundleId);
  if (!bundle) throw new DomainError('That bundle no longer exists. Please pick another.', 404);
  if (!bundle.active || !bundle.availableToCustomers) {
    throw new DomainError('That bundle is not available right now. Please pick another.', 409);
  }
  const fullPricePesewas = Math.round(bundle.sellPriceGhs * 100);
  if (fullPricePesewas < 100) throw new DomainError('This bundle cannot be bought online right now.', 409);
  // Sale price or promo code, worked out on the server (never from the browser).
  const quote = await quoteCheckout(
    env,
    { service: 'data', pricePesewas: fullPricePesewas, network: bundle.network, bundleId: bundle.id },
    { customerUid: args.customerUid, guest: args.guest, phone: recipient, projectId: args.projectId },
    // The margin check uses the cheapest provider that would really deliver it, not only the catalogue cost.
    { code: args.promoCode, costGhs: await marginCostGhs(env, bundle) },
  );
  rejectBadCode(args.promoCode, quote);
  const promo = quote.effect ? toOrderPromo(quote.effect, fullPricePesewas, quote.customerKey) : null;
  const amountPesewas = quote.effect ? quote.effect.pricePesewas : fullPricePesewas;
  // Never charge a price the buyer wasn't shown: stop before Paystack and show the real price.
  assertShownPrice(args.expectedPricePesewas, amountPesewas);
  const chargePesewas = gatewayAmountPesewas(amountPesewas, args.serviceChargePercent ?? 0);
  // MTN only delivers to numbers it has approved: check before taking money.
  const numberCheck = await requireNumberCanReceive(env, recipient, bundle.network, args.acceptDeliveryRisk);

  // Short reference for people (PJD-2612-0001), taken once the checkout is valid.
  const ref = await allocateOrderRef(env, 'data');
  const init = await initializeTransaction(env, {
    email: args.customerEmail ?? guestCheckoutEmail(env, recipient),
    amountPesewas: chargePesewas,
    reference: args.orderId,
    currency: 'GHS',
    callbackUrl: args.callbackUrl,
    channels: args.channels,
    metadata: {
      ...(ref ? { orderRef: ref } : {}),
      kind: 'data_order',
      orderId: args.orderId,
      projectId: args.projectId,
      bundle: bundle.label,
      recipient,
      custom_fields: [
        { display_name: 'Bundle', variable_name: 'bundle', value: bundle.label },
        { display_name: 'Recipient', variable_name: 'recipient', value: localNumber(recipient) },
      ],
    },
  });

  const now = new Date().toISOString();
  const order: Omit<DataOrder, 'id'> = {
    projectId: args.projectId,
    ref,
    customerUid: args.customerUid,
    bundleId: bundle.id,
    bundleLabel: bundle.label,
    network: bundle.network,
    size: bundle.size,
    recipientNumber: recipient,
    providerCostGhs: bundle.providerCostGhs,
    sellPriceGhs: bundle.sellPriceGhs,
    amountPesewas,
    chargePesewas,
    promo,
    promoId: promo?.promotionId ?? null,
    serviceChargePesewas: chargePesewas - amountPesewas,
    accessCode: init.accessCode || null,
    guest: args.guest === true,
    providerCheckedAt: null,
    purchaseCalls: 0,
    paymentReference: args.orderId,
    paymentStatus: 'pending',
    orderStatus: 'pending_payment',
    providerOrderId: null,
    providerReference: args.orderId,
    providerStatus: null,
    providerError: null,
    idempotencyKey: args.orderId,
    paymentConfirmedAt: null,
    providerSubmittedAt: null,
    completedAt: null,
    checkoutUrl: init.authorizationUrl,
    customerEmail: args.customerEmail,
    numberCheck,
    ...(args.marketing ? { marketing: args.marketing } : {}),
    needsReview: false,
    refundedAt: null,
    refundError: null,
    createdAt: now,
    updatedAt: now,
  };
  try {
    await firestoreCreateDoc(env, 'dataOrders', { ...order }, { docId: args.orderId });
  } catch (err) {
    // A concurrent identical request created it first: return that one.
    const again = await getOrder(env, args.orderId);
    if (again?.checkoutUrl) return { order: again, checkoutUrl: again.checkoutUrl, accessCode: again.accessCode ?? null };
    throw err;
  }
  count({ data_checkouts: 1 });
  return { order: { id: args.orderId, ...order }, checkoutUrl: init.authorizationUrl, accessCode: order.accessCode ?? null };
}

// ─────────────────────────────────────────────────────────────────────
// Payment confirmation → delivery
// ─────────────────────────────────────────────────────────────────────

/**
 * The gateway says the order was paid (webhook, or a verify call). Checks
 * the amount, records the payment and submits the bundle. Idempotent.
 */
export async function confirmDataPayment(
  env: Env,
  orderId: string,
  paid: { amountPesewas: number; currency: string },
): Promise<DataOrder> {
  // One read, inside the claim: paid and claimed for sending in one
  // transaction, so whoever wins sends it, once.
  type Claim = { kind: 'claimed' | 'mismatch' | 'not_pending' | 'waiting' | 'wait_taken'; order: DataOrder };
  const { dataRouting } = await getSettings(env);
  const claim = await runTransaction<Claim | null>(env, async (txn) => {
    const doc = await txn.get('dataOrders', orderId);
    if (!doc) return null;
    const order = parseOrderDoc(doc.id, doc.data);
    if (order.orderStatus !== 'pending_payment' || order.providerSubmittedAt) return { kind: 'not_pending', order };
    // The gateway charged price + service charge (older orders: price only).
    const expected = order.chargePesewas ?? order.amountPesewas ?? Math.round(order.sellPriceGhs * 100);
    if (paid.amountPesewas !== expected || paid.currency.toUpperCase() !== 'GHS') return { kind: 'mismatch', order };
    const now = new Date().toISOString();
    const waitsForMtn = order.numberCheck?.hold || order.numberCheck?.verify;
    let lockTaken = false;
    if (waitsForMtn) {
      // One active order per number while MTN approves / verifies it.
      const lock = await txn.get('approvalWaits', order.recipientNumber);
      const holder = lock?.data.orderId as string | undefined;
      if (holder && holder !== orderId) {
        const other = await txn.get('dataOrders', holder);
        lockTaken = !!other && !['delivered', 'refunded', 'failed'].includes(String(other.data.orderStatus));
      }
    }
    if (order.numberCheck?.verify && lockTaken) {
      txn.write({
        path: `dataOrders/${orderId}`,
        fields: { paymentStatus: 'paid', paymentConfirmedAt: now, orderStatus: 'payment_confirmed', updatedAt: now },
        updateFieldPaths: ['paymentStatus', 'paymentConfirmedAt', 'orderStatus', 'updatedAt'],
        precondition: doc.updateTime ? { updateTime: doc.updateTime } : { exists: true },
      });
      return { kind: 'wait_taken', order };
    }
    if (order.numberCheck?.verify) {
      // Sent to DataPlug now. The lock is never deleted: once this order is
      // final it no longer counts (checkout and this claim read its status).
      txn.write({ path: `approvalWaits/${order.recipientNumber}`, fields: { orderId, phone: order.recipientNumber, since: now, kind: 'verification' } });
    }
    if (order.numberCheck?.hold) {
      // Hold until approved: paid, then waiting (never sent before the trial
      // or a fresh "approved" check). One waiting order per number.
      const taken = lockTaken;
      if (taken) {
        txn.write({
          path: `dataOrders/${orderId}`,
          fields: { paymentStatus: 'paid', paymentConfirmedAt: now, orderStatus: 'payment_confirmed', updatedAt: now },
          updateFieldPaths: ['paymentStatus', 'paymentConfirmedAt', 'orderStatus', 'updatedAt'],
          precondition: doc.updateTime ? { updateTime: doc.updateTime } : { exists: true },
        });
        return { kind: 'wait_taken', order };
      }
      const hours = dataRouting?.approvalWaitHours ?? 72;
      const approvalWait = { startedAt: now, deadline: new Date(Date.now() + hours * 3600_000).toISOString(), trialAt: null, trialProvider: null, trialOutcome: null, lastCheckAt: null, checks: 0, approvedAt: null };
      txn.write({
        path: `dataOrders/${orderId}`,
        fields: { paymentStatus: 'paid', paymentConfirmedAt: now, orderStatus: 'awaiting_approval', approvalWait, needsReview: false, updatedAt: now },
        updateFieldPaths: ['paymentStatus', 'paymentConfirmedAt', 'orderStatus', 'approvalWait', 'needsReview', 'updatedAt'],
        precondition: doc.updateTime ? { updateTime: doc.updateTime } : { exists: true },
      });
      txn.write({ path: `approvalWaits/${order.recipientNumber}`, fields: { orderId, phone: order.recipientNumber, since: now } });
      for (const w of promoUseWrites(order.promo)) txn.write(w);
      for (const w of buyerPurchaseWrites(doc.data.marketing, 'data', order.amountPesewas ?? Math.round(order.sellPriceGhs * 100))) txn.write(w);
      return { kind: 'waiting', order: { ...order, paymentStatus: 'paid', paymentConfirmedAt: now, orderStatus: 'awaiting_approval', approvalWait } };
    }
    txn.write({
      path: `dataOrders/${orderId}`,
      fields: { paymentStatus: 'paid', paymentConfirmedAt: now, orderStatus: 'processing', providerSubmittedAt: now, needsReview: false, updatedAt: now },
      updateFieldPaths: ['paymentStatus', 'paymentConfirmedAt', 'orderStatus', 'providerSubmittedAt', 'needsReview', 'updatedAt'],
      precondition: doc.updateTime ? { updateTime: doc.updateTime } : { exists: true },
    });
    // The promo use is counted in this same commit: no extra request.
    for (const w of promoUseWrites(order.promo)) txn.write(w);
    // …and so is the customer-list update.
    for (const w of buyerPurchaseWrites(doc.data.marketing, 'data', order.amountPesewas ?? Math.round(order.sellPriceGhs * 100))) txn.write(w);
    return { kind: 'claimed', order };
  });
  if (!claim) throw new DomainError('Order not found.', 404);
  const { order } = claim;
  if (claim.kind === 'waiting') {
    count({ data_awaiting_approval: 1 });
    await logOrderEvent(env, orderId, 'awaiting_approval', 'Paid. Waiting for MTN to approve the number (hold until approved).');
    // The one trial attempt: numbers are often approved after a first try.
    return startApprovalTrial(env, orderId, 'checkout', order);
  }
  if (claim.kind === 'wait_taken') {
    const verify = !!order.numberCheck?.verify;
    await updateOrder(env, orderId, { rejectionReason: verify ? 'Another order for this number is already waiting for MTN to verify the number, so this one was not needed.' : 'Another order for this number is already waiting for MTN\'s approval, so this one was not needed.' });
    return failAndRefund(env, orderId, verify ? 'Another order for this number is already waiting for MTN verification.' : 'Another order for this number is already waiting for MTN approval.');
  }
  if (claim.kind === 'mismatch') {
    const expected = order.chargePesewas ?? order.amountPesewas ?? Math.round(order.sellPriceGhs * 100);
    await updateOrder(env, orderId, {
      paymentStatus: 'paid',
      needsReview: true,
      providerError: `Amount mismatch: expected ${expected} GHS pesewas, gateway reported ${paid.amountPesewas} ${paid.currency}. Not delivered — needs review.`,
    });
    return (await getOrder(env, orderId))!;
  }
  if (claim.kind === 'claimed') {
    const now = new Date().toISOString();
    return afterClaim(env, orderId, 'checkout', { ...order, paymentStatus: 'paid', paymentConfirmedAt: now, orderStatus: 'processing', providerSubmittedAt: now, needsReview: false });
  }
  return submitToProvider(env, orderId);
}

/** Checkout failed or was abandoned at the gateway. */
export async function markDataPaymentUnsuccessful(env: Env, orderId: string, status: 'failed' | 'abandoned'): Promise<void> {
  const order = await getOrder(env, orderId);
  if (!order || order.orderStatus !== 'pending_payment' || order.paymentStatus === 'paid') return;
  await updateOrder(env, orderId, { paymentStatus: status });
}

/** Gaps before automatic retries 1, 2 and 3 of a temporary failure. */
const RETRY_BACKOFF_MIN = [15, 60, 180];
/** Never two purchase requests for one order closer than this. */
const MIN_RETRY_GAP_MS = 15 * 60_000;
/** Status checks a customer's open order page can trigger: one per order per this long. */
const STATUS_CHECK_GAP_MS = 2 * 60_000;

/** Purchase requests already sent for an order (older orders: from attempts). */
function purchaseCallsOf(o: DataOrder): number {
  if (typeof o.purchaseCalls === 'number') return o.purchaseCalls;
  if (!o.providerSubmittedAt) return 0;
  return Math.max(1, o.attempts ?? 1);
}

/** Older holds that were provider rejections: final now, never retried. */
function isFinalHold(o: DataOrder): boolean {
  if (o.rejectedAt) return true;
  if (o.holdReason === 'delivery_failed') return true;
  if (o.holdReason === 'provider_refused') return !/account problem/i.test(o.holdDetail ?? o.providerError ?? '');
  return false;
}

/**
 * Hand a paid order to the provider. Claimed in a transaction (sets
 * providerSubmittedAt) so it is submitted at most once, whoever calls.
 * Never sent when the number was rejected in the last 24 h, while provider
 * requests are paused, or beyond the per-minute limit (then it waits on hold).
 */
async function submitToProvider(env: Env, orderId: string, opts: { force?: boolean; trigger?: string } = {}): Promise<DataOrder> {
  const claimed = await runTransaction(env, async (txn) => {
    const doc = await txn.get('dataOrders', orderId);
    if (!doc) return false;
    const ready = doc.data.orderStatus === 'payment_confirmed' && !doc.data.providerSubmittedAt;
    if (!ready && !opts.force) return false;
    const now = new Date().toISOString();
    txn.write({
      path: `dataOrders/${orderId}`,
      fields: { orderStatus: 'processing', providerSubmittedAt: now, needsReview: false, updatedAt: now },
      updateFieldPaths: ['orderStatus', 'providerSubmittedAt', 'needsReview', 'updatedAt'],
      precondition: doc.updateTime ? { updateTime: doc.updateTime } : { exists: true },
    });
    return true;
  });
  if (!claimed) return (await getOrder(env, orderId))!;
  return afterClaim(env, orderId, opts.trigger ?? 'checkout');
}

/** A claimed order: blocked number → refund without sending; otherwise to the providers. */
async function afterClaim(env: Env, orderId: string, trigger: string, claimedCopy?: DataOrder): Promise<DataOrder> {
  const order = claimedCopy ?? (await getOrder(env, orderId))!;
  const rejected = await recentRejection(env, order.recipientNumber);
  if (rejected) return refundWithoutSending(env, order, rejected);
  return sendToNextProvider(env, orderId, trigger, new Set(), {}, order);
}

/** Why the last provider in this pass didn't take the order. */
type Refusal =
  | { kind: 'slot'; reason: 'paused' | 'rate' }
  | { kind: 'not_accepted'; result: Extract<PurchaseResult, { kind: 'not_accepted' }>; provider: DataProviderId };

/**
 * Send a claimed ("processing") order to the best provider that may take
 * it. A provider that definitely didn't take it (balance, package, paused,
 * limit) hands over to the next one, up to the per-order provider limit.
 * When none can, the order waits on hold (temporary problems) or is refunded
 * (the bundle isn't offered). Never called for an order whose last attempt
 * may still be delivered.
 */
async function sendToNextProvider(
  env: Env,
  orderId: string,
  trigger: string,
  skip: Set<DataProviderId> = new Set(),
  opts: { slotTaken?: DataProviderId; failMessage?: string } = {},
  fresh?: DataOrder,
): Promise<DataOrder> {
  let last: Refusal | null = null;
  let sentInPass = false;
  for (let pass = 0; pass < 4; pass++) {
    // The caller's just-read copy saves one read on the first pass.
    const order = pass === 0 && fresh ? fresh : (await getOrder(env, orderId))!;
    if (order.orderStatus !== 'processing' || order.refundClaimedAt) return order;
    const { eligible, decision } = await chooseProviders(env, order, skip);
    const cand = eligible[0];
    if (!cand) return noProviderLeft(env, order, last, decision.candidates.some((c) => /Wallet/.test(c.reason)), opts.failMessage, decision.candidates);
    // Workers Free plan: 50 outside requests per run. Rather than run out
    // halfway through a provider attempt, stop here and let a fresh run
    // (the every-minute job) continue with the next provider.
    if (subrequestsLeft() < PROVIDER_ATTEMPT_REQUESTS) return handOff(env, order, skip, opts.failMessage, sentInPass);
    if (decision.mode !== 'legacy') await updateOrder(env, orderId, { routing: decision as unknown as Record<string, unknown> });
    if (opts.slotTaken !== cand.provider) {
      const slot = await acquireProviderSlot(env, cand.provider);
      if (!slot.ok) {
        skip.add(cand.provider);
        last = { kind: 'slot', reason: slot.reason };
        continue;
      }
    }
    opts.slotTaken = undefined;
    let current = order;
    if (sentInPass) {
      // The previous provider definitely didn't take it: a fresh reference for the next one.
      const n = purchaseCallsOf(order) + 1;
      await updateOrder(env, orderId, { providerReference: `${orderId}-r${n}`, attempts: n, activeAttemptId: null });
      current = (await getOrder(env, orderId))!;
    }
    const r = await purchaseAttempt(env, current, cand, trigger);
    if (!r.refusal) return r.order;
    sentInPass = true;
    skip.add(cand.provider);
    last = { kind: 'not_accepted', result: r.refusal, provider: cand.provider };
  }
  return (await getOrder(env, orderId))!;
}

/** Outside requests one provider attempt can need (routing, slot, attempt record, purchase, outcome). */
const PROVIDER_ATTEMPT_REQUESTS = 24;

/**
 * Not enough of this run's request allowance left for another provider
 * attempt: mark the order to be continued by a fresh run. It stays
 * "processing" with no active attempt; providers that already refused it
 * stay skipped. Not a retry: the order was never refused by the next provider.
 */
async function handOff(env: Env, order: DataOrder, skip: Set<DataProviderId>, failMessage: string | undefined, sentInPass: boolean): Promise<DataOrder> {
  const now = new Date().toISOString();
  const patch: Record<string, unknown> = {
    continueAt: now,
    continueSkip: [...skip],
    continueFailMessage: failMessage ?? null,
    activeAttemptId: null,
  };
  if (sentInPass) {
    // The previous provider definitely didn't take it: a fresh reference for the next one.
    const n = purchaseCallsOf(order) + 1;
    Object.assign(patch, { providerReference: `${order.id}-r${n}`, attempts: n });
  }
  await withReserve(() => updateOrder(env, order.id, patch));
  console.log(`[data] ${order.id} handed over to the next run (request limit)`);
  return { ...order, ...(patch as Partial<DataOrder>) };
}

/**
 * Every minute: continue orders handed over by a run that reached its
 * request limit. Each is claimed first (continueAt cleared under a
 * precondition), so two runs never continue the same order.
 */
export async function continueHandedOffOrders(env: Env): Promise<{ continued: number }> {
  const due = await listOrdersToContinue(env, 3);
  let continued = 0;
  for (const o of due) {
    if (subrequestsLeft() < PROVIDER_ATTEMPT_REQUESTS + 4) {
      console.log(`[data] hand-over of ${o.id} waits for the next run (request limit)`);
      break;
    }
    const claimed = await runTransaction(env, async (txn) => {
      const doc = await txn.get('dataOrders', o.id);
      if (!doc || !doc.data.continueAt) return false;
      const ok = doc.data.orderStatus === 'processing' && !doc.data.activeAttemptId && !doc.data.refundClaimedAt;
      txn.write({
        path: `dataOrders/${o.id}`,
        fields: { continueAt: null, updatedAt: new Date().toISOString() },
        updateFieldPaths: ['continueAt', 'updatedAt'],
        precondition: doc.updateTime ? { updateTime: doc.updateTime } : { exists: true },
      });
      return ok;
    });
    if (!claimed) continue;
    const skip = new Set((o.continueSkip ?? []) as DataProviderId[]);
    await sendToNextProvider(env, o.id, 'handoff', skip, { failMessage: o.continueFailMessage ?? undefined });
    continued++;
  }
  return { continued };
}

/** No provider took the order in this pass: hold it, or refund it when waiting can't help. */
async function noProviderLeft(
  env: Env,
  order: DataOrder,
  last: Refusal | null,
  walletSkipped: boolean,
  failMessage: string | undefined,
  candidates: Array<{ provider: string; reason: string }>,
): Promise<DataOrder> {
  const id = order.id;
  if (failMessage) return rejectOrder(env, id, failMessage, false);
  if (last?.kind === 'slot') {
    return last.reason === 'paused'
      ? holdOrder(env, id, 'provider_paused', 'Provider requests are paused (circuit breaker). Not sent.', { adminQuiet: true })
      : holdOrder(env, id, 'provider_busy', 'Provider request limit reached for this minute. Sending shortly.', { quiet: true, nextRetryAt: new Date(Date.now() + 60_000).toISOString() });
  }
  if (last?.kind === 'not_accepted') {
    const { result: c } = last;
    switch (c.reason) {
      case 'balance':
        return holdOrder(env, id, 'provider_balance', 'Provider wallet balance too low.');
      case 'account':
        return holdOrder(env, id, 'provider_paused', `Provider account problem (${c.httpStatus}): ${c.message}. Provider requests paused.`, { adminQuiet: true });
      case 'rate':
        return holdOrder(env, id, 'provider_paused', `Provider rate-limited us (429): ${c.message}. Provider requests paused.`, { adminQuiet: true });
      case 'paused':
        return holdOrder(env, id, 'provider_paused', `Provider paused: ${c.message}`);
      default:
        // The bundle isn't offered (or the request can't be made): waiting won't help.
        return rejectOrder(env, id, c.message, false);
    }
  }
  if (walletSkipped) return holdOrder(env, id, 'provider_balance', 'No provider wallet covers this order.');
  const why = candidates.map((c) => `${DATA_PROVIDER_NAMES[c.provider as DataProviderId] ?? c.provider}: ${c.reason}`).join('; ');
  return holdOrder(env, id, 'provider_paused', `No data provider can take this order right now (${why}).`.slice(0, 290));
}

/** How a refused purchase request should be handled. */
export function classifyPurchaseError(err: unknown): { kind: Exclude<PurchaseOutcome, 'accepted'>; status: number | null; message: string; blameNumber: boolean } {
  const message = (err instanceof EliteDataError ? err.providerMessage : err instanceof Error ? err.message : String(err)).slice(0, 200);
  if (!(err instanceof EliteDataError)) return { kind: 'unknown', status: null, message, blameNumber: false };
  const s = err.status;
  if (s === 402 || /insufficient (wallet )?(balance|fund)|low (wallet )?balance|top ?up your wallet/i.test(message)) return { kind: 'balance', status: s, message, blameNumber: false };
  if (s === 401 || s === 403) return { kind: 'account', status: s, message, blameNumber: false };
  if (s === 429) return { kind: 'throttled', status: s, message, blameNumber: false };
  if (s === 408 || s >= 500) return { kind: 'unknown', status: s, message, blameNumber: false };
  // Any other 4xx: the provider rejected this order. Final.
  return { kind: 'rejected', status: s, message, blameNumber: s !== 404 };
}

/** Legacy names for purchase outcomes (request log and circuit breaker). */
function legacyOutcome(r: PurchaseResult): PurchaseOutcome {
  switch (r.kind) {
    case 'accepted': return r.status === 'failed' ? 'rejected' : 'accepted';
    case 'not_accepted': return r.reason === 'balance' ? 'balance' : r.trip === 'account' ? 'account' : r.trip === 'throttled' ? 'throttled' : 'rejected';
    case 'unknown':
    case 'needs_attention': return 'unknown';
    default: return 'rejected';
  }
}

/**
 * One purchase request for an order already claimed as "processing".
 * - accepted → processing / delivered (tracked by webhook and status checks);
 * - number problem / rejected → final: refunded at once, the number blocked
 *   for 24 h, never sent to anyone again;
 * - not accepted (balance, package, account, limit) → returned as a refusal
 *   so the next provider may try; account problems and rate limits open
 *   this provider's circuit;
 * - lost reply → flagged and settled by looking it up (never re-sent blindly).
 */
async function purchaseAttempt(
  env: Env,
  order: DataOrder,
  cand: EligibleProvider,
  trigger: string,
): Promise<{ order: DataOrder; refusal?: Extract<PurchaseResult, { kind: 'not_accepted' }> }> {
  const orderId = order.id;
  const provider = cand.provider;
  const adapter = adapterFor(provider);
  // Older orders have no purchaseCalls: attempts was already bumped by the retry claim.
  const calls = (order.purchaseCalls ?? Math.max(0, (order.attempts ?? 1) - 1)) + 1;
  const aid = attemptId(orderId, calls);
  const sentAt = new Date().toISOString();
  await updateOrder(env, orderId, {
    purchaseCalls: calls,
    lastAttemptAt: sentAt,
    nextRetryAt: null,
    provider,
    routedCostGhs: cand.costGhs,
    activeAttemptId: aid,
    providersTried: [...new Set([...providersTriedOf(order), provider])],
  });
  await createAttempt(env, {
    id: aid, orderId, n: calls, provider, reference: order.providerReference, providerOrderId: null,
    packageCode: cand.packageCode, recipientNumber: order.recipientNumber, network: order.network, sizeGb: null,
    expectedCostGhs: cand.costGhs, chargedGhs: null, status: 'sending', providerStatus: null, failureCode: null, message: null,
    trigger, sentAt, acceptedAt: null, deliveredAt: null, failedAt: null, lastEventAt: null, lastCheckedAt: null,
    providerRefunded: null, providerRefundedAt: null, refundAlertedAt: null,
  }).catch((err) => console.error(`[data] attempt ${aid} not recorded:`, err));
  if (calls > 1) await logOrderEvent(env, orderId, 'sent', `Sent to ${DATA_PROVIDER_NAMES[provider]} (attempt ${calls}).`);

  const t0 = Date.now();
  let res = await adapter.purchase(env, { reference: order.providerReference, phone: order.recipientNumber, packageCode: cand.packageCode });
  if (res.kind === 'needs_attention' && res.code === 'DUPLICATE_ORDER' && adapter.caps.lookupByRef) res = await settleDuplicate(env, order, adapter, cand.packageCode, res);
  const ms = Date.now() - t0;
  count({ data_prov_calls: 1, data_prov_ms: ms, ...(res.kind === 'accepted' ? {} : { data_prov_err: 1 }) });
  const outcome = legacyOutcome(res);
  logSend({
    service: 'data', ref: displayOrderRef(order), provider, attempt: calls, trigger,
    result: res.kind === 'accepted' ? 'accepted' : res.kind === 'not_accepted' || res.kind === 'number_problem' ? `${res.kind}:${res.reason}` : res.kind === 'needs_attention' ? `needs_attention:${res.code ?? ''}` : res.kind,
    status: res.kind === 'accepted' ? res.status : null,
    httpStatus: res.httpStatus ?? null,
    costGhs: res.kind === 'accepted' ? (res.chargedGhs ?? cand.costGhs) : null,
    ms,
  });
  const logBase = { provider, kind: 'purchase' as const, orderId, recipient: order.recipientNumber, attempt: calls, trigger, ms };
  if (res.kind === 'accepted') {
    await logProviderCall(env, { ...logBase, httpStatus: 200, outcome, message: res.providerStatus ?? null });
    // Accepted. If the reply had no order id we still know it by our own
    // reference; the status checks look it up that way.
    await updateOrder(env, orderId, {
      providerOrderId: res.providerOrderId ?? null,
      providerStatus: res.providerStatus ?? 'PROCESSING',
      providerError: null,
      providerCheckedAt: new Date().toISOString(),
    });
    await updateAttempt(env, aid, {
      status: res.status === 'delivered' ? 'delivered' : res.status === 'failed' ? 'failed' : 'processing',
      providerOrderId: res.providerOrderId ?? null,
      providerStatus: res.providerStatus ?? null,
      chargedGhs: res.chargedGhs,
      acceptedAt: new Date().toISOString(),
      ...(res.status === 'failed' && provider !== 'elitedata' ? { failedAt: new Date().toISOString(), providerRefunded: false } : {}),
    });
    if (res.balanceAfter !== null) await setCachedBalance(env, provider, res.balanceAfter);
    else if (provider !== 'elitedata') {
      const g = await guardOf(env, provider);
      if (g.cachedBalance !== null) await setCachedBalance(env, provider, Math.max(0, g.cachedBalance - (res.chargedGhs ?? cand.costGhs)));
    }
    if (res.status === 'failed') {
      await recordPurchaseOutcome(env, 'rejected', `${orderId}: ${res.providerStatus}`, provider);
      return { order: await rejectOrder(env, orderId, `Network reported "${res.providerStatus}"`, provider === 'elitedata') };
    }
    await recordPurchaseOutcome(env, 'accepted', orderId, provider);
    if (res.status === 'delivered') return { order: await finishDelivered(env, orderId) };
    return { order: (await getOrder(env, orderId))! };
  }

  await logProviderCall(env, { ...logBase, httpStatus: res.httpStatus, outcome, message: res.message });
  if (res.kind !== 'needs_attention') await recordPurchaseOutcome(env, outcome, `${orderId}: ${res.message}`, provider);
  const attemptStatus = res.kind === 'not_accepted' ? 'not_accepted' : res.kind === 'unknown' ? 'unknown' : res.kind === 'needs_attention' ? 'needs_attention' : 'rejected';
  await updateAttempt(env, aid, { status: attemptStatus, message: res.message.slice(0, 300), failedAt: res.kind === 'unknown' ? null : new Date().toISOString() });
  switch (res.kind) {
    case 'not_accepted':
      await logOrderEvent(env, orderId, 'not_accepted', `${DATA_PROVIDER_NAMES[provider]} did not take it (${res.reason}): ${res.message}`);
      return { order: (await getOrder(env, orderId))!, refusal: res };
    case 'number_problem':
      if (res.reason === 'not_approved' && order.numberCheck?.acceptedRisk) {
        // The buyer knowingly bought for a number MTN hasn't confirmed. We
        // send approved_only, so this provider refuses it before charging;
        // another provider may still deliver it. Not the number's fault yet.
        await logOrderEvent(env, orderId, 'not_accepted', `${DATA_PROVIDER_NAMES[provider]} only delivers to MTN-approved numbers: trying another provider.`);
        return {
          order: (await getOrder(env, orderId))!,
          refusal: { kind: 'not_accepted', reason: 'invalid_request', httpStatus: res.httpStatus, message: numberProblemMessage('not_approved', res.message) },
        };
      }
      if (res.reason === 'blocked' && provider === 'dataplug') return { order: await refusedForVerification(env, orderId, res.message) };
      return { order: await rejectOrder(env, orderId, numberProblemMessage(res.reason, res.message), true, { attemptSettled: true }) };
    case 'rejected':
      return { order: await rejectOrder(env, orderId, res.message, res.blameNumber, { attemptSettled: true }) };
    case 'needs_attention':
      await updateOrder(env, orderId, { needsReview: true, providerError: `${DATA_PROVIDER_NAMES[provider]} refused it and it needs a person: ${res.message}`.slice(0, 500) });
      await logOrderEvent(env, orderId, 'needs_attention', `${DATA_PROVIDER_NAMES[provider]}: ${res.message}`);
      return { order: (await getOrder(env, orderId))! };
    default:
      // Lost answer: it may have gone through. The status checks look it
      // up on the provider and clear this by themselves.
      await updateOrder(env, orderId, { needsReview: true, providerError: `No reply from provider: ${res.message}` });
      return { order: (await getOrder(env, orderId))! };
  }
}

/**
 * OrderMart refused the order as a duplicate (same number + bundle in the
 * last 30 minutes). First: is it this very order (a lost reply)? Look it up
 * by our reference. If not, and our earlier order for the same number and
 * bundle is finished, the customer really is buying it again: send once more
 * with the same reference and allow_duplicate. Anything else needs a person.
 */
async function settleDuplicate(env: Env, order: DataOrder, adapter: ReturnType<typeof adapterFor>, packageCode: string, res: Extract<PurchaseResult, { kind: 'needs_attention' }>): Promise<PurchaseResult> {
  // Not enough budget to look now: treat as a lost reply, and the status checks look it up by reference.
  if (subrequestsLeft() < 8) return { kind: 'unknown', httpStatus: res.httpStatus, message: `${res.message} (checking whether this order already exists)` };
  let st: Awaited<ReturnType<typeof adapter.status>>;
  try {
    st = await adapter.status(env, { reference: order.providerReference, providerOrderId: null, phone: order.recipientNumber, packageCode, sentAt: new Date().toISOString() });
  } catch (err) {
    return { kind: 'unknown', httpStatus: res.httpStatus, message: `${res.message} (lookup failed: ${err instanceof Error ? err.message : String(err)})`.slice(0, 300) };
  }
  if (st) {
    return { kind: 'accepted', providerOrderId: st.providerOrderId, status: st.state === 'needs_attention' ? 'processing' : st.state, providerStatus: st.providerStatus, chargedGhs: st.chargedGhs, balanceAfter: null, httpStatus: 200 };
  }
  const since = Date.now() - 35 * 60_000;
  const others = (await listOrdersForRecipient(env, order.recipientNumber, 10))
    .filter((o) => o.id !== order.id && o.bundleId === order.bundleId && Date.parse(o.createdAt) >= since);
  const finished = (o: DataOrder) => ['delivered', 'failed', 'refunded'].includes(o.orderStatus);
  if (others.length && others.every(finished)) {
    return adapter.purchase(env, { reference: order.providerReference, phone: order.recipientNumber, packageCode, allowDuplicate: true });
  }
  return {
    ...res,
    message: others.length
      ? `${res.message} Another of our orders for this number and bundle is still in progress, so it isn't sent twice.`
      : `${res.message} The provider has an order for this number and bundle from the last 30 minutes under another reference. Check its dashboard before sending again.`,
  };
}

/** Provider wording for number problems, phrased so customerRejectionReason() reads it right. */
function numberProblemMessage(reason: 'invalid' | 'not_approved' | 'blocked', message: string): string {
  if (reason === 'not_approved') return `MTN has not approved this number for data bundles yet (not eligible). ${message}`;
  if (reason === 'blocked') return `This number is blocked from receiving bundles (not eligible). ${message}`;
  return `Invalid recipient number. ${message}`;
}

/** What the buyer is told when the network rejects an order. */
export function customerRejectionReason(providerMessage: string): string {
  const m = providerMessage.toLowerCase();
  if (/eligib/.test(m)) return 'The network says this number is not eligible for this bundle.';
  if (/(invalid|not valid|incorrect|wrong|unknown)/.test(m) && /(number|recipient|msisdn|phone)/.test(m)) return 'The network says this number is not valid.';
  if (/bundle/.test(m) && /(not (found|exist|available|offered)|no longer)/.test(m)) return 'This bundle is not available from the network right now.';
  if (/(port|different network|wrong network|not on)/.test(m)) return 'The number does not seem to be on this network.';
  return 'The network rejected this order.';
}

/**
 * The provider rejected the order: final. Blocks the number for 24 h,
 * refunds in full straight away and shows the reason. Never retried.
 */
async function rejectOrder(env: Env, orderId: string, providerMessage: string, blameNumber: boolean, opts: { attemptSettled?: boolean; customerReason?: string; extra?: Record<string, unknown>; order?: DataOrder } = {}): Promise<DataOrder> {
  const order = opts.order ?? (await getOrder(env, orderId))!;
  // The one trial for a number MTN hasn't approved: no refund, back to waiting. Never tried again.
  if (inApprovalTrial(order)) return endApprovalTrial(env, order, 'rejected', providerMessage, { blameNumber, attemptSettled: opts.attemptSettled });
  const reason = opts.customerReason ?? customerRejectionReason(providerMessage);
  if (blameNumber) await markRejectedNumber(env, order.recipientNumber, orderId, providerMessage);
  // attemptSettled: the caller has just recorded this attempt as rejected.
  if (order.activeAttemptId && !opts.attemptSettled) {
    const a = await getAttempt(env, order.activeAttemptId);
    if (a && !['failed', 'delivered'].includes(a.status)) await updateAttempt(env, a.id, { status: 'rejected', failedAt: new Date().toISOString(), message: providerMessage.slice(0, 300) });
  }
  await updateOrder(env, orderId, { rejectedAt: new Date().toISOString(), rejectionReason: reason, nextRetryAt: null, ...opts.extra });
  await logOrderEvent(env, orderId, 'rejected', `Provider rejected: ${providerMessage}`);
  return failAndRefund(env, orderId, `Provider rejected: ${providerMessage}`);
}

/**
 * DataPlug refused the number (NUMBER_BLOCKED) and has sent it to MTN for
 * verification: refund in full now, note the number for the verification
 * list, and text the buyer to try again in about 2 weeks. The text goes now
 * if this run can afford it, otherwise from the hourly job.
 */
async function refusedForVerification(env: Env, orderId: string, providerMessage: string): Promise<DataOrder> {
  const order = (await getOrder(env, orderId))!;
  if (inApprovalTrial(order)) return rejectOrder(env, orderId, numberProblemMessage('blocked', providerMessage), true, { attemptSettled: true });
  const verifySms = { pendingAt: new Date().toISOString(), sentAt: null, error: null };
  // The refund comes first; the note and text are written in the same update.
  const after = await rejectOrder(env, orderId, numberProblemMessage('blocked', providerMessage), true, {
    attemptSettled: true,
    customerReason: VERIFY_SMS,
    extra: { verifySms, verifySmsPending: true },
    order,
  });
  // Payment confirmation stays within 35 requests: with no room, the hourly job notes the number and sends the text.
  const used = currentBudget()?.count ?? 0;
  if (used + 5 <= 35) {
    await noteVerifyNumber(env, order.recipientNumber, 'refused', orderId);
    await sendVerifySms(env, { ...after, verifySms });
  }
  return after;
}

/** The number was rejected in the last 24 h: refund without asking the provider again. */
async function refundWithoutSending(env: Env, order: DataOrder, rejected: { rejectedAt: string; reason: string }): Promise<DataOrder> {
  const reason = 'The network rejected this number recently, so the bundle was not sent. Please check the number.';
  await updateOrder(env, order.id, { rejectedAt: new Date().toISOString(), rejectionReason: reason, nextRetryAt: null });
  await logOrderEvent(env, order.id, 'rejected', `Not sent: the provider rejected ${localNumber(order.recipientNumber)} at ${rejected.rejectedAt} (${rejected.reason}).`);
  return failAndRefund(env, order.id, `Not sent: number rejected by the provider in the last 24 hours (${rejected.reason}).`);
}

/** EliteData expects the local 0XXXXXXXXX format. */
function localNumber(normalized: string): string {
  return normalized.startsWith('233') ? `0${normalized.slice(3)}` : normalized;
}

export function mapProviderStatus(raw: string | null | undefined): 'delivered' | 'failed' | 'processing' {
  const s = (raw ?? '').toLowerCase();
  if (/(undeliver|not deliver|fail|reject|cancel|revers|refund|invalid|error|declin)/.test(s)) return 'failed';
  if (/(deliver|success|complete|fulfil|sent)/.test(s)) return 'delivered';
  return 'processing';
}

async function finishDelivered(env: Env, orderId: string, manual?: { note: string; actor: string }): Promise<DataOrder> {
  const order = (await getOrder(env, orderId))!;
  if (order.orderStatus === 'delivered') return order;
  const now = new Date().toISOString();
  // Claimed so a delivery and a refund can never both win.
  const outcome = await runTransaction(env, async (txn) => {
    const doc = await txn.get('dataOrders', orderId);
    if (!doc) return 'missing' as const;
    const st = doc.data.orderStatus;
    if (st === 'delivered') return 'already' as const;
    if (st === 'refunded' || doc.data.refundClaimedAt) return 'refunded' as const;
    txn.write({
      path: `dataOrders/${orderId}`,
      fields: { orderStatus: 'delivered', completedAt: now, needsReview: false, updatedAt: now },
      updateFieldPaths: ['orderStatus', 'completedAt', 'needsReview', 'updatedAt'],
      precondition: doc.updateTime ? { updateTime: doc.updateTime } : { exists: true },
    });
    return 'delivered' as const;
  });
  if (outcome === 'refunded') {
    // The provider delivered after we started a refund: tell an operator.
    await updateOrder(env, orderId, { needsReview: true, providerError: 'The network reports this bundle delivered, but a refund was already started. Check the payment gateway.' });
    await logOrderEvent(env, orderId, 'delivered_after_refund', 'Provider reported delivery after a refund was claimed.');
    return (await getOrder(env, orderId))!;
  }
  if (outcome !== 'delivered') return (await getOrder(env, orderId))!;
  if (order.approvalWait) await releaseApprovalLock(env, order);
  if (manual) {
    // Delivered by an operator on the customer's word: the provider hasn't confirmed yet.
    // The attempt stays open (no delivery time recorded for the provider's record) and
    // the order stays on a watch list until the provider confirms or reports a failure.
    await updateOrder(env, orderId, { manualDelivery: { by: manual.actor, at: now, note: manual.note.slice(0, 300) }, providerConfirmPending: true });
    await logOrderEvent(env, orderId, 'marked_delivered', `Marked delivered (customer confirmed): ${manual.note.slice(0, 300)}`, manual.actor);
  } else if (order.activeAttemptId) {
    const a = await getAttempt(env, order.activeAttemptId);
    if (a) {
      await updateAttempt(env, a.id, { status: 'delivered', deliveredAt: a.deliveredAt ?? now });
      await updateOrder(env, orderId, { actualCostGhs: a.chargedGhs ?? a.expectedCostGhs ?? null });
    }
  }
  if (!manual) await logOrderEvent(env, orderId, 'delivered', order.orderStatus === 'on_hold' ? 'Delivered after being on hold.' : `Delivered${order.provider && order.provider !== 'elitedata' ? ` by ${DATA_PROVIDER_NAMES[order.provider]}` : ''}.`);
  count({ data_delivered: 1 });
  await tellBuyer(env, order, {
    id: `data_delivered__${orderId}`,
    type: 'payment',
    severity: 'success',
    title: 'Data bundle delivered',
    body: `${order.bundleLabel} was delivered to ${displayNumber(order.recipientNumber)}.`,
    link: `/services/data/orders/${orderId}`,
    email: order.guest ? true : undefined,
  });
  return (await getOrder(env, orderId))!;
}

/**
 * Claim an order for refunding (transaction): only one of refund /
 * delivery / retry can win. Returns false if it was delivered, refunded or
 * claimed already.
 */
async function claimRefund(env: Env, orderId: string, reason: string): Promise<boolean> {
  return runTransaction(env, async (txn) => {
    const doc = await txn.get('dataOrders', orderId);
    if (!doc) return false;
    const st = doc.data.orderStatus;
    if (st === 'delivered' || st === 'refunded' || doc.data.refundClaimedAt) return false;
    const now = new Date().toISOString();
    txn.write({
      path: `dataOrders/${orderId}`,
      fields: { orderStatus: 'failed', refundClaimedAt: now, completedAt: now, providerError: reason.slice(0, 500), updatedAt: now },
      updateFieldPaths: ['orderStatus', 'refundClaimedAt', 'completedAt', 'providerError', 'updatedAt'],
      precondition: doc.updateTime ? { updateTime: doc.updateTime } : { exists: true },
    });
    return true;
  });
}

/** Mark failed and refund the payment in full (best effort; flagged if the refund fails). */
async function failAndRefund(env: Env, orderId: string, reason: string): Promise<DataOrder> {
  if (!(await claimRefund(env, orderId, reason))) {
    const cur = (await getOrder(env, orderId))!;
    // Already claimed earlier but the gateway refund failed: try again.
    if (cur.orderStatus === 'failed' && cur.refundClaimedAt && cur.refundError) return refundOrder(env, orderId);
    return cur;
  }
  count({ data_failed: 1 });
  await logOrderEvent(env, orderId, 'refund_started', reason);
  return refundOrder(env, orderId);
}

export async function refundOrder(env: Env, orderId: string): Promise<DataOrder> {
  const order = (await getOrder(env, orderId))!;
  if (order.orderStatus === 'refunded') return order;
  if (order.approvalWait) await releaseApprovalLock(env, order);
  if (order.paymentStatus !== 'paid' || !order.paymentReference) {
    throw new DomainError('Only paid orders can be refunded.', 409);
  }
  const res = await refundTransaction(env, order.paymentReference);
  if (!res.ok) {
    const now = new Date().toISOString();
    // One email per failure, not one per retry: again only if the reason changed or 12 hours passed.
    const alert = order.refundError !== res.status.slice(0, 300) || !order.refundAlertedAt
      || Date.parse(order.refundAlertedAt) < Date.now() - 12 * 3600_000;
    await updateOrder(env, orderId, {
      orderStatus: 'failed',
      needsReview: true,
      refundError: res.status.slice(0, 300),
      ...(alert ? { refundAlertedAt: now } : {}),
    });
    await logOrderEvent(env, orderId, 'refund_failed', res.status.slice(0, 300));
    resetAlertsCache();
    if (alert) {
      const amount = `GH₵${((order.amountPesewas ?? Math.round(order.sellPriceGhs * 100)) / 100).toFixed(2)}`;
      await notifyAdmins(
        env,
        'emailOnIncidents',
        `Refund failed: ${amount} for ${displayNumber(order.recipientNumber)}`,
        `The payment gateway refused the refund for data order ${orderId}.\n\n`
          + `Bundle: ${order.bundleLabel} to ${displayNumber(order.recipientNumber)}\n`
          + `Customer phone: ${displayNumber(order.recipientNumber)}${order.customerEmail ? ` · ${order.customerEmail}` : ''}${order.projectId ? ` · account ${order.projectId}` : ' · guest order'}\n`
          + `Amount: ${amount} (payment ${order.paymentReference})\n`
          + `Gateway reply: ${res.status.slice(0, 300)}\n\n`
          + 'The customer has not been refunded yet. In admin → Data Orders → Refunds needing action, click Refund to try again (for example after topping up your Paystack balance), or Mark refunded if you paid them back another way.',
        { push: 'refundFailed' },
      );
    }
    await tellBuyer(env, order, {
      id: `data_failed__${orderId}`,
      type: 'payment',
      severity: 'error',
      title: 'Data bundle not delivered',
      body: `${order.bundleLabel} to ${displayNumber(order.recipientNumber)} could not be delivered. Our team is processing your full refund.`,
      link: `/services/data/orders/${orderId}`,
    });
    return (await getOrder(env, orderId))!;
  }
  const now = new Date().toISOString();
  await updateOrder(env, orderId, { orderStatus: 'refunded', refundedAt: now, refundError: null, needsReview: false });
  if (order.refundError) resetAlertsCache();
  count({ data_refunded: 1 });
  await tellBuyer(env, order, {
    id: `data_refunded__${orderId}`,
    type: 'payment',
    severity: 'warning',
    title: 'Data bundle refunded',
    body: `${order.bundleLabel} to ${displayNumber(order.recipientNumber)} could not be delivered${order.rejectionReason ? ` (${order.rejectionReason.replace(/\.$/, '')})` : ''}, so your payment was refunded in full.`,
    link: `/services/data/orders/${orderId}`,
    email: true,
  });
  return { ...order, orderStatus: 'refunded', refundedAt: now, refundError: null, needsReview: false } as DataOrder;
}

function displayNumber(normalized: string): string {
  const local = localNumber(normalized);
  return local.length === 10 ? `${local.slice(0, 3)} ${local.slice(3, 6)} ${local.slice(6)}` : local;
}

// ─────────────────────────────────────────────────────────────────────
// Status checks
// ─────────────────────────────────────────────────────────────────────

/** Memo for one reconciliation run, so the provider's recent list is fetched once. */
interface CheckCache {
  recent?: EliteDataOrder[] | null;
}

/**
 * One gated, logged request to the provider (status, recent list, balance).
 * Throws ProviderBlockedError when paused or over the per-minute limit.
 */
async function providerRead<T>(env: Env, kind: ProviderCallKind, order: DataOrder | null, trigger: string, fn: () => Promise<T>, provider: DataProviderId = 'elitedata'): Promise<T> {
  await requireProviderSlot(env, provider);
  const t0 = Date.now();
  const base = { provider, kind, orderId: order?.id ?? null, recipient: order?.recipientNumber ?? null, attempt: null, trigger };
  try {
    const r = await fn();
    await logProviderCall(env, { ...base, httpStatus: 200, outcome: 'ok', message: null, ms: Date.now() - t0 });
    return r;
  } catch (err) {
    // The account is locked or we're being rate-limited: stop every request.
    if (err instanceof EliteDataError && [401, 403, 429].includes(err.status)) {
      await recordPurchaseOutcome(env, err.status === 429 ? 'throttled' : 'account', `${err.status} on ${kind}: ${err.providerMessage}`, provider);
    }
    if (err instanceof ProviderHttpError && err.status !== null && [401, 403, 429].includes(err.status)) {
      await recordPurchaseOutcome(env, err.status === 429 ? 'throttled' : 'account', `${err.status} on ${kind}: ${err.message}`, provider);
    }
    await logProviderCall(env, {
      ...base,
      httpStatus: err instanceof EliteDataError || err instanceof ProviderHttpError ? err.status : null,
      outcome: 'error',
      message: (err instanceof EliteDataError ? err.providerMessage : err instanceof Error ? err.message : String(err)).slice(0, 200),
      ms: Date.now() - t0,
    });
    throw err;
  }
}

/**
 * Find our order on the provider. Uses its order id when we have one,
 * otherwise our reference (clientReference), then its recent-orders list.
 * Returns null when the provider doesn't know it; throws when it can't be
 * asked (never treat "couldn't ask" as "not there").
 */
async function findOnProvider(env: Env, order: DataOrder, trigger: string, cache: CheckCache = {}): Promise<EliteDataOrder | null> {
  if (order.providerOrderId) {
    const byId = await providerRead(env, 'status', order, trigger, () => elitedata.getOrder(env, order.providerOrderId!));
    if (byId) return byId;
  }
  const byRef = await providerRead(env, 'status', order, trigger, () => elitedata.getOrder(env, order.providerReference)).catch((err) => {
    if (err instanceof ProviderBlockedError) throw err;
    return null; // The provider may not accept our reference as an id: fall back to its recent list.
  });
  if (byRef && byRef.clientReference === order.providerReference) return byRef;
  if (cache.recent === undefined) cache.recent = await providerRead(env, 'recent', null, trigger, () => elitedata.listRecentOrders(env));
  return cache.recent?.find((o) => o.clientReference === order.providerReference) ?? null;
}

/**
 * Ask the provider about a submitted order and apply what it says.
 * Clears an "unknown outcome" flag once the provider confirms it has the
 * order. A failed/rejected status is final: refunded, never re-sent.
 * Returns the mapped status, or null if it couldn't say. Rethrows
 * ProviderBlockedError so batch callers can stop.
 */
async function checkWithProvider(env: Env, order: DataOrder, trigger: string, cache: CheckCache = {}): Promise<'delivered' | 'failed' | 'processing' | null> {
  if (order.provider && order.provider !== 'elitedata') return checkAttempt(env, order, trigger);
  let p: EliteDataOrder | null;
  try {
    p = await findOnProvider(env, order, trigger, cache);
  } catch (err) {
    if (err instanceof ProviderBlockedError) throw err;
    console.error(`[data] status check for ${order.id} failed:`, err);
    return null;
  }
  const now = new Date().toISOString();
  if (!p) {
    await updateOrder(env, order.id, { providerCheckedAt: now });
    return null;
  }
  const status = mapProviderStatus(p.status);
  await updateOrder(env, order.id, {
    providerOrderId: order.providerOrderId ?? p.id ?? null,
    providerStatus: p.status ?? order.providerStatus,
    providerCheckedAt: now,
    // The provider has it: no longer an unknown outcome.
    ...(order.needsReview && !order.refundError && order.paymentStatus === 'paid' ? { needsReview: false, providerError: null } : {}),
  });
  if (status === 'delivered') await finishDelivered(env, order.id);
  else if (status === 'failed') {
    await recordPurchaseOutcome(env, 'rejected', `${order.id}: ${p.status}`);
    await rejectOrder(env, order.id, `Network reported "${p.status}"`, true);
  }
  return status;
}

/**
 * Bring one order up to date: confirm an unpaid checkout with the gateway,
 * or ask the provider about a submitted one. Safe to call repeatedly: the
 * provider is asked about one order at most every 2 minutes (open order
 * pages poll often), unless `force` (admin).
 */
export async function refreshDataOrder(env: Env, orderId: string, cache: CheckCache = {}, opts: { force?: boolean; trigger?: string } = {}): Promise<DataOrder> {
  const order = await getOrder(env, orderId);
  if (!order) throw new DomainError('Order not found.', 404);

  if (order.orderStatus === 'pending_payment' && order.paymentReference && !order.needsReview) {
    const v = await verifyTransaction(env, order.paymentReference).catch(() => null);
    if (v?.success) return confirmDataPayment(env, orderId, { amountPesewas: v.amountPesewas, currency: v.currency });
    if (v && (v.status === 'failed' || v.status === 'reversed')) await markDataPaymentUnsuccessful(env, orderId, 'failed');
    else if (v?.status === 'abandoned' && Date.now() - new Date(order.createdAt).getTime() > 60 * 60_000) {
      await markDataPaymentUnsuccessful(env, orderId, 'abandoned');
    }
    return (await getOrder(env, orderId))!;
  }

  if (order.orderStatus === 'payment_confirmed' && !order.providerSubmittedAt) {
    return submitToProvider(env, orderId, { trigger: opts.trigger ?? 'status-check' });
  }

  if (order.orderStatus === 'processing' && order.providerSubmittedAt) {
    const recent = order.providerCheckedAt && Date.now() - new Date(order.providerCheckedAt).getTime() < STATUS_CHECK_GAP_MS;
    if (recent && !opts.force) return order;
    try {
      await checkWithProvider(env, order, opts.trigger ?? 'status-check', cache);
    } catch (err) {
      if (!(err instanceof ProviderBlockedError)) throw err;
      if (opts.force) throw new DomainError(err.reason === 'paused' ? 'Provider requests are paused. Resume the provider first.' : 'Provider request limit reached. Try again in a minute.', 503);
    }
  }
  return (await getOrder(env, orderId))!;
}

/**
 * The provider POSTed a status change. The body is not signed, so it is
 * only a hint: we look the order up on the provider and act on what the
 * provider's API says. If the API can't confirm, a "delivered" hint from
 * an authenticated webhook is applied (no money moves); a "failed" hint
 * is flagged for an operator instead of refunding blindly.
 */
export async function handleProviderWebhook(
  env: Env,
  body: EliteDataWebhook,
): Promise<{ matched: boolean; orderId?: string; orderStatus?: DataOrderStatus }> {
  const ref = body.apiReference ?? body.clientReference ?? body.reference ?? null;
  const providerId = body.orderId ?? body.id ?? null;
  let order: DataOrder | null = null;
  if (ref && isDataOrderReference(ref)) order = await getOrder(env, ref.replace(/-r\d+$/, ''));
  if (!order && providerId) order = await getOrderByProviderOrderId(env, providerId);
  if (!order && ref) order = await getOrderByReference(env, ref);
  if (!order) return { matched: false };

  if (!order.providerOrderId && providerId) {
    await updateOrder(env, order.id, { providerOrderId: providerId });
    order = (await getOrder(env, order.id))!;
  }
  if (order.orderStatus !== 'processing') {
    // Marked delivered on the customer's word: record the provider's confirmation, or alert on a failure.
    if (order.manualDelivery && body.status) await noteLateProviderStatus(env, order, mapProviderStatus(body.status), body.status);
    return { matched: true, orderId: order.id, orderStatus: order.orderStatus };
  }

  let confirmed: Awaited<ReturnType<typeof checkWithProvider>> = null;
  try {
    confirmed = await checkWithProvider(env, order, 'provider-webhook');
  } catch (err) {
    if (!(err instanceof ProviderBlockedError)) throw err;
  }
  const hint = mapProviderStatus(body.status);
  if (confirmed === null || confirmed === 'processing') {
    if (hint === 'delivered' && confirmed === null) {
      await updateOrder(env, order.id, { providerStatus: body.status ?? 'DELIVERED' });
      await finishDelivered(env, order.id);
    } else if (hint === 'failed') {
      await updateOrder(env, order.id, {
        needsReview: true,
        providerStatus: body.status ?? null,
        providerError: `Network reported "${body.status}" but the provider's API did not confirm it. Check, then refund.`,
      });
    }
  }
  const after = (await getOrder(env, order.id))!;
  return { matched: true, orderId: after.id, orderStatus: after.orderStatus };
}

/**
 * Cron: ask the provider about orders still pending (oldest first),
 * including ones whose submission reply was lost. Stops as soon as the
 * provider is paused or the per-minute budget is spent.
 */
/** Orders waiting for MTN verification can take weeks: DataPlug's webhook is primary, so ask about every 6 hours. */
const VERIFICATION_CHECK_MS = 6 * 3600_000;

function verificationCheckDue(o: DataOrder, now = Date.now()): boolean {
  const at = o.mtnVerification?.checkedAt;
  return !o.mtnVerification || !at || now - Date.parse(at) >= VERIFICATION_CHECK_MS;
}

/** Processing orders to check, skipping waiting-for-verification ones checked recently (at most 3 pages, so they never crowd out the rest). */
async function ordersDueForCheck(env: Env, limit: number): Promise<DataOrder[]> {
  const due: DataOrder[] = [];
  let after: string | undefined;
  for (let page = 0; page < 3 && due.length < limit; page++) {
    const batch = await listOrdersPendingReconciliation(env, 2, limit, after);
    due.push(...batch.filter((o) => verificationCheckDue(o)));
    if (batch.length < limit) break;
    after = batch[batch.length - 1].updatedAt;
  }
  return due.slice(0, limit);
}

export async function reconcileDataOrders(env: Env, limit = 25): Promise<{ checked: number; delivered: number; failed: number }> {
  const pending = await ordersDueForCheck(env, limit);
  const openGuard = new Map<string, boolean>();
  let delivered = 0;
  let failed = 0;
  let checked = 0;
  const cache: CheckCache = {};
  for (const o of pending) {
    if (o.refundError) continue;
    if (o.continueAt) continue; // waiting for the next run to try the next provider
    const p = o.provider ?? 'elitedata';
    if (!openGuard.has(p)) openGuard.set(p, (await guardOf(env, p)).open);
    if (openGuard.get(p)) continue;
    try {
      await checkWithProvider(env, o, 'cron:reconcile', cache);
    } catch (err) {
      if (err instanceof ProviderBlockedError) { openGuard.set(p, true); continue; }
      throw err;
    }
    checked++;
    const after = (await getOrder(env, o.id))!;
    if (after.orderStatus === 'delivered') delivered++;
    if (after.orderStatus === 'failed' || after.orderStatus === 'refunded') failed++;
  }
  return { checked, delivered, failed };
}

// ─────────────────────────────────────────────────────────────────────
// Attempts with OrderMart / DataPlug (status checks, reconciliation, webhooks)
// ─────────────────────────────────────────────────────────────────────

type Attempt = NonNullable<Awaited<ReturnType<typeof getAttempt>>>;
const FINAL_ATTEMPT = new Set(['delivered', 'failed', 'rejected', 'not_accepted', 'not_placed']);

/**
 * Ask the provider about one attempt (gated and logged). After a lost reply
 * to a provider without our reference (DataPlug), this searches its order
 * list for the matching order instead. null: the provider has no such order.
 */
async function lookUpAttempt(env: Env, order: DataOrder, attempt: Attempt, trigger: string): Promise<ProviderOrderStatus | null> {
  const adapter = adapterFor(attempt.provider);
  const q = { reference: attempt.reference, providerOrderId: attempt.providerOrderId, phone: attempt.recipientNumber, packageCode: attempt.packageCode, sentAt: attempt.sentAt };
  if (!attempt.providerOrderId && !adapter.caps.lookupByRef && adapter.reconcile) {
    const exclude = await adoptedProviderOrderIds(env, attempt.provider, attempt.recipientNumber);
    return providerRead(env, 'reconcile', order, trigger, () => adapter.reconcile!(env, q, exclude), attempt.provider);
  }
  return providerRead(env, 'status', order, trigger, () => adapter.status(env, q), attempt.provider);
}

/** checkWithProvider for OrderMart / DataPlug orders: track, settle a lost reply, apply the result. */
async function checkAttempt(env: Env, order: DataOrder, trigger: string): Promise<'delivered' | 'failed' | 'processing' | null> {
  const attempt = order.activeAttemptId ? await getAttempt(env, order.activeAttemptId) : null;
  if (!attempt || FINAL_ATTEMPT.has(attempt.status)) return null;
  let st: ProviderOrderStatus | null;
  try {
    st = await lookUpAttempt(env, order, attempt, trigger);
  } catch (err) {
    if (err instanceof ProviderBlockedError) throw err;
    console.error(`[data] status check for ${order.id} failed:`, err);
    return null;
  }
  const now = new Date().toISOString();
  await updateOrder(env, order.id, { providerCheckedAt: now });
  await updateAttempt(env, attempt.id, { lastCheckedAt: now });
  const lostReply = attempt.status === 'unknown' || attempt.status === 'sending';
  if (!st) {
    if (!lostReply) return null;
    const adapter = adapterFor(attempt.provider);
    if (adapter.caps.lookupByRef) {
      // A just-sent order may not be findable yet: look again on the next check before resending.
      if (Date.now() - Date.parse(attempt.sentAt) < 2 * 60_000) return null;
      return notPlaced(env, order, attempt, trigger);
    }
    const { dataRouting } = await getSettings(env);
    if (Date.now() - Date.parse(attempt.sentAt) > dataRouting.reconcileWindowMin * 60_000) {
      await updateAttempt(env, attempt.id, { status: 'needs_attention', message: `No matching order found at ${DATA_PROVIDER_NAMES[attempt.provider]} ${dataRouting.reconcileWindowMin} min after the lost reply.` });
      await updateOrder(env, order.id, {
        needsReview: true,
        providerError: `${DATA_PROVIDER_NAMES[attempt.provider]} gave no reply and no matching order appeared within ${dataRouting.reconcileWindowMin} min. Check its dashboard, then mark delivered or refund. It is never re-sent automatically.`,
      });
      await logOrderEvent(env, order.id, 'needs_attention', `No matching ${DATA_PROVIDER_NAMES[attempt.provider]} order after the lost reply.`);
      resetAlertsCache();
    }
    return null;
  }
  if (lostReply || (!attempt.providerOrderId && st.providerOrderId)) {
    await updateAttempt(env, attempt.id, { status: 'processing', providerOrderId: st.providerOrderId, acceptedAt: attempt.acceptedAt ?? now, message: lostReply ? 'Found at the provider after a lost reply.' : attempt.message });
    await updateOrder(env, order.id, {
      providerOrderId: st.providerOrderId ?? order.providerOrderId,
      ...(order.needsReview && !order.refundError && order.paymentStatus === 'paid' ? { needsReview: false, providerError: null } : {}),
    });
    if (lostReply) await logOrderEvent(env, order.id, 'adopted', `${DATA_PROVIDER_NAMES[attempt.provider]} has the order (${st.providerOrderId ?? 'by our reference'}): tracking it.`);
    attempt.status = 'processing';
    attempt.providerOrderId = st.providerOrderId;
  }
  return applyAttemptStatus(env, (await getOrder(env, order.id))!, attempt, st, trigger);
}

/** Proven never placed (lookup by our reference found nothing): the order can move on. */
async function notPlaced(env: Env, order: DataOrder, attempt: Attempt, trigger: string): Promise<'processing' | null> {
  if (inApprovalTrial(order)) {
    await updateAttempt(env, attempt.id, { status: 'not_placed', message: 'Not found by our reference after the lost reply: never placed.' });
    await endApprovalTrial(env, order, 'not_placed', 'The trial was never placed at the provider.', { attemptSettled: true });
    return null;
  }
  const claimed = await runTransaction(env, async (txn) => {
    const doc = await txn.get('dataOrders', order.id);
    if (!doc || doc.data.orderStatus !== 'processing' || doc.data.activeAttemptId !== attempt.id || doc.data.refundClaimedAt) return false;
    const now = new Date().toISOString();
    txn.write({
      path: `dataOrders/${order.id}`,
      fields: { activeAttemptId: null, needsReview: false, providerError: null, updatedAt: now },
      updateFieldPaths: ['activeAttemptId', 'needsReview', 'providerError', 'updatedAt'],
      precondition: doc.updateTime ? { updateTime: doc.updateTime } : { exists: true },
    });
    return true;
  });
  if (!claimed) return null;
  await updateAttempt(env, attempt.id, { status: 'not_placed', message: 'Not found by our reference after the lost reply: never placed.' });
  // Providers that honour our reference get the same one again (their rule: a
  // timed-out order is resent with the same reference, never a new one).
  const sameRef = adapterFor(attempt.provider).caps.idempotentRef;
  await logOrderEvent(env, order.id, 'not_placed', `${DATA_PROVIDER_NAMES[attempt.provider]} confirms the order was never placed. Sending it again${sameRef ? ' with the same reference' : ''}.`);
  const n = purchaseCallsOf(order) + 1;
  await updateOrder(env, order.id, sameRef ? { attempts: n } : { providerReference: `${order.id}-r${n}`, attempts: n });
  await sendToNextProvider(env, order.id, trigger);
  return 'processing';
}

/** Apply what the provider says about the active attempt. Never moves an attempt out of a final state. */
async function applyAttemptStatus(env: Env, order: DataOrder, attempt: Attempt, st: ProviderOrderStatus, trigger: string): Promise<'delivered' | 'failed' | 'processing' | null> {
  const patch: Record<string, unknown> = {
    providerStatus: st.providerStatus,
    failureCode: st.failureCode,
    ...(st.chargedGhs !== null ? { chargedGhs: st.chargedGhs } : {}),
    ...(st.at ? { lastEventAt: st.at } : {}),
  };
  if (st.state === 'delivered') {
    await updateAttempt(env, attempt.id, { ...patch, status: 'delivered', deliveredAt: new Date().toISOString() });
    await updateOrder(env, order.id, { providerStatus: st.providerStatus ?? order.providerStatus });
    await finishDelivered(env, order.id);
    if (order.mtnVerification) await noteVerifyNumber(env, order.recipientNumber, 'verified', order.id);
    return 'delivered';
  }
  if (st.state === 'failed') {
    await updateAttempt(env, attempt.id, patch);
    await attemptFailed(env, order, attempt, st, trigger);
    return 'failed';
  }
  await updateAttempt(env, attempt.id, patch);
  if (st.state === 'needs_attention') {
    await updateOrder(env, order.id, { providerStatus: st.providerStatus, needsReview: true, providerError: `${DATA_PROVIDER_NAMES[attempt.provider]} reports a status we don't recognise ("${st.providerStatus}"). Check it before acting.` });
    return null;
  }
  if (attempt.provider === 'dataplug' && isVerificationWait(st.providerStatus)) {
    // Waiting for MTN to verify the number: not final, and never refunded on our own timer.
    const now = new Date().toISOString();
    const first = !order.mtnVerification;
    await updateOrder(env, order.id, {
      providerStatus: st.providerStatus,
      mtnVerification: { since: order.mtnVerification?.since ?? now, providerStatus: st.providerStatus!, checkedAt: now, alertedAt: order.mtnVerification?.alertedAt ?? null },
    });
    if (first) {
      await logOrderEvent(env, order.id, 'mtn_verification', `${DATA_PROVIDER_NAMES[attempt.provider]} reports "${st.providerStatus}": waiting for MTN to verify the number.`);
      await noteVerifyNumber(env, order.recipientNumber, 'waiting', order.id);
    }
    return 'processing';
  }
  await updateOrder(env, order.id, { providerStatus: st.providerStatus ?? order.providerStatus });
  return 'processing';
}

/**
 * The provider took the order but couldn't deliver it. A plain delivery
 * failure may go to another provider (once the claim on this attempt is
 * won, so webhook and poll can't both hand it over); a number problem is
 * final and refunded. A charged attempt is tracked until the provider
 * returns the money to our wallet.
 */
async function attemptFailed(env: Env, order: DataOrder, attempt: Attempt, st: ProviderOrderStatus, trigger: string): Promise<DataOrder> {
  const provider = attempt.provider;
  const now = new Date().toISOString();
  await updateAttempt(env, attempt.id, {
    status: 'failed',
    failedAt: now,
    providerRefunded: st.refunded === true,
    providerRefundedAt: st.refunded ? now : null,
  });
  await recordPurchaseOutcome(env, 'rejected', `${order.id}: ${st.providerStatus}${st.failureCode ? ` (${st.failureCode})` : ''}`, provider);
  const why = `${DATA_PROVIDER_NAMES[provider]} reported "${st.providerStatus}"${st.failureCode ? ` (${st.failureCode})` : ''}`;
  // The approval trial failed: back to waiting, never handed to another provider.
  if (inApprovalTrial(order)) return endApprovalTrial(env, order, 'failed', why, { blameNumber: st.blameNumber, attemptSettled: true });
  const { dataRouting } = await getSettings(env);
  if (!st.handover || dataRouting.mode === 'legacy' || order.numberCheck?.verify || order.mtnVerification) {
    return rejectOrder(env, order.id, st.blameNumber ? `Invalid or ineligible number: ${why}` : `Network reported "${st.providerStatus}"`, st.blameNumber);
  }
  const claimed = await runTransaction(env, async (txn) => {
    const doc = await txn.get('dataOrders', order.id);
    if (!doc || doc.data.orderStatus !== 'processing' || doc.data.activeAttemptId !== attempt.id || doc.data.refundClaimedAt) return false;
    txn.write({
      path: `dataOrders/${order.id}`,
      fields: { activeAttemptId: null, providerOrderId: null, providerStatus: st.providerStatus, needsReview: false, updatedAt: now },
      updateFieldPaths: ['activeAttemptId', 'providerOrderId', 'providerStatus', 'needsReview', 'updatedAt'],
      precondition: doc.updateTime ? { updateTime: doc.updateTime } : { exists: true },
    });
    return true;
  });
  if (!claimed) return (await getOrder(env, order.id))!;
  await logOrderEvent(env, order.id, 'provider_failed', `${why}. Trying another provider.`);
  const n = purchaseCallsOf(order) + 1;
  await updateOrder(env, order.id, { providerReference: `${order.id}-r${n}`, attempts: n });
  // Never back to a provider that already failed or rejected this order.
  const failedAt = new Set<DataProviderId>([provider]);
  for (const a of await listAttemptsForOrder(env, order.id)) if (a.status === 'failed' || a.status === 'rejected') failedAt.add(a.provider);
  return sendToNextProvider(env, order.id, trigger, failedAt, { failMessage: `Network reported "${st.providerStatus}"` });
}

function webhookDocId(provider: DataProviderId, eventId: string): string {
  return `${provider}_${eventId.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 120)}`;
}

/**
 * A signed status event from OrderMart or DataPlug (signature and age were
 * checked by the adapter). Repeats are skipped by event id; events older
 * than the last one applied, or about attempts already final, change
 * nothing (except recording that the provider refunded us).
 */
type WebhookOutcome = { matched: boolean; duplicate?: boolean; ignored?: string; orderId?: string; orderStatus?: DataOrderStatus; woke?: string };

export async function handleDataProviderWebhook(env: Env, provider: DataProviderId, ev: WebhookEvent): Promise<WebhookOutcome> {
  // Repeats are skipped by event id. The record is removed again if applying
  // the event fails, so the provider's retry (or a resend) is applied then.
  let recorded: string | null = null;
  if (ev.eventId) {
    const docId = webhookDocId(provider, ev.eventId);
    try {
      await firestoreCreateDoc(env, 'providerWebhookEvents', { provider, eventId: ev.eventId, deliveryId: ev.deliveryId ?? null, type: ev.type, at: new Date().toISOString() }, { docId });
      recorded = docId;
    } catch (err) {
      if (/409|ALREADY_EXISTS/i.test(err instanceof Error ? err.message : String(err))) return { matched: false, duplicate: true };
      console.error('[data webhook] dedupe record failed (processing anyway):', err);
    }
  }
  try {
    return await applyDataProviderWebhook(env, provider, ev);
  } catch (err) {
    if (recorded) await firestoreDeleteDoc(env, 'providerWebhookEvents', recorded).catch(() => undefined);
    throw err;
  }
}

async function applyDataProviderWebhook(env: Env, provider: DataProviderId, ev: WebhookEvent): Promise<WebhookOutcome> {
  if (ev.approvedNumber) {
    const phone = normalizePhone(ev.approvedNumber);
    if (!phone) return { matched: false, ignored: 'number event' };
    await firestoreUpdateDoc(env, 'numberPrechecks', phone, { status: 'approved', source: `${provider}:webhook`, checkedAt: new Date().toISOString() }).catch(() => null);
    // An order held until MTN approves this number is sent now, not at the next recheck.
    const waitingId = await waitingOrderFor(env, phone);
    const waiting = waitingId ? await getOrder(env, waitingId) : null;
    if (waiting && waiting.orderStatus === 'awaiting_approval' && waiting.approvalWait && !inApprovalTrial(waiting)) {
      const sent = await sendApprovedOrder(env, { ...waiting, approvalWait: { ...waiting.approvalWait, lastCheckAt: new Date().toISOString(), checks: waiting.approvalWait.checks + 1 } });
      return { matched: true, orderId: waiting.id, orderStatus: sent.orderStatus, woke: 'approval wait' };
    }
    // Orders waiting at DataPlug for MTN verification are delivered by DataPlug itself: note it in their history.
    const verifying = (await listOrdersForRecipient(env, phone, 5)).filter((o) => o.orderStatus === 'processing' && o.numberCheck?.verify === true);
    for (const o of verifying) await logOrderEvent(env, o.id, 'approved', 'MTN approved the number. DataPlug delivers the waiting order.');
    return { matched: verifying.length > 0, ignored: verifying.length ? undefined : 'number event', ...(verifying[0] ? { orderId: verifying[0].id, orderStatus: verifying[0].orderStatus } : {}) };
  }
  if (ev.complaint) {
    const { handleComplaintWebhook } = await import('./complaints');
    const r = await handleComplaintWebhook(env, ev.complaint.complaintId);
    return r.matched ? { matched: true, orderId: r.orderId, ignored: 'complaint update' } : { matched: false, ignored: 'complaint update (unknown complaint)' };
  }
  const st = ev.status;
  if (!st) return { matched: false, ignored: `event ${ev.type}` };
  let attempt = ev.reference ? await findAttemptByReference(env, provider, ev.reference) : null;
  if (!attempt && ev.providerOrderId) attempt = await findAttemptByProviderOrderId(env, provider, ev.providerOrderId);
  if (!attempt) return { matched: false };
  const order = await getOrder(env, attempt.orderId);
  if (!order) return { matched: false };
  const result = (ignored?: string) => ({ matched: true, orderId: order.id, orderStatus: order.orderStatus, ...(ignored ? { ignored } : {}) });

  if (st.at && attempt.lastEventAt && st.at < attempt.lastEventAt) return result('older than the last event applied');
  if (attempt.status === 'delivered' && order.complaintOpen) {
    // A delivered order someone reported: the provider's answer to the report.
    const { applyReportFromOrderEvent, providerRefundedDeliveredOrder } = await import('./complaints');
    if (provider === 'ordermart' && (ev.report || st.refunded === true)) {
      await applyReportFromOrderEvent(env, order, ev.report ?? null, st.refunded === true);
      return result('complaint report update');
    }
    if (provider === 'dataplug' && (st.refunded === true || st.state === 'failed')) {
      await providerRefundedDeliveredOrder(env, order, DATA_PROVIDER_NAMES[provider]);
      return result('refunded after a complaint');
    }
  }
  if (FINAL_ATTEMPT.has(attempt.status)) {
    if (attempt.status === 'failed' && st.refunded === true && attempt.providerRefunded !== true) {
      await updateAttempt(env, attempt.id, { providerRefunded: true, providerRefundedAt: new Date().toISOString() });
      resetAlertsCache();
    }
    if (attempt.status !== 'delivered' && st.state === 'delivered') {
      await updateOrder(env, order.id, { needsReview: true, providerError: `${DATA_PROVIDER_NAMES[provider]} now reports attempt ${attempt.n} delivered, after it had ${attempt.status}. Check for a double delivery.` });
      await logOrderEvent(env, order.id, 'late_delivery', `${DATA_PROVIDER_NAMES[provider]} reported delivery for attempt ${attempt.n} after it was marked ${attempt.status}.`);
      resetAlertsCache();
    }
    return result(`attempt already ${attempt.status}`);
  }
  if (order.activeAttemptId !== attempt.id) {
    if (st.state === 'delivered') {
      await updateAttempt(env, attempt.id, { status: 'delivered', deliveredAt: new Date().toISOString(), providerStatus: st.providerStatus });
      await updateOrder(env, order.id, { needsReview: true, providerError: `An earlier attempt (${DATA_PROVIDER_NAMES[provider]}) reports delivered. Check for a double delivery.` });
      resetAlertsCache();
    }
    return result('not the active attempt');
  }
  if ((attempt.status === 'unknown' || attempt.status === 'sending') && st.providerOrderId) {
    await updateAttempt(env, attempt.id, { status: 'processing', providerOrderId: st.providerOrderId, acceptedAt: new Date().toISOString() });
    await updateOrder(env, order.id, { providerOrderId: st.providerOrderId, ...(order.needsReview && !order.refundError ? { needsReview: false, providerError: null } : {}) });
    attempt.status = 'processing';
  }
  if (order.orderStatus === 'delivered' && order.manualDelivery) {
    // Marked delivered on the customer's word: the provider's answer is recorded, the order isn't changed.
    if (st.state === 'failed') await updateAttempt(env, attempt.id, { status: 'failed', failedAt: new Date().toISOString(), providerStatus: st.providerStatus, ...(st.refunded === true ? { providerRefunded: true, providerRefundedAt: new Date().toISOString() } : {}) });
    await noteLateProviderStatus(env, order, st.state === 'needs_attention' ? 'processing' : st.state, st.providerStatus ?? st.state);
    return result('marked delivered by an operator');
  }
  await applyAttemptStatus(env, (await getOrder(env, order.id))!, attempt, st, `${provider}-webhook`);
  const after = (await getOrder(env, order.id))!;
  return { matched: true, orderId: after.id, orderStatus: after.orderStatus };
}

// ─────────────────────────────────────────────────────────────────────
// Operator actions
// ─────────────────────────────────────────────────────────────────────

/**
 * Why an order may not be sent to the provider again right now (null = it
 * may). Applies to automatic and manual retries alike.
 */
async function retryBlocker(env: Env, order: DataOrder): Promise<{ message: string; status: number } | null> {
  if (order.orderStatus === 'awaiting_approval') {
    return { message: 'This order is waiting for MTN to approve the number. It is sent automatically as soon as a check says it is approved, so it is never re-sent by hand. Refund it instead if the customer asks.', status: 409 };
  }
  if (order.rejectedAt || (order.orderStatus === 'on_hold' && isFinalHold(order))) {
    return { message: 'The provider rejected this order, so it is never sent again. Refund it instead.', status: 409 };
  }
  const { payments } = await getSettings(env);
  const calls = purchaseCallsOf(order);
  if (calls > payments.dataMaxRetries) {
    return { message: `This order was already sent ${calls} times (limit: ${payments.dataMaxRetries} retries). Refund it instead.`, status: 409 };
  }
  if (order.lastAttemptAt) {
    const wait = new Date(order.lastAttemptAt).getTime() + MIN_RETRY_GAP_MS - Date.now();
    if (wait > 0) return { message: `This order was sent less than 15 minutes ago. Try again in ${Math.ceil(wait / 60_000)} min.`, status: 409 };
  }
  const rejected = await recentRejection(env, order.recipientNumber);
  if (rejected) {
    return { message: `The provider rejected ${localNumber(order.recipientNumber)} in the last 24 hours (${rejected.reason}), so nothing is sent to it. Refund instead.`, status: 409 };
  }
  if ((await availableProviders(env)).length === 0) {
    return { message: 'Provider requests are paused. Resume the provider in Data Orders first.', status: 503 };
  }
  return null;
}

/**
 * Re-submit an order: a held one (after a top-up, say), or one whose first
 * submission outcome was unknown (operator checked it wasn't delivered).
 * Rejected orders are never re-sent.
 */
/**
 * Never buy twice after a lost or unclear reply at OrderMart or DataPlug.
 * Each such attempt is looked up first: found → it is tracked, not re-sent.
 * DataPlug can't be looked up by our reference (no idempotency), so "not
 * found" doesn't prove it was never created: it is never re-sent; refund
 * it instead if it wasn't delivered.
 */
async function refuseIfUnclearAttempt(env: Env, order: DataOrder, actor: string): Promise<void> {
  const unclear = (await listAttemptsForOrder(env, order.id)).filter((a) => a.provider !== 'elitedata' && ['unknown', 'sending', 'needs_attention'].includes(a.status));
  for (const a of unclear) {
    const name = DATA_PROVIDER_NAMES[a.provider];
    let st: ProviderOrderStatus | null;
    try {
      st = await lookUpAttempt(env, order, a as Attempt, actor);
    } catch {
      throw new DomainError(`Could not check with ${name} whether it already has this order, so it was not sent again. Try again shortly.`, 503);
    }
    if (st) {
      if (order.activeAttemptId === a.id) await checkAttempt(env, order, actor).catch(() => null);
      throw new DomainError(`${name} already has this order, so it was not sent again. Its status has been updated.`, 409);
    }
    if (!adapterFor(a.provider).caps.lookupByRef) {
      throw new DomainError(`${name}'s reply to this order was lost and it can't be looked up by our reference, so it may still have the order. It is never sent again: check ${name}'s dashboard, then refund it if it wasn't delivered.`, 409);
    }
  }
}

export async function retryDataOrder(env: Env, orderId: string, actor = 'admin'): Promise<DataOrder> {
  const order = await getOrder(env, orderId);
  if (!order) throw new DomainError('Order not found.', 404);
  if (order.orderStatus === 'on_hold') return retryHeldOrder(env, orderId, actor);
  if (order.paymentStatus !== 'paid') throw new DomainError('This order has not been paid.', 409);
  if (order.orderStatus === 'delivered' || order.orderStatus === 'refunded') {
    throw new DomainError(`This order is already ${order.orderStatus}.`, 409);
  }
  if (order.orderStatus === 'failed') throw new DomainError('This order failed and is being refunded, so it is not sent again.', 409);
  if (order.providerOrderId && order.orderStatus === 'processing') {
    throw new DomainError('The provider already accepted this order. Refresh its status instead.', 409);
  }
  const blocker = await retryBlocker(env, order);
  if (blocker) throw new DomainError(blocker.message, blocker.status);
  await refuseIfUnclearAttempt(env, order, actor);
  // Never buy twice: if the provider turns out to have it, follow that.
  if (order.providerSubmittedAt && (order.provider ?? 'elitedata') === 'elitedata') {
    let found: EliteDataOrder | null;
    try {
      found = await findOnProvider(env, order, actor);
    } catch {
      throw new DomainError('Could not check with the provider whether it already has this order, so it was not sent again. Try again shortly.', 503);
    }
    if (found) {
      await checkWithProvider(env, order, actor).catch(() => null);
      throw new DomainError('The provider already has this order, so it was not sent again. Its status has been updated.', 409);
    }
  }
  await logOrderEvent(env, orderId, 'retry', 'Sent again after an unknown outcome.', actor);
  return submitToProvider(env, orderId, { force: true, trigger: actor });
}

/**
 * A provider reported failure or refund for an order an operator marked
 * delivered: the order is left as it is and an operator is alerted.
 */
async function disputeManualDelivery(env: Env, order: DataOrder, providerStatus: string): Promise<void> {
  if (order.manualDeliveryDisputed) return;
  const now = new Date().toISOString();
  await updateOrder(env, order.id, { providerConfirmPending: false, manualDeliveryDisputed: { at: now, providerStatus: providerStatus.slice(0, 120) }, deliveryDisputeOpen: true });
  await logOrderEvent(env, order.id, 'delivery_disputed', `Marked delivered by an operator, but the provider now reports "${providerStatus}". Order left as delivered; check with the customer and the provider.`);
  resetAlertsCache();
  await notifyAdmins(env, 'emailOnIncidents', `Check order ${displayOrderRef(order)}: provider reports "${providerStatus}"`,
    `Order ${adminOrderLabel(order)} (${order.bundleLabel} to ${displayNumber(order.recipientNumber)}) was marked delivered on the customer's word, but the provider now reports "${providerStatus}".\n\nThe order was not changed. Check with the customer and the provider, then refund from the payment gateway if the bundle really didn't arrive.`,
    { push: 'stuckOrders', link: '/providers/data/orders?filter=disputed' });
}

/** An operator checked a disputed manual delivery (refunded at the gateway, or confirmed with the customer). */
export async function resolveDeliveryDispute(env: Env, orderId: string, note: string, actor: string): Promise<DataOrder> {
  const order = await getOrder(env, orderId);
  if (!order) throw new DomainError('Order not found.', 404);
  if (!order.deliveryDisputeOpen) throw new DomainError('This order has no open delivery question.', 409);
  if (note.trim().length < 5) throw new DomainError('Add a note (at least 5 characters): what you found and did.', 400);
  await updateOrder(env, orderId, { deliveryDisputeOpen: false });
  await logOrderEvent(env, orderId, 'dispute_resolved', `Checked by an operator: ${note.trim().slice(0, 300)}`, actor);
  resetAlertsCache();
  return (await getOrder(env, orderId))!;
}

/** What a provider later says about an order an operator marked delivered. */
export async function noteLateProviderStatus(env: Env, order: DataOrder, state: 'delivered' | 'failed' | 'processing' | 'unknown', providerStatus: string): Promise<void> {
  if (order.orderStatus !== 'delivered' || !order.manualDelivery) return;
  if (state === 'delivered' && order.providerConfirmPending) {
    // For the provider's delivery record, the customer-confirmed time is closer to the real
    // delivery than the provider's late confirmation.
    if (order.activeAttemptId) {
      const a = await getAttempt(env, order.activeAttemptId);
      if (a && a.status !== 'delivered') {
        await updateAttempt(env, a.id, { status: 'delivered', deliveredAt: order.manualDelivery.at, providerStatus: providerStatus.slice(0, 60) });
        if (a.chargedGhs ?? a.expectedCostGhs) await updateOrder(env, order.id, { actualCostGhs: a.chargedGhs ?? a.expectedCostGhs ?? null });
      }
    }
    await updateOrder(env, order.id, { providerConfirmPending: false, providerConfirmedAt: new Date().toISOString() });
    await logOrderEvent(env, order.id, 'provider_confirmed', `The provider confirmed delivery ("${providerStatus}").`);
  } else if (state === 'failed') {
    await disputeManualDelivery(env, order, providerStatus);
  }
}

/** Every 15 minutes: ask providers about orders marked delivered on the customer's word (up to 7 days). */
export async function checkManualDeliveries(env: Env, limit = 5): Promise<number> {
  const since = new Date(Date.now() - 7 * 86400_000).toISOString();
  const docs = await firestoreQuery(env, 'dataOrders', [{ field: 'providerConfirmPending', op: 'EQUAL', value: true }], { limit: 20 }).catch(() => []);
  let checked = 0;
  for (const d of docs) {
    if (checked >= limit || subrequestsLeft() < 12) break;
    const order = (await getOrder(env, d.id))!;
    if (!order.manualDelivery) continue;
    if (order.manualDelivery.at < since) {
      await updateOrder(env, order.id, { providerConfirmPending: false });
      continue;
    }
    if ((await guardOf(env, order.provider ?? 'elitedata')).open) continue;
    try {
      const st = await deliveredOnProvider(env, order, 'cron:manual-check');
      await noteLateProviderStatus(env, order, st, st);
    } catch (err) {
      console.error(`[data] manual-delivery check ${order.id} failed:`, err instanceof Error ? err.message : err);
    }
    checked++;
  }
  return checked;
}

export async function refundDataOrderByAdmin(env: Env, orderId: string, actor = 'admin'): Promise<DataOrder> {
  const order = await getOrder(env, orderId);
  if (!order) throw new DomainError('Order not found.', 404);
  if (order.orderStatus === 'delivered') throw new DomainError('This order was delivered; refund it from the payment gateway dashboard if you must.', 409);
  if (order.orderStatus === 'refunded') return order;
  if (order.paymentStatus !== 'paid') throw new DomainError('Only paid orders can be refunded.', 409);
  // Before refunding an order the provider accepted (or may have, after a
  // lost reply), make sure the network didn't deliver it.
  if ((lastAttemptMayDeliver(order) || order.needsReview) && !order.providerConfirmedNotReceived) {
    let delivered: Awaited<ReturnType<typeof deliveredOnProvider>>;
    try {
      delivered = await deliveredOnProvider(env, order, actor);
    } catch {
      throw new DomainError('Could not check with the provider whether this order was delivered, so it was not refunded. Check the provider dashboard, or try again once provider requests are resumed.', 503);
    }
    if (delivered === 'delivered') {
      await finishDelivered(env, orderId);
      throw new DomainError('The provider reports this bundle as delivered, so it was not refunded. Its status has been updated.', 409);
    }
    if (delivered === 'processing') {
      throw new DomainError('The provider is still delivering this order. Check again shortly before refunding.', 409);
    }
  }
  if (order.refundClaimedAt && order.orderStatus === 'failed') return refundOrder(env, orderId);
  return failAndRefund(env, orderId, `Refunded by ${actor}.`);
}

/**
 * The operator refunded the buyer outside the platform (gateway dashboard,
 * mobile money): record it. Only for paid orders that weren't delivered and
 * can't still be delivered (a refund already claimed, a rejected order, an
 * order on hold that was never accepted, or one whose refund failed).
 */
export async function markDataOrderRefundedManually(env: Env, orderId: string, note: string, actor: string): Promise<DataOrder> {
  const order = await getOrder(env, orderId);
  if (!order) throw new DomainError('Order not found.', 404);
  if (order.orderStatus === 'refunded') throw new DomainError('This order is already refunded.', 409);
  if (order.orderStatus === 'delivered') throw new DomainError('This order was delivered, so it is not marked refunded.', 409);
  if (order.paymentStatus !== 'paid') throw new DomainError('Only paid orders can be refunded.', 409);
  const clean = note.trim();
  if (clean.length < 3) throw new DomainError('Add a note saying how and when you refunded (e.g. "Refunded via Paystack dashboard, 22 Dec").', 400);
  // The provider must not be able to deliver it after we record a refund.
  const settled = order.orderStatus === 'failed' || order.rejectedAt || order.refundClaimedAt
    || (order.orderStatus === 'on_hold' && !lastAttemptMayDeliver(order))
    || (order.orderStatus === 'payment_confirmed' && !order.providerSubmittedAt);
  if (!settled) {
    throw new DomainError('The provider may still deliver this order. Check it (or refund it from here) before marking it refunded manually.', 409);
  }
  if (!order.refundClaimedAt && !(await claimRefund(env, orderId, `Refunded manually by ${actor}: ${clean}`))) {
    throw new DomainError('This order changed just now. Reload and try again.', 409);
  }
  const now = new Date().toISOString();
  await updateOrder(env, orderId, {
    orderStatus: 'refunded',
    refundedAt: now,
    refundError: null,
    needsReview: false,
    refundMethod: 'manual',
    refundNote: clean.slice(0, 300),
    refundedBy: actor,
  });
  await logOrderEvent(env, orderId, 'refunded_manually', clean.slice(0, 300), actor);
  await invalidateReportMonth(env, order.createdAt);
  resetAlertsCache();
  count({ data_refunded: 1 });
  await tellBuyer(env, order, {
    id: `data_refunded__${orderId}`,
    type: 'payment',
    severity: 'warning',
    title: 'Data bundle refunded',
    body: `${order.bundleLabel} to ${displayNumber(order.recipientNumber)} could not be delivered, so your payment was refunded in full.`,
    link: `/services/data/orders/${orderId}`,
    email: true,
  });
  return (await getOrder(env, orderId))!;
}

/**
 * "Resolved: replaced manually": the customer wasn't refunded; the operator
 * gave them the data another way. The order counts as delivered (the
 * payment is kept, so no money is refunded in reports), with the cost the
 * operator paid for the replacement (default: the order's provider cost).
 * Also corrects an order wrongly marked "refunded manually". Never for an
 * order refunded through the gateway, or one a provider may still deliver.
 */
export async function markDataOrderReplacedManually(env: Env, orderId: string, note: string, costGhs: number | null, actor: string): Promise<DataOrder> {
  const order = await getOrder(env, orderId);
  if (!order) throw new DomainError('Order not found.', 404);
  if (order.resolution === 'replaced_manually') return order;
  if (order.paymentStatus !== 'paid') throw new DomainError('Only paid orders can be resolved this way.', 409);
  if (order.orderStatus === 'delivered') throw new DomainError('This order was delivered by the provider.', 409);
  if (order.orderStatus === 'refunded' && order.refundMethod !== 'manual') {
    throw new DomainError('This order was refunded through the payment gateway, so the money went back to the customer.', 409);
  }
  const clean = note.trim();
  if (clean.length < 3) throw new DomainError('Add a note saying how you replaced the data (e.g. "Sent 1GB from our own line, 22 Dec").', 400);
  if (costGhs !== null && (!Number.isFinite(costGhs) || costGhs < 0 || costGhs > 10_000)) throw new DomainError('Enter the replacement cost in GH₵ (0 or more), or leave it empty.', 400);
  if (order.orderStatus !== 'refunded') {
    const settled = order.orderStatus === 'failed' || order.rejectedAt || order.refundClaimedAt
      || (order.orderStatus === 'on_hold' && !lastAttemptMayDeliver(order))
      || (order.orderStatus === 'payment_confirmed' && !order.providerSubmittedAt);
    if (!settled) throw new DomainError('The provider may still deliver this order. Check it before resolving it manually.', 409);
    // Lock it: no provider attempt and no refund after this.
    if (!order.refundClaimedAt && !(await claimRefund(env, orderId, `Replaced manually by ${actor}: ${clean}`))) {
      throw new DomainError('This order changed just now. Reload and try again.', 409);
    }
  }
  const now = new Date().toISOString();
  const wasRefunded = order.orderStatus === 'refunded';
  await updateOrder(env, orderId, {
    orderStatus: 'delivered',
    completedAt: now,
    resolution: 'replaced_manually',
    resolutionNote: clean.slice(0, 300),
    resolvedBy: actor,
    resolvedAt: now,
    ...(costGhs !== null ? { actualCostGhs: Math.round(costGhs * 100) / 100 } : {}),
    // Not refunded after all: clear the refund record and any refund failure.
    refundedAt: null,
    refundMethod: null,
    refundError: null,
    needsReview: false,
  });
  await invalidateReportMonth(env, order.createdAt);
  await logOrderEvent(env, orderId, 'replaced_manually', `${wasRefunded ? 'Corrected from "refunded manually". ' : ''}${clean.slice(0, 280)}`, actor);
  resetAlertsCache();
  return (await getOrder(env, orderId))!;
}

export const DATA_ORDER_STATUSES: DataOrderStatus[] = ['pending_payment', 'payment_confirmed', 'processing', 'on_hold', 'awaiting_approval', 'delivered', 'failed', 'refunded'];

// ─────────────────────────────────────────────────────────────────────
// On hold: retry, or refund when the hold window ends
// ─────────────────────────────────────────────────────────────────────

/** Append-only history of an order's state changes (dataOrderEvents). */
export async function logOrderEvent(env: Env, orderId: string, event: string, detail: string, actor = 'system'): Promise<void> {
  await firestoreCreateDoc(env, 'dataOrderEvents', { orderId, event, detail: detail.slice(0, 500), actor, at: new Date().toISOString() }).catch((err) =>
    console.error('[data] order event not logged:', err),
  );
}

const HOLD_LABEL: Record<DataHoldReason, string> = {
  provider_balance: 'Data provider wallet balance too low',
  provider_refused: 'Data provider refused the order',
  delivery_failed: 'Network could not deliver the bundle',
  provider_paused: 'Data provider requests are paused',
  provider_busy: 'Waiting for a free provider request slot',
};

/** Earliest next automatic retry for a temporary failure, from the attempts made so far. */
function backoffAfter(o: DataOrder, from = Date.now()): string {
  const retriesDone = Math.max(0, purchaseCallsOf(o) - 1);
  const minutes = RETRY_BACKOFF_MIN[Math.min(retriesDone, RETRY_BACKOFF_MIN.length - 1)];
  return new Date(from + minutes * 60_000).toISOString();
}

/**
 * Put a paid order on hold instead of refunding it (temporary problems
 * only). The hold window (Settings → Payments, default 24 h) runs from
 * payment; the operator is alerted and the buyer told the delivery is
 * delayed, unless `quiet` (a minute's wait for a request slot) or
 * `adminQuiet` (the circuit breaker already alerted the operator).
 */
export async function holdOrder(
  env: Env,
  orderId: string,
  reason: DataHoldReason,
  detail: string,
  opts: { quiet?: boolean; adminQuiet?: boolean; nextRetryAt?: string | null } = {},
): Promise<DataOrder> {
  const { payments } = await getSettings(env);
  const now = new Date();
  const current = await getOrder(env, orderId);
  const nextRetryAt = opts.nextRetryAt !== undefined
    ? opts.nextRetryAt
    : reason === 'provider_balance' && current ? backoffAfter(current) : null;
  const result = await runTransaction(env, async (txn) => {
    const doc = await txn.get('dataOrders', orderId);
    if (!doc) return null;
    const st = doc.data.orderStatus;
    if (st === 'delivered' || st === 'refunded' || doc.data.refundClaimedAt) return null;
    const firstHold = !doc.data.heldAt;
    const paidAt = String(doc.data.paymentConfirmedAt ?? doc.data.createdAt ?? now.toISOString());
    const holdUntil = (doc.data.holdUntil as string | null) ?? new Date(new Date(paidAt).getTime() + payments.dataHoldHours * 3600_000).toISOString();
    txn.write({
      path: `dataOrders/${orderId}`,
      fields: {
        orderStatus: 'on_hold',
        holdReason: reason,
        holdDetail: detail.slice(0, 300),
        heldAt: (doc.data.heldAt as string | null) ?? now.toISOString(),
        holdUntil,
        nextRetryAt,
        providerError: detail.slice(0, 500),
        needsReview: false,
        updatedAt: now.toISOString(),
      },
      updateFieldPaths: ['orderStatus', 'holdReason', 'holdDetail', 'heldAt', 'holdUntil', 'nextRetryAt', 'providerError', 'needsReview', 'updatedAt'],
      precondition: doc.updateTime ? { updateTime: doc.updateTime } : { exists: true },
    });
    return { firstHold, holdUntil };
  });
  const order = (await getOrder(env, orderId))!;
  if (!result) return order;
  if (opts.quiet) return order;
  count({ data_held: 1 });
  // The order's history must always record the hold, even at the end of a busy run.
  await withReserve(() => logOrderEvent(env, orderId, 'on_hold', `${HOLD_LABEL[reason]}: ${detail}`));
  if (result.firstHold) {
    const amount = ((order.amountPesewas ?? 0) / 100).toFixed(2);
    if (!opts.adminQuiet) {
      const who = order.guest ? `guest${order.customerEmail ? ` (${order.customerEmail})` : ''}` : `project ${order.projectId}`;
      const text = `A paid data order is ON HOLD (not delivered yet).\n\nOrder: ${adminOrderLabel(order)}\nBundle: ${order.bundleLabel} (${order.network})\nTo: ${displayNumber(order.recipientNumber)}\nAmount: GH₵${amount}\nCustomer: ${who}\nReason: ${HOLD_LABEL[reason]} — ${detail}\n\nIt will be refunded automatically at ${new Date(result.holdUntil).toUTCString()} unless delivered first. Retry or refund it in admin → Data Orders → On hold.`;
      await notifyAdmins(env, 'emailOnDataOrderHeld', `Data order on hold: ${order.bundleLabel} to ${displayNumber(order.recipientNumber)}`, text);
      await notifyAdminsBySms(env, `ProfJero: order ${adminOrderLabel(order)} on hold, ${order.network} to ${displayNumber(order.recipientNumber)}, GHS ${amount}. ${HOLD_LABEL[reason]}. Paid back automatically in ${payments.dataHoldHours}h unless delivered.`);
    }
    await withReserve(() => tellBuyer(env, order, {
      id: `data_held__${orderId}`,
      type: 'payment',
      severity: 'warning',
      title: 'Data bundle delivery delayed',
      body: `Delivery of ${order.bundleLabel} to ${displayNumber(order.recipientNumber)} is delayed. We'll deliver your bundle or refund you automatically within ${payments.dataHoldHours} hours of your payment.`,
      link: `/services/data/orders/${orderId}`,
      email: true,
    }));
  }
  return order;
}

/** Did the last attempt reach the provider in a way that could still deliver? Then it must be checked first. */
function lastAttemptMayDeliver(o: DataOrder): boolean {
  return Boolean(o.providerOrderId) || o.holdReason === 'delivery_failed' || Boolean(o.activeAttemptId && o.provider && o.provider !== 'elitedata');
}

/**
 * What the provider says about the order's current attempt:
 * delivered / failed / processing, 'unknown' when it has no record, and
 * throws if the provider can't be asked (never refund or retry blindly).
 */
async function deliveredOnProvider(env: Env, order: DataOrder, trigger: string): Promise<'delivered' | 'failed' | 'processing' | 'unknown'> {
  if (order.provider && order.provider !== 'elitedata') {
    const attempt = order.activeAttemptId ? await getAttempt(env, order.activeAttemptId) : null;
    if (!attempt) return 'unknown';
    if (attempt.status === 'delivered') return 'delivered';
    if (['failed', 'rejected', 'not_accepted', 'not_placed'].includes(attempt.status)) return 'failed';
    const st = await lookUpAttempt(env, order, attempt, trigger);
    if (!st) return 'unknown';
    return st.state === 'needs_attention' ? 'processing' : st.state;
  }
  const p = await findOnProvider(env, order, trigger);
  return p ? mapProviderStatus(p.status) : 'unknown';
}

/**
 * Retry a held order (temporary problems only: provider wallet, paused,
 * busy). Rejections are never retried. Checks the retry limit, the 15-min
 * gap, the 24-h rejected-number block and the circuit breaker; asks the
 * provider about the last attempt if it may still deliver; then claims
 * the order and sends one new attempt with its own reference.
 */
export async function retryHeldOrder(env: Env, orderId: string, actor = 'system'): Promise<DataOrder> {
  const order = await getOrder(env, orderId);
  if (!order) throw new DomainError('Order not found.', 404);
  if (order.orderStatus !== 'on_hold') throw new DomainError(`This order is ${order.orderStatus}, not on hold.`, 409);
  const blocker = await retryBlocker(env, order);
  if (blocker) throw new DomainError(blocker.message, blocker.status);
  await refuseIfUnclearAttempt(env, order, actor);
  if (lastAttemptMayDeliver(order)) {
    let st: Awaited<ReturnType<typeof deliveredOnProvider>>;
    try {
      st = await deliveredOnProvider(env, order, actor);
    } catch {
      throw new DomainError('Could not confirm the last attempt with the provider, so it was not retried. Try again shortly.', 503);
    }
    if (st === 'delivered') return finishDelivered(env, orderId);
    if (st === 'processing') {
      await updateOrder(env, orderId, { orderStatus: 'processing' });
      await logOrderEvent(env, orderId, 'resumed', 'Provider is still delivering the last attempt.', actor);
      return (await getOrder(env, orderId))!;
    }
  }
  // Take a request slot with the provider it would go to first (so a full
  // minute or a paused provider is reported instead of claiming the order).
  const plan = await chooseProviders(env, order);
  const first = plan.eligible[0];
  if (!first) throw new DomainError('No data provider can take this order right now. Check Data providers (switched off, paused, wallet or package).', 503);
  const slot = await acquireProviderSlot(env, first.provider);
  if (!slot.ok) {
    throw new DomainError(slot.reason === 'paused' ? 'Provider requests are paused. Resume the provider first.' : 'Provider request limit reached for this minute. Try again shortly.', slot.reason === 'paused' ? 503 : 429);
  }
  const attempt = (order.attempts ?? 1) + 1;
  const claimed = await runTransaction(env, async (txn) => {
    const doc = await txn.get('dataOrders', orderId);
    if (!doc || doc.data.orderStatus !== 'on_hold' || doc.data.refundClaimedAt) return false;
    const now = new Date().toISOString();
    txn.write({
      path: `dataOrders/${orderId}`,
      fields: {
        orderStatus: 'processing',
        attempts: attempt,
        providerReference: `${orderId}-r${attempt}`,
        providerOrderId: null,
        providerStatus: null,
        providerSubmittedAt: now,
        activeAttemptId: null,
        updatedAt: now,
      },
      updateFieldPaths: ['orderStatus', 'attempts', 'providerReference', 'providerOrderId', 'providerStatus', 'providerSubmittedAt', 'activeAttemptId', 'updatedAt'],
      precondition: doc.updateTime ? { updateTime: doc.updateTime } : { exists: true },
    });
    return true;
  });
  if (!claimed) return (await getOrder(env, orderId))!;
  await logOrderEvent(env, orderId, 'retry', `Delivery attempt ${attempt}.`, actor);
  return sendToNextProvider(env, orderId, actor, new Set(), { slotTaken: first.provider });
}

/** Most automatic retries in one cron run (the per-minute limit applies on top). */
const MAX_AUTO_RETRIES_PER_RUN = 5;

/**
 * Cron (every 15 min):
 * 1. refund held orders whose hold window ended, and older holds that
 *    were provider rejections (now final) — after checking the provider
 *    didn't deliver them where it might have;
 * 2. when enabled and the provider isn't paused, retry temporary holds
 *    that are due (backoff 15 min / 1 h / 3 h, at most N retries, never
 *    within 15 min of the last attempt, never to a number rejected in the
 *    last 24 h), oldest first, while the provider balance covers them.
 *    An order out of retries is refunded.
 */
export async function processHeldOrders(env: Env): Promise<{ held: number; retried: number; delivered: number; refunded: number }> {
  const held = await listHeldOrders(env);
  if (held.length === 0) return { held: 0, retried: 0, delivered: 0, refunded: 0 };
  const { payments } = await getSettings(env);
  let retried = 0, delivered = 0, refunded = 0;
  const now = Date.now();
  const waiting: DataOrder[] = [];
  for (const o of held) {
    const expired = Boolean(o.holdUntil && new Date(o.holdUntil).getTime() <= now);
    const final = isFinalHold(o);
    const outOfRetries = !final && purchaseCallsOf(o) > payments.dataMaxRetries && o.holdReason !== 'provider_paused';
    if (!expired && !final && !outOfRetries) {
      waiting.push(o);
      continue;
    }
    if (subrequestsLeft() < 16) continue; // a provider check + refund needs room: the next run takes it
    let st: Awaited<ReturnType<typeof deliveredOnProvider>> = 'unknown';
    if (lastAttemptMayDeliver(o)) {
      try {
        st = await deliveredOnProvider(env, o, 'cron:held');
      } catch {
        continue; // Can't confirm: try again next run rather than refund blindly.
      }
    }
    if (st === 'delivered') {
      await finishDelivered(env, o.id);
      delivered++;
      continue;
    }
    if (st === 'processing') continue;
    let after: DataOrder;
    if (final) {
      after = await rejectOrder(env, o.id, o.holdDetail ?? o.providerError ?? 'Provider rejected the order', true);
    } else if (outOfRetries) {
      after = await failAndRefund(env, o.id, `Not delivered after ${payments.dataMaxRetries} retries (${HOLD_LABEL[o.holdReason ?? 'provider_balance']}).`);
    } else {
      after = await failAndRefund(env, o.id, `Not delivered within ${payments.dataHoldHours} hours (${HOLD_LABEL[o.holdReason ?? 'provider_balance']}).`);
    }
    if (after.orderStatus === 'refunded' || after.orderStatus === 'failed') refunded++;
  }
  if (!payments.dataAutoRetryOnBalance || waiting.length === 0) return { held: held.length, retried, delivered, refunded };
  if ((await availableProviders(env)).length === 0) return { held: held.length, retried, delivered, refunded };
  const legacy = (await getSettings(env)).dataRouting.mode === 'legacy';

  const due = waiting.filter((o) =>
    (!o.nextRetryAt || new Date(o.nextRetryAt).getTime() <= now) &&
    (!o.lastAttemptAt || new Date(o.lastAttemptAt).getTime() + MIN_RETRY_GAP_MS <= now));
  if (due.length === 0) return { held: held.length, retried, delivered, refunded };

  // Legacy: one EliteDataGH balance check covers the run. With several
  // providers, the router checks each provider's cached balance per order.
  let balance: number | null = Number.POSITIVE_INFINITY;
  if (legacy) {
    try {
      balance = (await providerRead(env, 'balance', null, 'cron:held', () => elitedata.getBalance(env))).balance;
    } catch (err) {
      console.error('[data] balance check for held orders failed:', err);
      return { held: held.length, retried, delivered, refunded };
    }
  }
  for (const o of due) {
    if (retried >= MAX_AUTO_RETRIES_PER_RUN) break;
    if (subrequestsLeft() < PROVIDER_ATTEMPT_REQUESTS + 12) break; // the next run takes the rest
    if (balance === null || balance < o.providerCostGhs) break;
    if (await recentRejection(env, o.recipientNumber)) continue;
    try {
      const after = await retryHeldOrder(env, o.id, 'system:auto-retry');
      retried++;
      if (after.orderStatus === 'delivered') delivered++;
      if (after.orderStatus !== 'on_hold') balance -= o.providerCostGhs;
      else if (after.holdReason === 'provider_balance' || after.holdReason === 'provider_paused') break;
    } catch (err) {
      console.error(`[data] auto-retry of ${o.id} skipped:`, err instanceof Error ? err.message : err);
      if (err instanceof DomainError && (err.status === 503 || err.status === 429)) break;
    }
  }
  return { held: held.length, retried, delivered, refunded };
}


// ─────────────────────────────────────────────────────────────────────
// Hold until MTN approves the number
// ─────────────────────────────────────────────────────────────────────

/** Is this order's active attempt the one trial made before MTN approved the number? */
function inApprovalTrial(o: DataOrder): boolean {
  return !!o.approvalWait?.trialAt && !o.approvalWait.approvedAt;
}

async function releaseApprovalLock(env: Env, order: DataOrder): Promise<void> {
  try {
    const lock = await firestoreGetDoc(env, 'approvalWaits', order.recipientNumber);
    if (lock?.data.orderId === order.id) await firestoreDeleteDoc(env, 'approvalWaits', order.recipientNumber);
  } catch (err) {
    console.error(`[data] approval lock for ${order.id} not released:`, err);
  }
}

/** Short text to the number the bundle is for (best effort, never throws). */
async function textRecipient(env: Env, order: DataOrder, message: string, template: AutoSmsTemplate): Promise<void> {
  const { checkers } = await getSettings(env);
  await sendAutoSms(env, { to: order.recipientNumber, message, senderId: checkers.smsSenderId, template });
}

/**
 * The one trial purchase for a number MTN hasn't approved: through one
 * provider (never OrderMart, which only takes approved numbers), once only.
 * Delivered → done. Rejected, failed or not taken → back to waiting, and
 * from then on it is only sent once a fresh check says the number is
 * approved. Not started when the run can't afford it (the recheck job
 * starts it later); claimed in a transaction so it can only happen once.
 */
/** The hour and day a trial counts toward (UTC, which is Ghana time). */
function trialWindow(now = new Date()): { hour: string; day: string } {
  const iso = now.toISOString();
  return { hour: iso.slice(0, 13), day: iso.slice(0, 10) };
}

function countsFrom(data: Record<string, unknown> | undefined, w = trialWindow()): { hour: number; day: number } {
  return {
    hour: data && data.hourKey === w.hour ? Number(data.hourCount ?? 0) : 0,
    day: data && data.dayKey === w.day ? Number(data.dayCount ?? 0) : 0,
  };
}

/** Trials sent through DataPlug and EliteDataGH this hour and today (2 reads). */
export async function getTrialCounts(env: Env): Promise<Record<'dataplug' | 'elitedata', { hour: number; day: number }>> {
  const [dp, el] = await Promise.all((['dataplug', 'elitedata'] as const).map((id) => firestoreGetDoc(env, 'providerTrials', id).catch(() => null)));
  return { dataplug: countsFrom(dp?.data), elitedata: countsFrom(el?.data) };
}

type TrialPick = { cand: EligibleProviderPick } | { wait: string };
type EligibleProviderPick = Awaited<ReturnType<typeof chooseProviders>>['eligible'][number];

/**
 * DataPlug takes trials. EliteDataGH only while DataPlug is paused (switched
 * off, stopped, no key) or not in use. Never OrderMart (it only takes approved
 * numbers) and never any other provider. Over a provider's cap: wait.
 */
async function pickTrialProvider(env: Env, order: DataOrder): Promise<TrialPick> {
  const skip = new Set<DataProviderId>((Object.keys(DATA_PROVIDER_NAMES) as DataProviderId[]).filter((id) => id !== 'dataplug' && id !== 'elitedata'));
  const { eligible, decision } = await chooseProviders(env, { ...order, orderStatus: 'processing' }, skip);
  // The cap is checked in the claim step (same transaction), so no extra reads here.
  const dp = eligible.find((e) => e.provider === 'dataplug');
  if (dp) return { cand: dp };
  const dpc = decision.candidates.find((c) => c.provider === 'dataplug');
  const paused = !dpc || /^(Switched off|No API key|Test key|Circuit open)/.test(dpc.reason);
  if (!paused) return { wait: `DataPlug can't take it right now (${dpc!.reason})` };
  const el = eligible.find((e) => e.provider === 'elitedata');
  if (!el) return { wait: `DataPlug is paused and EliteDataGH can't take it right now (${decision.candidates.find((c) => c.provider === 'elitedata')?.reason || 'not in use'})` };
  return { cand: el };
}

export async function startApprovalTrial(env: Env, orderId: string, trigger: string, fresh?: DataOrder): Promise<DataOrder> {
  const order = fresh ?? (await getOrder(env, orderId))!;
  if (order.orderStatus !== 'awaiting_approval' || order.approvalWait?.trialAt) return order;
  if (subrequestsLeft() < PROVIDER_ATTEMPT_REQUESTS + 6) return order;
  // Another order had this number rejected in the last 24 hours: no trial.
  const rejected = await recentRejection(env, order.recipientNumber);
  if (rejected) return markTrialSkipped(env, order, 'recent_rejection', `Not tried: the number was rejected at ${rejected.rejectedAt}.`);
  const pick = await pickTrialProvider(env, order);
  if ('wait' in pick) {
    // Not an attempt: the 10-minute job tries again in a later window (and keeps rechecking the number meanwhile).
    if (trigger === 'checkout') await logOrderEvent(env, orderId, 'approval_trial', `Trial waits: ${pick.wait}. It is tried in a later window; the number is rechecked meanwhile.`);
    return order;
  }
  const cand = pick.cand;
  const { dataRouting: limits } = await getSettings(env);
  const slot = await acquireProviderSlot(env, cand.provider);
  if (!slot.ok) return order; // Not sent, not an attempt: the recheck job tries later.
  const claimed = await runTransaction(env, async (txn) => {
    const doc = await txn.get('dataOrders', orderId);
    if (!doc || doc.data.orderStatus !== 'awaiting_approval' || doc.data.refundClaimedAt) return null;
    const wait = (doc.data.approvalWait ?? {}) as NonNullable<DataOrder['approvalWait']>;
    if (wait.trialAt) return null;
    // The cap is counted in the same step as the claim, so two runs can't both slip under it.
    const counter = await txn.get('providerTrials', cand.provider);
    const w = trialWindow();
    const c = countsFrom(counter?.data, w);
    if (c.hour >= limits.trialMaxPerHour || c.day >= limits.trialMaxPerDay) return 'capped' as const;
    const now = new Date().toISOString();
    const approvalWait = { ...wait, trialAt: now, trialProvider: cand.provider, trialOutcome: 'sent' };
    txn.write({
      path: `dataOrders/${orderId}`,
      fields: { orderStatus: 'processing', providerSubmittedAt: doc.data.providerSubmittedAt ?? now, approvalWait, updatedAt: now },
      updateFieldPaths: ['orderStatus', 'providerSubmittedAt', 'approvalWait', 'updatedAt'],
      precondition: doc.updateTime ? { updateTime: doc.updateTime } : { exists: true },
    });
    txn.write({
      path: `providerTrials/${cand.provider}`,
      fields: { hourKey: w.hour, hourCount: c.hour + 1, dayKey: w.day, dayCount: c.day + 1, updatedAt: now },
      precondition: counter?.updateTime ? { updateTime: counter.updateTime } : { exists: false },
    });
    return approvalWait;
  });
  if (claimed === 'capped') {
    // Over the cap: not an attempt. A later window sends it; the number is rechecked meanwhile.
    if (trigger === 'checkout') await logOrderEvent(env, orderId, 'approval_trial', `Trial waits: ${DATA_PROVIDER_NAMES[cand.provider]} trial limit reached (${limits.trialMaxPerHour} an hour, ${limits.trialMaxPerDay} a day). It is tried in a later window; the number is rechecked meanwhile.`);
    return order;
  }
  if (!claimed) return (await getOrder(env, orderId))!;
  await logOrderEvent(env, orderId, 'approval_trial', `One trial sent to ${DATA_PROVIDER_NAMES[cand.provider]} (numbers are often approved after a first try). It is never tried again.`);
  const current = { ...order, orderStatus: 'processing' as const, approvalWait: claimed as DataOrder['approvalWait'] };
  const r = await purchaseAttempt(env, current, cand, `approval-trial:${trigger}`);
  if (r.refusal) return endApprovalTrial(env, (await getOrder(env, orderId))!, 'not_taken', `${DATA_PROVIDER_NAMES[cand.provider]} did not take it (${r.refusal.reason}): ${r.refusal.message}`, { attemptSettled: true });
  return r.order;
}

async function markTrialSkipped(env: Env, order: DataOrder, outcome: string, detail: string): Promise<DataOrder> {
  const approvalWait = { ...order.approvalWait!, trialAt: new Date().toISOString(), trialOutcome: outcome };
  await updateOrder(env, order.id, { approvalWait });
  await logOrderEvent(env, order.id, 'approval_trial', `${detail} Waiting for MTN's approval.`);
  return { ...order, approvalWait };
}

/** The trial didn't deliver: back to waiting (no refund). A number rejection still blocks the number for other orders for 24 hours. */
async function endApprovalTrial(
  env: Env,
  order: DataOrder,
  outcome: 'rejected' | 'failed' | 'not_taken' | 'not_placed',
  message: string,
  opts: { blameNumber?: boolean; attemptSettled?: boolean } = {},
): Promise<DataOrder> {
  if (opts.blameNumber) await markRejectedNumber(env, order.recipientNumber, order.id, message);
  if (order.activeAttemptId && !opts.attemptSettled) {
    const a = await getAttempt(env, order.activeAttemptId);
    if (a && !['failed', 'delivered', 'rejected'].includes(a.status)) await updateAttempt(env, a.id, { status: 'rejected', failedAt: new Date().toISOString(), message: message.slice(0, 300) });
  }
  const back = await runTransaction(env, async (txn) => {
    const doc = await txn.get('dataOrders', order.id);
    if (!doc || doc.data.orderStatus !== 'processing' || doc.data.refundClaimedAt) return false;
    const wait = (doc.data.approvalWait ?? {}) as NonNullable<DataOrder['approvalWait']>;
    if (!wait.trialAt || wait.approvedAt) return false;
    const now = new Date().toISOString();
    txn.write({
      path: `dataOrders/${order.id}`,
      fields: { orderStatus: 'awaiting_approval', activeAttemptId: null, providerOrderId: null, needsReview: false, providerError: `Trial ${outcome}: ${message}`.slice(0, 500), approvalWait: { ...wait, trialOutcome: outcome }, updatedAt: now },
      updateFieldPaths: ['orderStatus', 'activeAttemptId', 'providerOrderId', 'needsReview', 'providerError', 'approvalWait', 'updatedAt'],
      precondition: doc.updateTime ? { updateTime: doc.updateTime } : { exists: true },
    });
    return true;
  });
  if (back) await logOrderEvent(env, order.id, 'approval_waiting', `Trial ${outcome}: ${message.slice(0, 200)}. Not tried again: waiting for MTN to approve the number, checked regularly.`);
  return (await getOrder(env, order.id))!;
}

/**
 * MTN approved the number: claim the order and hand it to the next run,
 * which sends it through the normal routing (OrderMart included) with its
 * own request allowance. Claimed in a transaction, so it is sent once.
 */
async function sendApprovedOrder(env: Env, order: DataOrder): Promise<DataOrder> {
  // Another order's rejection in the last 24 hours still blocks the number.
  const rejected = await recentRejection(env, order.recipientNumber);
  if (rejected) {
    const doc = await firestoreGetDoc(env, 'dataRejectedNumbers', order.recipientNumber).catch(() => null);
    if (doc?.data.orderId !== order.id) {
      await updateOrder(env, order.id, { approvalWait: order.approvalWait });
      return order;
    }
  }
  const n = purchaseCallsOf(order) + 1;
  const claimed = await runTransaction(env, async (txn) => {
    const doc = await txn.get('dataOrders', order.id);
    if (!doc || doc.data.orderStatus !== 'awaiting_approval' || doc.data.refundClaimedAt) return null;
    const now = new Date().toISOString();
    const approvalWait = { ...order.approvalWait!, approvedAt: now };
    const fields: Record<string, unknown> = {
      orderStatus: 'processing',
      providerSubmittedAt: doc.data.providerSubmittedAt ?? now,
      approvalWait,
      activeAttemptId: null,
      providerError: null,
      continueAt: now,
      continueSkip: [],
      continueFailMessage: null,
      ...(n > 1 ? { providerReference: `${order.id}-r${n}`, attempts: n } : {}),
      updatedAt: now,
    };
    txn.write({ path: `dataOrders/${order.id}`, fields, updateFieldPaths: Object.keys(fields), precondition: doc.updateTime ? { updateTime: doc.updateTime } : { exists: true } });
    return approvalWait;
  });
  if (!claimed) return (await getOrder(env, order.id))!;
  await logOrderEvent(env, order.id, 'approved', 'MTN approved the number: sending the bundle.');
  await tellBuyer(env, order, {
    id: `data_approved__${order.id}`,
    type: 'payment',
    severity: 'success',
    title: 'Number approved: bundle on its way',
    body: `MTN approved ${displayNumber(order.recipientNumber)}, so your ${order.bundleLabel} is on its way.`,
    link: `/services/data/orders/${order.id}`,
  });
  await textRecipient(env, order, mtnApprovedSms(displayOrderRef(order)), 'mtn_approved');
  return { ...order, orderStatus: 'processing', approvalWait: claimed };
}

/** Past the waiting window and still not approved: refund in full. */
async function refundUnapproved(env: Env, order: DataOrder, hours: number): Promise<DataOrder> {
  await updateOrder(env, order.id, { rejectionReason: `MTN didn't approve this number for data bundles within ${hours} hours, so the bundle wasn't sent.` });
  const out = await failAndRefund(env, order.id, `Not approved by MTN within ${hours} hours (hold until approved).`);
  await textRecipient(env, order, mtnNotApprovedSms(displayOrderRef(order)), 'mtn_not_approved');
  return out;
}

/**
 * Every 10 minutes: orders waiting for MTN's approval. Past the window →
 * refunded. Trial not made yet → made (once). Otherwise a fresh number
 * check (at most every 25 minutes per order); approved → sent. Stops before
 * the run's request limit; the rest wait for the next run.
 */
export async function processApprovalWaits(env: Env, limit = 10): Promise<{ waiting: number; checked: number; sent: number; refunded: number }> {
  const out = { waiting: 0, checked: 0, sent: 0, refunded: 0 };
  const due = await listAwaitingApproval(env, 50);
  out.waiting = due.length;
  if (due.length === 0) return out;
  const { dataRouting } = await getSettings(env);
  // Keep the whole run at or under 35 outside requests (free plan: 50, 5 reserved).
  // One order costs up to ~18 (a check ~8; approved: the claim, notices and
  // a text); approved orders are handed to the next run to send. A trial
  // (only if checkout couldn't afford it) is at most one per run.
  const SEND_NEEDS = PROVIDER_ATTEMPT_REQUESTS + 10;
  let handled = 0;
  let sends = 0;
  for (const o of due) {
    if (handled >= limit) break;
    if (subrequestsLeft() < 28) break;
    const wait = o.approvalWait;
    if (!wait) continue;
    handled++;
    if (Date.parse(wait.deadline) <= Date.now()) {
      await refundUnapproved(env, o, Math.round((Date.parse(wait.deadline) - Date.parse(wait.startedAt)) / 3600_000) || dataRouting.approvalWaitHours);
      out.refunded++;
      continue;
    }
    if (!wait.trialAt && sends === 0 && subrequestsLeft() >= SEND_NEEDS) {
      // At most one trial try per run. If it waits (a cap, or no trial provider), the number is still rechecked below.
      sends++;
      const t = await startApprovalTrial(env, o.id, 'recheck', o);
      if (t.approvalWait?.trialAt || t.orderStatus !== 'awaiting_approval') continue;
    }
    if (wait.lastCheckAt && Date.now() - Date.parse(wait.lastCheckAt) < 25 * 60_000) continue;
    const r = await checkNumberForNetwork(env, o.recipientNumber, o.network, { trigger: 'approval-recheck', fresh: true });
    out.checked++;
    const now = new Date().toISOString();
    if (r.status === 'approved') {
      const sent = await sendApprovedOrder(env, { ...o, approvalWait: { ...wait, lastCheckAt: now, checks: wait.checks + 1 } });
      if (sent.orderStatus !== 'awaiting_approval') out.sent++;
    } else {
      await updateOrder(env, o.id, { approvalWait: { ...wait, lastCheckAt: now, checks: wait.checks + 1 } });
    }
  }
  return out;
}

/**
 * On sign-up: guest data orders paid with this (verified) email join the new
 * account, so they show under My data orders. Placeholder guest emails never
 * match a real address. Payment records are not changed.
 */
export async function linkGuestDataOrders(env: Env, email: string, projectId: string, customerUid: string): Promise<number> {
  const clean = email.trim().toLowerCase();
  if (!clean) return 0;
  const docs = await firestoreQuery(env, 'dataOrders', [{ field: 'customerEmail', op: 'EQUAL', value: clean }], { limit: 50 });
  const mine = docs.filter((d) => d.data.projectId === GUEST_PROJECT_ID && d.data.paymentStatus === 'paid');
  const at = new Date().toISOString();
  for (const d of mine) {
    await firestoreUpdateDoc(env, 'dataOrders', d.id, { projectId, customerUid, linkedFromGuestAt: at, updatedAt: at });
  }
  return mine.length;
}
