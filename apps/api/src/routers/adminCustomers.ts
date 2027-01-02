import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import {
  BuyerFilterSchema,
  BuyerGroupInputSchema,
  GroupSendInputSchema,
  describeContentBlock,
  findContentRisks,
  getSegmentInfo,
  matchContentRules,
  type BuyerFilter,
  type BuyerGroup,
} from '@profjero/shared';
import { requireRole } from '../middleware/roles';
import {
  firestoreBatchWrite,
  firestoreCount,
  firestoreCreateDoc,
  firestoreDeleteDoc,
  firestoreGetDoc,
  firestoreQuery,
  type BatchWrite,
  type QueryFilter,
} from '../lib/firestore';
import { BUYERS, listBuyers, ownPhone, resolveRecipients, toAdminBuyer, MAX_LIST } from '../services/buyers';
import { backfillMemberHistory } from '../services/buyersBackfill';
import { getSettings } from '../services/settings';
import { sendSmsBatch } from '../services/sms';
import { DomainError } from '../lib/domainError';
import type { AuthVariables, Env } from '../types/env';
import type { AdminRole } from '@profjero/shared';

/**
 * Admin → Customers: the customer list, saved groups and offer sends.
 *
 * - Everyone signed in sees the list; support, finance and viewer see
 *   masked numbers and emails and can't send.
 * - Full contacts and sending: super_admin and admin.
 * - Export: super_admin only (recorded in the audit log by the admin
 *   audit middleware, which logs every POST).
 * - A send only ever goes to people who opted in.
 */
export const adminCustomersRouter = new Hono<{ Bindings: Env; Variables: AuthVariables }>();

const FULL: AdminRole[] = ['super_admin', 'admin'];
const GROUPS = 'buyerGroups';
const SENDS = 'marketingSends';
const MAX_GROUPS = 20;

export const BUILT_IN_GROUPS: Array<{ id: string; name: string; filter: BuyerFilter }> = [
  { id: 'data_buyers', name: 'Data buyers', filter: { ...BuyerFilterSchema.parse({}), service: 'data' } },
  { id: 'sms_clients', name: 'SMS clients', filter: { ...BuyerFilterSchema.parse({}), service: 'sms' } },
  { id: 'checker_buyers', name: 'Checker buyers (parents)', filter: { ...BuyerFilterSchema.parse({}), service: 'checkers' } },
  { id: 'recent_30', name: 'Bought in the last 30 days', filter: { ...BuyerFilterSchema.parse({}), boughtWithinDays: 30 } },
  { id: 'lapsed_90', name: 'Opted in, no purchase in 90 days', filter: { ...BuyerFilterSchema.parse({}), consent: 'opted_in', notBoughtForDays: 90 } },
];

const canFull = (role: AdminRole) => FULL.includes(role);

function filterFromQuery(q: Record<string, string | undefined>): BuyerFilter {
  const num = (v: string | undefined) => (v && /^\d+(\.\d+)?$/.test(v) ? Number(v) : null);
  const parsed = BuyerFilterSchema.safeParse({
    service: q.service || null,
    consent: q.consent || null,
    boughtWithinDays: num(q.boughtWithinDays),
    notBoughtForDays: num(q.notBoughtForDays),
    minSpentGhs: num(q.minSpentGhs),
  });
  if (!parsed.success) throw new HTTPException(400, { message: 'Invalid filter.' });
  return parsed.data;
}

/** GET /admin/customers — the list, newest purchase first. */
adminCustomersRouter.get('/', async (c) => {
  const admin = c.get('admin');
  const q = c.req.query();
  const filter = filterFromQuery(q);
  const limit = Math.min(Number(q.limit) || 200, MAX_LIST);
  const docs = await listBuyers(c.env, filter, q.q ?? null, limit);
  const full = canFull(admin.role);
  c.header('Cache-Control', 'no-store');
  return c.json({
    // A guest's id holds their number, so masked views get a row number instead.
    customers: docs.map((d, i) => toAdminBuyer(full ? d.id : `row_${i + 1}`, d.data, full)),
    limit,
    canSeeFull: full,
    canSend: full,
    canExport: admin.role === 'super_admin',
  });
});

/** GET /admin/customers/summary — three counts (no documents read). */
adminCustomersRouter.get('/summary', async (c) => {
  const monthStart = new Date();
  monthStart.setUTCDate(1);
  monthStart.setUTCHours(0, 0, 0, 0);
  const [total, optedIn, newThisMonth] = await Promise.all([
    firestoreCount(c.env, BUYERS, []),
    firestoreCount(c.env, BUYERS, [{ field: 'optedIn', op: 'EQUAL', value: true }]),
    firestoreCount(c.env, BUYERS, [{ field: 'firstSeenMs', op: 'GREATER_THAN_OR_EQUAL', value: monthStart.getTime() }]),
  ]);
  return c.json({ total, optedIn, newThisMonth });
});

async function loadGroups(env: Env): Promise<BuyerGroup[]> {
  const docs = await firestoreQuery(env, GROUPS, [], { limit: MAX_GROUPS + BUILT_IN_GROUPS.length });
  const byId = new Map(docs.map((d) => [d.id, d.data]));
  const built: BuyerGroup[] = BUILT_IN_GROUPS.map((g) => ({ ...g, builtIn: true, lastSentAt: (byId.get(g.id)?.lastSentAt as string | null) ?? null }));
  const custom: BuyerGroup[] = docs
    .filter((d) => !BUILT_IN_GROUPS.some((g) => g.id === d.id) && d.data.builtIn !== true && typeof d.data.name === 'string')
    .map((d) => ({
      id: d.id,
      name: String(d.data.name),
      filter: BuyerFilterSchema.parse(d.data.filter ?? {}),
      builtIn: false,
      lastSentAt: (d.data.lastSentAt as string | null) ?? null,
    }));
  return [...built, ...custom];
}

/** Opted-in people in a group (an estimate when it filters by amount spent). */
function countFilters(f: BuyerFilter): QueryFilter[] {
  const out: QueryFilter[] = [{ field: 'optedIn', op: 'EQUAL', value: true }];
  const field = f.service ? { data: 'svcData', sms: 'svcSms', checkers: 'svcCheckers' }[f.service] : null;
  if (field) out.push({ field, op: 'EQUAL', value: true });
  const DAY = 86_400_000;
  if (f.boughtWithinDays) out.push({ field: 'lastPurchaseAt', op: 'GREATER_THAN_OR_EQUAL', value: new Date(Date.now() - f.boughtWithinDays * DAY).toISOString() });
  else if (f.notBoughtForDays) out.push({ field: 'lastPurchaseAt', op: 'LESS_THAN', value: new Date(Date.now() - f.notBoughtForDays * DAY).toISOString() });
  return out;
}

/** GET /admin/customers/groups — built-in and saved groups, with opted-in counts. */
adminCustomersRouter.get('/groups', async (c) => {
  const groups = await loadGroups(c.env);
  const counts = await Promise.all(groups.map((g) => (g.filter.consent && g.filter.consent !== 'opted_in' ? Promise.resolve(0) : firestoreCount(c.env, BUYERS, countFilters(g.filter)).catch(() => null))));
  return c.json({ groups: groups.map((g, i) => ({ ...g, count: counts[i] ?? undefined })) });
});

/** POST /admin/customers/groups — save the current filters as a group. */
adminCustomersRouter.post('/groups', requireRole(...FULL), async (c) => {
  const body = BuyerGroupInputSchema.safeParse(await c.req.json().catch(() => null));
  if (!body.success) throw new HTTPException(400, { message: body.error.issues[0]?.message ?? 'Invalid group.' });
  const existing = await loadGroups(c.env);
  if (existing.filter((g) => !g.builtIn).length >= MAX_GROUPS) throw new HTTPException(409, { message: `You can save up to ${MAX_GROUPS} groups. Delete one first.` });
  const now = new Date().toISOString();
  const doc = await firestoreCreateDoc(c.env, GROUPS, { name: body.data.name, filter: body.data.filter, builtIn: false, lastSentAt: null, createdAt: now, createdBy: c.get('admin').uid });
  return c.json({ group: { id: doc.id, name: body.data.name, filter: body.data.filter, builtIn: false, lastSentAt: null } }, 201);
});

adminCustomersRouter.delete('/groups/:id', requireRole(...FULL), async (c) => {
  const id = c.req.param('id');
  if (BUILT_IN_GROUPS.some((g) => g.id === id)) throw new HTTPException(409, { message: 'Built-in groups can’t be deleted.' });
  await firestoreDeleteDoc(c.env, GROUPS, id);
  return c.json({ ok: true });
});

/** Ghana-time hour and date for the send limits. */
function localClock(tz: string) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(new Date());
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return { hour: Number(get('hour')), day: `${get('year')}-${get('month')}-${get('day')}` };
}

function stopLine(env: Env) {
  let host = 'profjeroconnect.pages.dev';
  try {
    if (env.CUSTOMER_APP_URL) host = new URL(env.CUSTOMER_APP_URL).host;
  } catch { /* keep default */ }
  return `Stop offers: ${host}/stop`;
}

/** The text as it is sent: the opt-out line is always added. */
export function offerText(env: Env, message: string) {
  return `${message.trim()}\n\n${stopLine(env)}`;
}

async function groupOr404(env: Env, id: string) {
  const g = (await loadGroups(env)).find((x) => x.id === id);
  if (!g) throw new HTTPException(404, { message: 'Group not found.' });
  return g;
}

async function defaultProject(env: Env, s: Awaited<ReturnType<typeof getSettings>>) {
  if (s.marketing.defaultProjectId) return s.marketing.defaultProjectId;
  // Default: the owner's own account (the project with the support email).
  const email = s.general.supportEmail?.toLowerCase();
  if (!email) return null;
  const found = await firestoreQuery(env, 'projects', [{ field: 'contactEmail', op: 'EQUAL', value: email }], { limit: 1 }).catch(() => []);
  return found[0]?.id ?? null;
}

/**
 * Everything the send dialog needs: who it reaches, units, wording checks
 * and whether the limits allow a send right now.
 */
async function prepareSend(env: Env, groupId: string, message: string) {
  const s = await getSettings(env);
  const group = await groupOr404(env, groupId);
  const clock = localClock(s.general.timezone || 'Africa/Accra');
  const cap = s.sms.maxRecipientsPerSend;
  const r = await resolveRecipients(env, group.filter, s.marketing.offersPerPersonPerDay, clock.day, cap);
  const text = offerText(env, message || ' ');
  const seg = getSegmentInfo(text);
  const blocked = message ? matchContentRules(text, s.sms.contentRules).find((m) => m.action === 'block') : undefined;
  const stateDoc = await firestoreGetDoc(env, GROUPS, groupId).catch(() => null);
  const sendsToday = stateDoc?.data.sendDay === clock.day ? Number(stateDoc.data.sendsToday ?? 0) : 0;
  const reasons: string[] = [];
  const { sendFromHour, sendUntilHour, groupSendsPerDay } = s.marketing;
  if (clock.hour < sendFromHour || clock.hour >= sendUntilHour) reasons.push(`Offers can only be sent between ${String(sendFromHour).padStart(2, '0')}:00 and ${String(sendUntilHour).padStart(2, '0')}:00.`);
  if (sendsToday >= groupSendsPerDay) reasons.push(`This group has already had ${sendsToday === 1 ? 'an offer' : `${sendsToday} offers`} today.`);
  if (r.tooMany) reasons.push(`This group has more than ${cap} people. Narrow it down first.`);
  if (r.recipients.length === 0) reasons.push('Nobody in this group can get an offer right now.');
  if (blocked) reasons.push(describeContentBlock(blocked));
  return {
    settings: s,
    group,
    recipients: r.recipients,
    day: clock.day,
    preview: {
      groupId,
      groupName: group.name,
      recipients: r.recipients.length,
      alreadyHadOfferToday: r.limitedToday,
      emailOnly: r.emailOnly,
      segmentsPerText: seg.segmentCount,
      units: seg.segmentCount * r.recipients.length,
      text,
      warnings: findContentRisks(text),
      canSendNow: reasons.length === 0,
      reasons,
      defaultProjectId: await defaultProject(env, s),
      defaultSenderId: s.marketing.defaultSenderId,
      sendsToday,
    },
  };
}

/** POST /admin/customers/groups/:id/preview — { message } */
adminCustomersRouter.post('/groups/:id/preview', requireRole(...FULL), async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { message?: unknown };
  const message = typeof body.message === 'string' ? body.message.slice(0, 600) : '';
  const { preview } = await prepareSend(c.env, c.req.param('id'), message);
  return c.json(preview);
});

/**
 * POST /admin/customers/groups/:id/send (Idempotency-Key)
 * With `testNumber`: one text to that number only (no limits used).
 */
adminCustomersRouter.post('/groups/:id/send', requireRole(...FULL), async (c) => {
  const key = c.req.header('Idempotency-Key') ?? '';
  if (key.length < 8 || key.length > 120) throw new HTTPException(400, { message: 'Idempotency-Key header is required.' });
  const body = GroupSendInputSchema.safeParse(await c.req.json().catch(() => null));
  if (!body.success) throw new HTTPException(400, { message: body.error.issues[0]?.message ?? 'Invalid send.' });
  const admin = c.get('admin');
  const groupId = c.req.param('id');
  const prep = await prepareSend(c.env, groupId, body.data.message);
  const text = offerText(c.env, body.data.message);
  const send = async (recipients: string[], id: string) => {
    try {
      return await sendSmsBatch(c.env, {
        projectId: body.data.projectId,
        apiKeyId: null,
        senderId: body.data.senderId,
        message: text,
        recipients,
        idempotencyKey: id,
        actor: `admin:${admin.uid}`,
      }, { background: (work) => c.executionCtx.waitUntil(work) });
    } catch (err) {
      if (err instanceof DomainError) throw new HTTPException(err.status as 400 | 402 | 403 | 404 | 409, { message: err.message });
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('Insufficient available units')) throw new HTTPException(402, { message: 'Not enough SMS units on the paying account.' });
      throw err;
    }
  };

  if (body.data.testNumber) {
    const to = ownPhone(body.data.testNumber);
    if (!to) throw new HTTPException(400, { message: 'Enter a valid Ghana number for the test text.' });
    if (prep.preview.reasons.some((r) => !r.startsWith('This group') && !r.startsWith('Nobody') && !r.startsWith('Offers can only'))) {
      throw new HTTPException(400, { message: prep.preview.reasons[0] });
    }
    const res = await send([to], `offertest_${key}`);
    return c.json({ test: true, batchId: res.batch.id, recipients: 1 }, res.replayed ? 200 : 201);
  }

  if (!prep.preview.canSendNow) throw new HTTPException(409, { message: prep.preview.reasons[0] });
  const res = await send(prep.recipients.map((r) => r.phone), `offer_${key}`);
  if (!res.replayed) {
    const now = new Date().toISOString();
    // One offer per person per day: mark everyone who got this one.
    const writes: BatchWrite[] = prep.recipients.map((r) => ({
      path: `${BUYERS}/${r.id}`,
      fields: { offerDay: prep.day, offersToday: r.sentToday + 1, lastOfferAt: now },
      updateFieldPaths: ['offerDay', 'offersToday', 'lastOfferAt'],
    }));
    const sendsToday = prep.preview.sendsToday + 1;
    writes.push({ path: `${GROUPS}/${groupId}`, fields: { lastSentAt: now, sendDay: prep.day, sendsToday }, updateFieldPaths: ['lastSentAt', 'sendDay', 'sendsToday'] });
    await firestoreBatchWrite(c.env, writes);
    await firestoreCreateDoc(c.env, SENDS, {
      groupId,
      groupName: prep.group.name,
      recipients: prep.recipients.length,
      units: prep.preview.units,
      message: body.data.message,
      senderId: body.data.senderId,
      projectId: body.data.projectId,
      batchId: res.batch.id,
      sentBy: admin.uid,
      sentAt: now,
    }, { docId: `offer_${key}` }).catch((err) => console.error('[offers] send log failed:', err));
    console.log(`[offers] group=${groupId} sent=${prep.recipients.length} units=${prep.preview.units}`);
  }
  return c.json({ test: false, batchId: res.batch.id, recipients: prep.recipients.length }, res.replayed ? 200 : 201);
});

/** GET /admin/customers/sends — the last 50 offer sends. */
adminCustomersRouter.get('/sends', async (c) => {
  const docs = await firestoreQuery(c.env, SENDS, [], { orderBy: { field: 'sentAt', direction: 'DESCENDING' }, limit: 50 });
  return c.json({ sends: docs.map((d) => ({ id: d.id, ...d.data })) });
});

/** POST /admin/customers/export — CSV of the current filter. Owner only; audited. */
adminCustomersRouter.post('/export', requireRole('super_admin'), async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, string | undefined>;
  const filter = filterFromQuery(body);
  const docs = await listBuyers(c.env, filter, null, MAX_LIST);
  const cell = (v: unknown) => {
    const s = v === null || v === undefined ? '' : String(v);
    const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
    return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const rows = [['Name', 'Phone', 'Email', 'Type', 'Services', 'Orders', 'Total paid (GHS)', 'Last purchase', 'Offers', 'Consent source', 'Consent date']];
  for (const d of docs) {
    const b = toAdminBuyer(d.id, d.data, true);
    rows.push([b.name ?? '', b.phone ?? '', b.email ?? '', b.kind, b.services.join(' '), String(b.orders), b.totalPaidGhs.toFixed(2), b.lastPurchaseAt ?? '', b.consent, b.consentSource ?? '', b.consentAt ?? ''].map(cell));
  }
  console.log(`[customers] export rows=${docs.length}`);
  return new Response(rows.map((r) => r.join(',')).join('\n') + '\n', {
    headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="customers.csv"', 'Cache-Control': 'no-store' },
  });
});

/**
 * Past members' purchase history (never consent).
 * GET = what it would read, POST = run it. Owner only.
 */
adminCustomersRouter.get('/backfill', requireRole('super_admin'), async (c) => c.json(await backfillMemberHistory(c.env, { dryRun: true })));
adminCustomersRouter.post('/backfill', requireRole('super_admin'), async (c) => c.json(await backfillMemberHistory(c.env, { dryRun: false })));

