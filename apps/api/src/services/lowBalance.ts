import { firestoreGetDoc, firestoreUpdateDoc } from '../lib/firestore';
import { notifyAdmins } from './adminNotify';
import type { Env } from '../types/env';

/**
 * One low-balance alert for every provider: data (EliteDataGH, OrderMart,
 * DataPlug), SMS (Arkesel units) and checkers/airtime (iDataGH).
 *
 * - Email once when the balance drops below its threshold.
 * - A reminder at most once every 24 hours while it stays low.
 * - A "back to normal" email after a top-up.
 *
 * The bell shows the same state from the cached balances (alerts.ts).
 * State lives in systemStatus/lowBalance_{key}: 1 read per balance check,
 * a write only when an email goes out or the state clears.
 */
export type LowBalanceKey = 'elitedata' | 'ordermart' | 'dataplug' | 'arkesel' | 'idatagh';

export interface LowBalanceInput {
  key: LowBalanceKey;
  name: string;
  balance: number;
  threshold: number | null;
  unit: 'ghs' | 'units';
  /** Admin page with the provider's card, e.g. /providers/data. */
  link: string;
  /** One line on what happens when it runs out. */
  impact: string;
}

const REMIND_MS = 24 * 3600_000;
const docId = (key: LowBalanceKey) => `lowBalance_${key}`;

const fmt = (n: number, unit: LowBalanceInput['unit']) =>
  unit === 'ghs' ? `GH₵${n.toFixed(2)}` : `${Math.floor(n).toLocaleString('en-US')} units`;

export type LowBalanceOutcome = 'none' | 'low' | 'reminder' | 'normal' | 'cleared';

export async function noteLowBalance(env: Env, i: LowBalanceInput, now = new Date()): Promise<LowBalanceOutcome> {
  const doc = await firestoreGetDoc(env, 'systemStatus', docId(i.key)).catch(() => null);
  const wasLow = doc?.data.low === true;
  const lastEmailAt = typeof doc?.data.lastEmailAt === 'string' ? Date.parse(doc.data.lastEmailAt) : 0;
  const at = now.toISOString();
  const save = (fields: Record<string, unknown>) =>
    firestoreUpdateDoc(env, 'systemStatus', docId(i.key), { ...fields, balance: i.balance, threshold: i.threshold, updatedAt: at })
      .catch((err) => console.error(`[low balance] ${i.key} state not saved:`, err));
  const url = `${(env.ADMIN_APP_URL ?? '').replace(/\/+$/, '')}${i.link}`;
  const tail = `\n\nProvider card: ${url}`;

  // No threshold set: no alerts. Forget an old low state quietly.
  if (i.threshold === null) {
    if (wasLow) await save({ low: false, since: null });
    return wasLow ? 'cleared' : 'none';
  }
  const low = i.balance < i.threshold;
  if (low && !wasLow) {
    await save({ low: true, since: at, lastEmailAt: at });
    await notifyAdmins(env, 'emailOnProviderLowBalance', `${i.name} balance is low: ${fmt(i.balance, i.unit)}`,
      `${i.name} has ${fmt(i.balance, i.unit)}, below your alert level of ${fmt(i.threshold, i.unit)}.\n\n${i.impact} Top up ${i.name}.${tail}`);
    return 'low';
  }
  if (low && wasLow && now.getTime() - lastEmailAt >= REMIND_MS) {
    await save({ lastEmailAt: at });
    await notifyAdmins(env, 'emailOnProviderLowBalance', `${i.name} balance is still low: ${fmt(i.balance, i.unit)} (reminder)`,
      `${i.name} is still below your alert level: ${fmt(i.balance, i.unit)} of ${fmt(i.threshold, i.unit)}. Low since ${String(doc?.data.since ?? '').slice(0, 16).replace('T', ' ')} UTC.\n\n${i.impact} Top up ${i.name}.${tail}`);
    return 'reminder';
  }
  if (!low && wasLow) {
    await save({ low: false, since: null, lastEmailAt: at });
    await notifyAdmins(env, 'emailOnProviderLowBalance', `${i.name} balance is back to normal: ${fmt(i.balance, i.unit)}`,
      `${i.name} has ${fmt(i.balance, i.unit)} again, above your alert level of ${fmt(i.threshold, i.unit)}. No action needed.${tail}`,
      { push: 'recovered' });
    return 'normal';
  }
  return 'none';
}
