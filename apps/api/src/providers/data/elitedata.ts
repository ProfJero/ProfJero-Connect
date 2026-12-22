import type { ProviderPackage } from '@profjero/shared';
import { elitedata as client, EliteDataError } from '../elitedataClient';
import { localPhone, sizeToGb } from './http';
import { ProviderHttpError, type DataProviderAdapter, type ProviderOrderStatus, type PurchaseResult } from './types';

/**
 * EliteDataGH behind the shared interface. Its order status checks keep
 * their original, separately gated path in services/dataOrders (by id, by
 * our reference, then its recent list) so its behaviour doesn't change.
 */

/** EliteData's free-form status → delivered / failed / processing. */
export function mapEliteDataStatus(raw: string | null | undefined): 'delivered' | 'failed' | 'processing' {
  const s = (raw ?? '').toLowerCase();
  if (/(undeliver|not deliver|fail|reject|cancel|revers|refund|invalid|error|declin)/.test(s)) return 'failed';
  if (/(deliver|success|complete|fulfil|sent)/.test(s)) return 'delivered';
  return 'processing';
}

/** How a refused EliteData purchase is handled (unchanged rules). */
export function classifyEliteDataError(err: unknown): PurchaseResult {
  const message = (err instanceof EliteDataError ? err.providerMessage : err instanceof Error ? err.message : String(err)).slice(0, 200);
  if (!(err instanceof EliteDataError)) return { kind: 'unknown', httpStatus: null, message };
  const s = err.status;
  if (s === 402 || /insufficient (wallet )?(balance|fund)|low (wallet )?balance|top ?up your wallet/i.test(message)) return { kind: 'not_accepted', reason: 'balance', httpStatus: s, message };
  if (s === 401 || s === 403) return { kind: 'not_accepted', reason: 'account', trip: 'account', httpStatus: s, message };
  if (s === 429) return { kind: 'not_accepted', reason: 'rate', trip: 'throttled', httpStatus: s, message };
  if (s === 408 || s >= 500) return { kind: 'unknown', httpStatus: s, message };
  if (s === 404) return { kind: 'not_accepted', reason: 'package', httpStatus: s, message: 'Bundle no longer offered by the provider' };
  // Any other 4xx: the provider rejected this order. Final.
  return { kind: 'rejected', blameNumber: true, httpStatus: s, message };
}

function toStatus(o: { id?: string | null; status?: string | null } | null): ProviderOrderStatus | null {
  if (!o) return null;
  const state = mapEliteDataStatus(o.status);
  return { providerOrderId: o.id ?? null, state, providerStatus: o.status ?? null, failureCode: null, handover: false, blameNumber: state === 'failed', chargedGhs: null, refunded: null, at: null };
}

export const elitedataAdapter: DataProviderAdapter = {
  id: 'elitedata',
  caps: { idempotentRef: true, lookupByRef: false, precheck: false, signedWebhooks: false, sandbox: false },
  configured: (env) => Boolean(env.ELITEDATA_API_KEY),
  testMode: () => false,

  async listPackages(env) {
    const list = await client.listBundles(env);
    return list.map((b): ProviderPackage => ({
      code: b.bundleId,
      network: b.network,
      sizeGb: sizeToGb(b.size),
      sizeText: b.size,
      costGhs: b.price,
    }));
  },

  async balance(env) {
    return (await client.getBalance(env)).balance;
  },

  async purchase(env, req) {
    try {
      const res = await client.purchaseBundle(env, { bundleId: req.packageCode, recipientNumber: localPhone(req.phone), clientReference: req.reference });
      return { kind: 'accepted', providerOrderId: res.id ?? null, status: mapEliteDataStatus(res.status), providerStatus: res.status ?? 'PROCESSING', chargedGhs: null, balanceAfter: null, httpStatus: 200 };
    } catch (err) {
      return classifyEliteDataError(err);
    }
  },

  async status(env, q) {
    try {
      if (q.providerOrderId) {
        const byId = await client.getOrder(env, q.providerOrderId);
        if (byId) return toStatus(byId);
      }
      const recent = await client.listRecentOrders(env);
      return toStatus(recent.find((o) => o.clientReference === q.reference) ?? null);
    } catch (err) {
      if (err instanceof EliteDataError) throw new ProviderHttpError(err.status, err.providerMessage);
      throw err;
    }
  },
};
