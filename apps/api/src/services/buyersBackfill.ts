/**
 * One-time backfill: put existing members on the customer list with their
 * past purchase history. It NEVER sets consent: everyone starts with
 * offers off until they say yes themselves.
 *
 * Orders that already carry a `marketing` field were counted when they
 * were paid, so they are skipped. Each member is done once (`backfilledAt`).
 *
 * The dry run (GET) only counts, so the owner can see the reads first.
 */
import {
  firestoreBatchGet,
  firestoreCount,
  firestoreQuery,
  runTransaction,
  type FirestoreWrite,
} from '../lib/firestore';
import { BUYERS, memberBuyerId, ownPhone, realEmail } from './buyers';
import type { Env } from '../types/env';

const SOURCES = [
  { collection: 'dataOrders', service: 'data', status: 'paymentStatus', paid: 'paid', svc: 'svcData', amount: (d: Record<string, unknown>) => Number(d.amountPesewas ?? Math.round(Number(d.sellPriceGhs ?? 0) * 100)), at: 'paymentConfirmedAt' },
  { collection: 'checkerOrders', service: 'checkers', status: 'paymentStatus', paid: 'paid', svc: 'svcCheckers', amount: (d: Record<string, unknown>) => Number(d.amountPesewas ?? 0), at: 'paymentConfirmedAt' },
  { collection: 'payments', service: 'sms', status: 'status', paid: 'success', svc: 'svcSms', amount: (d: Record<string, unknown>) => Number(d.amountPesewas ?? 0), at: 'paidAt' },
] as const;

const GUEST_PROJECTS = new Set(['guest', '']);
const MAX_DOCS = 5000;

export interface BackfillReport {
  dryRun: boolean;
  members: number;
  paidOrders: { data: number; checkers: number; sms: number };
  /** Document reads this run uses (or would use). */
  reads: number;
  /** Members updated (run only). */
  updated?: number;
  skippedAlreadyDone?: number;
}

export async function backfillMemberHistory(env: Env, opts: { dryRun: boolean }): Promise<BackfillReport> {
  const [members, data, checkers, sms] = await Promise.all([
    firestoreCount(env, 'customers', []),
    ...SOURCES.map((s) => firestoreCount(env, s.collection, [{ field: s.status, op: 'EQUAL', value: s.paid }])),
  ]);
  const paidOrders = { data, checkers, sms };
  // Members + their orders + one buyer doc per member (counts themselves cost ~1 read each).
  const reads = members * 2 + data + checkers + sms + 4;
  if (opts.dryRun) return { dryRun: true, members, paidOrders, reads };
  if (members > MAX_DOCS || data > MAX_DOCS || checkers > MAX_DOCS || sms > MAX_DOCS) {
    throw new Error('Too many records for a one-time run. Ask for a batched backfill.');
  }

  const customerDocs = await firestoreQuery(env, 'customers', [], { limit: MAX_DOCS });
  const people = new Map<string, { name: string | null; phone: string | null; email: string | null }>();
  for (const d of customerDocs) {
    const projectId = d.data.projectId as string | undefined;
    if (!projectId || GUEST_PROJECTS.has(projectId)) continue;
    people.set(projectId, {
      name: ((d.data.organisationName as string) || (d.data.displayName as string)) ?? null,
      phone: ownPhone(d.data.phone as string | null),
      email: realEmail(d.data.email as string | null),
    });
  }

  type Hist = { orders: number; paid: number; last: string; svc: Set<string> };
  const hist = new Map<string, Hist>();
  for (const s of SOURCES) {
    const docs = await firestoreQuery(env, s.collection, [{ field: s.status, op: 'EQUAL', value: s.paid }], { limit: MAX_DOCS });
    for (const d of docs) {
      const projectId = String(d.data.projectId ?? '');
      if (!people.has(projectId) || d.data.guest === true) continue;
      if (d.data.marketing) continue; // already counted when paid
      const h = hist.get(projectId) ?? { orders: 0, paid: 0, last: '', svc: new Set<string>() };
      h.orders++;
      h.paid += Math.max(0, Math.round(s.amount(d.data)));
      const at = String(d.data[s.at] ?? d.data.createdAt ?? '');
      if (at > h.last) h.last = at;
      h.svc.add(s.svc);
      hist.set(projectId, h);
    }
  }

  const ids = [...people.keys()];
  const existing = new Map<string, Record<string, unknown>>();
  for (let i = 0; i < ids.length; i += 300) {
    for (const d of await firestoreBatchGet(env, BUYERS, ids.slice(i, i + 300).map(memberBuyerId))) existing.set(d.id, d.data);
  }

  const now = new Date().toISOString();
  const writes: FirestoreWrite[] = [];
  let skipped = 0;
  for (const [projectId, who] of people) {
    const id = memberBuyerId(projectId);
    const cur = existing.get(id);
    if (cur?.backfilledAt) { skipped++; continue; }
    const h = hist.get(projectId);
    const fields: Record<string, unknown> = { kind: 'member', projectId, backfilledAt: now, updatedAt: now };
    if (!cur?.name && who.name) fields.name = who.name;
    if (!cur?.phone && who.phone) fields.phone = who.phone;
    if (!cur?.email && who.email) fields.email = who.email;
    const curLast = (cur?.lastPurchaseAt as string) || '';
    const last = h && h.last > curLast ? h.last : curLast;
    fields.lastPurchaseAt = last;
    for (const svc of h?.svc ?? []) fields[svc] = true;
    writes.push({
      path: `${BUYERS}/${id}`,
      fields,
      updateFieldPaths: Object.keys(fields),
      ...(h ? { increments: { orders: h.orders, totalPaidPesewas: h.paid } } : {}),
      minimums: { firstSeenMs: h?.last ? Date.parse(h.last) || Date.now() : Date.now() },
    });
  }
  for (let i = 0; i < writes.length; i += 400) {
    const chunk = writes.slice(i, i + 400);
    await runTransaction(env, async (txn) => { for (const w of chunk) txn.write(w); });
  }
  console.log(`[customers] backfill members=${people.size} updated=${writes.length} skipped=${skipped}`);
  return { dryRun: false, members, paidOrders, reads, updated: writes.length, skippedAlreadyDone: skipped };
}
