import { DATA_PROVIDER_NAMES, displayOrderRef, type AdminComplaint, type ComplaintMessage, type ComplaintOutcome, type ComplaintStatus, type ComplaintView, type CreateComplaintInput, type CustomerComplaint, type DataOrder, type DataProviderId } from '@profjero/shared';
import { firestoreCreateDoc, firestoreGetDoc, firestoreQuery, firestoreUpdateDoc, type FirestoreDoc } from '../lib/firestore';
import { DomainError } from '../lib/domainError';
import { subrequestsLeft } from '../lib/subrequests';
import { dataPlugGetComplaint, dataPlugRespondComplaint, dataPlugSubmitComplaint, type DataPlugComplaint, type DataPlugComplaintResult } from '../providers/data/dataplug';
import { orderMartListReports, orderMartReportNotReceived, type OrderMartReport } from '../providers/data/ordermart';
import { getOrder, updateOrder } from '../repositories/dataOrders';
import { notifyAdmins } from './adminNotify';
import { resetAlertsCache } from './alerts';
import { emailAddress, notifyProject } from './notifications';
import { getSettings } from './settings';
import type { Env } from '../types/env';

/**
 * "Report a problem" on a delivered data order.
 *
 * One complaint per order (the document id is the order id). Where the
 * provider has an API for it, the report goes straight to them:
 *  - DataPlug: Complaints API, with our short reference as external_reference;
 *    updates arrive by the complaint.updated webhook, plus a check every 6 h.
 *  - OrderMart: "not received" report on the order; its report status comes
 *    with order webhooks and an hourly GET /reports while any is open.
 *  - EliteDataGH (no API): handled by hand in admin.
 *
 * Nothing is refunded to the customer automatically. When the provider
 * confirms the data didn't arrive and refunds us, the order moves to
 * Refunds needing action for the admin to refund or replace.
 */

const COLLECTION = 'dataComplaints';
/** OrderMart accepts reports up to 3 days after delivery. */
const PROVIDER_WINDOW_DAYS: Partial<Record<DataProviderId, number>> = { ordermart: 3 };
const DATAPLUG_CHECK_MS = 6 * 3600_000;
const ORDERMART_CHECK_MS = 55 * 60_000;
const MAX_MESSAGES = 60;

export interface StoredComplaint {
  orderId: string;
  ref: string | null;
  projectId: string;
  guest: boolean;
  customerEmail: string | null;
  provider: DataProviderId | null;
  providerOrderId: string | null;
  status: ComplaintStatus;
  open: boolean;
  issue: CustomerComplaint['issue'];
  details: string;
  owing: { airtime: boolean; bundle: boolean; momo: boolean };
  messages: ComplaintMessage[];
  outcome: ComplaintOutcome | null;
  outcomeText: string | null;
  providerComplaintId: string | null;
  providerStatus: string | null;
  /** Sending to the provider failed for a passing reason: the hourly job tries again. */
  submitPending: boolean;
  submitTries: number;
  manual: boolean;
  manualReason: string | null;
  providerError: string | null;
  evidence: Array<{ url: string; at: string | null }>;
  notes: Array<{ by: string; note: string; at: string }>;
  /** The customer wrote and our team hasn't answered yet (no provider question pending). */
  awaitingTeam: boolean;
  createdAt: string;
  updatedAt: string;
  lastProviderUpdateAt: string | null;
  lastCheckedAt: string | null;
  alertedAt: string | null;
  resolvedAt: string | null;
  createdBy: string;
}

const now = () => new Date().toISOString();

function parse(doc: FirestoreDoc): StoredComplaint {
  const d = doc.data as Partial<StoredComplaint>;
  return {
    orderId: String(d.orderId ?? doc.id),
    ref: d.ref ?? null,
    projectId: String(d.projectId ?? ''),
    guest: d.guest === true,
    customerEmail: d.customerEmail ?? null,
    provider: (d.provider as DataProviderId | null) ?? null,
    providerOrderId: d.providerOrderId ?? null,
    status: (d.status as ComplaintStatus) ?? 'received',
    open: d.open !== false,
    issue: d.issue ?? 'not_received',
    details: String(d.details ?? ''),
    owing: { airtime: d.owing?.airtime === true, bundle: d.owing?.bundle === true, momo: d.owing?.momo === true },
    messages: Array.isArray(d.messages) ? d.messages : [],
    outcome: d.outcome ?? null,
    outcomeText: d.outcomeText ?? null,
    providerComplaintId: d.providerComplaintId ?? null,
    providerStatus: d.providerStatus ?? null,
    submitPending: d.submitPending === true,
    submitTries: Number(d.submitTries ?? 0),
    manual: d.manual === true,
    manualReason: d.manualReason ?? null,
    providerError: d.providerError ?? null,
    evidence: Array.isArray(d.evidence) ? d.evidence : [],
    notes: Array.isArray(d.notes) ? d.notes : [],
    awaitingTeam: d.awaitingTeam === true,
    createdAt: String(d.createdAt ?? ''),
    updatedAt: String(d.updatedAt ?? d.createdAt ?? ''),
    lastProviderUpdateAt: d.lastProviderUpdateAt ?? null,
    lastCheckedAt: d.lastCheckedAt ?? null,
    alertedAt: d.alertedAt ?? null,
    resolvedAt: d.resolvedAt ?? null,
    createdBy: String(d.createdBy ?? 'customer'),
  };
}

export async function getComplaint(env: Env, orderId: string): Promise<StoredComplaint | null> {
  const doc = await firestoreGetDoc(env, COLLECTION, orderId);
  return doc ? parse(doc) : null;
}

async function save(env: Env, c: StoredComplaint, fields: Partial<StoredComplaint>): Promise<StoredComplaint> {
  const next = { ...c, ...fields, updatedAt: now() };
  if (next.messages.length > MAX_MESSAGES) next.messages = next.messages.slice(-MAX_MESSAGES);
  next.open = next.status !== 'resolved';
  await firestoreUpdateDoc(env, COLLECTION, c.orderId, { ...fields, messages: next.messages, open: next.open, updatedAt: next.updatedAt });
  resetAlertsCache();
  return next;
}

// ─────────────────────────────────────────────────────────────────────
// What the customer sees
// ─────────────────────────────────────────────────────────────────────

const OUTCOME_TEXT: Record<ComplaintOutcome, string> = {
  provider_refunded: 'We confirmed the data did not arrive. Our team will refund you or send the data again, and we’ll let you know.',
  confirmed_sent: 'The network confirms the data was delivered to this number. If you still can’t see it, contact our support with your order reference.',
  resent: 'It was not delivered at first, and it has now been sent to the number.',
  closed: 'This report is closed.',
};

export function toCustomerComplaint(c: StoredComplaint): CustomerComplaint {
  return {
    orderId: c.orderId,
    status: c.status,
    issue: c.issue,
    details: c.details,
    messages: c.messages.map((m) => ({ id: m.id, from: m.from, message: m.message, at: m.at, ...(m.needsResponse ? { needsResponse: true } : {}) })),
    outcome: c.outcome,
    outcomeText: c.outcomeText,
    canReply: c.status !== 'resolved',
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
  };
}

/** When a delivered order can be reported, and until when. */
export function reportWindow(order: DataOrder, windowDays: number): { canReport: boolean; until: string | null; reason: string | null } {
  if (order.orderStatus !== 'delivered') return { canReport: false, until: null, reason: 'You can report a problem once the order shows as delivered.' };
  const deliveredAt = Date.parse(order.completedAt ?? order.updatedAt ?? order.createdAt);
  const providerDays = order.provider ? PROVIDER_WINDOW_DAYS[order.provider] : undefined;
  const days = Math.min(windowDays, providerDays ?? windowDays);
  const until = deliveredAt + days * 86_400_000;
  if (!Number.isFinite(until) || Date.now() > until) {
    return { canReport: false, until: null, reason: `Problems can be reported up to ${days} day${days === 1 ? '' : 's'} after delivery. Please contact our support with your order reference.` };
  }
  return { canReport: true, until: new Date(until).toISOString(), reason: null };
}

export async function complaintViewFor(env: Env, order: DataOrder): Promise<ComplaintView> {
  const c = await getComplaint(env, order.id);
  if (c) return { complaint: toCustomerComplaint(c), canReport: false, reportUntil: null, reason: null };
  const { dataRouting } = await getSettings(env);
  const w = reportWindow(order, dataRouting.complaintWindowDays);
  return { complaint: null, canReport: w.canReport, reportUntil: w.until, reason: w.reason };
}

// ─────────────────────────────────────────────────────────────────────
// Opening a complaint
// ─────────────────────────────────────────────────────────────────────

const ISSUE_WORDS: Record<CustomerComplaint['issue'], string> = { not_received: 'Not received', partial: 'Received less than ordered', other: 'Something else' };

export async function openComplaint(env: Env, order: DataOrder, input: CreateComplaintInput, createdBy: string): Promise<StoredComplaint> {
  const existing = await getComplaint(env, order.id);
  if (existing) return existing;
  const { dataRouting } = await getSettings(env);
  const w = reportWindow(order, dataRouting.complaintWindowDays);
  if (!w.canReport) throw new DomainError(w.reason ?? 'This order can’t be reported.', 409);
  const at = now();
  const c: StoredComplaint = {
    orderId: order.id,
    ref: order.ref ?? null,
    projectId: order.projectId,
    guest: order.guest === true,
    customerEmail: order.customerEmail ?? null,
    provider: order.provider ?? null,
    providerOrderId: order.providerOrderId ?? null,
    status: 'received',
    open: true,
    issue: input.issue,
    details: input.details.trim(),
    owing: { airtime: input.owingAirtime, bundle: input.owingBundle, momo: input.owingMomo },
    messages: [],
    outcome: null,
    outcomeText: null,
    providerComplaintId: null,
    providerStatus: null,
    submitPending: false,
    submitTries: 0,
    manual: false,
    manualReason: null,
    providerError: null,
    evidence: [],
    notes: [],
    awaitingTeam: false,
    createdAt: at,
    updatedAt: at,
    lastProviderUpdateAt: null,
    lastCheckedAt: null,
    alertedAt: null,
    resolvedAt: null,
    createdBy,
  };
  try {
    await firestoreCreateDoc(env, COLLECTION, c as unknown as Record<string, unknown>, { docId: order.id });
  } catch (err) {
    // Two taps at once: the first one wins, the second gets the same complaint.
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('409') || msg.includes('ALREADY_EXISTS')) {
      const again = await getComplaint(env, order.id);
      if (again) return again;
    }
    throw err;
  }
  await updateOrder(env, order.id, { complaintOpen: true }).catch(() => undefined);
  const sent = await submitToProvider(env, c, order);
  const ref = displayOrderRef(order);
  await notifyAdmins(
    env,
    'emailOnIncidents',
    `Problem reported on ${ref}`,
    `A customer reported "${ISSUE_WORDS[c.issue]}" on ${ref} (${order.bundleLabel}, ${order.provider ? DATA_PROVIDER_NAMES[order.provider] : 'no provider'}).\n\n`
      + (sent.manual ? `It needs handling by hand: ${sent.manualReason}` : sent.submitPending ? 'Sending it to the provider failed for now; it is retried hourly.' : 'It was sent to the provider. Replies show in Data orders → Complaints.'),
    { push: 'stuckOrders', link: '/providers/data/complaints' },
  ).catch(() => undefined);
  return sent;
}

/** Codes that mean the provider won't take this complaint: handle it by hand. */
const FINAL_REFUSALS = new Set(['ORDER_NOT_DELIVERED', 'ORDER_REFUNDED', 'ORDER_NOT_FOUND', 'REFERENCE_IN_USE', 'NOT_REPORTABLE', 'REPORT_TOO_LATE', 'NOT_FOUND', 'VALIDATION_ERROR']);

async function submitToProvider(env: Env, c: StoredComplaint, order: DataOrder): Promise<StoredComplaint> {
  const tries = c.submitTries + 1;
  const manual = (reason: string, providerError: string | null = null) =>
    save(env, c, { manual: true, manualReason: reason, providerError, submitPending: false, submitTries: tries, status: 'checking' });
  const providerName = c.provider ? DATA_PROVIDER_NAMES[c.provider] : 'the provider';
  if (!c.provider || c.provider === 'elitedata') {
    return manual(`${providerName} has no complaints API. Send the order details to their support and record the outcome here.`);
  }
  if (!c.providerOrderId) return manual(`We don't have ${providerName}'s order ID for this order, so it can't be reported through their API.`);
  if (c.provider === 'dataplug') {
    if (!env.DATAPLUG_API_KEY) return manual('The DataPlug key is not set, so the report could not be sent.');
    let r = await dataPlugSubmitComplaint(env, {
      orderId: c.providerOrderId,
      details: c.details,
      issue: c.issue,
      owingAirtime: c.owing.airtime,
      owingBundle: c.owing.bundle,
      owingMomo: c.owing.momo,
      externalReference: c.ref ?? c.orderId,
    });
    // Reported before (for example from DataPlug's dashboard): pick that complaint up.
    if (!r.ok && r.code === 'ALREADY_REPORTED') {
      const found = await lookupDataPlugByReference(env, c.ref ?? c.orderId);
      if (found) r = found;
    }
    if (r.ok) return applyDataPlugComplaint(env, { ...c, submitTries: tries, submitPending: false }, r.complaint, { quiet: true });
    if (FINAL_REFUSALS.has(r.code) || r.code === 'ALREADY_REPORTED') return manual(`DataPlug did not accept the report (${r.code}): ${r.message}`, r.code);
    return save(env, c, { submitPending: tries < 6, submitTries: tries, providerError: `${r.code}: ${r.message}`.slice(0, 300), ...(tries >= 6 ? { manual: true, manualReason: 'DataPlug could not be reached after several tries. Report it from their dashboard.' } : {}) });
  }
  if (c.provider === 'ordermart') {
    if (!env.ORDERMART_API_KEY) return manual('The OrderMart key is not set, so the report could not be sent.');
    const note = `${ISSUE_WORDS[c.issue]}: ${c.details}`.slice(0, 500);
    const r = await orderMartReportNotReceived(env, c.providerOrderId, note);
    if (r.ok) return applyOrderMartReport(env, { ...c, submitTries: tries, submitPending: false }, order, r.report, { quiet: true });
    if (FINAL_REFUSALS.has(r.code) || (r.status !== null && r.status >= 400 && r.status < 500 && r.status !== 429)) {
      return manual(`OrderMart did not accept the report (${r.code}): ${r.message}`, r.code);
    }
    return save(env, c, { submitPending: tries < 6, submitTries: tries, providerError: `${r.code}: ${r.message}`.slice(0, 300), ...(tries >= 6 ? { manual: true, manualReason: 'OrderMart could not be reached after several tries. Report it from their dashboard.' } : {}) });
  }
  return manual(`${providerName} has no complaints API.`);
}

async function lookupDataPlugByReference(env: Env, ref: string): Promise<DataPlugComplaintResult | null> {
  const { dataPlugGetComplaintByReference } = await import('../providers/data/dataplug');
  const r = await dataPlugGetComplaintByReference(env, ref);
  return r.ok ? r : null;
}

// ─────────────────────────────────────────────────────────────────────
// Provider updates
// ─────────────────────────────────────────────────────────────────────

/** Merge DataPlug's replies into our messages (our own messages are kept). */
function mergeDataPlugReplies(messages: ComplaintMessage[], dp: DataPlugComplaint): ComplaintMessage[] {
  const own = messages.filter((m) => !m.id.startsWith('dp:'));
  const theirs: ComplaintMessage[] = [];
  for (const r of dp.replies) {
    theirs.push({ id: `dp:${r.id}`, from: 'support', message: r.message.slice(0, 1000), at: r.at, ...(r.needsResponse && !r.response ? { needsResponse: true } : {}) });
    if (r.response) theirs.push({ id: `dp:${r.id}:r`, from: 'you', message: r.response.slice(0, 1000), at: r.at });
  }
  // A reply we sent through DataPlug comes back as its your_response: drop our local copy of it.
  const answered = new Set(theirs.filter((m) => m.id.endsWith(':r')).map((m) => m.message.trim()));
  return [...own.filter((m) => !(m.id.startsWith('r:') && answered.has(m.message.trim()))), ...theirs].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}

async function applyDataPlugComplaint(env: Env, c: StoredComplaint, dp: DataPlugComplaint, opts: { quiet?: boolean } = {}): Promise<StoredComplaint> {
  const messages = mergeDataPlugReplies(c.messages, dp);
  const question = dp.replies.some((r) => r.needsResponse && !r.response);
  let status: ComplaintStatus = dp.status === 'resolved' ? 'resolved' : question ? 'needs_reply' : dp.status === 'in_progress' ? 'checking' : 'received';
  // A provider refund decided elsewhere keeps the complaint resolved.
  if (c.outcome === 'provider_refunded') status = 'resolved';
  const lastSupport = [...dp.replies].reverse().find((r) => r.message)?.message ?? null;
  const at = now();
  const fields: Partial<StoredComplaint> = {
    providerComplaintId: dp.complaintId,
    providerStatus: dp.status,
    messages,
    evidence: dp.evidence.slice(0, 20),
    status,
    lastCheckedAt: at,
    submitPending: false,
    submitTries: c.submitTries,
  };
  const changed = status !== c.status || messages.length !== c.messages.length || dp.status !== c.providerStatus;
  if (changed) fields.lastProviderUpdateAt = at;
  if (status === 'resolved' && c.status !== 'resolved' && c.outcome !== 'provider_refunded') {
    fields.outcome = 'closed';
    fields.outcomeText = lastSupport ? `Support’s answer: ${lastSupport.slice(0, 400)}` : OUTCOME_TEXT.closed;
    fields.resolvedAt = at;
  }
  const next = await save(env, c, fields);
  if (changed && !opts.quiet) await tellCustomerOfChange(env, c, next);
  return next;
}

function orderMartOutcome(status: string): ComplaintOutcome | null {
  if (status === 'refunded') return 'provider_refunded';
  if (status === 'confirmed_sent') return 'confirmed_sent';
  if (status === 'resolved') return 'resent';
  return null; // pending, or a status we don't know yet: still being checked.
}

async function applyOrderMartReport(env: Env, c: StoredComplaint, order: DataOrder | null, report: Pick<OrderMartReport, 'status' | 'statusText'>, opts: { quiet?: boolean } = {}): Promise<StoredComplaint> {
  const outcome = orderMartOutcome(report.status);
  const at = now();
  if (outcome === 'provider_refunded') return providerRefunded(env, c, order, `OrderMart refunded the order after the "not received" report${report.statusText ? ` (${report.statusText})` : ''}.`);
  const fields: Partial<StoredComplaint> = { providerStatus: report.status, lastCheckedAt: at, submitPending: false, submitTries: c.submitTries };
  if (outcome && c.status !== 'resolved') {
    Object.assign(fields, { status: 'resolved', outcome, outcomeText: OUTCOME_TEXT[outcome], resolvedAt: at, lastProviderUpdateAt: at });
  } else if (!outcome && c.status === 'received') {
    Object.assign(fields, { status: 'checking', lastProviderUpdateAt: at });
  }
  const next = await save(env, c, fields);
  if (!opts.quiet && next.status !== c.status) await tellCustomerOfChange(env, c, next);
  return next;
}

/**
 * The provider confirmed the data didn't arrive and refunded us. The
 * complaint closes, and the order goes to Refunds needing action: the
 * customer is NOT refunded automatically; the admin refunds or replaces.
 */
async function providerRefunded(env: Env, c: StoredComplaint, order: DataOrder | null, why: string): Promise<StoredComplaint> {
  const at = now();
  if (c.outcome === 'provider_refunded') return c;
  const o = order ?? (await getOrder(env, c.orderId));
  if (o && o.orderStatus === 'delivered' && o.paymentStatus === 'paid') {
    await updateOrder(env, o.id, {
      orderStatus: 'failed',
      refundClaimedAt: at,
      providerConfirmedNotReceived: true,
      refundError: 'Provider refunded us after a "not received" report. Refund the customer or replace the data.',
      providerError: why.slice(0, 500),
      needsReview: false,
    });
    if (o.activeAttemptId) {
      const { updateAttempt } = await import('./dataRouting');
      await updateAttempt(env, o.activeAttemptId, { status: 'failed', failedAt: at, providerRefunded: true, providerRefundedAt: at }).catch(() => undefined);
    }
    const { invalidateReportMonth } = await import('./profitReport');
    await invalidateReportMonth(env, o.createdAt).catch(() => undefined);
    const { logOrderEvent } = await import('./dataOrders');
    await logOrderEvent(env, o.id, 'complaint_refund', why).catch(() => undefined);
    const ref = displayOrderRef(o);
    await notifyAdmins(
      env,
      'emailOnIncidents',
      `Provider refunded ${ref}: customer needs a refund or the data`,
      `${why}\n\nThe order is now in Refunds needing action. Refund the customer, or mark it "Resolved: replaced manually" if you send the data another way.`,
      { push: 'refundFailed', link: '/providers/data/orders?filter=refunds' },
    ).catch(() => undefined);
  }
  const next = await save(env, c, { status: 'resolved', outcome: 'provider_refunded', outcomeText: OUTCOME_TEXT.provider_refunded, resolvedAt: at, lastProviderUpdateAt: at, providerStatus: 'refunded' });
  await tellCustomerOfChange(env, c, next);
  return next;
}

async function tellCustomerOfChange(env: Env, before: StoredComplaint, after: StoredComplaint): Promise<void> {
  const ref = after.ref ?? 'your order';
  let title: string;
  let body: string;
  if (after.status === 'resolved' && before.status !== 'resolved') {
    title = `Update on your report for ${ref}`;
    body = after.outcomeText ?? OUTCOME_TEXT.closed;
  } else if (after.status === 'needs_reply' && before.status !== 'needs_reply') {
    title = `Support has a question about ${ref}`;
    body = 'Please open your order and answer so we can finish checking your report.';
  } else if (after.messages.length > before.messages.length) {
    title = `New reply on your report for ${ref}`;
    body = 'Open your order to read it.';
  } else return;
  if (after.guest) {
    if (after.customerEmail && !/^buyer\./.test(after.customerEmail)) {
      await emailAddress(env, { to: after.customerEmail, title, body, link: `/data/orders/${after.orderId}` }).catch(() => undefined);
    }
    return;
  }
  await notifyProject(env, {
    projectId: after.projectId,
    id: `complaint_${after.orderId}_${after.status}_${after.messages.length}`,
    type: 'data',
    severity: after.status === 'needs_reply' ? 'warning' : 'info',
    title,
    body,
    link: `/services/data/orders/${after.orderId}`,
    email: after.status === 'resolved' || after.status === 'needs_reply',
  });
}

/** DataPlug complaint.updated webhook: fetch the complaint (the event has no reply text). */
export async function handleComplaintWebhook(env: Env, complaintId: string): Promise<{ matched: boolean; orderId?: string }> {
  const docs = await firestoreQuery(env, COLLECTION, [{ field: 'providerComplaintId', op: 'EQUAL', value: complaintId }], { limit: 1 });
  if (!docs[0]) return { matched: false };
  const c = parse(docs[0]);
  const r = await dataPlugGetComplaint(env, complaintId);
  if (r.ok) await applyDataPlugComplaint(env, c, r.complaint);
  return { matched: true, orderId: c.orderId };
}

/** An OrderMart order event carried the order's report: apply it to the complaint, if there is one. */
export async function applyReportFromOrderEvent(env: Env, order: DataOrder, report: { status: string; statusText: string | null } | null, refunded: boolean): Promise<boolean> {
  const c = await getComplaint(env, order.id);
  if (!c || c.provider !== 'ordermart') return false;
  const status = report?.status ?? (refunded ? 'refunded' : null);
  if (!status) return true;
  await applyOrderMartReport(env, c, order, { status, statusText: report?.statusText ?? null });
  return true;
}

/** A delivered DataPlug order was later refunded by DataPlug: if it has a complaint, that's the answer to it. */
export async function providerRefundedDeliveredOrder(env: Env, order: DataOrder, providerName: string): Promise<boolean> {
  const c = await getComplaint(env, order.id);
  if (!c || c.outcome === 'provider_refunded') return Boolean(c);
  await providerRefunded(env, c, order, `${providerName} refunded the order after the customer's report.`);
  return true;
}

// ─────────────────────────────────────────────────────────────────────
// Replies
// ─────────────────────────────────────────────────────────────────────

/** The customer (or an admin answering for them) writes on the complaint. */
export async function replyToComplaint(env: Env, orderId: string, message: string, from: 'you' | 'team', actor: string): Promise<StoredComplaint> {
  const c = await getComplaint(env, orderId);
  if (!c) throw new DomainError('There is no report on this order.', 404);
  if (c.status === 'resolved') throw new DomainError('This report is closed. Contact our support with your order reference if you still need help.', 409);
  const text = message.trim().slice(0, 1000);
  const at = now();
  const localId = `r:${Date.now().toString(36)}`;
  const mine: ComplaintMessage = { id: localId, from, message: text, at };
  const question = c.messages.some((m) => m.needsResponse);
  if (from === 'you' && question && c.provider === 'dataplug' && c.providerComplaintId) {
    const r = await dataPlugRespondComplaint(env, c.providerComplaintId, text);
    if (r.ok) return applyDataPlugComplaint(env, { ...c, messages: [...c.messages, mine] }, r.complaint, { quiet: true });
    if (r.code !== 'NO_QUESTION_PENDING') throw new DomainError('Your answer could not be sent just now. Please try again in a minute.', 503);
  }
  if (from === 'team' && c.provider === 'dataplug' && c.providerComplaintId && question) {
    // An admin answering DataPlug's question for the customer.
    const r = await dataPlugRespondComplaint(env, c.providerComplaintId, text);
    if (!r.ok && r.code !== 'NO_QUESTION_PENDING') throw new DomainError(`DataPlug did not take the answer (${r.code}): ${r.message}`, 502);
    if (r.ok) {
      const next = await applyDataPlugComplaint(env, { ...c, notes: [...c.notes, { by: actor, note: `Answered support: ${text}`, at }] }, r.complaint, { quiet: true });
      return save(env, next, { notes: next.notes });
    }
  }
  const next = await save(env, c, {
    messages: [...c.messages, mine],
    awaitingTeam: from === 'you',
    ...(from === 'team' ? { notes: [...c.notes, { by: actor, note: `Replied to the customer: ${text}`, at }] } : {}),
  });
  if (from === 'team') await tellCustomerOfChange(env, c, next);
  return next;
}

// ─────────────────────────────────────────────────────────────────────
// Admin
// ─────────────────────────────────────────────────────────────────────

export async function listComplaints(env: Env, filter: 'open' | 'needs_team' | 'resolved' | 'all'): Promise<StoredComplaint[]> {
  const docs = filter === 'open' || filter === 'needs_team'
    ? await firestoreQuery(env, COLLECTION, [{ field: 'open', op: 'EQUAL', value: true }], { limit: 200 })
    : filter === 'resolved'
      ? await firestoreQuery(env, COLLECTION, [{ field: 'open', op: 'EQUAL', value: false }], { limit: 200 })
      : await firestoreQuery(env, COLLECTION, [], { limit: 300 });
  let list = docs.map(parse);
  if (filter === 'needs_team') list = list.filter(needsTeam);
  return list.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

export function needsTeam(c: StoredComplaint): boolean {
  return c.open && (c.manual || c.awaitingTeam);
}

export async function toAdminComplaint(env: Env, c: StoredComplaint, order?: DataOrder | null): Promise<AdminComplaint> {
  const o = order === undefined ? await getOrder(env, c.orderId) : order;
  return {
    ...toCustomerComplaint(c),
    canReply: c.status !== 'resolved',
    ref: c.ref,
    provider: c.provider,
    providerLabel: c.provider ? DATA_PROVIDER_NAMES[c.provider] : 'None',
    providerComplaintId: c.providerComplaintId,
    providerStatus: c.providerStatus,
    manual: c.manual,
    manualReason: c.manualReason,
    providerError: c.providerError,
    owing: c.owing,
    evidence: c.evidence,
    notes: c.notes,
    network: o?.network ?? '',
    bundleLabel: o?.bundleLabel ?? '',
    recipientNumber: o?.recipientNumber ?? '',
    deliveredAt: o?.completedAt ?? null,
    customer: c.guest ? `Guest${c.customerEmail && !/^buyer\./.test(c.customerEmail) ? ` (${c.customerEmail})` : ''}` : (o?.customerEmail ?? c.projectId),
    lastProviderUpdateAt: c.lastProviderUpdateAt,
    alertedAt: c.alertedAt,
  };
}

export async function addComplaintNote(env: Env, orderId: string, note: string, actor: string): Promise<StoredComplaint> {
  const c = await getComplaint(env, orderId);
  if (!c) throw new DomainError('Complaint not found.', 404);
  return save(env, c, { notes: [...c.notes, { by: actor, note: note.trim().slice(0, 500), at: now() }] });
}

/**
 * Record the outcome by hand (EliteDataGH, or any report handled outside
 * the provider's API). provider_refunded moves the order to Refunds needing action.
 */
export async function setComplaintOutcome(env: Env, orderId: string, outcome: ComplaintOutcome, note: string, actor: string): Promise<StoredComplaint> {
  const c = await getComplaint(env, orderId);
  if (!c) throw new DomainError('Complaint not found.', 404);
  if (c.status === 'resolved') throw new DomainError('This complaint is already resolved.', 409);
  const at = now();
  const withNote = await save(env, c, { notes: [...c.notes, { by: actor, note: `Outcome "${outcome}": ${note.trim().slice(0, 450)}`, at }], awaitingTeam: false });
  if (outcome === 'provider_refunded') return providerRefunded(env, withNote, null, `Recorded by ${actor}: the provider confirmed it wasn't received and refunded us. ${note.trim()}`.slice(0, 480));
  const next = await save(env, withNote, { status: 'resolved', outcome, outcomeText: OUTCOME_TEXT[outcome], resolvedAt: at });
  await tellCustomerOfChange(env, withNote, next);
  return next;
}

/** Admin: check the provider now. */
export async function refreshComplaint(env: Env, orderId: string): Promise<StoredComplaint> {
  const c = await getComplaint(env, orderId);
  if (!c) throw new DomainError('Complaint not found.', 404);
  if (c.submitPending) return submitToProvider(env, c, (await getOrder(env, orderId))!);
  if (c.provider === 'dataplug' && c.providerComplaintId) {
    const r = await dataPlugGetComplaint(env, c.providerComplaintId);
    if (!r.ok) throw new DomainError(`DataPlug: ${r.code} ${r.message}`, 502);
    return applyDataPlugComplaint(env, c, r.complaint);
  }
  if (c.provider === 'ordermart' && c.providerOrderId && !c.manual) {
    const reports = await orderMartListReports(env, c.createdAt);
    const rep = reports.find((r) => r.orderId === c.providerOrderId || (c.ref !== null && r.reference === c.ref) || r.reference === c.orderId);
    if (rep) return applyOrderMartReport(env, c, null, rep);
    return save(env, c, { lastCheckedAt: now() });
  }
  return c;
}

// ─────────────────────────────────────────────────────────────────────
// Hourly job
// ─────────────────────────────────────────────────────────────────────

/**
 * Open complaints: retry sends that failed for a passing reason, check
 * DataPlug complaints every 6 h and OrderMart reports hourly, and alert
 * once when a complaint has had no answer for complaintAlertHours.
 * One read when none are open; at most ~20 outside requests.
 */
export async function runComplaintChecks(env: Env): Promise<{ open: number; checked: number; alerted: number }> {
  const docs = await firestoreQuery(env, COLLECTION, [{ field: 'open', op: 'EQUAL', value: true }], { limit: 50 });
  if (docs.length === 0) return { open: 0, checked: 0, alerted: 0 };
  const list = docs.map(parse);
  const { dataRouting } = await getSettings(env);
  const t = Date.now();
  let checked = 0;
  let alerted = 0;
  const budgetOk = () => subrequestsLeft() > 12;

  // OrderMart: one list call covers every open report.
  const om = list.filter((c) => c.provider === 'ordermart' && c.providerOrderId && !c.manual && !c.submitPending && (!c.lastCheckedAt || t - Date.parse(c.lastCheckedAt) >= ORDERMART_CHECK_MS));
  if (om.length && env.ORDERMART_API_KEY && budgetOk()) {
    const from = om.reduce((m, c) => (c.createdAt < m ? c.createdAt : m), om[0].createdAt);
    try {
      const reports = await orderMartListReports(env, new Date(Date.parse(from) - 86_400_000).toISOString());
      for (const c of om) {
        if (!budgetOk()) break;
        const rep = reports.find((r) => r.orderId === c.providerOrderId || (c.ref !== null && r.reference === c.ref) || r.reference === c.orderId);
        if (rep && rep.status !== c.providerStatus) {
          await applyOrderMartReport(env, c, null, rep);
          checked++;
        } else {
          await firestoreUpdateDoc(env, COLLECTION, c.orderId, { lastCheckedAt: new Date().toISOString() });
        }
      }
    } catch (err) {
      console.error('[complaints] OrderMart reports check failed:', err instanceof Error ? err.message : String(err));
    }
  }

  for (const c of list) {
    if (!budgetOk()) break;
    if (c.submitPending) {
      const order = await getOrder(env, c.orderId);
      if (order) await submitToProvider(env, c, order);
      checked++;
      continue;
    }
    if (c.provider === 'dataplug' && c.providerComplaintId && (!c.lastCheckedAt || t - Date.parse(c.lastCheckedAt) >= DATAPLUG_CHECK_MS)) {
      const r = await dataPlugGetComplaint(env, c.providerComplaintId);
      if (r.ok) await applyDataPlugComplaint(env, c, r.complaint);
      checked++;
    }
  }

  // No answer for too long: one alert per complaint.
  const overdue = list.filter((c) => !c.alertedAt && t - Date.parse(c.lastProviderUpdateAt ?? c.createdAt) >= dataRouting.complaintAlertHours * 3600_000);
  if (overdue.length && budgetOk()) {
    await notifyAdmins(
      env,
      'emailOnIncidents',
      `${overdue.length} complaint${overdue.length === 1 ? '' : 's'} without an answer for ${dataRouting.complaintAlertHours} hours`,
      `These "Report a problem" complaints have had no answer for ${dataRouting.complaintAlertHours} hours:\n\n`
        + overdue.map((c) => `• ${c.ref ?? c.orderId} (${c.provider ? DATA_PROVIDER_NAMES[c.provider] : 'no provider'}${c.manual ? ', handled by hand' : ''})`).join('\n')
        + '\n\nOpen Data orders → Complaints to follow them up.',
      { push: 'stuckOrders', link: '/providers/data/complaints' },
    ).catch(() => undefined);
    const at = new Date().toISOString();
    for (const c of overdue) {
      await firestoreUpdateDoc(env, COLLECTION, c.orderId, { alertedAt: at });
      alerted++;
    }
    resetAlertsCache();
  }
  return { open: list.length, checked, alerted };
}

/** For the bell: open complaints that need our team, and ones past the alert time. */
export async function complaintAlertCounts(env: Env, alertHours: number): Promise<{ needsTeam: number; overdue: number; latestAt: string | null }> {
  const docs = await firestoreQuery(env, COLLECTION, [{ field: 'open', op: 'EQUAL', value: true }], { limit: 100 });
  const list = docs.map(parse);
  const t = Date.now();
  const overdue = list.filter((c) => t - Date.parse(c.lastProviderUpdateAt ?? c.createdAt) >= alertHours * 3600_000);
  const team = list.filter(needsTeam);
  const latest = [...team, ...overdue].map((c) => c.updatedAt).sort().pop() ?? null;
  return { needsTeam: team.length, overdue: overdue.length, latestAt: latest };
}
