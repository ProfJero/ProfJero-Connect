/**
 * The customer list ("buyers") and marketing consent.
 *
 * One doc per buyer in `buyers`:
 *   m_<projectId>        a member (always listed, with their consent status)
 *   p_<233XXXXXXXXX>     a guest, by their own phone number
 *   e_<sha256(email)…>   a guest who gave only an email
 *
 * Rules (from the approved brief):
 * - Consent starts off. Only the person's own tick (checkout, account,
 *   the one-time prompt) turns offers on; an opt-out works at once.
 * - Only the buyer's own contact is listed. A data bundle's recipient
 *   number is listed only when a guest ticked the box AND said it is their
 *   own number.
 * - Guests are listed only once they opt in. After that their purchases
 *   add to their totals.
 * - Purchases are counted in the same commit that claims the payment, so
 *   the list costs no extra request at payment time.
 */
import {
  MARKETING_WORDING,
  MARKETING_WORDING_VERSION,
  type AdminBuyer,
  type BuyerFilter,
  type BuyerService,
  type CheckoutMarketing,
  type ConsentSource,
  type ConsentStatus,
  type OptOutSource,
  type OrderOffersAsk,
  type OrderOffersKind,
} from '@profjero/shared';
import {
  firestoreBatchGet,
  firestoreGetDoc,
  firestoreQuery,
  runTransaction,
  type FirestoreWrite,
  type QueryFilter,
} from '../lib/firestore';
import { normalizePhone, isValidNormalizedPhone } from '../lib/phone';
import type { Env } from '../types/env';

export const BUYERS = 'buyers';

/** What a checkout saves on its order, to be applied when it is paid. */
export interface OrderMarketing {
  /** The buyer doc to update when paid. */
  buyerId: string;
  /** The buyer ticked the box at this checkout. */
  optIn: boolean;
  source: ConsentSource | null;
  kind: 'member' | 'guest';
  /** Contact saved on the buyer doc (members always; guests only when opting in). */
  name: string | null;
  phone: string | null;
  email: string | null;
  projectId: string | null;
  at: string;
}

const SVC_FIELD: Record<BuyerService, string> = { data: 'svcData', sms: 'svcSms', checkers: 'svcCheckers' };

/** Placeholder emails we make for guests are never a real contact. */
export function realEmail(email: string | null | undefined): string | null {
  const e = (email ?? '').trim().toLowerCase();
  if (!e || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) return null;
  if (/^buyer\.\d+@/.test(e)) return null;
  return e;
}

/** A Ghana mobile number as 233XXXXXXXXX, or null. */
export function ownPhone(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const p = normalizePhone(phone);
  return p.startsWith('233') && p.length === 12 && isValidNormalizedPhone(p) ? p : null;
}

async function emailDocId(email: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(email));
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `e_${hex.slice(0, 24)}`;
}

export const memberBuyerId = (projectId: string) => `m_${projectId}`;
const phoneBuyerId = (phone233: string) => `p_${phone233}`;

/**
 * Work out, at checkout, what to record when the order is paid.
 *
 * Members: always counted (0 extra requests). Guests who tick: listed by
 * their own phone (or email). Guests who don't tick: counted only if they
 * are already listed (one read), and their consent is left unchanged.
 */
export async function prepareOrderMarketing(
  env: Env,
  args: {
    source: ConsentSource;
    input?: CheckoutMarketing | null;
    member?: { projectId: string; name: string | null; phone: string | null; email: string | null } | null;
    /** A guest's own phone: the checker buyer's phone, or a data recipient the buyer confirmed is theirs. */
    guestPhone?: string | null;
    guestEmail?: string | null;
  },
): Promise<OrderMarketing | null> {
  const at = new Date().toISOString();
  const optIn = args.input?.optIn === true;
  if (args.member) {
    return {
      buyerId: memberBuyerId(args.member.projectId),
      optIn,
      source: optIn ? args.source : null,
      kind: 'member',
      name: args.member.name,
      phone: ownPhone(args.member.phone),
      email: realEmail(args.member.email),
      projectId: args.member.projectId,
      at,
    };
  }
  const phone = ownPhone(args.guestPhone);
  const email = realEmail(args.guestEmail);
  const id = phone ? phoneBuyerId(phone) : email ? await emailDocId(email) : null;
  if (!id) return null;
  if (!optIn) {
    // Not ticked: only add to an existing listing, never create one.
    const existing = await firestoreGetDoc(env, BUYERS, id).catch(() => null);
    if (!existing) return null;
    return { buyerId: id, optIn: false, source: null, kind: 'guest', name: null, phone: null, email: null, projectId: null, at };
  }
  return { buyerId: id, optIn: true, source: args.source, kind: 'guest', name: null, phone, email, projectId: null, at };
}

export function parseOrderMarketing(raw: unknown): OrderMarketing | null {
  if (!raw || typeof raw !== 'object') return null;
  const m = raw as Record<string, unknown>;
  if (typeof m.buyerId !== 'string' || !/^[mpe]_[\w-]{4,80}$/.test(m.buyerId)) return null;
  const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
  return {
    buyerId: m.buyerId,
    optIn: m.optIn === true,
    source: (str(m.source) as ConsentSource | null) ?? null,
    kind: m.kind === 'member' ? 'member' : 'guest',
    name: str(m.name),
    phone: str(m.phone),
    email: str(m.email),
    projectId: str(m.projectId),
    at: str(m.at) ?? new Date().toISOString(),
  };
}

function consentFields(source: ConsentSource, at: string): Record<string, unknown> {
  return {
    optedIn: true,
    consent: 'opted_in',
    consentAt: at,
    consentSource: source,
    consentWording: MARKETING_WORDING,
    consentVersion: MARKETING_WORDING_VERSION,
    optedOutAt: null,
    optOutSource: null,
  };
}

/**
 * The writes that record a paid order on the buyer's listing. Added to the
 * same commit that claims the payment, so a replayed payment can't count twice.
 */
export function buyerPurchaseWrites(raw: unknown, service: BuyerService, paidPesewas: number): FirestoreWrite[] {
  const m = parseOrderMarketing(raw);
  if (!m) return [];
  const now = new Date().toISOString();
  const fields: Record<string, unknown> = {
    kind: m.kind,
    [SVC_FIELD[service]]: true,
    lastPurchaseAt: now,
    updatedAt: now,
  };
  if (m.projectId) fields.projectId = m.projectId;
  if (m.kind === 'member' || m.optIn) {
    if (m.name) fields.name = m.name;
    if (m.phone) fields.phone = m.phone;
    if (m.email) fields.email = m.email;
  }
  if (m.optIn && m.source) Object.assign(fields, consentFields(m.source, m.at));
  return [{
    path: `${BUYERS}/${m.buyerId}`,
    fields,
    updateFieldPaths: Object.keys(fields),
    increments: { orders: 1, totalPaidPesewas: Math.max(0, Math.round(paidPesewas)) },
    minimums: { firstSeenMs: Date.now() },
  }];
}

/** A new member is listed straight away (consent not asked yet). */
export async function listNewMember(env: Env, a: { projectId: string; name: string | null; phone: string | null; email: string | null }): Promise<void> {
  const now = new Date().toISOString();
  const fields: Record<string, unknown> = {
    kind: 'member',
    projectId: a.projectId,
    name: a.name,
    phone: ownPhone(a.phone),
    email: realEmail(a.email),
    // '' keeps never-bought members in the list (sorted last).
    lastPurchaseAt: '',
    updatedAt: now,
  };
  await runTransaction(env, async (txn) => {
    txn.write({ path: `${BUYERS}/${memberBuyerId(a.projectId)}`, fields, updateFieldPaths: Object.keys(fields), precondition: { exists: false }, minimums: { firstSeenMs: Date.now() } });
  }).catch(() => undefined); // already listed
}

export function consentOf(d: Record<string, unknown>): ConsentStatus {
  if (d.optedIn === true) return 'opted_in';
  if (d.optedOutAt) return 'opted_out';
  if (d.saidNoAt) return 'said_no';
  return 'not_asked';
}

/** The member's own choice (Settings → Notifications, or the one-time prompt). */
export async function setMemberConsent(
  env: Env,
  a: { projectId: string; optIn: boolean; source: 'account' | 'prompt'; name: string | null; phone: string | null; email: string | null },
): Promise<void> {
  const now = new Date().toISOString();
  const fields: Record<string, unknown> = {
    kind: 'member',
    projectId: a.projectId,
    updatedAt: now,
    promptAnsweredAt: now,
  };
  if (a.name) fields.name = a.name;
  const phone = ownPhone(a.phone);
  const email = realEmail(a.email);
  if (phone) fields.phone = phone;
  if (email) fields.email = email;
  await runTransaction(env, async (txn) => {
    const cur = await txn.get(BUYERS, memberBuyerId(a.projectId));
    if (!cur) fields.lastPurchaseAt = '';
    if (a.optIn) Object.assign(fields, consentFields(a.source, now));
    else if (cur?.data.optedIn === true) Object.assign(fields, { optedIn: false, consent: 'opted_out', optedOutAt: now, optOutSource: a.source });
    else Object.assign(fields, { optedIn: false, consent: cur?.data.optedOutAt ? 'opted_out' : 'said_no', saidNoAt: now });
    txn.write({ path: `${BUYERS}/${memberBuyerId(a.projectId)}`, fields, updateFieldPaths: Object.keys(fields), minimums: { firstSeenMs: Date.now() } });
  });
}

export async function getMemberConsent(env: Env, projectId: string) {
  const d = await firestoreGetDoc(env, BUYERS, memberBuyerId(projectId));
  const data = d?.data ?? {};
  return {
    optIn: data.optedIn === true,
    promptAnswered: Boolean(data.promptAnsweredAt || data.consentAt || data.optedOutAt || data.saidNoAt),
    consentAt: (data.consentAt as string | null) ?? null,
    consentSource: (data.consentSource as string | null) ?? null,
    wording: MARKETING_WORDING,
  };
}

/**
 * Opt out by phone or email (the /stop page, and a member turning it off).
 * Works on every listing that holds that contact. Returns how many changed
 * (the public page never says).
 */
export async function optOutContact(env: Env, contact: string, source: OptOutSource): Promise<number> {
  const email = realEmail(contact);
  const phone = email ? null : ownPhone(contact);
  if (!email && !phone) return 0;
  const ids = new Set<string>();
  if (phone) ids.add(phoneBuyerId(phone));
  if (email) ids.add(await emailDocId(email));
  const found = await firestoreQuery(env, BUYERS, [{ field: phone ? 'phone' : 'email', op: 'EQUAL', value: phone ?? email! }], { limit: 20 });
  for (const d of found) ids.add(d.id);
  const now = new Date().toISOString();
  let changed = 0;
  await runTransaction(env, async (txn) => {
    for (const id of ids) {
      const cur = await txn.get(BUYERS, id);
      if (!cur) continue;
      changed++;
      if (cur.data.optedIn !== true && cur.data.optedOutAt) continue;
      txn.write({
        path: `${BUYERS}/${id}`,
        fields: { optedIn: false, consent: 'opted_out', optedOutAt: now, optOutSource: source, updatedAt: now },
        updateFieldPaths: ['optedIn', 'consent', 'optedOutAt', 'optOutSource', 'updatedAt'],
        precondition: { updateTime: cur.updateTime! },
      });
    }
  });
  return changed;
}

// ─────────────────────────────────────────────────────────────────────
// Admin list and groups
// ─────────────────────────────────────────────────────────────────────

export function maskPhone(p: string | null): string | null {
  if (!p) return null;
  const local = p.startsWith('233') ? `0${p.slice(3)}` : p;
  return `${local.slice(0, 3)} ••• ${local.slice(-4)}`;
}
export function maskEmail(e: string | null): string | null {
  if (!e) return null;
  const [u, d] = e.split('@');
  return `${u.slice(0, 1)}•••@${d}`;
}
const localPhone = (p: string | null) => (p && p.startsWith('233') ? `0${p.slice(3)}` : p);

export function toAdminBuyer(id: string, d: Record<string, unknown>, full: boolean): AdminBuyer {
  const phone = (d.phone as string | null) ?? null;
  const email = (d.email as string | null) ?? null;
  const services = (Object.entries(SVC_FIELD) as Array<[BuyerService, string]>).filter(([, f]) => d[f] === true).map(([s]) => s);
  return {
    id,
    kind: d.kind === 'member' ? 'member' : 'guest',
    name: (d.name as string | null) ?? null,
    phone: full ? localPhone(phone) : maskPhone(phone),
    email: full ? email : maskEmail(email),
    services,
    orders: Number(d.orders ?? 0),
    totalPaidGhs: Math.round(Number(d.totalPaidPesewas ?? 0)) / 100,
    lastPurchaseAt: (d.lastPurchaseAt as string) || null,
    consent: consentOf(d),
    consentSource: (d.consentSource as string | null) ?? null,
    consentAt: (d.consentAt as string | null) ?? null,
  };
}

const DAY = 86_400_000;

/** The Firestore part of a filter (the rest is checked in memory). */
function queryFor(filter: BuyerFilter, optedInOnly: boolean): QueryFilter[] {
  const f: QueryFilter[] = [];
  if (optedInOnly || filter.consent === 'opted_in') f.push({ field: 'optedIn', op: 'EQUAL', value: true });
  if (filter.service) f.push({ field: SVC_FIELD[filter.service], op: 'EQUAL', value: true });
  if (filter.boughtWithinDays) f.push({ field: 'lastPurchaseAt', op: 'GREATER_THAN_OR_EQUAL', value: new Date(Date.now() - filter.boughtWithinDays * DAY).toISOString() });
  else if (filter.notBoughtForDays) f.push({ field: 'lastPurchaseAt', op: 'LESS_THAN', value: new Date(Date.now() - filter.notBoughtForDays * DAY).toISOString() });
  return f;
}

export function matchesFilter(d: Record<string, unknown>, filter: BuyerFilter): boolean {
  if (filter.consent && consentOf(d) !== filter.consent) return false;
  if (filter.service && d[SVC_FIELD[filter.service]] !== true) return false;
  const last = (d.lastPurchaseAt as string) || '';
  if (filter.boughtWithinDays && (!last || Date.parse(last) < Date.now() - filter.boughtWithinDays * DAY)) return false;
  if (filter.notBoughtForDays && last && Date.parse(last) >= Date.now() - filter.notBoughtForDays * DAY) return false;
  if (filter.minSpentGhs !== null && filter.minSpentGhs !== undefined && Number(d.totalPaidPesewas ?? 0) < filter.minSpentGhs * 100) return false;
  return true;
}

export const MAX_LIST = 500;

/** Newest purchase first. One query; reads at most `limit` docs. */
export async function listBuyers(env: Env, filter: BuyerFilter, q: string | null, limit = 200) {
  const term = (q ?? '').trim().toLowerCase();
  if (term) {
    // Exact contact lookup: cheap, and the only search that needs no index.
    const email = realEmail(term);
    const phone = email ? null : ownPhone(term);
    if (!email && !phone) return [];
    const docs = await firestoreQuery(env, BUYERS, [{ field: phone ? 'phone' : 'email', op: 'EQUAL', value: phone ?? email! }], { limit: 20 });
    return docs.filter((d) => matchesFilter(d.data, filter));
  }
  const docs = await firestoreQuery(env, BUYERS, queryFor(filter, false), { orderBy: { field: 'lastPurchaseAt', direction: 'DESCENDING' }, limit: Math.min(limit, MAX_LIST) });
  return docs.filter((d) => matchesFilter(d.data, filter));
}

/**
 * Who a group send goes to: opted in, with an SMS number, matching the
 * filter, and not already sent an offer today (up to the per-person limit).
 */
export async function resolveRecipients(env: Env, filter: BuyerFilter, perPersonPerDay: number, today: string, cap: number) {
  const docs = await firestoreQuery(env, BUYERS, queryFor(filter, true), { orderBy: { field: 'lastPurchaseAt', direction: 'DESCENDING' }, limit: cap + 1 });
  let limited = 0;
  let noPhone = 0;
  const out: Array<{ id: string; phone: string; sentToday: number }> = [];
  const seen = new Set<string>();
  for (const d of docs) {
    if (d.data.optedIn !== true || !matchesFilter(d.data, filter)) continue;
    const phone = ownPhone(d.data.phone as string | null);
    if (!phone) { noPhone++; continue; }
    if (seen.has(phone)) continue;
    const sentToday = d.data.offerDay === today ? Number(d.data.offersToday ?? 0) : 0;
    if (sentToday >= perPersonPerDay) { limited++; continue; }
    seen.add(phone);
    out.push({ id: d.id, phone, sentToday });
  }
  return { recipients: out, limitedToday: limited, emailOnly: noPhone, tooMany: docs.length > cap };
}

/* ---------- Second chance on a guest's order page ---------- */

const ORDER_COLL: Record<OrderOffersKind, string> = { data: 'dataOrders', checker: 'checkerOrders' };
const ORDER_SERVICE: Record<OrderOffersKind, BuyerService> = { data: 'data', checker: 'checkers' };
/** A "No thanks" on one order keeps the question away from that contact for this long. */
const SAID_NO_QUIET_DAYS = 90;

function askableOrder(d: Record<string, unknown>): boolean {
  if (!(d.guest === true || d.projectId === 'guest')) return false;
  if (d.paymentStatus !== 'paid') return false;
  // Never while something is wrong or delayed: asking then would be unwelcome.
  if (/fail|refund|cancel|attention|hold/.test(String(d.orderStatus ?? ''))) return false;
  if (d.offersAsk) return false; // answered already, on this order
  const m = parseOrderMarketing(d.marketing);
  if (m?.optIn) return false; // ticked at checkout
  return true;
}

/** The guest's own contacts on this order: phone (checker buyer, or the data number if theirs) and email. */
function orderContacts(kind: OrderOffersKind, d: Record<string, unknown>, ownNumber: boolean) {
  const phone = kind === 'checker' ? ownPhone(d.phone as string) : ownNumber ? ownPhone(d.recipientNumber as string) : null;
  return { phone, email: realEmail(d.customerEmail as string) };
}

function quietListing(d: Record<string, unknown> | undefined): boolean {
  if (!d) return false;
  if (d.optedIn === true || d.optedOutAt) return true;
  const no = Date.parse(String(d.saidNoAt ?? ''));
  return Number.isFinite(no) && Date.now() - no < SAID_NO_QUIET_DAYS * 86_400_000;
}

/** Shown partly hidden, like the public order page: 055****207. */
const maskedLocal = (p233: string) => `0${p233.slice(3, 5)}****${p233.slice(9)}`;

/** Should this guest order page ask? 2 reads: the order, then any listings for its contacts. */
export async function orderOffersAsk(env: Env, kind: OrderOffersKind, orderId: string): Promise<OrderOffersAsk> {
  const no: OrderOffersAsk = { ask: false, ownNumberFor: null, hasEmail: false };
  const doc = await firestoreGetDoc(env, ORDER_COLL[kind], orderId);
  if (!doc || !askableOrder(doc.data)) return no;
  const { phone, email } = orderContacts(kind, doc.data, true);
  if (!phone && !email) return no;
  const ids = [phone ? phoneBuyerId(phone) : null, email ? await emailDocId(email) : null].filter((x): x is string => Boolean(x));
  const listings = await firestoreBatchGet(env, BUYERS, ids).catch(() => null);
  if (!listings) return no; // can't tell: don't ask
  if ([...listings.values()].some((l) => quietListing(l?.data))) return no;
  return { ask: true, ownNumberFor: kind === 'data' && phone ? maskedLocal(phone) : null, hasEmail: Boolean(email) };
}

/**
 * The guest's answer. "Yes" lists their own contact with consent (source
 * order_page, same wording and version as checkout). "No" is remembered on
 * the order, and on an existing listing for 90 days. One commit.
 */
export async function answerOrderOffers(
  env: Env,
  a: { kind: OrderOffersKind; orderId: string; yes: boolean; ownNumber?: boolean },
): Promise<{ listed: boolean }> {
  const coll = ORDER_COLL[a.kind];
  return runTransaction(env, async (txn) => {
    const order = await txn.get(coll, a.orderId);
    if (!order || !askableOrder(order.data)) return { listed: false };
    const now = new Date().toISOString();
    const { phone, email } = orderContacts(a.kind, order.data, a.kind === 'checker' || a.ownNumber === true);
    const id = phone ? phoneBuyerId(phone) : email ? await emailDocId(email) : null;
    const outcome = !a.yes ? 'no' : id ? 'yes' : 'no_contact';
    txn.write({ path: `${coll}/${a.orderId}`, fields: { offersAsk: outcome, offersAskAt: now }, updateFieldPaths: ['offersAsk', 'offersAskAt'] });
    if (!id) return { listed: false };
    const cur = await txn.get(BUYERS, id);
    if (!a.yes) {
      if (cur && !cur.data.optedIn) txn.write({ path: `${BUYERS}/${id}`, fields: { saidNoAt: now, updatedAt: now }, updateFieldPaths: ['saidNoAt', 'updatedAt'] });
      return { listed: false };
    }
    // Counted at payment only if a listing already existed then.
    const counted = Boolean(parseOrderMarketing(order.data.marketing));
    const fields: Record<string, unknown> = {
      kind: 'guest',
      [SVC_FIELD[ORDER_SERVICE[a.kind]]]: true,
      updatedAt: now,
      ...consentFields('order_page', now),
    };
    if (phone) fields.phone = phone;
    if (email) fields.email = email;
    if (!counted) fields.lastPurchaseAt = String(order.data.paidAt ?? order.data.createdAt ?? now);
    const paid = Number(order.data.amountPesewas ?? Math.round(Number(order.data.sellPriceGhs ?? 0) * 100));
    txn.write({
      path: `${BUYERS}/${id}`,
      fields,
      updateFieldPaths: Object.keys(fields),
      ...(counted ? {} : { increments: { orders: 1, totalPaidPesewas: Math.max(0, Math.round(paid)) } }),
      minimums: { firstSeenMs: Date.now() },
    });
    return { listed: true };
  });
}
