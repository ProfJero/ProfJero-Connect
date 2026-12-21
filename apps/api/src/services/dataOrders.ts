import { gatewayAmountPesewas, type CustomerDataOrder, type DataOrder, type DataOrderStatus, type EliteDataOrder, type EliteDataWebhook } from '@profjero/shared';
import { elitedata, EliteDataError } from '../providers/elitedataClient';
import { initializeTransaction, refundTransaction, verifyTransaction } from '../providers/paystackClient';
import { getBundle } from '../repositories/dataBundles';
import { getOrder, getOrderByProviderOrderId, getOrderByReference, listHeldOrders, listOrdersPendingReconciliation, updateOrder } from '../repositories/dataOrders';
import { getSettings } from './settings';
import { notifyAdminsBySms } from './adminNotify';
import { firestoreCreateDoc, runTransaction } from '../lib/firestore';
import type { DataHoldReason } from '@profjero/shared';
import { DomainError } from '../lib/domainError';
import { isValidNormalizedPhone, normalizePhone } from '../lib/phone';
import { count } from '../lib/monitor';
import { emailAddress, notifyProject, type NotifyArgs } from './notifications';
import { notifyAdmins } from './adminNotify';
import type { Env } from '../types/env';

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
    bundleId: o.bundleId,
    bundleLabel: o.bundleLabel,
    network: o.network,
    size: o.size,
    recipientNumber: o.recipientNumber,
    amountGhs: (o.amountPesewas ?? Math.round(o.sellPriceGhs * 100)) / 100,
    paymentStatus: o.paymentStatus,
    orderStatus: o.orderStatus,
    message: customerMessage(o),
    refundedAt: o.refundedAt ?? null,
    holdUntil: o.orderStatus === 'on_hold' ? (o.holdUntil ?? null) : null,
    paidAt: o.paymentConfirmedAt,
    completedAt: o.completedAt,
    createdAt: o.createdAt,
  };
}

function customerMessage(o: DataOrder): string | null {
  switch (o.orderStatus) {
    case 'pending_payment':
      return o.paymentStatus === 'abandoned' || o.paymentStatus === 'failed'
        ? 'Payment was not completed. Nothing was charged for this order.'
        : null;
    case 'payment_confirmed':
    case 'processing':
      return o.needsReview
        ? 'Payment received and your order is pending. We are confirming delivery with the network — this can take a little longer than usual.'
        : null;
    case 'on_hold': {
      const by = o.holdUntil ? new Date(o.holdUntil).toLocaleString('en-GB', { timeZone: 'Africa/Accra', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : null;
      return `Delivery delayed. We'll deliver your bundle or refund you automatically${by ? ` by ${by}` : ' within 24 hours'}.`;
    }
    case 'failed':
      return o.refundError
        ? 'The bundle could not be delivered. Your refund is being processed by our team.'
        : 'The bundle could not be delivered. A full refund is on its way.';
    case 'refunded':
      return 'The bundle could not be delivered, so your payment was refunded in full. Mobile money refunds can take 1–3 working days.';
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

  const bundle = await getBundle(env, args.bundleId);
  if (!bundle) throw new DomainError('That bundle no longer exists. Please pick another.', 404);
  if (!bundle.active || !bundle.availableToCustomers) {
    throw new DomainError('That bundle is not available right now. Please pick another.', 409);
  }
  const amountPesewas = Math.round(bundle.sellPriceGhs * 100);
  if (amountPesewas < 100) throw new DomainError('This bundle cannot be bought online right now.', 409);
  const chargePesewas = gatewayAmountPesewas(amountPesewas, args.serviceChargePercent ?? 0);

  const init = await initializeTransaction(env, {
    email: args.customerEmail ?? guestCheckoutEmail(env, recipient),
    amountPesewas: chargePesewas,
    reference: args.orderId,
    currency: 'GHS',
    callbackUrl: args.callbackUrl,
    channels: args.channels,
    metadata: {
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
    serviceChargePesewas: chargePesewas - amountPesewas,
    accessCode: init.accessCode || null,
    guest: args.guest === true,
    providerCheckedAt: null,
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
  const order = await getOrder(env, orderId);
  if (!order) throw new DomainError('Order not found.', 404);
  // The gateway charged price + service charge (older orders: price only).
  const expected = order.chargePesewas ?? order.amountPesewas ?? Math.round(order.sellPriceGhs * 100);

  if (order.orderStatus === 'pending_payment') {
    if (paid.amountPesewas !== expected || paid.currency.toUpperCase() !== 'GHS') {
      await updateOrder(env, orderId, {
        paymentStatus: 'paid',
        needsReview: true,
        providerError: `Amount mismatch: expected ${expected} GHS pesewas, gateway reported ${paid.amountPesewas} ${paid.currency}. Not delivered — needs review.`,
      });
      return (await getOrder(env, orderId))!;
    }
    await runTransaction(env, async (txn) => {
      const doc = await txn.get('dataOrders', orderId);
      if (!doc || doc.data.orderStatus !== 'pending_payment') return;
      const now = new Date().toISOString();
      txn.write({
        path: `dataOrders/${orderId}`,
        fields: { paymentStatus: 'paid', orderStatus: 'payment_confirmed', paymentConfirmedAt: now, updatedAt: now },
        updateFieldPaths: ['paymentStatus', 'orderStatus', 'paymentConfirmedAt', 'updatedAt'],
        precondition: doc.updateTime ? { updateTime: doc.updateTime } : { exists: true },
      });
    });
  }
  return submitToProvider(env, orderId);
}

/** Checkout failed or was abandoned at the gateway. */
export async function markDataPaymentUnsuccessful(env: Env, orderId: string, status: 'failed' | 'abandoned'): Promise<void> {
  const order = await getOrder(env, orderId);
  if (!order || order.orderStatus !== 'pending_payment' || order.paymentStatus === 'paid') return;
  await updateOrder(env, orderId, { paymentStatus: status });
}

/**
 * Hand a paid order to the provider. Claimed in a transaction (sets
 * providerSubmittedAt) so it is submitted at most once, whoever calls.
 */
async function submitToProvider(env: Env, orderId: string, opts: { force?: boolean } = {}): Promise<DataOrder> {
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
  const order = (await getOrder(env, orderId))!;
  if (!claimed) return order;
  return purchaseAttempt(env, order);
}

/**
 * One delivery attempt with the provider for an order already claimed as
 * "processing". Refusals and failed deliveries put the order ON HOLD (not
 * refunded): it is retried, or refunded once the hold window ends. A lost
 * answer is flagged for review (it may have gone through).
 */
async function purchaseAttempt(env: Env, order: DataOrder): Promise<DataOrder> {
  const orderId = order.id;
  const t0 = Date.now();
  try {
    const res = await elitedata.purchaseBundle(env, {
      bundleId: order.bundleId,
      recipientNumber: localNumber(order.recipientNumber),
      clientReference: order.providerReference,
    });
    count({ data_prov_calls: 1, data_prov_ms: Date.now() - t0 });
    const status = mapProviderStatus(res.status);
    // Accepted. If the reply had no order id we still know it by our own
    // reference; the status checks look it up that way.
    await updateOrder(env, orderId, {
      providerOrderId: res.id ?? null,
      providerStatus: res.status ?? 'PROCESSING',
      providerError: null,
      providerCheckedAt: new Date().toISOString(),
    });
    if (status === 'delivered') return finishDelivered(env, orderId);
    if (status === 'failed') return holdOrder(env, orderId, 'delivery_failed', `Network refused the order (${res.status}).`);
    return (await getOrder(env, orderId))!;
  } catch (err) {
    count({ data_prov_calls: 1, data_prov_ms: Date.now() - t0, data_prov_err: 1 });
    const message = (err instanceof EliteDataError ? err.providerMessage : err instanceof Error ? err.message : String(err)).slice(0, 200);
    // A 4xx means the provider refused the request: nothing was bought.
    if (err instanceof EliteDataError && err.status >= 400 && err.status < 500 && err.status !== 408 && err.status !== 429) {
      return holdOrder(env, orderId, err.status === 402 ? 'provider_balance' : 'provider_refused', providerRefusal(err.status, message));
    }
    // Lost answer: it may have gone through. The status checks look it up
    // on the provider by our reference and clear this by themselves.
    await updateOrder(env, orderId, { needsReview: true, providerError: `No reply from provider: ${message}` });
    return (await getOrder(env, orderId))!;
  }
}

function providerRefusal(status: number, message: string): string {
  if (status === 402) return 'Provider wallet balance too low.';
  if (status === 404) return 'Bundle no longer offered by the provider.';
  if (status === 401 || status === 403) return 'Provider account problem (API key or suspended account).';
  return `Provider refused: ${message}`;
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

async function finishDelivered(env: Env, orderId: string): Promise<DataOrder> {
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
  await logOrderEvent(env, orderId, 'delivered', order.orderStatus === 'on_hold' ? 'Delivered after being on hold.' : 'Delivered.');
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
  if (order.paymentStatus !== 'paid' || !order.paymentReference) {
    throw new DomainError('Only paid orders can be refunded.', 409);
  }
  const res = await refundTransaction(env, order.paymentReference);
  if (!res.ok) {
    await updateOrder(env, orderId, { orderStatus: 'failed', needsReview: true, refundError: res.status.slice(0, 300) });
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
 * Find our order on the provider. Uses its order id when we have one,
 * otherwise our reference (clientReference), then its recent-orders list.
 * Returns null when the provider can't be reached or doesn't know it.
 */
async function findOnProvider(env: Env, order: DataOrder, cache: CheckCache = {}): Promise<EliteDataOrder | null> {
  if (order.providerOrderId) {
    const byId = await elitedata.getOrder(env, order.providerOrderId);
    if (byId) return byId;
  }
  const byRef = await elitedata.getOrder(env, order.providerReference).catch(() => null);
  if (byRef && byRef.clientReference === order.providerReference) return byRef;
  if (cache.recent === undefined) cache.recent = await elitedata.listRecentOrders(env).catch(() => null);
  return cache.recent?.find((o) => o.clientReference === order.providerReference) ?? null;
}

/**
 * Ask the provider about a submitted order and apply what it says.
 * Clears an "unknown outcome" flag once the provider confirms it has the
 * order. Returns the provider's mapped status, or null if it couldn't say.
 */
async function checkWithProvider(env: Env, order: DataOrder, cache: CheckCache = {}): Promise<'delivered' | 'failed' | 'processing' | null> {
  let p: EliteDataOrder | null;
  try {
    p = await findOnProvider(env, order, cache);
  } catch (err) {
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
  else if (status === 'failed') await holdOrder(env, order.id, 'delivery_failed', `Network reported "${p.status}".`);
  return status;
}

/**
 * Bring one order up to date: confirm an unpaid checkout with the gateway,
 * or ask the provider about a submitted one. Safe to call repeatedly.
 */
export async function refreshDataOrder(env: Env, orderId: string, cache: CheckCache = {}): Promise<DataOrder> {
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
    return submitToProvider(env, orderId);
  }

  if (order.orderStatus === 'processing' && order.providerSubmittedAt) {
    await checkWithProvider(env, order, cache);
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
  if (ref && isDataOrderReference(ref)) order = await getOrder(env, ref);
  if (!order && providerId) order = await getOrderByProviderOrderId(env, providerId);
  if (!order && ref) order = await getOrderByReference(env, ref);
  if (!order) return { matched: false };

  if (!order.providerOrderId && providerId) {
    await updateOrder(env, order.id, { providerOrderId: providerId });
    order = (await getOrder(env, order.id))!;
  }
  if (order.orderStatus !== 'processing') return { matched: true, orderId: order.id, orderStatus: order.orderStatus };

  const confirmed = await checkWithProvider(env, order);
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
 * including ones whose submission reply was lost.
 */
export async function reconcileDataOrders(env: Env, limit = 25): Promise<{ checked: number; delivered: number; failed: number }> {
  const pending = await listOrdersPendingReconciliation(env, 2, limit);
  let delivered = 0;
  let failed = 0;
  const cache: CheckCache = {};
  for (const o of pending) {
    if (o.refundError) continue;
    const after = await refreshDataOrder(env, o.id, cache);
    if (after.orderStatus === 'delivered') delivered++;
    if (after.orderStatus === 'failed' || after.orderStatus === 'refunded') failed++;
  }
  return { checked: pending.length, delivered, failed };
}

// ─────────────────────────────────────────────────────────────────────
// Operator actions
// ─────────────────────────────────────────────────────────────────────

/**
 * Re-submit an order: a held one (after a top-up, say), or one whose first
 * submission outcome was unknown (operator checked it wasn't delivered).
 */
export async function retryDataOrder(env: Env, orderId: string, actor = 'admin'): Promise<DataOrder> {
  const order = await getOrder(env, orderId);
  if (!order) throw new DomainError('Order not found.', 404);
  if (order.orderStatus === 'on_hold') return retryHeldOrder(env, orderId, actor);
  if (order.paymentStatus !== 'paid') throw new DomainError('This order has not been paid.', 409);
  if (order.orderStatus === 'delivered' || order.orderStatus === 'refunded') {
    throw new DomainError(`This order is already ${order.orderStatus}.`, 409);
  }
  if (order.providerOrderId && order.orderStatus === 'processing') {
    throw new DomainError('The provider already accepted this order. Refresh its status instead.', 409);
  }
  // Never buy twice: if the provider turns out to have it, follow that.
  if (order.providerSubmittedAt) {
    const found = await findOnProvider(env, order).catch(() => null);
    if (found) {
      await checkWithProvider(env, order);
      throw new DomainError('The provider already has this order, so it was not sent again. Its status has been updated.', 409);
    }
  }
  return submitToProvider(env, orderId, { force: true });
}

export async function markDataOrderDelivered(env: Env, orderId: string): Promise<DataOrder> {
  const order = await getOrder(env, orderId);
  if (!order) throw new DomainError('Order not found.', 404);
  if (order.paymentStatus !== 'paid') throw new DomainError('This order has not been paid.', 409);
  if (order.orderStatus === 'refunded') throw new DomainError('This order was refunded.', 409);
  return finishDelivered(env, orderId);
}

export async function refundDataOrderByAdmin(env: Env, orderId: string, actor = 'admin'): Promise<DataOrder> {
  const order = await getOrder(env, orderId);
  if (!order) throw new DomainError('Order not found.', 404);
  if (order.orderStatus === 'delivered') throw new DomainError('This order was delivered; refund it from the payment gateway dashboard if you must.', 409);
  if (order.orderStatus === 'refunded') return order;
  if (order.paymentStatus !== 'paid') throw new DomainError('Only paid orders can be refunded.', 409);
  // Before refunding an accepted order, make sure the network didn't deliver it.
  if (order.providerOrderId || order.providerSubmittedAt) {
    const delivered = await deliveredOnProvider(env, order);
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

export const DATA_ORDER_STATUSES: DataOrderStatus[] = ['pending_payment', 'payment_confirmed', 'processing', 'on_hold', 'delivered', 'failed', 'refunded'];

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
};

/**
 * Put a paid order on hold instead of refunding it. The hold window
 * (Settings → Payments, default 24 h) runs from payment; the operator is
 * alerted at once and the buyer told the delivery is delayed.
 */
export async function holdOrder(env: Env, orderId: string, reason: DataHoldReason, detail: string): Promise<DataOrder> {
  const { payments } = await getSettings(env);
  const now = new Date();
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
        providerError: detail.slice(0, 500),
        needsReview: false,
        updatedAt: now.toISOString(),
      },
      updateFieldPaths: ['orderStatus', 'holdReason', 'holdDetail', 'heldAt', 'holdUntil', 'providerError', 'needsReview', 'updatedAt'],
      precondition: doc.updateTime ? { updateTime: doc.updateTime } : { exists: true },
    });
    return { firstHold, holdUntil };
  });
  const order = (await getOrder(env, orderId))!;
  if (!result) return order;
  count({ data_held: 1 });
  await logOrderEvent(env, orderId, 'on_hold', `${HOLD_LABEL[reason]}: ${detail}`);
  if (result.firstHold) {
    const amount = ((order.amountPesewas ?? 0) / 100).toFixed(2);
    const who = order.guest ? `guest${order.customerEmail ? ` (${order.customerEmail})` : ''}` : `project ${order.projectId}`;
    const text = `A paid data order is ON HOLD (not delivered yet).\n\nOrder: ${order.id}\nBundle: ${order.bundleLabel} (${order.network})\nTo: ${displayNumber(order.recipientNumber)}\nAmount: GH₵${amount}\nCustomer: ${who}\nReason: ${HOLD_LABEL[reason]} — ${detail}\n\nIt will be refunded automatically at ${new Date(result.holdUntil).toUTCString()} unless delivered first. Retry or refund it in admin → Data Orders → On hold.`;
    await notifyAdmins(env, 'emailOnDataOrderHeld', `Data order on hold: ${order.bundleLabel} to ${displayNumber(order.recipientNumber)}`, text);
    await notifyAdminsBySms(env, `ProfJero: data order on hold - ${order.bundleLabel} to ${displayNumber(order.recipientNumber)}, GHS ${amount}. ${HOLD_LABEL[reason]}. Auto-refund in ${payments.dataHoldHours}h.`);
    await tellBuyer(env, order, {
      id: `data_held__${orderId}`,
      type: 'payment',
      severity: 'warning',
      title: 'Data bundle delivery delayed',
      body: `Delivery of ${order.bundleLabel} to ${displayNumber(order.recipientNumber)} is delayed. We'll deliver your bundle or refund you automatically within ${payments.dataHoldHours} hours of your payment.`,
      link: `/services/data/orders/${orderId}`,
      email: true,
    });
  }
  return order;
}

/**
 * What the provider says about the order's current attempt:
 * delivered / failed / processing, 'unknown' when it has no record, and
 * throws if the provider can't be asked (never refund or retry blindly).
 */
async function deliveredOnProvider(env: Env, order: DataOrder): Promise<'delivered' | 'failed' | 'processing' | 'unknown'> {
  if (order.providerOrderId) {
    const p = await elitedata.getOrder(env, order.providerOrderId);
    return p ? mapProviderStatus(p.status) : 'unknown';
  }
  const p = await findOnProvider(env, order).catch(() => null);
  return p ? mapProviderStatus(p.status) : 'unknown';
}

/**
 * Retry a held order. First asks the provider about the last attempt so a
 * bundle is never delivered twice; then claims the order (transaction) and
 * submits a new attempt with its own reference.
 */
export async function retryHeldOrder(env: Env, orderId: string, actor = 'system'): Promise<DataOrder> {
  const order = await getOrder(env, orderId);
  if (!order) throw new DomainError('Order not found.', 404);
  if (order.orderStatus !== 'on_hold') throw new DomainError(`This order is ${order.orderStatus}, not on hold.`, 409);
  // Was the last attempt accepted? Then the provider must say it failed.
  if (order.holdReason === 'delivery_failed' || order.providerOrderId) {
    let st: Awaited<ReturnType<typeof deliveredOnProvider>>;
    try {
      st = await deliveredOnProvider(env, order);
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
        updatedAt: now,
      },
      updateFieldPaths: ['orderStatus', 'attempts', 'providerReference', 'providerOrderId', 'providerStatus', 'providerSubmittedAt', 'updatedAt'],
      precondition: doc.updateTime ? { updateTime: doc.updateTime } : { exists: true },
    });
    return true;
  });
  if (!claimed) return (await getOrder(env, orderId))!;
  await logOrderEvent(env, orderId, 'retry', `Delivery attempt ${attempt}.`, actor);
  return purchaseAttempt(env, (await getOrder(env, orderId))!);
}

/**
 * Cron (every 15 min): refund held orders whose window has ended (after
 * checking the provider didn't deliver them), and — when enabled — retry
 * the others, oldest first, while the provider balance covers them.
 */
export async function processHeldOrders(env: Env): Promise<{ held: number; retried: number; delivered: number; refunded: number }> {
  const held = await listHeldOrders(env);
  if (held.length === 0) return { held: 0, retried: 0, delivered: 0, refunded: 0 };
  const { payments } = await getSettings(env);
  let retried = 0, delivered = 0, refunded = 0;
  const now = Date.now();
  const waiting: DataOrder[] = [];
  for (const o of held) {
    if (o.holdUntil && new Date(o.holdUntil).getTime() <= now) {
      let st: Awaited<ReturnType<typeof deliveredOnProvider>> = 'unknown';
      if (o.holdReason === 'delivery_failed' || o.providerOrderId) {
        try {
          st = await deliveredOnProvider(env, o);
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
      const after = await failAndRefund(env, o.id, `Not delivered within ${payments.dataHoldHours} hours (${HOLD_LABEL[o.holdReason ?? 'provider_refused']}).`);
      if (after.orderStatus === 'refunded' || after.orderStatus === 'failed') refunded++;
    } else {
      waiting.push(o);
    }
  }
  if (payments.dataAutoRetryOnBalance && waiting.length) {
    const retryable = waiting.filter((o) => o.holdReason !== 'provider_refused');
    let balance: number | null = null;
    try {
      balance = (await elitedata.getBalance(env)).balance;
    } catch (err) {
      console.error('[data] balance check for held orders failed:', err);
    }
    for (const o of retryable) {
      if (balance === null || balance < o.providerCostGhs) break;
      try {
        const after = await retryHeldOrder(env, o.id, 'system:auto-retry');
        retried++;
        if (after.orderStatus === 'delivered') delivered++;
        if (after.orderStatus !== 'on_hold') balance -= o.providerCostGhs;
        else if (after.holdReason === 'provider_balance') break;
      } catch (err) {
        console.error(`[data] auto-retry of ${o.id} failed:`, err);
      }
    }
  }
  return { held: held.length, retried, delivered, refunded };
}
