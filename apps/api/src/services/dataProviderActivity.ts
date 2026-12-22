import { firestoreQuery } from '../lib/firestore';
import { listProviderCalls } from './dataProviderGuard';
import type { Env } from '../types/env';

/**
 * What we sent to the data provider in a time window, for the admin
 * "Provider activity" panel:
 * - `calls`: the request log (every request since the log was added);
 * - `orders`: each order touched in the window with its history, so
 *   purchase requests made before the log existed can still be counted
 *   (first submission + one per "retry" event).
 */
export async function providerActivity(env: Env, hours: number) {
  const since = new Date(Date.now() - hours * 3600_000).toISOString();
  const [calls, eventDocs, orderDocs] = await Promise.all([
    listProviderCalls(env, hours),
    firestoreQuery(env, 'dataOrderEvents', [{ field: 'at', op: 'GREATER_THAN_OR_EQUAL', value: since }], {
      orderBy: { field: 'at', direction: 'ASCENDING' },
      limit: 2000,
    }),
    firestoreQuery(env, 'dataOrders', [{ field: 'updatedAt', op: 'GREATER_THAN_OR_EQUAL', value: since }], {
      orderBy: { field: 'updatedAt', direction: 'DESCENDING' },
      limit: 500,
    }),
  ]);

  const events = new Map<string, Array<{ at: string; event: string; detail: string; actor: string }>>();
  for (const d of eventDocs) {
    const e = d.data as { orderId: string; at: string; event: string; detail: string; actor: string };
    const list = events.get(e.orderId) ?? [];
    list.push({ at: e.at, event: e.event, detail: e.detail, actor: e.actor });
    events.set(e.orderId, list);
  }

  const orders = orderDocs
    .map((d) => {
      const o = d.data as Record<string, unknown>;
      const history = events.get(d.id) ?? [];
      const submittedInWindow = typeof o.paymentConfirmedAt === 'string' && o.paymentConfirmedAt >= since && Boolean(o.providerSubmittedAt);
      const retries = history.filter((e) => e.event === 'retry');
      return {
        id: d.id,
        bundle: o.bundleLabel ?? null,
        network: o.network ?? null,
        recipient: o.recipientNumber ?? null,
        status: o.orderStatus ?? null,
        holdReason: o.holdReason ?? null,
        providerStatus: o.providerStatus ?? null,
        providerError: o.providerError ?? null,
        refundError: o.refundError ?? null,
        attempts: o.attempts ?? null,
        purchaseRequests: (submittedInWindow ? 1 : 0) + retries.length,
        autoRetries: retries.filter((e) => e.actor.startsWith('system')).length,
        manualRetries: retries.filter((e) => !e.actor.startsWith('system')).length,
        history,
      };
    })
    .filter((o) => o.purchaseRequests > 0 || o.history.length > 0)
    .sort((a, b) => b.purchaseRequests - a.purchaseRequests);

  const byKind: Record<string, number> = {};
  for (const c of calls) byKind[c.kind] = (byKind[c.kind] ?? 0) + 1;
  return {
    since,
    hours,
    logged: { total: calls.length, byKind, calls: calls.slice(0, 300) },
    reconstructed: {
      purchaseRequests: orders.reduce((n, o) => n + o.purchaseRequests, 0),
      autoRetries: orders.reduce((n, o) => n + o.autoRetries, 0),
      manualRetries: orders.reduce((n, o) => n + o.manualRetries, 0),
      orders,
    },
  };
}
