/**
 * Settling "unknown" SMS from the provider's own export, and resending the
 * messages that were never sent.
 *
 * Used when a send's result could not be recorded (the provider's message IDs
 * were lost), so neither delivery reports nor reconciliation can resolve the
 * records. The admin uploads the provider's SMS history; each unknown record
 * of the batch is matched by phone number:
 *   - in the export as delivered/sent/pending → charged (it went out);
 *   - in the export as failed/rejected/expired → units returned;
 *   - not in the export → units returned, marked "never sent" (resendable).
 * Money moves in one transaction with fixed ledger IDs, so a batch can be
 * settled only once. A resend is an ordinary new send (charged normally)
 * of exactly the never-sent messages, once per batch.
 */
import { DomainError } from '../lib/domainError';
import { firestoreBatchWrite, type FirestoreWrite } from '../lib/firestore';
import { normalizePhone } from '../lib/phone';
import { getBatch, listRecordsForBatch, updateBatch } from '../repositories/sms';
import { applyLedgerEntries, ensureWallet } from './wallet';
import { notifyProject } from './notifications';
import { sendSmsBatch } from './sms';
import { getSegmentInfo, type SmsBatch, type SmsRecord } from '@profjero/shared';
import type { Env } from '../types/env';

export type ExportStatus = 'delivered' | 'sent' | 'failed';
export interface ExportRow {
  phone: string;
  status: string;
}

/** Provider wording → what it means for billing. */
export function classifyExportStatus(raw: string): ExportStatus | null {
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  if (/deliver(ed)?|delivrd|success/.test(s) && !/undeliver/.test(s)) return 'delivered';
  if (/undeliver|fail|reject|expire|invalid|blacklist|dnd|block|error|not ?sent/.test(s)) return 'failed';
  if (/sent|submit|pending|accept|queue|enroute|en route|processing|buffer/.test(s)) return 'sent';
  return null;
}

export interface SettlementLine {
  recordId: string;
  recipient: string;
  units: number;
  /** charge: it went out. return: Arkesel failed it. not_sent: not in the export. */
  outcome: 'charge' | 'return' | 'not_sent';
  exportStatus: string | null;
}

export interface SettlementPreview {
  batchId: string;
  projectId: string;
  senderId: string | null;
  unknownWithoutId: number;
  /** Unknown records that do have a provider ID: reconciliation resolves those, not this tool. */
  unknownWithId: number;
  lines: SettlementLine[];
  charged: number;
  returned: number;
  notSent: number;
  unitsCharged: number;
  unitsReturned: number;
  /** Export rows whose number isn't an unknown message of this batch. */
  unmatchedRows: number;
  unreadableRows: number;
  alreadySettled: boolean;
  /** Units held for these messages vs. what their text needs (units per message from its length). */
  unitCheck: {
    reservedForTheseMessages: number;
    expectedFromText: number;
    mismatched: { recordId: string; recipient: string; reserved: number; expected: number }[];
  };
  /** The customer's wallet now and after settling (reserved covers all their sends in progress). */
  wallet: { before: { available: number; reserved: number }; after: { available: number; reserved: number } } | null;
}

const MAX_RECORDS = 400; // one Firestore commit holds 500 writes

export async function previewSettlement(env: Env, batchId: string, rows: ExportRow[]): Promise<SettlementPreview> {
  const batch = await getBatch(env, batchId);
  if (!batch) throw new DomainError('Batch not found.', 404);
  const records = await listRecordsForBatch(env, batchId);
  const p = buildPreview(batch, records, rows);
  const w = await ensureWallet(env, batch.projectId);
  return { ...p, wallet: walletBeforeAfter(p, w) };
}

export function walletBeforeAfter(p: Pick<SettlementPreview, 'unitsCharged' | 'unitsReturned' | 'alreadySettled'>, w: { availableUnits: number; reservedUnits: number }): SettlementPreview['wallet'] {
  const before = { available: w.availableUnits, reserved: w.reservedUnits };
  if (p.alreadySettled) return { before, after: before };
  return { before, after: { available: w.availableUnits + p.unitsReturned, reserved: w.reservedUnits - p.unitsCharged - p.unitsReturned } };
}

export function buildPreview(batch: SmsBatch, records: SmsRecord[], rows: ExportRow[]): SettlementPreview {
  // Phone → statuses in the export (a number can appear more than once).
  const byPhone = new Map<string, ExportStatus[]>();
  let unreadable = 0;
  for (const row of rows) {
    const phone = normalizePhone(String(row.phone ?? ''));
    const st = classifyExportStatus(String(row.status ?? ''));
    if (!/^\d{9,15}$/.test(phone) || !st) {
      unreadable += 1;
      continue;
    }
    byPhone.set(phone, [...(byPhone.get(phone) ?? []), st]);
  }
  const unknown = records.filter((r) => r.status === 'unknown');
  const withoutId = unknown.filter((r) => !r.providerMessageId);
  if (withoutId.length > MAX_RECORDS) throw new DomainError(`This tool settles up to ${MAX_RECORDS} messages at a time.`, 400);
  const used = new Set<string>();
  const lines: SettlementLine[] = withoutId.map((r) => {
    const list = byPhone.get(r.recipient);
    // Each export row settles one message (the same number twice in a batch).
    const st = list?.shift();
    if (st) used.add(r.recipient);
    const outcome: SettlementLine['outcome'] = st === 'delivered' || st === 'sent' ? 'charge' : st === 'failed' ? 'return' : 'not_sent';
    // Money follows what was actually held for the message.
    return { recordId: r.id, recipient: r.recipient, units: r.unitsReserved, outcome, exportStatus: st ?? null };
  });
  const mismatched = withoutId
    .map((r) => ({ recordId: r.id, recipient: r.recipient, reserved: r.unitsReserved, expected: getSegmentInfo(r.message).segmentCount }))
    .filter((m) => m.reserved !== m.expected);
  let unmatched = 0;
  for (const [, rest] of byPhone) unmatched += rest.length;
  const sum = (o: SettlementLine['outcome'][]) => lines.filter((l) => o.includes(l.outcome));
  return {
    batchId: batch.id,
    projectId: batch.projectId,
    senderId: batch.senderId,
    unknownWithoutId: withoutId.length,
    unknownWithId: unknown.length - withoutId.length,
    lines,
    charged: sum(['charge']).length,
    returned: sum(['return']).length,
    notSent: sum(['not_sent']).length,
    unitsCharged: sum(['charge']).reduce((s, l) => s + l.units, 0),
    unitsReturned: sum(['return', 'not_sent']).reduce((s, l) => s + l.units, 0),
    unmatchedRows: unmatched,
    unreadableRows: unreadable,
    alreadySettled: !!batch.settlement,
    unitCheck: {
      reservedForTheseMessages: withoutId.reduce((s, r) => s + r.unitsReserved, 0),
      expectedFromText: withoutId.reduce((s, r) => s + getSegmentInfo(r.message).segmentCount, 0),
      mismatched,
    },
    wallet: null,
  };
}

export async function applySettlement(env: Env, batchId: string, rows: ExportRow[], actor: string): Promise<SettlementPreview> {
  const batch = await getBatch(env, batchId);
  if (!batch) throw new DomainError('Batch not found.', 404);
  if (batch.settlement) throw new DomainError('This batch was already settled.', 409);
  const records = await listRecordsForBatch(env, batchId);
  const p = buildPreview(batch, records, rows);
  if (p.lines.length === 0) throw new DomainError('No unknown messages without a provider ID in this batch.', 400);
  if (rows.length > 0 && p.charged + p.returned === 0) {
    // Nothing in the file matched: almost certainly the wrong export.
    throw new DomainError('None of the numbers in the file match this batch. Check you exported the right time and Sender ID.', 400);
  }

  const now = new Date().toISOString();
  const writes: FirestoreWrite[] = p.lines.map((l) => {
    const fields: Record<string, unknown> =
      l.outcome === 'charge'
        ? { status: l.exportStatus === 'delivered' ? 'delivered' : 'submitted', unitsCharged: l.units, providerError: null }
        : l.outcome === 'return'
          ? { status: 'failed', unitsReleased: l.units, providerError: `Not delivered (provider report: ${l.exportStatus})` }
          : { status: 'failed', unitsReleased: l.units, providerError: 'Not sent: stopped before reaching the network.', notSent: true };
    fields.settledBy = 'provider_export';
    fields.updatedAt = now;
    return { path: `smsRecords/${l.recordId}`, fields, updateFieldPaths: Object.keys(fields), precondition: { exists: true } };
  });
  const entries = [];
  if (p.unitsCharged > 0) {
    entries.push({ txnId: `settle__${batchId}__confirm`, type: 'confirm' as const, availableDelta: 0, reservedDelta: -p.unitsCharged, batchId, description: `Sent ${p.charged} message(s) (confirmed from the provider's report)`, createdBy: actor });
  }
  if (p.unitsReturned > 0) {
    entries.push({ txnId: `settle__${batchId}__release`, type: 'release' as const, availableDelta: p.unitsReturned, reservedDelta: -p.unitsReturned, batchId, description: `Returned units for ${p.returned + p.notSent} message(s) that were not delivered or not sent`, createdBy: actor });
  }
  const settlement = { at: now, by: actor, charged: p.charged, returned: p.returned, notSent: p.notSent, unitsCharged: p.unitsCharged, unitsReturned: p.unitsReturned };
  // The batch's settlement marker is written in the same transaction: a second settle can't apply.
  writes.push({ path: `smsBatches/${batchId}`, fields: { settlement, updatedAt: now }, updateFieldPaths: ['settlement', 'updatedAt'], precondition: { exists: true } });
  try {
    await applyLedgerEntries(env, { projectId: batch.projectId, entries, extraWrites: writes });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('ALREADY_EXISTS') || msg.includes('(409)')) throw new DomainError('This batch was already settled.', 409);
    throw err;
  }

  // Recount the batch from its records.
  const after = await listRecordsForBatch(env, batchId);
  const n = (f: (r: SmsRecord) => boolean) => after.filter(f).length;
  const submittedCount = n((r) => r.status === 'submitted' || r.status === 'delivered');
  const failedCount = n((r) => r.status === 'failed');
  const unknownCount = n((r) => r.status === 'unknown');
  await updateBatch(env, batchId, {
    status: failedCount === 0 && unknownCount === 0 ? 'completed' : submittedCount === 0 && unknownCount === 0 ? 'failed' : 'partial',
    submittedCount,
    failedCount,
    unknownCount,
    deliveredCount: n((r) => r.status === 'delivered'),
    totalUnitsCharged: after.reduce((s, r) => s + r.unitsCharged, 0),
    totalUnitsReleased: after.reduce((s, r) => s + r.unitsReleased, 0),
    leaseUntil: null,
    completedAt: batch.completedAt ?? now,
  });

  if (p.returned + p.notSent > 0) {
    await notifyProject(env, {
      projectId: batch.projectId,
      id: `sms_settled__${batchId}`,
      type: 'sms',
      severity: 'warning',
      title: p.notSent > 0 ? `${p.notSent} message${p.notSent === 1 ? ' was' : 's were'} not sent` : `${p.returned} message${p.returned === 1 ? ' was' : 's were'} not delivered`,
      body:
        `We checked your send from Sender ID "${batch.senderId}" with our SMS provider: ${p.charged} went out` +
        (p.returned ? `, ${p.returned} could not be delivered` : '') +
        (p.notSent ? `, and ${p.notSent} never left because of a fault on our side` : '') +
        `. The units for those ${p.returned + p.notSent} are back in your wallet.` +
        (p.notSent ? ' You can resend the ones that were never sent from Message History.' : ''),
      link: `/messaging/history/${encodeURIComponent(batchId)}`,
    });
  }
  console.log(`[sms settle] ${batchId}: charged=${p.charged} returned=${p.returned} notSent=${p.notSent} by ${actor}`);
  return { ...p, alreadySettled: true };
}

export interface ResendList {
  batchId: string;
  senderId: string | null;
  /** Never sent and not yet resent. */
  pending: { recordId: string; recipient: string; message: string; units: number }[];
  /** Already resent, with the new batch. */
  resent: { recipient: string; resentBatchId: string }[];
  /** The resend batch, once made. */
  resendBatchId: string | null;
  /** Sent through the customer's API key: the customer resends from their own system (or asks us). */
  viaApi: boolean;
}

export function resendBatchIdFor(batchId: string): string {
  return `${batchId}__resend`;
}

export async function getResendList(env: Env, batchId: string, projectId?: string): Promise<ResendList> {
  const batch = await getBatch(env, batchId);
  if (!batch || (projectId && batch.projectId !== projectId)) throw new DomainError('Batch not found.', 404);
  const records = await listRecordsForBatch(env, batchId);
  return toResendList(batch, records);
}

function toResendList(batch: SmsBatch, records: SmsRecord[]): ResendList {
  const never = records.filter((r) => r.notSent);
  return {
    batchId: batch.id,
    senderId: batch.senderId,
    pending: never.filter((r) => !r.resentBatchId).map((r) => ({ recordId: r.id, recipient: r.recipient, message: r.message, units: r.unitsPerMessage })),
    resent: never.filter((r) => r.resentBatchId).map((r) => ({ recipient: r.recipient, resentBatchId: r.resentBatchId as string })),
    resendBatchId: never.find((r) => r.resentBatchId)?.resentBatchId ?? null,
    viaApi: !!batch.apiKeyId,
  };
}

/**
 * Resend exactly the never-sent messages of a batch, once, as a new send
 * charged normally. The new batch's ID is fixed per original batch, so a
 * second click (or a second person) replays the same send instead of
 * sending again.
 */
export async function resendUnsent(
  env: Env,
  batchId: string,
  opts: {
    projectId?: string;
    actor: string;
    background?: (p: Promise<unknown>) => void;
    /** The customer asked (one-tap resend). Not allowed for sends made through their API. */
    byCustomer?: boolean;
    /** Admin only: credit the units first, so the resend costs the customer nothing. */
    free?: boolean;
  },
): Promise<{ batch: SmsBatch; count: number; replayed: boolean; freeUnits: number }> {
  const batch = await getBatch(env, batchId);
  if (!batch || (opts.projectId && batch.projectId !== opts.projectId)) throw new DomainError('Batch not found.', 404);
  if (opts.byCustomer && batch.apiKeyId) {
    throw new DomainError('This send came through your API. Resend from your own system, or contact support and we will resend for you.', 403);
  }
  if (opts.byCustomer && opts.free) throw new DomainError('Not allowed.', 403);
  const records = await listRecordsForBatch(env, batchId);
  const list = toResendList(batch, records);
  const newId = resendBatchIdFor(batchId);
  if (list.pending.length === 0) {
    const existing = await getBatch(env, newId);
    if (existing) return { batch: existing, count: 0, replayed: true, freeUnits: 0 };
    throw new DomainError('There are no unsent messages to resend in this batch.', 400);
  }
  // A number can't be resent twice inside one send: keep the first.
  const seen = new Set<string>();
  const items = list.pending.filter((p) => (seen.has(p.recipient) ? false : (seen.add(p.recipient), true)));
  const texts = new Set(items.map((i) => i.message));
  const personalized = texts.size > 1 ? new Map(items.map((i) => [i.recipient, i.message])) : undefined;
  // Check the balance first: a send that can't reserve its units would leave
  // an empty batch under this fixed ID and block the resend after a top-up.
  const { getSegmentInfo } = await import('@profjero/shared');
  const need = items.reduce((s, i) => s + getSegmentInfo(i.message).segmentCount, 0);
  const already = await getBatch(env, newId);
  let freeUnits = 0;
  if (opts.free && !already) {
    // Goodwill: credit exactly what the resend needs, once (fixed ledger ID), then send as usual.
    try {
      await applyLedgerEntries(env, {
        projectId: batch.projectId,
        entries: [{ txnId: `goodwill__${newId}`, type: 'manual_credit' as const, availableDelta: need, reservedDelta: 0, batchId, description: `Free of charge (goodwill): resend of ${items.length} never-sent message(s)`, createdBy: opts.actor }],
      });
      freeUnits = need;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!(msg.includes('ALREADY_EXISTS') || msg.includes('(409)'))) throw err; // credited on an earlier attempt
    }
  }
  const wallet = await ensureWallet(env, batch.projectId);
  if (!already && wallet.availableUnits < need) {
    throw new DomainError(`Resending needs ${need} unit${need === 1 ? '' : 's'}; the wallet has ${wallet.availableUnits}. Top up and try again.`, 402);
  }
  const res = await sendSmsBatch(
    env,
    {
      projectId: batch.projectId,
      apiKeyId: null,
      senderId: batch.senderId,
      message: personalized ? batch.message : items[0].message,
      recipients: items.map((i) => i.recipient),
      personalized,
      idempotencyKey: newId,
      actor: opts.actor,
    },
    { background: opts.background },
  );
  if (res.batch.status === 'queued') {
    // Created but no units reserved (e.g. the wallet ran short): nothing was sent.
    throw new DomainError('Not enough units to resend these messages. Top up and try again.', 402);
  }
  // Mark the originals (duplicates of a number included) so nobody resends them again.
  const now = new Date().toISOString();
  await firestoreBatchWrite(env, [
    ...list.pending.map<FirestoreWrite>((i) => ({ path: `smsRecords/${i.recordId}`, fields: { resentBatchId: newId, updatedAt: now }, updateFieldPaths: ['resentBatchId', 'updatedAt'], precondition: { exists: true } })),
    { path: `smsBatches/${newId}`, fields: { resendOf: batchId }, updateFieldPaths: ['resendOf'], precondition: { exists: true } },
  ]);
  return { batch: res.batch, count: items.length, replayed: res.replayed, freeUnits };
}
