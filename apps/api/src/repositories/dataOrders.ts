import { parseOrderPromo } from '../services/promotions';
import {
  firestoreCreateDoc,
  firestoreGetDoc,
  firestoreQuery,
  firestoreUpdateDoc,
  type QueryFilter,
} from '../lib/firestore';
import type { Env } from '../types/env';
import type {
  DataOrder,
  DataOrderStatus,
  DataPaymentStatus,
} from '@profjero/shared';

const COLLECTION = 'dataOrders';

function parse(id: string, d: Record<string, unknown>): DataOrder {
  return {
    id,
    ref: typeof d.ref === 'string' ? d.ref : null,
    projectId: String(d.projectId ?? ''),
    customerUid: String(d.customerUid ?? ''),
    bundleId: String(d.bundleId ?? ''),
    bundleLabel: String(d.bundleLabel ?? ''),
    promo: parseOrderPromo(d.promo),
    network: String(d.network ?? ''),
    size: String(d.size ?? ''),
    recipientNumber: String(d.recipientNumber ?? ''),
    providerCostGhs: Number(d.providerCostGhs ?? 0),
    sellPriceGhs: Number(d.sellPriceGhs ?? 0),
    paymentReference: (d.paymentReference as string | null) ?? null,
    paymentStatus: (d.paymentStatus as DataPaymentStatus) ?? 'pending',
    orderStatus: (d.orderStatus as DataOrderStatus) ?? 'pending_payment',
    providerOrderId: d.providerOrderId === null || d.providerOrderId === undefined ? null : String(d.providerOrderId),
    providerReference: String(d.providerReference ?? ''),
    providerStatus: (d.providerStatus as string | null) ?? null,
    providerError: (d.providerError as string | null) ?? null,
    idempotencyKey: String(d.idempotencyKey ?? ''),
    paymentConfirmedAt: (d.paymentConfirmedAt as string | null) ?? null,
    providerSubmittedAt: (d.providerSubmittedAt as string | null) ?? null,
    completedAt: (d.completedAt as string | null) ?? null,
    amountPesewas: d.amountPesewas !== undefined ? Number(d.amountPesewas) : Math.round(Number(d.sellPriceGhs ?? 0) * 100),
    chargePesewas: d.chargePesewas !== undefined && d.chargePesewas !== null ? Number(d.chargePesewas) : undefined,
    serviceChargePesewas: d.serviceChargePesewas !== undefined && d.serviceChargePesewas !== null ? Number(d.serviceChargePesewas) : undefined,
    accessCode: (d.accessCode as string | null) ?? null,
    guest: d.guest === true,
    providerCheckedAt: (d.providerCheckedAt as string | null) ?? null,
    holdReason: (d.holdReason as DataOrder['holdReason']) ?? null,
    holdDetail: (d.holdDetail as string | null) ?? null,
    heldAt: (d.heldAt as string | null) ?? null,
    holdUntil: (d.holdUntil as string | null) ?? null,
    attempts: d.attempts !== undefined && d.attempts !== null ? Number(d.attempts) : undefined,
    purchaseCalls: d.purchaseCalls !== undefined && d.purchaseCalls !== null ? Number(d.purchaseCalls) : undefined,
    lastAttemptAt: (d.lastAttemptAt as string | null) ?? null,
    nextRetryAt: (d.nextRetryAt as string | null) ?? null,
    rejectedAt: (d.rejectedAt as string | null) ?? null,
    rejectionReason: (d.rejectionReason as string | null) ?? null,
    refundMethod: (d.refundMethod as 'gateway' | 'manual' | null) ?? null,
    refundNote: (d.refundNote as string | null) ?? null,
    resolution: (d.resolution as 'replaced_manually' | null) ?? null,
    resolutionNote: (d.resolutionNote as string | null) ?? null,
    resolvedBy: (d.resolvedBy as string | null) ?? null,
    resolvedAt: (d.resolvedAt as string | null) ?? null,
    refundedBy: (d.refundedBy as string | null) ?? null,
    refundAlertedAt: (d.refundAlertedAt as string | null) ?? null,
    refundClaimedAt: (d.refundClaimedAt as string | null) ?? null,
    checkoutUrl: (d.checkoutUrl as string | null) ?? null,
    customerEmail: (d.customerEmail as string | null) ?? null,
    needsReview: d.needsReview === true,
    refundedAt: (d.refundedAt as string | null) ?? null,
    refundError: (d.refundError as string | null) ?? null,
    provider: (d.provider as DataOrder['provider']) ?? undefined,
    activeAttemptId: (d.activeAttemptId as string | null) ?? null,
    providersTried: Array.isArray(d.providersTried) ? (d.providersTried as unknown[]).map(String) : undefined,
    actualCostGhs: d.actualCostGhs === null || d.actualCostGhs === undefined ? null : Number(d.actualCostGhs),
    routedCostGhs: d.routedCostGhs === null || d.routedCostGhs === undefined ? null : Number(d.routedCostGhs),
    continueAt: (d.continueAt as string) ?? null,
    continueSkip: Array.isArray(d.continueSkip) ? (d.continueSkip as string[]) : [],
    continueFailMessage: (d.continueFailMessage as string) ?? null,
    routing: (d.routing as Record<string, unknown> | null) ?? null,
    numberCheck: (d.numberCheck as DataOrder['numberCheck']) ?? null,
    approvalWait: (d.approvalWait as DataOrder['approvalWait']) ?? null,
    mtnVerification: (d.mtnVerification as DataOrder['mtnVerification']) ?? null,
    verifySms: (d.verifySms as DataOrder['verifySms']) ?? null,
    verifySmsPending: d.verifySmsPending === true,
    manualDelivery: (d.manualDelivery as { by: string; at: string; note: string } | null) ?? null,
    complaintOpen: d.complaintOpen === true,
    providerConfirmedNotReceived: d.providerConfirmedNotReceived === true,
    providerConfirmPending: d.providerConfirmPending === true,
    providerConfirmedAt: (d.providerConfirmedAt as string | null) ?? null,
    manualDeliveryDisputed: (d.manualDeliveryDisputed as { at: string; providerStatus: string } | null) ?? null,
    deliveryDisputeOpen: d.deliveryDisputeOpen === true,
    createdAt: String(d.createdAt ?? ''),
    updatedAt: String(d.updatedAt ?? ''),
  };
}

/** A stored order document as a DataOrder (for reads inside a transaction). */
export function parseOrderDoc(id: string, data: Record<string, unknown>): DataOrder {
  return parse(id, data);
}

export async function getOrder(env: Env, id: string): Promise<DataOrder | null> {
  const doc = await firestoreGetDoc(env, COLLECTION, id);
  return doc ? parse(doc.id, doc.data) : null;
}

export async function getOrderByReference(
  env: Env,
  providerReference: string,
): Promise<DataOrder | null> {
  const docs = await firestoreQuery(env, COLLECTION, [
    { field: 'providerReference', op: 'EQUAL', value: providerReference },
  ]);
  return docs.length > 0 ? parse(docs[0].id, docs[0].data) : null;
}

export async function createOrder(
  env: Env,
  order: Omit<DataOrder, 'id'>,
  orderId: string,
): Promise<DataOrder> {
  const doc = await firestoreCreateDoc(
    env,
    COLLECTION,
    { ...order },
    { docId: orderId },
  );
  return parse(doc.id, doc.data);
}

export async function updateOrder(
  env: Env,
  id: string,
  fields: Partial<Record<string, unknown>>,
): Promise<void> {
  await firestoreUpdateDoc(env, COLLECTION, id, {
    ...fields,
    updatedAt: new Date().toISOString(),
  });
}

export async function listOrdersForProject(
  env: Env,
  projectId: string,
  opts: { limit?: number; before?: string } = {},
): Promise<{ orders: DataOrder[]; nextCursor: string | null }> {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const filters: QueryFilter[] = [
    { field: 'projectId', op: 'EQUAL', value: projectId },
  ];
  if (opts.before) {
    filters.push({ field: 'createdAt', op: 'LESS_THAN', value: opts.before });
  }

  const docs = await firestoreQuery(env, COLLECTION, filters, {
    orderBy: { field: 'createdAt', direction: 'DESCENDING' },
    limit: limit + 1,
  });

  const hasMore = docs.length > limit;
  const page = hasMore ? docs.slice(0, limit) : docs;
  const nextCursor =
    hasMore && page.length > 0
      ? ((page[page.length - 1].data.createdAt as string) ?? null)
      : null;

  return {
    orders: page.map((d) => parse(d.id, d.data)),
    nextCursor,
  };
}

/**
 * Orders still in "processing" that haven't been updated recently — used
 * by the reconciliation cron to poll EliteData for a definitive status.
 * Requires composite index: dataOrders(orderStatus ASC, updatedAt ASC).
 */
/** Orders handed over to a fresh run, due now (single-field query, no composite index). */
export async function listOrdersToContinue(env: Env, limit: number): Promise<DataOrder[]> {
  const docs = await firestoreQuery(env, COLLECTION, [{ field: 'continueAt', op: 'LESS_THAN_OR_EQUAL', value: new Date().toISOString() }], {
    orderBy: { field: 'continueAt', direction: 'ASCENDING' },
    limit,
  });
  return docs.map((d) => parse(d.id, d.data));
}

/** Orders marked delivered on the customer's word that a provider later reported as failed. */
export async function listDisputedDeliveries(env: Env, limit: number): Promise<DataOrder[]> {
  const docs = await firestoreQuery(env, COLLECTION, [{ field: 'deliveryDisputeOpen', op: 'EQUAL', value: true }], { limit });
  return docs.map((d) => parse(d.id, d.data));
}

export async function listOrdersPendingReconciliation(
  env: Env,
  olderThanMinutes: number,
  limit: number,
  /** Page on from this updatedAt (exclusive). */
  after?: string,
): Promise<DataOrder[]> {
  const cutoff = new Date(Date.now() - olderThanMinutes * 60 * 1000).toISOString();
  const docs = await firestoreQuery(
    env,
    COLLECTION,
    [
      { field: 'orderStatus', op: 'EQUAL', value: 'processing' },
      { field: 'updatedAt', op: 'LESS_THAN', value: cutoff },
      ...(after ? [{ field: 'updatedAt', op: 'GREATER_THAN' as const, value: after }] : []),
    ],
    {
      orderBy: { field: 'updatedAt', direction: 'ASCENDING' },
      limit,
    },
  );
  return docs.map((d) => parse(d.id, d.data));
}
/**
 * Every project's orders, newest first (admin). Optional status filter.
 * Requires composite index: dataOrders(orderStatus ASC, createdAt DESC).
 */
/**
 * Paid orders whose refund failed at the gateway and still need someone to
 * act (refund again, or record a refund made outside the platform).
 * Single-field query (no extra index); newest first.
 */
export async function listRefundsNeedingAction(env: Env, limit = 100): Promise<DataOrder[]> {
  const docs = await firestoreQuery(env, COLLECTION, [{ field: 'orderStatus', op: 'EQUAL', value: 'failed' }], { limit: 300 });
  return docs
    .map((d) => parse(d.id, d.data))
    .filter((o) => o.paymentStatus === 'paid' && Boolean(o.refundError))
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
    .slice(0, limit);
}

export async function listAllOrders(
  env: Env,
  opts: { status?: DataOrderStatus; needsReview?: boolean; limit?: number; before?: string } = {},
): Promise<{ orders: DataOrder[]; nextCursor: string | null }> {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const filters: QueryFilter[] = [];
  if (opts.status) filters.push({ field: 'orderStatus', op: 'EQUAL', value: opts.status });
  if (opts.needsReview) filters.push({ field: 'needsReview', op: 'EQUAL', value: true });
  if (opts.before) filters.push({ field: 'createdAt', op: 'LESS_THAN', value: opts.before });
  const docs = await firestoreQuery(env, COLLECTION, filters, {
    orderBy: { field: 'createdAt', direction: 'DESCENDING' },
    limit: limit + 1,
  });
  const hasMore = docs.length > limit;
  const page = hasMore ? docs.slice(0, limit) : docs;
  return {
    orders: page.map((d) => parse(d.id, d.data)),
    nextCursor: hasMore && page.length > 0 ? String(page[page.length - 1].data.createdAt ?? '') || null : null,
  };
}

/** A project's orders created since `since` (newest first, capped). Index: projectId + createdAt. */
export async function listOrdersSince(env: Env, projectId: string, since: string, limit = 300): Promise<DataOrder[]> {
  const docs = await firestoreQuery(
    env,
    COLLECTION,
    [
      { field: 'projectId', op: 'EQUAL', value: projectId },
      { field: 'createdAt', op: 'GREATER_THAN_OR_EQUAL', value: since },
    ],
    { orderBy: { field: 'createdAt', direction: 'DESCENDING' }, limit },
  );
  return docs.map((d) => parse(d.id, d.data));
}

/** Orders for one provider order id (webhook lookup; single-field index). */
export async function getOrderByProviderOrderId(env: Env, providerOrderId: string): Promise<DataOrder | null> {
  const docs = await firestoreQuery(env, COLLECTION, [
    { field: 'providerOrderId', op: 'EQUAL', value: providerOrderId },
  ], { limit: 1 });
  return docs.length > 0 ? parse(docs[0].id, docs[0].data) : null;
}

/**
 * Recent orders to one number, newest first (order tracking).
 * Uses the recipientNumber + createdAt index; falls back to an unordered
 * equality query (sorted here) if the index isn't deployed yet.
 */
export async function listOrdersForRecipient(env: Env, recipientNumber: string, limit = 10): Promise<DataOrder[]> {
  try {
    const docs = await firestoreQuery(env, COLLECTION, [
      { field: 'recipientNumber', op: 'EQUAL', value: recipientNumber },
    ], { orderBy: { field: 'createdAt', direction: 'DESCENDING' }, limit });
    return docs.map((d) => parse(d.id, d.data));
  } catch (err) {
    console.warn('[dataOrders] recipient index missing, using fallback:', err instanceof Error ? err.message : err);
    const docs = await firestoreQuery(env, COLLECTION, [
      { field: 'recipientNumber', op: 'EQUAL', value: recipientNumber },
    ], { limit: 50 });
    return docs
      .map((d) => parse(d.id, d.data))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }
}

/** Orders on hold, oldest first (single-field query, sorted here). */
export async function listHeldOrders(env: Env, limit = 100): Promise<DataOrder[]> {
  const docs = await firestoreQuery(env, COLLECTION, [{ field: 'orderStatus', op: 'EQUAL', value: 'on_hold' }], { limit });
  return docs.map((d) => parse(d.id, d.data)).sort((a, b) => (a.heldAt ?? a.createdAt).localeCompare(b.heldAt ?? b.createdAt));
}

/** Paid orders waiting for MTN to approve the number, least recently checked first (single-field query, sorted here). */
export async function listAwaitingApproval(env: Env, limit = 50): Promise<DataOrder[]> {
  const docs = await firestoreQuery(env, COLLECTION, [{ field: 'orderStatus', op: 'EQUAL', value: 'awaiting_approval' }], { limit });
  return docs
    .map((d) => parse(d.id, d.data))
    .sort((a, b) => (a.approvalWait?.lastCheckAt ?? a.approvalWait?.startedAt ?? a.createdAt).localeCompare(b.approvalWait?.lastCheckAt ?? b.approvalWait?.startedAt ?? b.createdAt));
}
