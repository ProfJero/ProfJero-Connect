import { buyerPurchaseWrites, type OrderMarketing } from './buyers';
import { assertShownPrice, promoUseWrites, quoteCheckout, rejectBadCode, toOrderPromo, type OrderPromo } from './promotions';
import {
  createPayment,
  getPaymentByReference,
  updatePayment,
} from '../repositories/payments';
import { getPackageById } from '../repositories/pricing';
import { getProject } from '../repositories/projects';
import { creditFromPayment } from './wallet';
import {
  initializeTransaction,
  verifyTransaction,
  verifyTransactionOutcome,
} from '../providers/paystackClient';
import { firestoreQuery, runTransaction } from '../lib/firestore';
import { DomainError } from '../lib/domainError';
import { gatewayAmountPesewas } from '@profjero/shared';
import { notifyProject } from './notifications';
import type { Env } from '../types/env';
import { allocateOrderRef } from './orderRefs';
import type { Payment } from '@profjero/shared';

function newReference(): string {
  return `pj_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
}

export interface InitiateArgs {
  projectId: string;
  customerEmail: string;
  packageId?: string;
  units?: number;
  amountPesewas?: number;
  callbackUrl?: string;
  createdBy: string;
  /**
   * Caller-supplied deterministic reference (customer flow derives it from
   * the Idempotency-Key). When a payment with this reference already
   * exists for the same project, it is returned instead of starting a
   * second checkout. Omit to generate a fresh one.
   */
  reference?: string;
  /** Gateway checkout channels to offer (e.g. ['mobile_money']). */
  channels?: string[];
  /** Customer checkouts: added to the gateway amount only. */
  serviceChargePercent?: number;
  /** Customer checkouts only: apply sale prices and this code (never on admin-started payments). */
  /** expectedPricePesewas: the price the buyer was shown; only compared, never charged. */
  promos?: { code?: string | null; viaApi: boolean; expectedPricePesewas?: number };
  /** Customer-list details, applied when the payment is credited. */
  marketing?: OrderMarketing | null;
}

export interface InitiateResult {
  payment: Payment;
  authorizationUrl: string;
  accessCode: string | null;
}

export async function initiatePayment(
  env: Env,
  args: InitiateArgs,
): Promise<InitiateResult> {
  if (!env.PAYSTACK_SECRET_KEY) {
    throw new DomainError('Payments are not configured.', 500);
  }

  if (args.reference) {
    const existing = await getPaymentByReference(env, args.reference);
    if (existing) {
      if (existing.projectId !== args.projectId || !existing.authorizationUrl) {
        throw new DomainError('Payment reference conflict.', 409);
      }
      const samePurchase = args.packageId
        ? existing.packageId === args.packageId
        : existing.packageId === null && existing.units - (existing.promo?.bonusUnits ?? 0) === args.units;
      if (!samePurchase) {
        throw new DomainError('This Idempotency-Key was already used for a different purchase.', 409);
      }
      return { payment: existing, authorizationUrl: existing.authorizationUrl, accessCode: existing.accessCode };
    }
  }

  const project = await getProject(env, args.projectId);
  if (!project) throw new DomainError('Project not found.', 404);
  if (project.status === 'archived') {
    throw new DomainError('Cannot create payments for archived projects.', 409);
  }

  // Resolve units + amount.
  let units: number;
  let amountPesewas: number;
  let packageId: string | null = null;

  if (args.packageId) {
    const pkg = await getPackageById(env, args.packageId);
    if (!pkg) throw new DomainError('Package not found.', 404);
    if (!pkg.active) throw new DomainError('Package is not active.', 409);
    if (pkg.service !== 'sms') {
      throw new DomainError(
        'Only SMS packages are supported for now.',
        400,
      );
    }
    units = pkg.units;
    amountPesewas = Math.round(pkg.priceGhs * 100);
    packageId = pkg.id;
  } else if (args.units !== undefined && args.amountPesewas !== undefined) {
    if (args.units <= 0 || args.amountPesewas <= 0) {
      throw new DomainError('Units and amount must be positive.', 400);
    }
    units = args.units;
    amountPesewas = args.amountPesewas;
  } else {
    throw new DomainError(
      'Provide a packageId, or both units and amountPesewas.',
      400,
    );
  }

  // Sale price, promo code or bonus units: worked out here, never taken from the caller.
  let promo: OrderPromo | null = null;
  if (args.promos) {
    const quote = await quoteCheckout(
      env,
      { service: 'sms', pricePesewas: amountPesewas, units, viaApi: args.promos.viaApi },
      { projectId: args.projectId },
      { code: args.promos.code },
    );
    rejectBadCode(args.promos.code, quote);
    if (quote.effect) {
      promo = toOrderPromo(quote.effect, amountPesewas, quote.customerKey);
      amountPesewas = quote.effect.pricePesewas;
      units += quote.effect.bonusUnits;
    }
    // Never charge a price the buyer wasn't shown.
    assertShownPrice(args.promos.expectedPricePesewas, amountPesewas);
  }

  const reference = args.reference ?? newReference();
  // Short reference for people (PJS-2612-0001); the long one stays the key.
  const ref = await allocateOrderRef(env, 'topup');
  const chargePesewas = gatewayAmountPesewas(amountPesewas, args.serviceChargePercent ?? 0);

  const init = await initializeTransaction(env, {
    email: args.customerEmail,
    amountPesewas: chargePesewas,
    reference,
    currency: 'GHS',
    callbackUrl: args.callbackUrl,
    channels: args.channels,
    metadata: {
      projectId: args.projectId,
      packageId,
      units,
      ...(ref ? { orderRef: ref } : {}),
    },
  });

  const payment = await createPayment(env, {
    reference,
    ref,
    projectId: args.projectId,
    packageId,
    units,
    amountPesewas,
    ...(chargePesewas !== amountPesewas ? { chargePesewas } : {}),
    promo,
    ...(args.marketing ? { marketing: args.marketing as unknown as Record<string, unknown> } : {}),
    currency: 'GHS',
    customerEmail: args.customerEmail,
    authorizationUrl: init.authorizationUrl,
    accessCode: init.accessCode,
    createdBy: args.createdBy,
  });

  return { payment, authorizationUrl: init.authorizationUrl, accessCode: init.accessCode || null };
}

/**
 * Mark a payment successful and credit the wallet. Idempotent — a second
 * call with the same reference returns without double-crediting. The
 * deterministic ledger entry ID (`purchase__{reference}`) is the
 * ultimate guard.
 */
export async function markPaymentSuccessful(
  env: Env,
  reference: string,
  webhookData?: Record<string, unknown> | null,
): Promise<{ payment: Payment; walletCredited: boolean }> {
  const payment = await getPaymentByReference(env, reference);
  if (!payment) throw new DomainError('Payment not found.', 404);

  // Already processed — no-op.
  if (payment.walletCreditedAt) {
    return { payment, walletCredited: false };
  }

  if (payment.status === 'refunded') {
    throw new DomainError('Payment is already refunded.', 409);
  }

  const now = new Date().toISOString();

  // Credit the wallet first. If this throws, we haven't moved status yet —
  // the webhook will be retried by Paystack and we'll try again.
  let txnId: string | null = null;
  try {
    const result = await creditFromPayment(env, {
      projectId: payment.projectId,
      reference: payment.reference,
      ref: payment.ref ?? null,
      units: payment.units,
      amountPesewas: payment.amountPesewas,
      currency: payment.currency,
      description: `Paystack payment ${payment.ref ?? payment.reference}`,
      // The promo use is counted in the same commit as the credit: once, no extra request.
      // …and so is the customer-list update.
      extraWrites: [...promoUseWrites(payment.promo), ...buyerPurchaseWrites(payment.marketing, 'sms', payment.amountPesewas)],
    });
    txnId = result.transaction.id;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);

    // The one benign case: the ledger entry already exists (previous
    // webhook got through but we crashed before updating the payment doc).
    // In that case, just mark the payment successful.
    const isAlreadyCredited =
      msg.includes('FAILED_PRECONDITION') ||
      msg.includes('already exists') ||
      msg.includes('document already exists');

    if (!isAlreadyCredited) throw err;
  }

  const updated = await updatePayment(env, reference, {
    status: 'success',
    paidAt: now,
    walletCreditedAt: now,
    walletTransactionId: txnId ?? `purchase__${payment.reference}`,
    failureReason: null,
    ...(webhookData !== undefined ? { webhookData } : {}),
  });

  // Deterministic ID: a webhook replay or a later manual verify can't
  // produce a second receipt.
  await notifyProject(env, {
    projectId: updated.projectId,
    id: `payment__${updated.reference}`,
    type: 'payment',
    severity: 'success',
    title: 'Payment received',
    body: `GH₵${(updated.amountPesewas / 100).toFixed(2)} received — ${updated.units.toLocaleString('en-US')} units have been added to your wallet. Reference: ${updated.ref ?? updated.reference}.`,
    link: '/wallet',
    email: true,
  });

  return { payment: updated, walletCredited: true };
}

export async function markPaymentFailed(
  env: Env,
  reference: string,
  reason: string,
  webhookData?: Record<string, unknown> | null,
): Promise<Payment> {
  const payment = await getPaymentByReference(env, reference);
  if (!payment) throw new DomainError('Payment not found.', 404);
  if (payment.walletCreditedAt) return payment; // don't downgrade a success

  return updatePayment(env, reference, {
    status: 'failed',
    failureReason: reason,
    ...(webhookData !== undefined ? { webhookData } : {}),
  });
}

/**
 * Confirm the payment against Paystack's API and credit the wallet if
 * successful. Used by the manual verify endpoint (when a webhook was
 * missed) and by the webhook handler as a second confirmation step.
 */
export async function verifyAndSettlePayment(
  env: Env,
  reference: string,
  options: {
    /**
     * When false, a checkout the payer hasn't finished yet (gateway status
     * "abandoned", "ongoing", "pending", …) leaves the payment pending
     * instead of marking it failed. The customer return page uses this so
     * an early "check status" can't poison a checkout still in progress.
     * Only "failed" and "reversed" are treated as definitive.
     */
    failOnIncomplete?: boolean;
    /**
     * With failOnIncomplete=false: a checkout the gateway still reports as
     * "abandoned" after this long is marked `abandoned` (not failed). A
     * later success webhook still credits it — markPaymentSuccessful only
     * refuses refunded payments.
     */
    abandonAfterMs?: number;
  } = {},
): Promise<{ payment: Payment; walletCredited: boolean }> {
  const failOnIncomplete = options.failOnIncomplete ?? true;
  const payment = await getPaymentByReference(env, reference);
  if (!payment) throw new DomainError('Payment not found.', 404);

  if (payment.walletCreditedAt) {
    return { payment, walletCredited: false };
  }

  const result = await verifyTransaction(env, reference);
  if (!result) {
    throw new DomainError('Paystack verification failed.', 502);
  }

  if (!result.success) {
    const definitive = result.status === 'failed' || result.status === 'reversed';
    if (!failOnIncomplete && !definitive) {
      const age = Date.now() - new Date(payment.createdAt).getTime();
      if (
        result.status === 'abandoned' &&
        options.abandonAfterMs !== undefined &&
        age > options.abandonAfterMs
      ) {
        const abandoned = await updatePayment(env, reference, {
          status: 'abandoned',
          failureReason: 'Checkout was not completed.',
        });
        return { payment: abandoned, walletCredited: false };
      }
      return { payment, walletCredited: false };
    }
    const failed = await markPaymentFailed(
      env,
      reference,
      `Paystack reports status: ${result.status}`,
    );
    return { payment: failed, walletCredited: false };
  }

  // Guard against a mismatched amount (shouldn't happen, but cheap to check).
  const expected = payment.chargePesewas ?? payment.amountPesewas;
  if (result.amountPesewas !== expected) {
    throw new DomainError(
      `Paystack amount mismatch: expected ${expected}, got ${result.amountPesewas}.`,
      502,
    );
  }

  return markPaymentSuccessful(env, reference);
}
// ---------- Resolving stuck payments (admin + expiry job) ----------

export type ClosedPaymentStatus = 'failed' | 'expired' | 'abandoned';

export type RecheckOutcome =
  | 'credited' // Paystack confirmed it; wallet credited now
  | 'already_credited'
  | 'failed' // Paystack says failed/reversed
  | 'abandoned' // checkout never finished (30+ min old)
  | 'expired' // closed by the expiry rule
  | 'still_pending' // checkout may still be in progress
  | 'not_found' // Paystack has no record of the checkout
  | 'unchanged'; // refunded etc.

export interface RecheckResult {
  payment: Payment;
  outcome: RecheckOutcome;
  /** What Paystack said, in plain words, for the admin. */
  gatewayStatus: string | null;
}

/**
 * Re-check one payment with Paystack. The wallet is only ever credited when
 * Paystack's verify API reports `success` for the exact amount charged
 * (markPaymentSuccessful is idempotent on the reference). A payment already
 * closed as failed/expired/abandoned is still credited if Paystack now says
 * it was paid — the customer's money arrived.
 *
 * `expireIfUnconfirmed` (the 24-hour job): anything Paystack doesn't confirm
 * as paid or failed is closed as `expired`. A Paystack outage never closes a
 * payment — it throws and the payment stays as it was.
 */
export async function recheckPayment(
  env: Env,
  reference: string,
  opts: { expireIfUnconfirmed?: boolean; actor?: string } = {},
): Promise<RecheckResult> {
  const payment = await getPaymentByReference(env, reference);
  if (!payment) throw new DomainError('Payment not found.', 404);
  if (payment.walletCreditedAt) return { payment, outcome: 'already_credited', gatewayStatus: 'success' };
  if (payment.status === 'refunded') return { payment, outcome: 'unchanged', gatewayStatus: null };

  const v = await verifyTransactionOutcome(env, reference);
  if (v.kind === 'error') {
    throw new DomainError(`Could not reach Paystack to check this payment — nothing was changed. (${v.detail})`, 502);
  }
  const now = new Date().toISOString();
  const actor = opts.actor ?? 'system';

  if (v.kind === 'found' && v.result.success) {
    const expected = payment.chargePesewas ?? payment.amountPesewas;
    if (v.result.amountPesewas !== expected) {
      throw new DomainError(
        `Paystack shows GH₵${(v.result.amountPesewas / 100).toFixed(2)} paid but GH₵${(expected / 100).toFixed(2)} was expected — not credited. Check this payment in the Paystack dashboard.`,
        409,
      );
    }
    const settled = await markPaymentSuccessful(env, reference);
    return { payment: settled.payment, outcome: settled.walletCredited ? 'credited' : 'already_credited', gatewayStatus: 'success' };
  }

  const gatewayStatus = v.kind === 'found' ? v.result.status : 'not_found';
  if (v.kind === 'found' && (v.result.status === 'failed' || v.result.status === 'reversed')) {
    if (payment.status === 'failed') {
      return { payment: await updatePayment(env, reference, { lastCheckedAt: now }), outcome: 'failed', gatewayStatus };
    }
    const failed = await closePayment(env, reference, 'failed', `Paystack reports status: ${v.result.status}`, actor, { auto: true });
    return { payment: failed, outcome: 'failed', gatewayStatus };
  }

  // Not paid and not definitively failed: abandoned / ongoing / pending / not found.
  const closedAlready = payment.status === 'failed' || payment.status === 'expired' || payment.status === 'abandoned';
  if (closedAlready) {
    return { payment: await updatePayment(env, reference, { lastCheckedAt: now }), outcome: payment.status as RecheckOutcome, gatewayStatus };
  }
  if (opts.expireIfUnconfirmed) {
    const why = v.kind === 'not_found'
      ? 'Not paid: Paystack has no record of this checkout.'
      : `Not paid within 24 hours (Paystack status: ${gatewayStatus}).`;
    const expired = await closePayment(env, reference, 'expired', why, actor, { auto: true });
    return { payment: expired, outcome: 'expired', gatewayStatus };
  }
  const age = Date.now() - new Date(payment.createdAt).getTime();
  if (v.kind === 'found' && v.result.status === 'abandoned' && age > 30 * 60_000) {
    const abandoned = await closePayment(env, reference, 'abandoned', 'Checkout was not completed.', actor, { auto: true });
    return { payment: abandoned, outcome: 'abandoned', gatewayStatus };
  }
  return {
    payment: await updatePayment(env, reference, { lastCheckedAt: now }),
    outcome: v.kind === 'not_found' ? 'not_found' : 'still_pending',
    gatewayStatus,
  };
}

/**
 * Close a payment without crediting it. Runs in a transaction so it can't
 * overwrite a payment that was credited a moment earlier; refuses paid
 * and refunded payments outright.
 */
export async function closePayment(
  env: Env,
  reference: string,
  status: ClosedPaymentStatus,
  reason: string,
  actor: string,
  opts: { auto?: boolean } = {},
): Promise<Payment> {
  await runTransaction(env, async (txn) => {
    const doc = await txn.get('payments', reference);
    if (!doc) throw new DomainError('Payment not found.', 404);
    const d = doc.data;
    if (d.walletCreditedAt || d.status === 'success') {
      throw new DomainError('This payment was paid and credited — it can\'t be marked as not paid.', 409);
    }
    if (d.status === 'refunded') throw new DomainError('This payment was refunded.', 409);
    const now = new Date().toISOString();
    txn.write({
      path: `payments/${reference}`,
      fields: {
        status,
        failureReason: reason.slice(0, 500),
        resolvedBy: actor,
        resolvedAt: now,
        resolutionReason: opts.auto ? null : reason.slice(0, 500),
        lastCheckedAt: now,
      },
      updateFieldPaths: ['status', 'failureReason', 'resolvedBy', 'resolvedAt', 'resolutionReason', 'lastCheckedAt'],
      precondition: doc.updateTime ? { updateTime: doc.updateTime } : { exists: true },
    });
  });
  return (await getPaymentByReference(env, reference))!;
}

/**
 * Admin "Mark as failed / expired / abandoned". Asks Paystack first: a
 * payment Paystack confirms as paid is refused (re-check credits it).
 * If Paystack can't be reached the admin's decision stands — a later
 * success webhook still credits the wallet.
 */
export async function resolvePaymentByAdmin(
  env: Env,
  reference: string,
  status: ClosedPaymentStatus,
  reason: string,
  actor: string,
): Promise<Payment> {
  const payment = await getPaymentByReference(env, reference);
  if (!payment) throw new DomainError('Payment not found.', 404);
  if (payment.walletCreditedAt || payment.status === 'success') {
    throw new DomainError('This payment was paid and credited — it can\'t be marked as not paid.', 409);
  }
  const v = await verifyTransactionOutcome(env, reference);
  if (v.kind === 'found' && v.result.success) {
    throw new DomainError('Paystack shows this payment as PAID. Use "Re-check with Paystack" to credit the wallet instead.', 409);
  }
  return closePayment(env, reference, status, reason, actor);
}

/**
 * Expiry job: payments still pending after `olderThanMs` are re-checked
 * with Paystack — credited if paid, otherwise closed as expired.
 */
export async function expireStalePayments(
  env: Env,
  opts: { olderThanMs?: number; limit?: number } = {},
): Promise<{ checked: number; credited: number; expired: number; failed: number; errors: number }> {
  const cutoff = new Date(Date.now() - (opts.olderThanMs ?? 24 * 3600_000)).toISOString();
  const docs = await firestoreQuery(env, 'payments', [{ field: 'status', op: 'EQUAL', value: 'pending' }]);
  const stale = docs
    .filter((d) => String(d.data.createdAt) < cutoff)
    .sort((a, b) => String(a.data.createdAt).localeCompare(String(b.data.createdAt)))
    .slice(0, opts.limit ?? 50);
  const out = { checked: 0, credited: 0, expired: 0, failed: 0, errors: 0 };
  for (const d of stale) {
    out.checked++;
    try {
      const r = await recheckPayment(env, d.id, { expireIfUnconfirmed: true, actor: 'system:expiry' });
      if (r.outcome === 'credited') out.credited++;
      else if (r.outcome === 'expired') out.expired++;
      else if (r.outcome === 'failed') out.failed++;
    } catch (err) {
      out.errors++;
      console.error(`[payments] expiry check failed for ${d.id}:`, err);
    }
  }
  return out;
}
