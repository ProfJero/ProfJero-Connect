import { formatOrderRef, orderRefMonth, parseOrderRef, type OrderRefKind } from '@profjero/shared';
import type { Env } from '../types/env';
import { firestoreQuery, runTransaction } from '../lib/firestore';
import { subrequestsLeft, withReserve } from '../lib/subrequests';

const COUNTERS = 'orderRefCounters';

/**
 * Hand out the next short reference for a new order (PJD-2612-0001). One
 * counter document per prefix and month, advanced inside a transaction, so
 * two orders can never get the same number (a clash makes Firestore retry
 * the transaction with the fresh count). Cost per order: 1 read and 1 write,
 * and 3 requests (begin, read, commit).
 *
 * Best effort: when it can't be had (database trouble, the run's request
 * budget is nearly used), the order goes ahead without one and shows its
 * long ID, as older orders do. Numbers taken by a checkout that then fails
 * to save are skipped, never reused.
 */
export async function allocateOrderRef(env: Env, kind: OrderRefKind, at: Date = new Date()): Promise<string | null> {
  if (subrequestsLeft() < 8) return null;
  const month = orderRefMonth(at);
  const counterId = `${kind}-${month}`;
  try {
    return await withReserve(() =>
      runTransaction(env, async (txn) => {
        const doc = await txn.get(COUNTERS, counterId);
        const n = Number(doc?.data.last ?? 0) + 1;
        txn.write({
          path: `${COUNTERS}/${counterId}`,
          fields: { kind, month, last: n, updatedAt: new Date().toISOString() },
          precondition: doc ? { updateTime: doc.updateTime } : { exists: false },
        });
        return formatOrderRef(kind, month, n);
      }, { maxAttempts: 5 }),
    );
  } catch (err) {
    console.error(`[order ref] none for this ${kind} order:`, err instanceof Error ? err.message : err);
    return null;
  }
}

/**
 * The long ID for a typed order ID or short reference, or null when no order
 * has it. A long ID is returned as typed (the caller reads it). A reference
 * costs one indexed query (single field, no extra index).
 */
export async function resolveOrderId(env: Env, collection: string, input: string): Promise<string | null> {
  const ref = parseOrderRef(input);
  if (!ref) return input.trim().toLowerCase() || null;
  const docs = await firestoreQuery(env, collection, [{ field: 'ref', op: 'EQUAL', value: ref }], { limit: 1 });
  return docs[0]?.id ?? null;
}
