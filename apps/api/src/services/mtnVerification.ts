import type { DataOrder } from '@profjero/shared';
import type { Env } from '../types/env';
import { firestoreGetDoc, firestoreQuery, firestoreUpdateDoc } from '../lib/firestore';
import { subrequestsLeft, withReserve } from '../lib/subrequests';
import { getSettings } from './settings';
import { getSmsProvider } from '../providers';
import { notifyAdmins } from './adminNotify';

/**
 * MTN numbers waiting for MTN's data verification (item 4).
 *
 * DataPlug captures a number it refuses (NUMBER_BLOCKED) or holds an order
 * for ("waiting" / "unverified") and sends it to MTN for verification. We
 * keep one record per number in mtnVerifyNumbers/{phone}, so an admin can
 * copy the list and email it to DataPlug support.
 */

export type VerifyNumberState = 'refused' | 'waiting' | 'verified';

export interface VerifyNumber {
  phone: string;
  state: VerifyNumberState;
  firstSeenAt: string;
  lastSeenAt: string;
  lastOrderId: string | null;
  orderCount: number;
  waitingSince: string | null;
  sentToProviderAt: string | null;
  sentToProviderBy: string | null;
}

const COLLECTION = 'mtnVerifyNumbers';

/**
 * The text a buyer gets when DataPlug refuses the number and sends it for
 * verification. No "data", "money", "refund" or bundle sizes: Arkesel's
 * content filter refuses those.
 */
export const VERIFY_SMS = 'Your number has been sent for MTN verification. Please try again in about 2 weeks, or use another number.';

/** Order statuses that end an order. */
const FINAL = new Set(['delivered', 'refunded', 'failed', 'cancelled']);

/** "Waiting" statuses DataPlug uses while MTN verifies the number. */
export function isVerificationWait(providerStatus: string | null | undefined): boolean {
  const s = (providerStatus ?? '').toLowerCase();
  return s === 'waiting' || s === 'unverified';
}

/** Note a number (1 read, 1 write). Best effort: never stops an order. */
export async function noteVerifyNumber(env: Env, phone: string, state: VerifyNumberState, orderId: string | null): Promise<void> {
  try {
    const now = new Date().toISOString();
    const doc = await firestoreGetDoc(env, COLLECTION, phone).catch(() => null);
    const cur = doc?.data as Partial<VerifyNumber> | undefined;
    const sameOrder = !!cur && cur.lastOrderId === orderId;
    await firestoreUpdateDoc(env, COLLECTION, phone, {
      phone,
      state,
      firstSeenAt: cur?.firstSeenAt ?? now,
      lastSeenAt: now,
      lastOrderId: orderId ?? cur?.lastOrderId ?? null,
      orderCount: (cur?.orderCount ?? 0) + (sameOrder ? 0 : 1),
      waitingSince: state === 'waiting' ? (cur?.waitingSince ?? now) : state === 'verified' ? null : (cur?.waitingSince ?? null),
      sentToProviderAt: cur?.sentToProviderAt ?? null,
      sentToProviderBy: cur?.sentToProviderBy ?? null,
    });
  } catch (err) {
    console.error(`[mtn verify] ${phone} not noted:`, err instanceof Error ? err.message : err);
  }
}

/** Numbers seen in the last `days` days, newest first (one query). */
export async function listVerifyNumbers(env: Env, days: number): Promise<VerifyNumber[]> {
  const since = new Date(Date.now() - days * 86400_000).toISOString();
  const docs = await firestoreQuery(env, COLLECTION, [{ field: 'lastSeenAt', op: 'GREATER_THAN_OR_EQUAL', value: since }], { limit: 500 });
  return docs
    .map((d) => d.data as unknown as VerifyNumber)
    .filter((n) => n.state !== 'verified')
    .sort((a, b) => (a.lastSeenAt < b.lastSeenAt ? 1 : -1));
}

/** "Sent to DataPlug": the date an admin emailed these numbers to DataPlug support. */
export async function markVerifyNumbersSent(env: Env, phones: string[], by: string): Promise<number> {
  const now = new Date().toISOString();
  let n = 0;
  for (const phone of phones.slice(0, 500)) {
    const doc = await firestoreGetDoc(env, COLLECTION, phone).catch(() => null);
    if (!doc) continue;
    await firestoreUpdateDoc(env, COLLECTION, phone, { sentToProviderAt: now, sentToProviderBy: by });
    n++;
  }
  return n;
}

/**
 * Text the "sent for verification" message to the number (once per order).
 * Returns false when this run can't afford it: the hourly job sends it.
 */
export async function sendVerifySms(env: Env, order: DataOrder): Promise<boolean> {
  if (order.verifySms?.sentAt) return true;
  if (subrequestsLeft() < 3) return false;
  const now = new Date().toISOString();
  try {
    const { checkers } = await getSettings(env);
    await withReserve(() => getSmsProvider(env).send({ recipients: [order.recipientNumber], message: VERIFY_SMS, senderId: checkers.smsSenderId }));
    await firestoreUpdateDoc(env, 'dataOrders', order.id, { verifySms: { pendingAt: order.verifySms?.pendingAt ?? now, sentAt: now, error: null }, verifySmsPending: false });
    return true;
  } catch (err) {
    const msg = (err instanceof Error ? err.message : String(err)).slice(0, 200);
    console.error(`[mtn verify] text for ${order.id} not sent:`, msg);
    await firestoreUpdateDoc(env, 'dataOrders', order.id, { verifySms: { pendingAt: order.verifySms?.pendingAt ?? now, sentAt: null, error: msg } }).catch(() => null);
    return false;
  }
}

/** Hourly: texts that couldn't be sent at the time (1 read when there are none). */
export async function sendPendingVerifySms(env: Env, limit = 10): Promise<number> {
  const docs = await firestoreQuery(env, 'dataOrders', [{ field: 'verifySmsPending', op: 'EQUAL', value: true }], { limit });
  let sent = 0;
  for (const d of docs) {
    if (subrequestsLeft() < 4) break;
    const o = { id: d.id, ...d.data } as unknown as DataOrder;
    await noteVerifyNumber(env, o.recipientNumber, 'refused', o.id);
    if (await sendVerifySms(env, o)) sent++;
  }
  return sent;
}

/** Paid orders waiting for MTN verification longer than `days` (one query). */
export async function listLongVerificationWaits(env: Env, days: number, limit = 50): Promise<DataOrder[]> {
  const cutoff = new Date(Date.now() - days * 86400_000).toISOString();
  const docs = await firestoreQuery(env, 'dataOrders', [{ field: 'mtnVerification.since', op: 'LESS_THAN', value: cutoff }], { limit });
  return docs
    .map((d) => ({ id: d.id, ...d.data }) as unknown as DataOrder)
    .filter((o) => !FINAL.has(o.orderStatus) && !!o.mtnVerification);
}

/**
 * Daily: email admins once about each order newly past the alert age
 * (the bell shows them all the time). One query, one write per new order.
 */
export async function emailLongVerificationWaits(env: Env): Promise<number> {
  const { dataRouting } = await getSettings(env);
  const days = dataRouting.verificationAlertDays ?? 14;
  const fresh = (await listLongVerificationWaits(env, days)).filter((o) => !o.mtnVerification?.alertedAt);
  if (fresh.length === 0) return 0;
  const lines = fresh.map((o) => `- ${o.id}: ${o.bundleLabel} for ${o.recipientNumber}, waiting since ${o.mtnVerification!.since.slice(0, 10)}`);
  await notifyAdmins(env, 'emailOnDataOrderHeld', `${fresh.length} data order${fresh.length === 1 ? '' : 's'} waiting for MTN verification over ${days} days`,
    `These paid orders are still held by DataPlug while MTN verifies the number. They are not refunded on our own timer.\n\n${lines.join('\n')}\n\nCopy the numbers from Admin -> Providers -> Data bundles -> MTN verification and email them to DataPlug support.`);
  const now = new Date().toISOString();
  for (const o of fresh) await firestoreUpdateDoc(env, 'dataOrders', o.id, { mtnVerification: { ...o.mtnVerification!, alertedAt: now } }).catch(() => null);
  return fresh.length;
}
