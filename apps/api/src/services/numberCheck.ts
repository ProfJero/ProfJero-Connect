import { canonicalNetwork, type NumberCheckStatus } from '@profjero/shared';
import type { Env } from '../types/env';
import { firestoreGetDoc, firestoreUpdateDoc } from '../lib/firestore';
import { DomainError } from '../lib/domainError';
import { normalizePhone, isValidNormalizedPhone } from '../lib/phone';
import { getSettings } from './settings';
import { ordermart, orderMartNumberCheck } from '../providers/data/ordermart';
import { acquireProviderSlot, getProviderGuardState, logProviderCall, recordPurchaseOutcome } from './dataProviderGuard';
import { ProviderHttpError } from '../providers/data/types';

/**
 * MTN number check at checkout (Phase 2).
 *
 * MTN only delivers data to numbers it has approved. OrderMart can tell us
 * before the customer pays. Answers are cached in numberPrechecks/{phone}:
 * approved for 30 days, not approved for 10 minutes (it can be approved
 * soon; OrderMart's number.verified webhook also marks it approved),
 * invalid for a day. If the check can't run, checkout continues: a check
 * outage never stops sales.
 */

export interface NumberCheck {
  status: NumberCheckStatus;
  /** What the buyer is told (no provider names). */
  message: string | null;
  /** Admin policy for not-approved numbers. */
  policy: 'block' | 'allow_with_warning' | 'hold_until_approved' | 'dataplug_verification';
  /** May the buyer go ahead? (false only for invalid, or not approved when blocked) */
  canBuy: boolean;
  /** Must the buyer tick "I understand delivery may fail" first? */
  needsConfirm: boolean;
  checkedAt: string | null;
}

const TTL_MS: Record<string, number> = {
  approved: 30 * 86400_000,
  not_approved: 10 * 60_000,
  invalid: 86400_000,
};

export const NOT_APPROVED_BLOCK_MESSAGE =
  'MTN hasn\'t approved this number for data bundles yet, so a bundle can\'t be delivered to it right now. This usually happens with new SIMs. Please try again later or use another MTN number.';
export const NOT_APPROVED_HOLD_MESSAGE =
  'MTN hasn\'t approved this number for data bundles yet (common with new SIMs). You can still pay now: we\'ll hold your order, keep checking, and send the bundle as soon as MTN approves the number. If it isn\'t approved within the waiting time, you\'ll be refunded in full automatically.';
export const NOT_VERIFIED_WAIT_MESSAGE =
  'This number isn\'t verified by MTN for data bundles yet. MTN verifies numbers in batches, so delivery can take several weeks. Your order will be delivered once your number is verified, or you\'ll get a full refund if it can\'t be delivered. Please don\'t place another order for this number while it\'s waiting.';
export const NUMBER_ALREADY_WAITING_MESSAGE =
  'An order for this number is already waiting for MTN to verify the number. It will be delivered once the number is verified, so please don\'t place another order for it.';
export const NOT_APPROVED_WARNING_MESSAGE =
  'MTN hasn\'t confirmed this number for data bundles yet (common with new SIMs). You can still buy, but delivery may fail. If it does, you\'ll be refunded in full automatically.';

function isMtn(network: string | null | undefined): boolean {
  return canonicalNetwork(network ?? '') === 'MTN';
}

/** Why the check can't run right now (null: it can). A sandbox key answers nothing real, so not in production. */
async function unavailableReason(env: Env): Promise<string | null> {
  const { dataRouting } = await getSettings(env);
  if (!dataRouting.mtnPrecheck) return 'The MTN number check is switched off (Data providers → settings).';
  if (!ordermart.configured(env)) return 'ORDERMART_API_KEY is not set on the API.';
  if (ordermart.testMode(env) && env.ENVIRONMENT === 'production') return 'OrderMart has a test key: test keys check nothing real.';
  if ((await getProviderGuardState(env, 'ordermart')).open) return 'Requests to OrderMart are paused (Data providers → Resume).';
  return null;
}
async function checkAvailable(env: Env): Promise<boolean> {
  return (await unavailableReason(env)) === null;
}

function shape(status: NumberCheckStatus, policy: NumberCheck['policy'], checkedAt: string | null): NumberCheck {
  const notApproved = status === 'not_approved';
  return {
    status,
    policy,
    checkedAt,
    canBuy: status !== 'invalid' && !(notApproved && policy === 'block'),
    needsConfirm: notApproved && policy !== 'block',
    message: status === 'invalid'
      ? 'Enter a valid Ghana mobile number, e.g. 024 123 4567.'
      : notApproved
        ? (policy === 'block' ? NOT_APPROVED_BLOCK_MESSAGE
          : policy === 'hold_until_approved' ? NOT_APPROVED_HOLD_MESSAGE
          : policy === 'dataplug_verification' ? NOT_VERIFIED_WAIT_MESSAGE
          : NOT_APPROVED_WARNING_MESSAGE)
        : null,
  };
}

/**
 * Check a number for a bundle's network. `fresh` skips a cached
 * "not approved" (used at payment time, so a number approved minutes ago
 * isn't turned away).
 */
export async function checkNumberForNetwork(env: Env, rawPhone: string, network: string | null, opts: { trigger?: string; fresh?: boolean } = {}): Promise<NumberCheck> {
  const { dataRouting } = await getSettings(env);
  const policy = dataRouting.mtnNotApprovedPolicy;
  const phone = normalizePhone(rawPhone);
  if (!phone.startsWith('233') || phone.length !== 12 || !isValidNormalizedPhone(phone)) return shape('invalid', policy, null);
  if (!isMtn(network)) return shape('not_needed', policy, null);

  const cached = await firestoreGetDoc(env, 'numberPrechecks', phone).catch(() => null);
  const c = cached?.data as { status?: string; checkedAt?: string } | undefined;
  if (!opts.fresh && c?.status && c.checkedAt && TTL_MS[c.status] && Date.now() - Date.parse(c.checkedAt) < TTL_MS[c.status]) {
    return shape(c.status as NumberCheckStatus, policy, c.checkedAt);
  }
  if (!(await checkAvailable(env))) return shape('not_checked', policy, null);

  const slot = await acquireProviderSlot(env, 'ordermart');
  if (!slot.ok) return shape('not_checked', policy, null);
  const t0 = Date.now();
  try {
    const r = await orderMartNumberCheck(env, phone);
    const now = new Date().toISOString();
    await logProviderCall(env, { provider: 'ordermart', kind: 'precheck', orderId: null, recipient: phone, attempt: null, trigger: opts.trigger ?? 'checkout', ms: Date.now() - t0, httpStatus: 200, outcome: 'ok', message: r.status });
    if (r.status === 'approved' || r.status === 'not_approved' || r.status === 'invalid') {
      await firestoreUpdateDoc(env, 'numberPrechecks', phone, { status: r.status, checkedAt: now, source: 'ordermart:precheck' }).catch(() => null);
      return shape(r.status, policy, now);
    }
    // not_needed / not_checked for an MTN number: no answer we can use.
    return shape('not_checked', policy, null);
  } catch (err) {
    const status = err instanceof ProviderHttpError ? err.status : null;
    await logProviderCall(env, { provider: 'ordermart', kind: 'precheck', orderId: null, recipient: phone, attempt: null, trigger: opts.trigger ?? 'checkout', ms: Date.now() - t0, httpStatus: status, outcome: 'error', message: (err instanceof Error ? err.message : String(err)).slice(0, 200) });
    if (status !== null && [401, 403, 429].includes(status)) {
      await recordPurchaseOutcome(env, status === 429 ? 'throttled' : 'account', `${status} on number check`, 'ordermart');
    }
    console.warn('[number check] unavailable, checkout continues:', err instanceof Error ? err.message : err);
    return shape('not_checked', policy, null);
  }
}

/**
 * Checkout gate: throws before any payment is started when the number
 * can't receive the bundle. Returns what was found, to keep on the order.
 */
export async function requireNumberCanReceive(
  env: Env,
  phone: string,
  network: string,
  acceptDeliveryRisk: boolean | undefined,
): Promise<{ status: NumberCheckStatus; checkedAt: string | null; acceptedRisk: boolean; hold?: boolean; verify?: boolean }> {
  const r = await checkNumberForNetwork(env, phone, network);
  if (r.status === 'not_approved') {
    if (r.policy === 'block') throw new DomainError(NOT_APPROVED_BLOCK_MESSAGE, 422, 'number_not_approved');
    if (r.policy === 'hold_until_approved') {
      // One waiting order per number: a second one couldn't be sent any sooner.
      if (await waitingOrderFor(env, normalizePhone(phone))) {
        throw new DomainError('An order for this number is already waiting for MTN\'s approval. We\'ll send it as soon as the number is approved, so there\'s no need to buy again.', 409, 'number_already_waiting');
      }
      if (!acceptDeliveryRisk) throw new DomainError(NOT_APPROVED_HOLD_MESSAGE, 409, 'number_not_approved_confirm');
      return { status: r.status, checkedAt: r.checkedAt, acceptedRisk: true, hold: true };
    }
    if (r.policy === 'dataplug_verification') {
      // One active order per number: it is delivered once MTN verifies the number.
      if (await waitingOrderFor(env, normalizePhone(phone))) throw new DomainError(NUMBER_ALREADY_WAITING_MESSAGE, 409, 'number_already_waiting');
      if (!acceptDeliveryRisk) throw new DomainError(NOT_VERIFIED_WAIT_MESSAGE, 409, 'number_not_approved_confirm');
      return { status: r.status, checkedAt: r.checkedAt, acceptedRisk: true, verify: true };
    }
    if (!acceptDeliveryRisk) throw new DomainError(NOT_APPROVED_WARNING_MESSAGE, 409, 'number_not_approved_confirm');
  }
  return { status: r.status, checkedAt: r.checkedAt, acceptedRisk: r.status === 'not_approved' };
}

/** The paid order already waiting for MTN's approval of this number, if any (one per number). */
export async function waitingOrderFor(env: Env, phone: string): Promise<string | null> {
  const doc = await firestoreGetDoc(env, 'approvalWaits', phone).catch(() => null);
  const orderId = doc?.data.orderId as string | undefined;
  if (!orderId) return null;
  // A lock left by an order that has since finished doesn't count.
  const order = await firestoreGetDoc(env, 'dataOrders', orderId).catch(() => null);
  const st = order?.data.orderStatus as string | undefined;
  return st && !['delivered', 'refunded', 'failed'].includes(st) ? orderId : null;
}

/** Admin support tool: a fresh check, with the reason when it can't run. */
export async function adminNumberCheck(env: Env, phone: string): Promise<NumberCheck & { unavailableReason: string | null }> {
  const reason = await unavailableReason(env);
  const r = await checkNumberForNetwork(env, phone, 'MTN', { trigger: 'admin-check', fresh: true });
  return { ...r, unavailableReason: r.status === 'not_checked' ? reason ?? 'OrderMart did not answer the check. Try again shortly.' : null };
}
