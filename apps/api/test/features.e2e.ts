/**
 * Feature suite: fast background sending, personalised SMS, contact
 * fields + import, campaigns (one-time, recurring, birthday), templates,
 * and the extended public API (balance, estimate, payments, scheduling).
 *
 *   npm run test:features --workspace=@profjero/api
 */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { approveSenderIdValue, refreshProviderRegistrations } from '../src/services/senderIds';
import { resumeStalledBatches, takeChunk } from '../src/services/sms';
import { dispatchDueCampaigns, nextDailyRun, zonedParts } from '../src/services/campaigns';
import { parseDateOfBirth } from '../src/services/contacts';
import { jobErrorSummary } from '../src/services/cron';
import { MissingIndexError } from '../src/lib/firestore';
import { renderTemplate, contactVariables, extractVariables, matchContentRules, DEFAULT_CONTENT_RULES, pickAnnouncements, type PublicAnnouncement } from '@profjero/shared';
import type { Env } from '../src/types/env';
import {
  PAYSTACK_SECRET,
  checkWalletIntegrity,
  createHarness,
  drainBackground,
  finish,
  section,
  seedPricing,
  seedWallet,
  step,
} from './harness';

const h = await createHarness();
const { cloud, call } = h;
seedPricing(cloud);
await h.seedAdmin('root', 'super_admin');
// Lift customer limits; this suite measures features, not the limiter.
await call('PUT', '/admin/settings/security', {
  token: await h.token('root', 'root@ops.example'),
  body: { customerSignupsEnabled: true, customerSendsPerMinute: 600, customerRequestsPerMinute: 6000 },
});
await call('PUT', '/admin/settings/sms', {
  token: await h.token('root', 'root@ops.example'),
  body: { starterUnits: 3, defaultLowBalanceThreshold: null, maxRecipientsPerSend: 5000, senderIdReviewSla: 'up to 1 business day' },
});
h.reset();

const projectOf = (uid: string) => String(cloud.get(`customers/${uid}`)!.projectId);
let seq = 0;
const ikey = (p = 'k') => `${p}-${Date.now()}-${++seq}-xxxx`;
const walletOf = (pid: string) => cloud.get(`wallets/${pid}`)!;

async function ready(uid: string, sender: string, units: number) {
  const token = await h.signUp(uid, `${uid}@example.com`, `${uid} Org`);
  const pid = projectOf(uid);
  await call('POST', '/customer/sender-ids', { token, body: { value: sender, purpose: 'Business Notifications', description: 'We send order confirmations, delivery updates and receipts to customers who buy from our shop.' } });
  await approveSenderIdValue(h.env, sender, 'root');
  seedWallet(cloud, pid, units);
  return { token, pid };
}

function assertIntegrity() {
  const problems = checkWalletIntegrity(cloud);
  assert.deepEqual(problems, [], problems.join('\n'));
}

const numbers = (n: number, start = 1000) =>
  Array.from({ length: n }, (_, i) => `+23324${String(start + i * 7).padStart(7, '0').slice(-7)}`).filter((p) => !/0[01]$/.test(p));

// =====================================================================
section('Fast sending (respond now, deliver in the background)');
// =====================================================================

const ama = await ready('ama', 'AMASHOP', 5000);

await step('a send returns before the provider finishes, then completes in the background', async () => {
  cloud.provider.delayMs = 400;
  const LIVE: Partial<Env> = { SMS_PROVIDER: 'arkesel', ARKESEL_API_KEY: 'k' };
  const r = await call('POST', '/customer/sms/send', {
    token: ama.token,
    headers: { 'Idempotency-Key': ikey() },
    body: { senderId: 'AMASHOP', message: 'Quick hello', recipients: numbers(5) },
    env: LIVE,
    noWait: true,
  });
  cloud.provider.delayMs = 0;
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.batch.status, 'submitting');
  assert.ok(r.ms < 400, `response took ${r.ms.toFixed(0)}ms although the provider takes 400ms`);
  await drainBackground();
  const done = await call('GET', `/customer/sms/batches/${r.body.batch.id}`, { token: ama.token });
  assert.equal(done.body.batch.status, 'completed');
  assertIntegrity();
});

await step('a 1,200-recipient send uses a handful of database round-trips before responding', async () => {
  const list = numbers(1260).slice(0, 1200);
  const before = cloud.firestoreCalls;
  const r = await call('POST', '/customer/sms/send', {
    token: ama.token,
    headers: { 'Idempotency-Key': ikey() },
    body: { senderId: 'AMASHOP', message: 'Big list', recipients: list },
    noWait: true,
  });
  const requestCalls = cloud.firestoreCalls - before;
  assert.equal(r.status, 201, JSON.stringify(r.body).slice(0, 300));
  assert.ok(requestCalls <= 20, `request made ${requestCalls} database calls`);
  await drainBackground();
  // Workers Free plan: the request's run stops at its request limit between
  // chunks and frees its lease; the per-minute resume job sends the rest.
  for (let i = 0; i < 5 && cloud.get(`smsBatches/${r.body.batch.id}`)!.status === 'submitting'; i++) await resumeStalledBatches(h.env);
  const after = cloud.firestoreCalls - before;
  // ~6 chunks of 200: mark + settle (3) per chunk, plus reads — not ~4 per recipient.
  assert.ok(after < 120, `whole send made ${after} database calls for 1,200 recipients`);
  const done = await call('GET', `/customer/sms/batches/${r.body.batch.id}`, { token: ama.token });
  assert.equal(done.body.batch.status, 'completed');
  assert.equal(done.body.batch.submittedCount, list.length);
  assertIntegrity();
});

await step('Workers Free plan: a chunk never needs more provider calls than the run has left', async () => {
  const same = Array.from({ length: 450 }, () => ({ message: 'Same text' }));
  assert.equal(takeChunk(same, 1).length, 200, 'one text: a full chunk in one call');
  const personal = Array.from({ length: 450 }, (_, i) => ({ message: `Hi ${i}` }));
  assert.equal(takeChunk(personal, 19).length, 19, 'personalised: one record per call left');
  assert.equal(takeChunk(personal, 0).length, 0, 'no calls left: nothing started');
  const mixed = [{ message: 'a' }, { message: 'a' }, { message: 'b' }, { message: 'c' }, { message: 'a' }];
  assert.deepEqual(takeChunk(mixed, 2).map((r) => r.message), ['a', 'a', 'b']);
});

await step('an interrupted delivery is resumed by the per-minute job, never sent twice', async () => {
  const sentBefore = cloud.provider.sent;
  const r = await call('POST', '/customer/sms/send', {
    token: ama.token,
    headers: { 'Idempotency-Key': ikey() },
    body: { senderId: 'AMASHOP', message: 'Resume me', recipients: numbers(450, 3000) },
    noWait: true,
    env: { SMS_PROVIDER: 'arkesel', ARKESEL_API_KEY: 'k' },
  });
  const batchId = r.body.batch.id as string;
  // The worker "dies": its background work is discarded. Simulate a crash
  // mid-chunk: one chunk marked in flight, nothing settled.
  await drainBackground().catch(() => {});
  // Rewind to a crash state: the first 200 records "submitting", the rest queued.
  const recs = cloud.list('smsRecords').filter((x) => x.data.batchId === batchId);
  const total = recs.length;
  for (const x of recs) {
    const idx = Number(x.id.split('__r').pop());
    cloud.put(`smsRecords/${x.id}`, { ...x.data, status: idx < 200 ? 'submitting' : 'queued', unitsCharged: 0, unitsReleased: 0, providerMessageId: null });
  }
  for (const t of cloud.list('walletTransactions')) if (t.data.batchId === batchId && t.data.type !== 'reserve') cloud.docs.delete(`walletTransactions/${t.id}`);
  const w = walletOf(ama.pid);
  const reserveTx = cloud.list('walletTransactions').find((t) => t.id === `reserve__${batchId}`)!;
  const held = Number(reserveTx.data.reservedDelta);
  // Rebuild the wallet so it matches the rewound ledger.
  const ledger = cloud.list('walletTransactions').filter((t) => t.data.projectId === ama.pid);
  cloud.put(`wallets/${ama.pid}`, {
    ...w,
    availableUnits: ledger.reduce((s, t) => s + Number(t.data.availableDelta), 0),
    reservedUnits: ledger.reduce((s, t) => s + Number(t.data.reservedDelta), 0),
  });
  cloud.put(`smsBatches/${batchId}`, { ...cloud.get(`smsBatches/${batchId}`)!, status: 'submitting', leaseUntil: new Date(Date.now() - 1000).toISOString() });
  assert.equal(held, total);

  const sentMid = cloud.provider.sent;
  const { resumed } = await resumeStalledBatches({ ...h.env, SMS_PROVIDER: 'arkesel', ARKESEL_API_KEY: 'k' } as Env);
  assert.equal(resumed, 1);
  const recsAfter = cloud.list('smsRecords').filter((x) => x.data.batchId === batchId);
  const unknown = recsAfter.filter((x) => x.data.status === 'unknown').length;
  const submitted = recsAfter.filter((x) => x.data.status === 'submitted').length;
  assert.equal(unknown, 200, 'in-flight records become unknown (units held for reconciliation)');
  assert.equal(submitted, total - 200);
  assert.equal(cloud.provider.sent - sentMid, total - 200, 'only never-sent records go to the provider');
  assert.equal(cloud.get(`smsBatches/${batchId}`)!.status, 'partial');
  assert.ok(cloud.provider.sent - sentBefore >= total - 200);
  assertIntegrity();
});

await step('a second resume finds nothing to do', async () => {
  const { resumed } = await resumeStalledBatches(h.env);
  assert.equal(resumed, 0);
});

// =====================================================================
section('Personalised SMS');
// =====================================================================

await step('template rendering: fields, fallbacks, case-insensitive names', async () => {
  const vars = contactVariables({ name: 'Kofi Mensah', phone: '233241112233', dateOfBirth: '1990-05-12', customFields: { 'Loyalty Points': '120' } });
  assert.equal(vars.first_name, 'Kofi');
  assert.equal(vars.last_name, 'Mensah');
  assert.equal(vars.loyalty_points, '120');
  const r = renderTemplate('Hi {First Name}, you have {loyalty_points} points. {missing|See you soon}!', vars);
  assert.equal(r.text, 'Hi Kofi, you have 120 points. See you soon!');
  assert.deepEqual(r.missing, []);
  assert.deepEqual(renderTemplate('Hi {nickname}', vars).missing, ['nickname']);
  assert.deepEqual(extractVariables('{a} {A} {b|x}').map((v) => v.key), ['a', 'b']);
});

await step('contacts store first/last name, birthday and custom fields', async () => {
  const r = await call('POST', '/customer/contacts', {
    token: ama.token,
    body: { firstName: 'Esi', lastName: 'Owusu', phone: '0245550101', dateOfBirth: '1995-03-02', customFields: { 'Loyalty Points': '75', Branch: 'Kumasi' } },
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.contact.name, 'Esi Owusu');
  assert.deepEqual(r.body.contact.customFields, { loyalty_points: '75', branch: 'Kumasi' });
  const fields = await call('GET', '/customer/contacts/fields', { token: ama.token });
  assert.ok(fields.body.builtin.includes('first_name'));
  assert.deepEqual(fields.body.custom, ['branch', 'loyalty_points']);
});

await step('CSV import maps extra columns to custom fields and reads common date formats', async () => {
  assert.equal(parseDateOfBirth('12/05/1990'), '1990-05-12');
  assert.equal(parseDateOfBirth('1990-05-12'), '1990-05-12');
  assert.equal(parseDateOfBirth('12 May 1990'), '1990-05-12');
  assert.equal(parseDateOfBirth('May 12, 1990'), '1990-05-12');
  assert.equal(parseDateOfBirth('31/02/1990'), null);
  const g = await call('POST', '/customer/contact-groups', { token: ama.token, body: { name: 'VIP' } });
  const r = await call('POST', '/customer/contacts/import', {
    token: ama.token,
    body: {
      groupId: g.body.group.id,
      contacts: [
        { firstName: 'Yaw', lastName: 'Boateng', phone: '0245550202', dateOfBirth: '02/03/1988', customFields: { Balance: 'GH₵ 50' } },
        { firstName: 'Abena', phone: '0245550303', customFields: { Balance: 'GH₵ 10' } },
        { firstName: 'Esi', phone: '0245550101', customFields: { Balance: 'GH₵ 5' } }, // existing: gains a field
      ],
    },
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.created, 2);
  assert.equal(r.body.updated, 1);
  const list = await call('GET', '/customer/contacts?q=yaw', { token: ama.token });
  assert.equal(list.body.contacts[0].dateOfBirth, '1988-03-02');
  assert.equal(list.body.contacts[0].customFields.balance, 'GH₵ 50');
  const esi = (await call('GET', '/customer/contacts?q=esi', { token: ama.token })).body.contacts[0];
  assert.equal(esi.customFields.balance, 'GH₵ 5');
  assert.equal(esi.customFields.loyalty_points, '75', 'existing fields kept');
});

await step('preview shows exact per-person text and units', async () => {
  const groupId = (await call('GET', '/customer/contact-groups', { token: ama.token })).body.groups.find((x: { name: string }) => x.name === 'VIP').id;
  const r = await call('POST', '/customer/sms/preview', {
    token: ama.token,
    body: { message: 'Hi {first_name}, your balance is {balance}.', groupIds: [groupId] },
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.recipients, 3);
  assert.equal(r.body.personalized, true);
  assert.ok(r.body.samples.some((s: { message: string }) => s.message === 'Hi Yaw, your balance is GH₵ 50.'));
  // The ₵ sign makes each message Unicode (UCS-2); all three still fit in one segment.
  assert.equal(r.body.units, 3);
});

await step('personalised send: each recipient gets their own text, billed by its own length', async () => {
  const groupId = (await call('GET', '/customer/contact-groups', { token: ama.token })).body.groups.find((x: { name: string }) => x.name === 'VIP').id;
  const before = Number(walletOf(ama.pid).availableUnits);
  const message = 'Hello {first_name}! Your {branch|main} branch has a gift for you. Balance: {balance}.';
  const pv = await call('POST', '/customer/sms/preview', { token: ama.token, body: { message, groupIds: [groupId] } });
  const r = await call('POST', '/customer/sms/send', {
    token: ama.token,
    headers: { 'Idempotency-Key': ikey() },
    body: { senderId: 'AMASHOP', message, groupIds: [groupId] },
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const recs = cloud.list('smsRecords').filter((x) => x.data.batchId === r.body.batch.id);
  const byPhone = new Map(recs.map((x) => [x.data.recipient, x.data.message]));
  assert.equal(byPhone.get('233245550202'), 'Hello Yaw! Your main branch has a gift for you. Balance: GH₵ 50.');
  assert.equal(byPhone.get('233245550101'), 'Hello Esi! Your Kumasi branch has a gift for you. Balance: GH₵ 5.');
  const charged = before - Number(walletOf(ama.pid).availableUnits);
  assert.equal(charged, pv.body.units, 'preview units = units charged');
  assert.equal(cloud.get(`smsBatches/${r.body.batch.id}`)!.personalized, true);
  await drainBackground();
  const done = cloud.get(`smsBatches/${r.body.batch.id}`)!;
  // Esi's number ends in 01, which the test provider reports as "unknown".
  assert.deepEqual([done.status, done.submittedCount, done.unknownCount], ['partial', 2, 1]);
  assertIntegrity();
});

await step('a variable some recipients lack is refused with a clear message (no "Hi ,")', async () => {
  const r = await call('POST', '/customer/sms/send', {
    token: ama.token,
    headers: { 'Idempotency-Key': ikey() },
    body: { senderId: 'AMASHOP', message: 'Happy birthday {first_name}, born {dob}!', recipients: ['0245550303', '0245550202', '0249990000'] },
  });
  assert.equal(r.status, 400);
  assert.match(r.body.error.message, /\{dob\} is empty for 2 recipients/);
  assert.match(r.body.error.message, /fallback/);
});

await step('typed numbers that are saved contacts get their details', async () => {
  const r = await call('POST', '/customer/sms/preview', { token: ama.token, body: { message: 'Hi {first_name|friend}', recipients: ['0245550202', '0249990011'] } });
  const texts = r.body.samples.map((s: { message: string }) => s.message).sort();
  assert.deepEqual(texts, ['Hi Yaw', 'Hi friend']);
});

// =====================================================================
section('Campaigns & templates');
// =====================================================================

const kojo = await ready('kojo', 'KOJOSTORE', 200);
const inAMinute = () => new Date(Date.now() + 60_000).toISOString();
async function makeDue(id: string) {
  cloud.put(`campaigns/${id}`, { ...cloud.get(`campaigns/${id}`)!, nextRunAt: new Date(Date.now() - 1000).toISOString() });
}

await step('schedule a one-time campaign; it sends when due, exactly once', async () => {
  const r = await call('POST', '/customer/campaigns', {
    token: kojo.token,
    body: { name: 'Weekend sale', kind: 'once', senderId: 'KOJOSTORE', message: 'Sale this weekend!', recipients: ['0241112223', '0241112224'], scheduledAt: inAMinute() },
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.deepEqual(r.body.campaign.estimate, { recipients: 2, units: 2 });
  const id = r.body.campaign.id;
  assert.equal((await dispatchDueCampaigns(h.env)).dispatched, 0, 'not due yet');
  await makeDue(id);
  const before = Number(walletOf(kojo.pid).availableUnits);
  const d1 = await dispatchDueCampaigns(h.env);
  const d2 = await dispatchDueCampaigns(h.env);
  assert.equal(d1.dispatched, 1);
  assert.equal(d2.dispatched, 0);
  const c = (await call('GET', `/customer/campaigns/${id}`, { token: kojo.token })).body.campaign;
  assert.equal(c.status, 'sent');
  assert.equal(c.runs, 1);
  assert.equal(before - Number(walletOf(kojo.pid).availableUnits), 2);
  assert.equal(cloud.get(`smsBatches/${c.lastBatchId}`)!.campaignId, id);
  assertIntegrity();
});

await step('validation: past times, unapproved Sender IDs and missing schedule are refused', async () => {
  const past = await call('POST', '/customer/campaigns', { token: kojo.token, body: { name: 'x', kind: 'once', senderId: 'KOJOSTORE', message: 'm', recipients: ['0241112223'], scheduledAt: new Date(Date.now() - 3_600_000).toISOString() } });
  assert.equal(past.status, 400);
  const sid = await call('POST', '/customer/campaigns', { token: kojo.token, body: { name: 'x', kind: 'once', senderId: 'NOTMINE', message: 'm', recipients: ['0241112223'], scheduledAt: inAMinute() } });
  assert.equal(sid.status, 400);
  const none = await call('POST', '/customer/campaigns', { token: kojo.token, body: { name: 'x', kind: 'recurring', senderId: 'KOJOSTORE', message: 'm', recipients: ['0241112223'], scheduledAt: inAMinute() } });
  assert.equal(none.status, 400);
});

await step('recurring campaign reschedules itself after each run', async () => {
  const r = await call('POST', '/customer/campaigns', {
    token: kojo.token,
    body: { name: 'Daily tip', kind: 'recurring', repeat: 'daily', senderId: 'KOJOSTORE', message: 'Tip of the day', recipients: ['0241112230'], scheduledAt: inAMinute() },
  });
  const id = r.body.campaign.id;
  await makeDue(id);
  await dispatchDueCampaigns(h.env);
  const c = (await call('GET', `/customer/campaigns/${id}`, { token: kojo.token })).body.campaign;
  assert.equal(c.status, 'scheduled');
  assert.equal(c.runs, 1);
  assert.ok(new Date(c.nextRunAt).getTime() > Date.now() + 23 * 3_600_000, c.nextRunAt);
  const cancel = await call('POST', `/customer/campaigns/${id}/cancel`, { token: kojo.token });
  assert.equal(cancel.body.campaign.status, 'cancelled');
  assert.equal((await call('POST', `/customer/campaigns/${id}/cancel`, { token: kojo.token })).status, 409);
});

await step('birthday campaign greets only today’s celebrants, by name', async () => {
  const today = zonedParts(new Date(), 'Africa/Accra');
  const mmdd = `${String(today.month).padStart(2, '0')}-${String(today.day).padStart(2, '0')}`;
  await call('POST', '/customer/contacts', { token: kojo.token, body: { firstName: 'Akua', phone: '0247770001', dateOfBirth: `1992-${mmdd}` } });
  await call('POST', '/customer/contacts', { token: kojo.token, body: { firstName: 'Kwame', phone: '0247770002', dateOfBirth: '1992-01-01' === `1992-${mmdd}` ? '1992-06-15' : '1992-01-01' } });
  const r = await call('POST', '/customer/campaigns', {
    token: kojo.token,
    body: { name: 'Birthdays', kind: 'birthday', sendTime: '08:00', senderId: 'KOJOSTORE', message: 'Happy birthday {first_name}! 🎂' },
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const id = r.body.campaign.id;
  await makeDue(id);
  await dispatchDueCampaigns(h.env);
  const c = (await call('GET', `/customer/campaigns/${id}`, { token: kojo.token })).body.campaign;
  assert.equal(c.status, 'scheduled', 'birthday campaigns keep running daily');
  const recs = cloud.list('smsRecords').filter((x) => x.data.batchId === c.lastBatchId);
  assert.equal(recs.length, 1);
  assert.equal(recs[0].data.message, 'Happy birthday Akua! 🎂');
  const next = new Date(c.nextRunAt);
  assert.equal(zonedParts(next, 'Africa/Accra').hour, 8);
  assertIntegrity();
});

await step('a due campaign the wallet can’t cover fails cleanly and notifies the customer', async () => {
  const many = numbers(300, 9000);
  const r = await call('POST', '/customer/campaigns', {
    token: kojo.token,
    body: { name: 'Too big', kind: 'once', senderId: 'KOJOSTORE', message: 'Hello all', recipients: many, scheduledAt: inAMinute() },
  });
  const id = r.body.campaign.id;
  await makeDue(id);
  const before = JSON.stringify(walletOf(kojo.pid));
  const d = await dispatchDueCampaigns(h.env);
  assert.equal(d.failed, 1);
  const c = (await call('GET', `/customer/campaigns/${id}`, { token: kojo.token })).body.campaign;
  assert.equal(c.status, 'failed');
  assert.match(c.lastError, /enough units/);
  assert.equal(JSON.stringify(walletOf(kojo.pid)).includes('availableUnits'), true);
  assert.equal(walletOf(kojo.pid).availableUnits, JSON.parse(before).availableUnits);
  const n = await call('GET', '/customer/notifications', { token: kojo.token });
  assert.ok(n.body.notifications.some((x: { title: string }) => x.title.includes('Too big')));
});

await step('time zones: next 08:00 in Accra and in Lagos', async () => {
  const at = new Date('2026-06-01T09:00:00Z');
  assert.equal(nextDailyRun('08:00', 'Africa/Accra', at).toISOString(), '2026-06-02T08:00:00.000Z');
  assert.equal(nextDailyRun('08:00', 'Africa/Lagos', new Date('2026-06-01T06:00:00Z')).toISOString(), '2026-06-01T07:00:00.000Z');
});

await step('saved templates: create, list, update, delete', async () => {
  const c = await call('POST', '/customer/templates', { token: kojo.token, body: { name: 'Reminder', body: 'Hi {first_name}, see you tomorrow.' } });
  assert.equal(c.status, 201);
  const id = c.body.template.id;
  assert.equal((await call('PUT', `/customer/templates/${id}`, { token: kojo.token, body: { name: 'Reminder', body: 'Hi {first_name}!' } })).status, 200);
  const list = await call('GET', '/customer/templates', { token: kojo.token });
  assert.equal(list.body.templates[0].body, 'Hi {first_name}!');
  // Another tenant can't touch it.
  assert.equal((await call('DELETE', `/customer/templates/${id}`, { token: ama.token })).status, 404);
  assert.equal((await call('DELETE', `/customer/templates/${id}`, { token: kojo.token })).status, 200);
});

// =====================================================================
section('Public API (/v1)');
// =====================================================================

const secretKey = (await call('POST', '/customer/api-keys', { token: kojo.token, body: { name: 'server' } })).body.apiKey.plaintext as string;

await step('GET /v1/balance', async () => {
  const r = await call('GET', '/v1/balance', { token: secretKey });
  assert.equal(r.status, 200);
  assert.equal(typeof r.body.availableUnits, 'number');
  assert.equal(typeof r.body.lowBalance, 'boolean');
});

await step('POST /v1/sms/send with per-recipient fields personalises each message', async () => {
  seedWallet(cloud, kojo.pid, 100);
  const r = await call('POST', '/v1/sms/send', {
    token: secretKey,
    headers: { 'Idempotency-Key': ikey('v1') },
    body: {
      senderId: 'KOJOSTORE',
      message: 'Hi {first_name}, order {order_id} is ready.',
      recipients: [{ phone: '0243334441', fields: { first_name: 'Ama', order_id: 'A-17' } }, { phone: '0243334442', fields: { first_name: 'Kofi', order_id: 'B-02' } }],
    },
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const texts = cloud.list('smsRecords').filter((x) => x.data.batchId === r.body.batch.id).map((x) => x.data.message).sort();
  assert.deepEqual(texts, ['Hi Ama, order A-17 is ready.', 'Hi Kofi, order B-02 is ready.']);
});

await step('POST /v1/sms/estimate reports units and whether the balance covers them', async () => {
  const r = await call('POST', '/v1/sms/estimate', { token: secretKey, body: { message: 'x'.repeat(200), recipients: ['0243334443'] } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.units, 2);
  assert.equal(r.body.sufficient, true);
});

await step('POST /v1/sms/send with scheduleAt creates a campaign (idempotent)', async () => {
  const key = ikey('sched');
  const body = { senderId: 'KOJOSTORE', message: 'Later!', recipients: ['0243334444'], scheduleAt: inAMinute() };
  const a = await call('POST', '/v1/sms/send', { token: secretKey, headers: { 'Idempotency-Key': key }, body });
  assert.equal(a.status, 201, JSON.stringify(a.body));
  assert.equal(a.body.scheduled, true);
  const b = await call('POST', '/v1/sms/send', { token: secretKey, headers: { 'Idempotency-Key': key }, body });
  assert.equal(b.status, 200);
  assert.equal(b.body.campaign.id, a.body.campaign.id);
  const list = await call('GET', '/v1/campaigns', { token: secretKey });
  assert.ok(list.body.campaigns.some((x: { id: string }) => x.id === a.body.campaign.id));
  const cancel = await call('POST', `/v1/campaigns/${a.body.campaign.id}/cancel`, { token: secretKey });
  assert.equal(cancel.body.campaign.status, 'cancelled');
});

await step('POST /v1/payments starts a checkout; webhook credits; GET shows success', async () => {
  const key = ikey('pay');
  const r = await call('POST', '/v1/payments', { token: secretKey, headers: { 'Idempotency-Key': key }, body: { packageId: 'starter', email: 'billing@kojo.example', callbackUrl: 'https://kojo.example/paid' } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.match(r.body.checkoutUrl, /^https:\/\//);
  const ref = r.body.payment.reference;
  assert.equal(r.body.payment.status, 'pending');
  const again = await call('POST', '/v1/payments', { token: secretKey, headers: { 'Idempotency-Key': key }, body: { packageId: 'starter', email: 'billing@kojo.example' } });
  assert.equal(again.body.payment.reference, ref, 'same key → same checkout');
  // A short reference for people (PJS-YYMM-NNNN); the long reference stays the key for API clients.
  const month = new Date().toISOString().slice(2, 7).replace('-', '');
  assert.match(String(r.body.payment.ref), new RegExp(`^PJS-${month}-\\d{4}$`));
  assert.equal(again.body.payment.ref, r.body.payment.ref, 'a repeated request takes no new number');
  assert.ok(ref.startsWith('pja_'), 'API clients keep the long reference');
  const before = Number(walletOf(kojo.pid).availableUnits);
  // GH₵20 package + the 2% service charge added at the gateway.
  const raw = JSON.stringify({ event: 'charge.success', data: { reference: ref, amount: 2040, currency: 'GHS' } });
  await call('POST', '/webhooks/paystack', { raw, headers: { 'x-paystack-signature': createHmac('sha512', PAYSTACK_SECRET).update(raw).digest('hex') } });
  const status = await call('GET', `/v1/payments/${ref}`, { token: secretKey });
  assert.equal(status.body.payment.status, 'success');
  assert.equal(Number(walletOf(kojo.pid).availableUnits), before + 500);
  const list = await call('GET', '/v1/payments', { token: secretKey });
  assert.ok(list.body.payments.some((p: { reference: string }) => p.reference === ref));
  assertIntegrity();
});

await step('payments: http callback URLs, unknown packages and other tenants are refused', async () => {
  const http = await call('POST', '/v1/payments', { token: secretKey, headers: { 'Idempotency-Key': ikey('pay') }, body: { units: 200, email: 'a@b.co', callbackUrl: 'http://insecure.example' } });
  assert.equal(http.status, 400);
  const otherRef = cloud.list('payments').find((p) => p.data.projectId !== kojo.pid)?.id;
  if (otherRef) assert.equal((await call('GET', `/v1/payments/${otherRef}`, { token: secretKey })).status, 404);
});

await step('POST /v1/payments prices custom top-ups on the server from units or an amount', async () => {
  const byUnits = await call('POST', '/v1/payments', { token: secretKey, headers: { 'Idempotency-Key': ikey('pay') }, body: { units: 2000, email: 'a@b.co', amountPesewas: 1, priceGhs: 0.01 } });
  assert.equal(byUnits.status, 201, JSON.stringify(byUnits.body));
  assert.equal(byUnits.body.payment.amountGhs, 80); // 2000 × Starter 0.04
  assert.equal(byUnits.body.payment.units, 2000);
  const byAmount = await call('POST', '/v1/payments', { token: secretKey, headers: { 'Idempotency-Key': ikey('pay') }, body: { amountGhs: 9.5, email: 'a@b.co' } });
  assert.equal(byAmount.status, 201, JSON.stringify(byAmount.body));
  assert.equal(byAmount.body.payment.units, 158); // floor(9.50 / 0.06)
  const tooSmall = await call('POST', '/v1/payments', { token: secretKey, headers: { 'Idempotency-Key': ikey('pay') }, body: { amountGhs: 0.99, email: 'a@b.co' } });
  assert.equal(tooSmall.status, 400);
  const pricing = await call('GET', '/v1/pricing');
  const sms = pricing.body.services.find((x: { service: string }) => x.service === 'sms');
  assert.deepEqual(sms.effectiveTiers.map((t: { minAmountGhs: number; rateGhs: number }) => [t.minAmountGhs, t.rateGhs]), [[0, 0.06], [10, 0.05], [20, 0.04]]);
  assert.equal(sms.minCustomAmountGhs, 1);
});

await step('admin edits custom tiers; invalid tiers are refused; checkouts follow the new tiers', async () => {
  const root = await h.token('root', 'root@ops.example');
  const bad = await call('PUT', '/admin/pricing/sms', { token: root, body: { customTiers: [{ minAmountGhs: 0, rateGhs: 0.06, label: 'A' }, { minAmountGhs: 0, rateGhs: 0.05, label: 'B' }] } });
  assert.equal(bad.status, 400);
  assert.equal((await call('PUT', '/admin/pricing/sms', { token: root, body: { customTiers: [{ minAmountGhs: 0, rateGhs: 0, label: 'Free' }] } })).status, 400);
  const ok = await call('PUT', '/admin/pricing/sms', { token: root, body: { customTiers: [{ minAmountGhs: 0, rateGhs: 0.055, label: 'Flat' }], usePackageRates: false, minCustomAmountGhs: 2, maxCustomAmountGhs: 100 } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const r = await call('POST', '/v1/payments', { token: secretKey, headers: { 'Idempotency-Key': ikey('pay') }, body: { amountGhs: 50, email: 'a@b.co' } });
  assert.equal(r.body.payment.units, 909); // floor(50 / 0.055), package rates off
  assert.equal((await call('POST', '/v1/payments', { token: secretKey, headers: { 'Idempotency-Key': ikey('pay') }, body: { amountGhs: 101, email: 'a@b.co' } })).status, 400);
  assert.equal((await call('POST', '/v1/payments', { token: secretKey, headers: { 'Idempotency-Key': ikey('pay') }, body: { amountGhs: 1.5, email: 'a@b.co' } })).status, 400);
  // Back to the defaults for later steps.
  await call('PUT', '/admin/pricing/sms', { token: root, body: { customTiers: [{ minAmountGhs: 0, rateGhs: 0.06, label: 'Small top-up' }, { minAmountGhs: 10, rateGhs: 0.05, label: 'Medium top-up' }], usePackageRates: true, minCustomAmountGhs: 1, maxCustomAmountGhs: 50000 } });
  h.reset();
});

await step('publishable keys can’t create payments or schedules', async () => {
  const pub = cloud.list('apiKeys').find((k) => k.data.projectId === kojo.pid);
  void pub;
  const adminTok = await h.token('root', 'root@ops.example');
  const created = await call('POST', `/admin/projects/${kojo.pid}/api-keys/publishable`, {
    token: adminTok,
    body: { name: 'web form', recipientMode: 'any', recipientList: [], rateLimitPerMinute: 5, rateLimitPerHour: 50, rateLimitPerDay: 100, lifetimeUnitCap: 100, expiresAt: null },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const pk = created.body.apiKey?.plaintext ?? created.body.plaintext;
  assert.equal((await call('POST', '/v1/payments', { token: pk, headers: { 'Idempotency-Key': ikey('pay') }, body: { units: 200, email: 'a@b.co' } })).status, 403);
  assert.equal(
    (await call('POST', '/v1/sms/send', { token: pk, headers: { 'Idempotency-Key': ikey() }, body: { senderId: 'KOJOSTORE', message: 'x', recipients: ['0243334445'], scheduleAt: inAMinute() } })).status,
    403,
  );
});

// =====================================================================
section('Monitoring');
// =====================================================================

const rootTok = await h.token('root', 'root@ops.example');

await step('normal sign-up steps (not yet registered, email not confirmed) are not logged as security events', async () => {
  const before = (await call('GET', '/admin/monitoring?range=1h', { token: rootTok })).body.security.byType.forbidden ?? 0;
  // Signed in with Firebase but not registered yet → 403 "not a customer".
  const fresh = await h.token('newbie', 'newbie@example.com', { claims: { email_verified: false } });
  const me = await call('GET', '/customer/me', { token: fresh, headers: { 'CF-Connecting-IP': '203.0.113.9' } });
  assert.equal(me.status, 403);
  const reg = await call('POST', '/customer/register', { token: fresh, headers: { 'CF-Connecting-IP': '203.0.113.9' }, body: { displayName: 'New Bie', organisationName: 'Newbie Ltd', acceptedTerms: true } });
  assert.equal(reg.status, 403, JSON.stringify(reg.body));
  const after = (await call('GET', '/admin/monitoring?range=1h', { token: rootTok })).body;
  assert.equal(after.security.byType.forbidden ?? 0, before, 'not counted as forbidden');
  assert.ok(!after.security.topIps.some((x: { ip: string }) => x.ip === '203.0.113.9'));
});

await step('the every-minute job still sends due campaigns when the database index is missing, and says so plainly', async () => {
  const r = await call('POST', '/customer/campaigns', {
    token: kojo.token,
    body: { name: 'Index fallback', kind: 'once', senderId: 'KOJOSTORE', message: 'Fallback works', recipients: ['0241112299'], scheduledAt: inAMinute() },
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  await makeDue(r.body.campaign.id);
  cloud.missingIndexes.add('campaigns');
  try {
    const d = await dispatchDueCampaigns(h.env);
    assert.equal(d.dispatched, 1);
    assert.equal(d.failed, 0);
  } finally {
    cloud.missingIndexes.delete('campaigns');
  }
  // Elsewhere a missing index is a short, plain message — never the raw database error.
  cloud.missingIndexes.add('walletTransactions');
  try {
    const t = await call('GET', '/customer/wallet/transactions', { token: kojo.token });
    assert.equal(t.status, 503, JSON.stringify(t.body));
    assert.equal(t.body.error.code, 'index_missing');
    assert.ok(!/console\.firebase|requires an index/i.test(JSON.stringify(t.body)));
  } finally {
    cloud.missingIndexes.delete('walletTransactions');
  }
  assert.match(jobErrorSummary(new MissingIndexError('campaigns', null)), /index missing \(campaigns\).*firestore:indexes/);
});

await step('every request is counted by route, status and latency', async () => {
  for (let i = 0; i < 5; i++) await call('GET', '/customer/wallet', { token: ama.token });
  const m = await call('GET', '/admin/monitoring?range=1h', { token: rootTok });
  assert.equal(m.status, 200, JSON.stringify(m.body).slice(0, 200));
  assert.ok(m.body.totals.requests >= 5, `requests ${m.body.totals.requests}`);
  assert.ok(m.body.routes.some((r: { route: string }) => r.route === 'customer/wallet'));
  assert.ok(m.body.totals.p95Ms !== null);
  assert.equal(m.body.series.length, 60);
  assert.ok(m.body.sms.sent > 0, 'SMS delivery counted');
  assert.ok(m.body.sms.providerCalls > 0);
});

await step('bad API keys and failed sign-ins are recorded as security events with the IP', async () => {
  for (let i = 0; i < 3; i++) {
    await call('GET', '/v1/balance', { token: 'pk_live_000000000000000000_garbage', headers: { 'CF-Connecting-IP': '198.51.100.7' } });
  }
  await call('GET', '/customer/me', { token: 'not.a.token', headers: { 'CF-Connecting-IP': '198.51.100.7' } });
  const m = await call('GET', '/admin/monitoring?range=1h', { token: rootTok });
  assert.ok(m.body.security.byType.bad_api_key >= 3, JSON.stringify(m.body.security));
  assert.ok(m.body.security.byType.auth_failed >= 1);
  assert.ok(m.body.security.topIps.some((x: { ip: string; events: number }) => x.ip === '198.51.100.7' && x.events >= 4));
  assert.ok(m.body.events.security.some((e: { type: string; ip: string }) => e.type === 'bad_api_key' && e.ip === '198.51.100.7'));
});

await step('server errors are captured with their request ID', async () => {
  cloud.put('admins/broken', { email: 'broken@ops.example', role: 'not-a-role', status: 'active', createdAt: new Date().toISOString() });
  const r = await call('GET', '/admin/me', { token: await h.token('broken', 'broken@ops.example') });
  assert.equal(r.status, 500);
  const m = await call('GET', '/admin/monitoring?range=1h', { token: rootTok });
  assert.ok(m.body.totals.errors5xx >= 1);
  const ev = m.body.events.errors.find((e: { requestId: string }) => e.requestId === r.body.error.requestId);
  assert.ok(ev, 'the error event carries the same request ID the user saw');
  assert.ok(m.body.routes.find((x: { route: string; errors: number }) => x.route === 'admin/me')!.errors >= 1);
});

await step('browser crashes reported by the apps show up (validated, rate-limited)', async () => {
  const ok = await call('POST', '/monitor/client-error', { body: { app: 'customer', message: 'TypeError: x is undefined', url: '/wallet', stack: 'at Wallet (wallet.tsx:10)' } });
  assert.equal(ok.status, 202);
  assert.equal((await call('POST', '/monitor/client-error', { body: { app: 'hacker', message: 'x' } })).status, 400);
  assert.equal((await call('POST', '/monitor/client-error', { raw: 'x'.repeat(9000) })).status, 413);
  const m = await call('GET', '/admin/monitoring?range=1h', { token: rootTok });
  assert.ok(m.body.totals.clientErrors >= 1);
  assert.ok(m.body.events.client.some((e: { message: string }) => e.message.includes('x is undefined')));
  const statuses: number[] = [];
  for (let i = 0; i < 35; i++) statuses.push((await call('POST', '/monitor/client-error', { body: { app: 'admin', message: 'spam' }, headers: { 'CF-Connecting-IP': '203.0.113.50' } })).status);
  assert.ok(statuses.includes(429), 'reports are rate-limited per IP');
});

await step('monitoring is for admins only', async () => {
  const viewer = await h.seedAdmin('mon_viewer', 'viewer');
  assert.equal((await call('GET', '/admin/monitoring', { token: viewer })).status, 403);
  assert.equal((await call('GET', '/admin/monitoring', { token: ama.token })).status, 403);
});

await step('an error spike raises a bell alert and emails operators once', async () => {
  await call('PUT', '/admin/settings/notifications', {
    token: rootTok,
    body: { adminAlertEmails: ['ops@example.com'], emailOnSenderIdRequest: false, emailOnNewCustomer: false, emailOnPaymentReceived: false, emailOnProviderLowBalance: false, emailOnIncidents: true, providerLowBalanceCredits: null },
  });
  h.reset();
  const { minuteKey } = await import('../src/lib/monitor');
  const key = minuteKey(new Date());
  cloud.put(`metricsMinute/${key}`, { ...(cloud.get(`metricsMinute/${key}`) ?? {}), req: 100, e5: 30 });
  const alerts = await call('GET', '/admin/alerts', { token: rootTok });
  assert.ok(alerts.body.alerts.some((a: { type: string }) => a.type === 'error_spike'), JSON.stringify(alerts.body.alerts.map((a: { type: string }) => a.type)));
  const { checkIncidents } = await import('../src/services/monitoring');
  const before = cloud.emails.length;
  await checkIncidents(h.env);
  await checkIncidents(h.env);
  const sent = cloud.emails.slice(before).filter((e) => e.subject.includes('Server errors'));
  assert.equal(sent.length, 1, 'once per hour, not every check');
});

await step('everything above left every wallet consistent with its ledger', async () => {
  assertIntegrity();
});


// =====================================================================
section('Sender IDs: registration with the SMS provider (its new rule)');
// =====================================================================

const ARK: Partial<Env> = {
  SMS_PROVIDER: 'arkesel',
  ARKESEL_API_KEY: 'k',
  ARKESEL_WEBHOOK_URL: 'https://api.example/webhooks/arkesel',
  ARKESEL_WEBHOOK_SECRET: 'arksec',
};
const D2 = 'We send appointment reminders and payment receipts to the members of our microfinance group.';

await step('an approved Sender ID is registered with the provider and can\'t send until the networks approve it', async () => {
  cloud.provider.mode = 'ok';
  cloud.provider.delayMs = 0;
  cloud.provider.requireApprovedSender = true;
  const yaa = await h.signUp('askese', 'askese@example.com', 'Askese Microfinance');
  seedWallet(cloud, projectOf('askese'), 50);
  const r = await call('POST', '/customer/sender-ids', { token: yaa, body: { value: 'Askese MFY', purpose: 'Business Notifications', description: D2 }, env: ARK });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.decision, 'approved');
  // Registered at the provider with the customer's own description and organisation.
  const reg = cloud.provider.senderIds.get('Askese MFY');
  assert.ok(reg, 'registered with the provider');
  assert.equal(reg!.description, D2);
  assert.equal(reg!.organization_type, 'Company');
  assert.equal(reg!.organization_name, 'Askese Microfinance');
  assert.match(String(reg!.callback_url), /\/webhooks\/arkesel\/sender-id\?token=arksec$/);
  assert.equal(cloud.get('senderIds/Askese MFY')!.providerRegistration && (cloud.get('senderIds/Askese MFY')!.providerRegistration as { status: string }).status, 'pending');
  // Customer sees "Awaiting network approval".
  const list = await call('GET', '/customer/sender-ids', { token: yaa, env: ARK });
  assert.equal(list.body.senderIds[0].providerStatus, 'review');
  // Sending now is refused up front with a clear reason — no failed batch, no units taken.
  const before = Number(cloud.get(`wallets/${projectOf('askese')}`)!.availableUnits);
  const sent = await call('POST', '/customer/sms/send', { token: yaa, headers: { 'Idempotency-Key': ikey() }, body: { senderId: 'Askese MFY', message: 'Hello', recipients: ['0241119911'] }, env: ARK });
  assert.equal(sent.status, 400, JSON.stringify(sent.body));
  assert.match(sent.body.error.message, /waiting for approval by the mobile networks/);
  assert.equal(Number(cloud.get(`wallets/${projectOf('askese')}`)!.availableUnits), before);

  // The provider approves and calls back (unsigned: we re-read the status).
  cloud.provider.senderIds.get('Askese MFY')!.status = 'approved';
  assert.equal((await call('POST', '/webhooks/arkesel/sender-id?token=wrong', { body: { data: { sender_id: 'Askese MFY' } }, env: ARK })).status, 401);
  const cb = await call('POST', '/webhooks/arkesel/sender-id?token=arksec', { body: { event: 'sender_id.status.updated', data: { sender_id: 'Askese MFY', verification_status: 'approved' } }, env: ARK });
  assert.equal(cb.status, 200, JSON.stringify(cb.body));
  assert.equal(cb.body.status, 'approved');
  const n = await call('GET', '/customer/notifications', { token: yaa, env: ARK });
  assert.ok(n.body.notifications.some((x: { title: string }) => x.title === 'Sender ID "Askese MFY" is ready to send'));
  const ok = await call('POST', '/customer/sms/send', { token: yaa, headers: { 'Idempotency-Key': ikey() }, body: { senderId: 'Askese MFY', message: 'Hello', recipients: ['0241119912'] }, env: ARK });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  await drainBackground();
  assert.equal(cloud.get(`smsBatches/${ok.body.batch.id}`)!.submittedCount, 1);
});

await step('older approved names are registered by the background job; a refusal explains itself', async () => {
  // An approved name that was never registered (from before the rule).
  const kwabena = await h.signUp('kwabena', 'kwabena@example.com', 'Kwabena Clinic');
  seedWallet(cloud, projectOf('kwabena'), 50);
  await call('POST', '/customer/sender-ids', { token: kwabena, body: { value: 'KwabClinic', purpose: 'Business Notifications', description: D2 } });
  assert.equal(cloud.get('senderIds/KwabClinic')!.status, 'approved');
  assert.equal(cloud.provider.senderIds.has('KwabClinic'), false, 'not registered yet');
  // Before the job runs, a send reaches the provider, which refuses the name.
  const sent = await call('POST', '/customer/sms/send', { token: kwabena, headers: { 'Idempotency-Key': ikey() }, body: { senderId: 'KwabClinic', message: 'Hi', recipients: ['0241119913'] }, env: ARK });
  assert.equal(sent.status, 201);
  await drainBackground();
  const batch = await call('GET', `/customer/sms/batches/${sent.body.batch.id}`, { token: kwabena, env: ARK });
  assert.equal(batch.body.batch.failedCount, 1);
  assert.match(batch.body.records[0].error, /Sender ID not approved by the networks/);
  assert.ok(!/arkesel|provider:/i.test(batch.body.records[0].error), 'plain wording for customers');
  assert.ok(cloud.provider.senderIds.has('KwabClinic'), 'the refusal registered the name for review');
  // The job follows it to a decision.
  cloud.provider.senderIds.get('KwabClinic')!.status = 'rejected';
  cloud.provider.senderIds.get('KwabClinic')!.comment = 'Looks like a hospital brand.';
  const r = await refreshProviderRegistrations({ ...h.env, ...ARK } as Env);
  assert.ok(r.rejected >= 1, JSON.stringify(r));
  const list = await call('GET', '/customer/sender-ids', { token: kwabena, env: ARK });
  assert.equal(list.body.senderIds[0].providerStatus, 'rejected');
  assert.equal(list.body.senderIds[0].providerNote, 'Looks like a hospital brand.');
  const again = await call('POST', '/customer/sms/send', { token: kwabena, headers: { 'Idempotency-Key': ikey() }, body: { senderId: 'KwabClinic', message: 'Hi', recipients: ['0241119914'] }, env: ARK });
  assert.equal(again.status, 400);
  assert.match(again.body.error.message, /not approved by the mobile networks: Looks like a hospital brand/);
});

await step('numbers the provider lists as invalid fail on their own; the rest keep the right message ids', async () => {
  const sent = await call('POST', '/customer/sms/send', { token: (await h.token('askese', 'askese@example.com')), headers: { 'Idempotency-Key': ikey() }, body: { senderId: 'Askese MFY', message: 'Hi all', recipients: ['0241119921', '0200000001', '0241119922'] }, env: ARK });
  assert.equal(sent.status, 201, JSON.stringify(sent.body));
  await drainBackground();
  const recs = cloud.list('smsRecords').filter((x) => x.data.batchId === sent.body.batch.id);
  const by = (n: string) => recs.find((x) => x.data.recipient === n)!.data;
  assert.equal(by('233200000001').status, 'failed');
  assert.match(String(by('233200000001').providerError), /Invalid phone number/);
  assert.equal(by('233241119921').status, 'submitted');
  assert.equal(by('233241119922').status, 'submitted');
  assert.notEqual(by('233241119921').providerMessageId, by('233241119922').providerMessageId);
  assert.ok(String(by('233241119921').providerMessageId).startsWith('prov-'));
});

await step('accounts that must register in the provider portal: admins are told, and can re-check', async () => {
  cloud.provider.registrationMode = 'portal';
  const esi2 = await h.signUp('esi2', 'esi2@example.com', 'Esi Tours');
  await call('POST', '/customer/sender-ids', { token: esi2, body: { value: 'EsiTours', purpose: 'Business Notifications', description: D2 }, env: ARK });
  assert.equal((cloud.get('senderIds/EsiTours')!.providerRegistration as { status: string }).status, 'portal');
  const adminTok = await h.token('root', 'root@ops.example');
  // Registered by hand in the portal, then "Check with provider".
  cloud.provider.registrationMode = 'api';
  cloud.provider.senderIds.set('EsiTours', { status: 'approved', description: D2, organization_type: 'Company', organization_name: 'Esi Tours', callback_url: null, comment: null });
  const sync = await call('POST', '/admin/sender-ids/EsiTours/provider-sync', { token: adminTok, body: {}, env: ARK });
  assert.equal(sync.status, 200, JSON.stringify(sync.body));
  assert.equal(sync.body.providerRegistration.status, 'approved');
  cloud.provider.requireApprovedSender = false;
});

// =====================================================================
section('Sender IDs: automatic approval and provider verification');
// =====================================================================

await step('a Sender ID keeps the exact letter case it was registered with; other cases count as the same name', async () => {
  const D = 'We send order confirmations, delivery updates and receipts to customers of our bakery.';
  const abena = await h.signUp('abena', 'abena@example.com', 'Abena Bakes');
  const r = await call('POST', '/customer/sender-ids', { token: abena, body: { value: 'AbenaBakes', purpose: 'Business Notifications', description: D } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.decision, 'approved');
  assert.ok(cloud.get('senderIds/AbenaBakes'), 'stored exactly as typed');
  assert.equal(cloud.get('senderIds/ABENABAKES'), null, 'not upper-cased');
  const list = await call('GET', '/customer/sender-ids', { token: abena });
  assert.equal(list.body.senderIds[0].value, 'AbenaBakes');
  // Someone else asking for "ABENABAKES" is held for a person, not approved instantly.
  const other = await h.signUp('kwesi', 'kwesi@example.com', 'Kwesi Ventures');
  const dupe = await call('POST', '/customer/sender-ids', { token: other, body: { value: 'ABENABAKES', purpose: 'Business Notifications', description: D } });
  assert.equal(dupe.body.decision, 'review', JSON.stringify(dupe.body));
});

await step('a clean request is approved at once; the first accepted message marks it verified', async () => {
  const kofi = await h.signUp('kofi', 'kofi@example.com', 'Kofi Prints');
  const D = 'We send print job ready alerts and delivery updates to customers of our print shop.';
  const r = await call('POST', '/customer/sender-ids', { token: kofi, body: { value: 'KOFIPRINTS', purpose: 'Business Notifications', description: D } });
  assert.equal(r.body.decision, 'approved', JSON.stringify(r.body));
  assert.equal(r.body.senderId.providerStatus, 'not_sent');
  assert.equal(cloud.get('senderIds/KOFIPRINTS')!.approvedByAdminUid, 'system:auto-check');
  seedWallet(cloud, projectOf('kofi'), 50);

  const LIVE: Partial<Env> = { SMS_PROVIDER: 'arkesel', ARKESEL_API_KEY: 'k' };
  cloud.provider.mode = 'ok';
  cloud.provider.delayMs = 0;
  const sent = await call('POST', '/customer/sms/send', { token: kofi, headers: { 'Idempotency-Key': ikey() }, body: { senderId: 'KOFIPRINTS', message: 'Your print job is ready.', recipients: ['0241112233'] }, env: LIVE });
  assert.equal(sent.status, 201, JSON.stringify(sent.body));
  await drainBackground();
  // The provider accepted a message from it: that proves the name works,
  // so it is verified straight away (no waiting for a delivery receipt).
  const list = await call('GET', '/customer/sender-ids', { token: kofi });
  assert.equal(list.body.senderIds[0].providerStatus, 'verified');
  assert.ok(list.body.senderIds[0].providerVerifiedAt);
  assert.ok(!cloud.get(`smsBatches/${sent.body.batch.id}`)!.senderProviderPending);

  // Later sends don't touch the assignment again.
  await call('POST', '/customer/sms/send', { token: kofi, headers: { 'Idempotency-Key': ikey() }, body: { senderId: 'KOFIPRINTS', message: 'Second.', recipients: ['0241112234'] }, env: LIVE });
  await drainBackground();
  assert.equal((await call('GET', '/customer/sender-ids', { token: kofi })).body.senderIds[0].providerStatus, 'verified');
});

await step('if our provider refuses the Sender ID, the customer is told and units come back', async () => {
  const efua = await h.signUp('efua', 'efua@example.com', 'Efua Fabrics');
  const D = 'We send new fabric arrivals and order pickup reminders to customers of our fabric store.';
  const r = await call('POST', '/customer/sender-ids', { token: efua, body: { value: 'EFUAFAB', purpose: 'Business Notifications', description: D } });
  assert.equal(r.body.decision, 'approved');
  seedWallet(cloud, projectOf('efua'), 20);
  cloud.provider.mode = 'http400';
  await call('POST', '/customer/sms/send', { token: efua, headers: { 'Idempotency-Key': ikey() }, body: { senderId: 'EFUAFAB', message: 'New prints in store.', recipients: ['0241113344'] }, env: { SMS_PROVIDER: 'arkesel', ARKESEL_API_KEY: 'k' } });
  await drainBackground();
  cloud.provider.mode = 'ok';
  // The refusal also submitted the name to the provider's review.
  const list = await call('GET', '/customer/sender-ids', { token: efua, env: { SMS_PROVIDER: 'arkesel', ARKESEL_API_KEY: 'k' } });
  assert.equal(list.body.senderIds[0].providerStatus, 'review');
  assert.ok(cloud.provider.senderIds.has('EFUAFAB'));
  assert.equal(Number(walletOf(projectOf('efua')).availableUnits), 20, 'units returned');
  const n = await call('GET', '/customer/notifications', { token: efua });
  assert.ok(n.body.notifications.some((x: { title: string }) => /not accepted by our provider/.test(x.title)));
  // An admin who confirmed with the provider can override it.
  const fix = await call('POST', '/admin/sender-ids/EFUAFAB/assignments/' + projectOf('efua') + '/provider-status', { token: await h.token('root', 'root@ops.example'), body: { status: 'verified' } });
  assert.equal(fix.status, 200, JSON.stringify(fix.body));
  assert.equal(fix.body.assignment.providerStatus, 'verified');
});

await step('the admin queue shows the customer\'s purpose, description and why it needs review', async () => {
  const yaa = await h.signUp('yaa', 'yaa@example.com', 'Yaa Logistics');
  const D = 'We send parcel tracking updates and delivery confirmations to customers across Kumasi.';
  const r = await call('POST', '/customer/sender-ids', { token: yaa, body: { value: 'G00GLEYAA', purpose: 'Transactional & Alerts', description: D } });
  assert.equal(r.status, 400, 'look-alike of a brand at the start is refused');
  const rv = await call('POST', '/customer/sender-ids', { token: yaa, body: { value: 'DHLYAA', purpose: 'Transactional & Alerts', description: D } });
  assert.equal(rv.body.decision, 'review');
  const q = await call('GET', '/admin/sender-ids/queue', { token: await h.token('root', 'root@ops.example') });
  const row = q.body.pendingValues.find((v: { value: string }) => v.value === 'DHLYAA');
  assert.equal(row.description, D);
  assert.equal(row.purpose, 'Transactional & Alerts');
  assert.equal(row.autoCheck.verdict, 'review');
  assert.ok(!q.body.pendingAssignments.some((a: { senderId: string }) => a.senderId === 'DHLYAA'), 'not listed twice');
});

await step('auto-approval can be switched off: every request then waits for an admin', async () => {
  const root = await h.token('root', 'root@ops.example');
  const cur = (await call('GET', '/admin/settings', { token: root })).body.settings.sms;
  await call('PUT', '/admin/settings/sms', { token: root, body: { ...cur, senderIdAutoApproval: false } });
  const ato = await h.signUp('ato', 'ato@example.com', 'Ato Farms');
  const r = await call('POST', '/customer/sender-ids', { token: ato, body: { value: 'ATOFARMS', purpose: 'Business Notifications', description: 'We send harvest updates and order delivery times to customers who buy from our farm.' } });
  assert.equal(r.body.decision, 'review');
  assert.equal(r.body.senderId.status, 'pending');
  await call('PUT', '/admin/settings/sms', { token: root, body: { ...cur, senderIdAutoApproval: true } });
});

// =====================================================================
section('Content filter, project page and profit reports');
// =====================================================================

await step('a message blocked by the content filter says why (likely words) and costs nothing', async () => {
  const MSG = 'We sincerely apologise for the earlier inconvenience with our data bundle which resulted in the refund\nThe network issue has been resolved, and data bundle services are fully operational.\nYou may now proceed to place your order.\nThank you for your patience and for choosing ProfJero Connect.';
  cloud.provider.mode = 'ok';
  cloud.provider.delayMs = 0;
  // The name itself is approved by the networks; only the wording is a problem.
  cloud.put('senderIds/KOJOSTORE', { ...cloud.get('senderIds/KOJOSTORE')!, providerRegistration: { status: 'approved', message: null, comment: null, submittedAt: null, reviewedAt: null, checkedAt: new Date().toISOString() } });
  const before = Number(walletOf(kojo.pid).availableUnits);
  const sent = await call('POST', '/customer/sms/send', { token: kojo.token, headers: { 'Idempotency-Key': ikey() }, body: { senderId: 'KOJOSTORE', message: MSG, recipients: ['0241112290'] }, env: { SMS_PROVIDER: 'arkesel', ARKESEL_API_KEY: 'k' } });
  assert.equal(sent.status, 201, JSON.stringify(sent.body));
  await drainBackground();
  const b = await call('GET', `/customer/sms/batches/${sent.body.batch.id}`, { token: kojo.token });
  assert.equal(b.body.batch.failedCount, 1);
  const err = b.body.records[0].error as string;
  assert.match(err, /^Refused by SMS provider — its content filter/);
  assert.match(err, /ProfJero's own content rules allowed this message/);
  assert.ok(!/arkesel/i.test(err), err);
  assert.equal(Number(walletOf(kojo.pid).availableUnits), before, 'nothing charged');
  // Admins still see the provider's own words.
  const rec = cloud.list('smsRecords').find((x) => x.data.batchId === sent.body.batch.id)!;
  assert.match(String(rec.data.providerError), /prohibited content/);
  // Not mistaken for a Sender ID problem.
  const a = cloud.get(`senderIdAssignments/${kojo.pid}__KOJOSTORE`)!;
  assert.notEqual(a.providerStatus, 'rejected');
});

await step('ProfJero content rules: ordinary business wording (the owner\'s example) passes; risky wording is blocked or flagged', async () => {
  const EXAMPLE = 'Dear customer, we sincerely apologise for the inconvenience caused by the refund of your data bundle order. Our services are now fully operational, with fast delivery. Kindly place your order again at https://profjeroconnect.pages.dev/data Thank you for your patience and for choosing ProfJero Connect.';
  assert.deepEqual(matchContentRules(EXAMPLE, DEFAULT_CONTENT_RULES), [], 'no default rule matches the example');
  cloud.provider.mode = 'ok';
  cloud.provider.delayMs = 0;
  // The fake provider refuses "refund" like the real API does, so send the
  // example through the mock provider: this checks OUR rules only.
  const ok = await call('POST', '/customer/sms/send', { token: kojo.token, headers: { 'Idempotency-Key': ikey() }, body: { senderId: 'KOJOSTORE', message: EXAMPLE, recipients: ['0241112291'] } });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));

  // A phishing message is refused up front, naming the rule; no units move.
  const before = Number(walletOf(kojo.pid).availableUnits);
  const bad = await call('POST', '/customer/sms/send', { token: kojo.token, headers: { 'Idempotency-Key': ikey() }, body: { senderId: 'KOJOSTORE', message: 'Your account will be suspended. Send your MoMo PIN to 0240000000 now.', recipients: ['0241112292'] } });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error.message, /^Blocked by ProfJero content rules: Asks for a PIN, password or code \(matched "(your momo pin|account will be suspended)"\)/);
  assert.equal(Number(walletOf(kojo.pid).availableUnits), before);
  // Also through the public API and for campaigns.
  const api = await call('POST', '/v1/sms/send', { token: secretKey, headers: { 'Idempotency-Key': ikey() }, body: { senderId: 'KOJOSTORE', message: 'Congratulations, you have won GHS 5,000! Claim your prize today.', recipients: ['0241112293'] } });
  assert.equal(api.status, 400, JSON.stringify(api.body));
  assert.match(api.body.error.message, /Blocked by ProfJero content rules: Prize, lottery/);
  const camp = await call('POST', '/customer/campaigns', { token: kojo.token, body: { name: 'Bad', kind: 'once', senderId: 'KOJOSTORE', message: 'This is MTN MoMo team, your account has been blocked.', recipients: ['0241112294'], scheduledAt: new Date(Date.now() + 3600_000).toISOString() } });
  assert.equal(camp.status, 400);

  // Warn-only rules don't block.
  const warn = await call('POST', '/customer/sms/send', { token: kojo.token, headers: { 'Idempotency-Key': ikey() }, body: { senderId: 'KOJOSTORE', message: 'See our new menu: bit.ly/menu', recipients: ['0241112295'] } });
  assert.equal(warn.status, 201);

  // Customers get the enabled rules so the composer can warn as they type.
  const cfg = await call('GET', '/customer/config', { token: kojo.token });
  assert.ok(cfg.body.contentRules.some((r: { id: string }) => r.id === 'phishing'));

  // Admins edit the rules: switch phishing to warn-only → the message goes through.
  const cur = await call('GET', '/admin/settings', { token: rootTok });
  const sms = cur.body.settings.sms;
  const edited = sms.contentRules.map((r: { id: string }) => (r.id === 'phishing' ? { ...r, action: 'warn' } : r));
  const put = await call('PUT', '/admin/settings/sms', { token: rootTok, body: { ...sms, contentRules: edited } });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  const again = await call('POST', '/customer/sms/send', { token: kojo.token, headers: { 'Idempotency-Key': ikey() }, body: { senderId: 'KOJOSTORE', message: 'Your account will be suspended unless you renew.', recipients: ['0241112296'] } });
  assert.equal(again.status, 201, JSON.stringify(again.body));
  // A bad rule is refused by validation.
  const invalid = await call('PUT', '/admin/settings/sms', { token: rootTok, body: { ...sms, contentRules: [{ id: 'x y', label: '', terms: [], action: 'block', enabled: true }] } });
  assert.equal(invalid.status, 400);
  await call('PUT', '/admin/settings/sms', { token: rootTok, body: { ...sms, contentRules: DEFAULT_CONTENT_RULES } });
});

await step('provider test: super admins only; the temporary diagnostics route is closed unless its token is set', async () => {
  await h.seedAdmin('fin2', 'finance');
  assert.equal((await call('POST', '/admin/sms/provider-test', { token: await h.token('fin2', 'fin2@ops.example'), body: { senderId: 'X', recipient: '0241', message: 'x' } })).status, 403);
  const r = await call('POST', '/admin/sms/provider-test', { token: rootTok, body: { senderId: 'KOJOSTORE', recipient: '0241234567', message: 'Hello from the provider test.' }, env: { ARKESEL_API_KEY: 'k' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.provider.httpStatus, 200);
  assert.equal(r.body.request.recipient, '233241234567');
  assert.equal((await call('POST', '/webhooks/diag/provider-test', { headers: { 'X-Diag-Token': 'anything' }, body: { senderId: 'A', recipient: 'b', message: 'c' } })).status, 404);
  const tok = 'd'.repeat(40);
  assert.equal((await call('POST', '/webhooks/diag/provider-test', { headers: { 'X-Diag-Token': 'wrong' }, body: {}, env: { DIAG_TOKEN: tok } })).status, 404);
  const ok = await call('POST', '/webhooks/diag/provider-test', { headers: { 'X-Diag-Token': tok }, body: { senderId: 'KOJOSTORE', recipient: '0241234567', message: 'Your refund is ready.' }, env: { DIAG_TOKEN: tok, ARKESEL_API_KEY: 'k' } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.provider.httpStatus, 422, 'fake provider refuses "refund"');
  assert.equal(ok.body.profjeroRules, 'no ProfJero rule matched');
});

await step('email: the Gmail sender speaks SMTP correctly; a bad sender address is reported, not hidden', async () => {
  const { smtpSend, SmtpError } = await import('../src/lib/smtp');
  const { emailConfigSummary } = await import('../src/services/mailer');
  // Scripted fake mail server on a pair of in-memory streams.
  const toClient = new TransformStream<Uint8Array, Uint8Array>();
  const toServer = new TransformStream<Uint8Array, Uint8Array>();
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const seen: string[] = [];
  let data = '';
  const server = (async (authOk: boolean) => {
    const w = toClient.writable.getWriter();
    const r = toServer.readable.getReader();
    const say = (l: string) => w.write(enc.encode(`${l}\r\n`));
    await say('220 smtp.gmail.com ESMTP ready');
    let buf = '';
    let inData = false;
    for (;;) {
      const { value, done } = await r.read();
      if (done) break;
      buf += dec.decode(value);
      let nl: number;
      while ((nl = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 2);
        if (inData) {
          if (line === '.') { inData = false; await say('250 2.0.0 OK queued'); } else data += `${line}\n`;
          continue;
        }
        seen.push(line.startsWith('AUTH PLAIN') ? 'AUTH PLAIN <hidden>' : line);
        if (line.startsWith('EHLO')) { await say('250-smtp.gmail.com at your service'); await say('250 AUTH LOGIN PLAIN'); }
        else if (line.startsWith('AUTH PLAIN')) await say(authOk ? '235 2.7.0 Accepted' : '535-5.7.8 Username and Password not accepted.');
        else if (line.startsWith('MAIL FROM') || line.startsWith('RCPT TO')) await say('250 2.1.0 OK');
        else if (line === 'DATA') { inData = true; await say('354 Go ahead'); }
        else if (line === 'QUIT') { await say('221 2.0.0 closing'); await w.close(); return; }
      }
    }
  })(true);
  await smtpSend({ readable: toClient.readable, writable: toServer.writable }, {
    user: 'profjero.org@gmail.com', pass: 'abcd efgh ijkl mnop', fromName: 'ProfJero Connect', to: ['customer@example.com'],
    subject: 'Délivery update ✓', text: 'Your bundle is on hold.', html: '<p>Your bundle is on hold.</p>',
  });
  await server;
  assert.deepEqual(seen, ['EHLO profjeroconnect', 'AUTH PLAIN <hidden>', 'MAIL FROM:<profjero.org@gmail.com>', 'RCPT TO:<customer@example.com>', 'DATA', 'QUIT']);
  assert.match(data, /^From: "ProfJero Connect" <profjero\.org@gmail\.com>$/m);
  assert.match(data, /^Date: \w{3}, \d{2} \w{3} \d{4} \d{2}:\d{2}:\d{2} \+0000$/m);
  assert.match(data, /^Message-ID: <[0-9a-f]+\.\d+@gmail\.com>$/m);
  assert.match(data, /^Auto-Submitted: auto-generated$/m);
  assert.match(data, /^Subject: =\?UTF-8\?B\?/m, 'non-ASCII subject encoded');
  assert.match(data, /Content-Type: multipart\/alternative/);
  assert.match(data, /Content-Type: text\/plain; charset=UTF-8\nContent-Transfer-Encoding: quoted-printable/);
  assert.match(data, /Content-Type: text\/html; charset=UTF-8\nContent-Transfer-Encoding: quoted-printable/);
  assert.doesNotMatch(data, /base64\n/);

  // A wrong app password surfaces Gmail's refusal.
  const c2 = new TransformStream<Uint8Array, Uint8Array>();
  const s2 = new TransformStream<Uint8Array, Uint8Array>();
  const w2 = c2.writable.getWriter();
  (async () => {
    const r = s2.readable.getReader();
    await w2.write(enc.encode('220 ready\r\n'));
    await r.read(); await w2.write(enc.encode('250 hi\r\n'));
    await r.read(); await w2.write(enc.encode('535 5.7.8 Username and Password not accepted\r\n'));
  })();
  await assert.rejects(
    smtpSend({ readable: c2.readable, writable: s2.writable }, { user: 'profjero.org@gmail.com', pass: 'wrong', fromName: 'X', to: ['a@example.com'], subject: 's', text: 't' }),
    (e: unknown) => e instanceof SmtpError && e.code === 535 && /Sign-in refused/.test(e.message),
  );

  // Config checks: the broken live setting would be flagged; Gmail is preferred when set.
  assert.match(String(emailConfigSummary({ ...h.env, EMAIL_FROM: 'ProfJero Connect' } as Env).problem), /not a valid address/);
  assert.match(String(emailConfigSummary({ ...h.env, EMAIL_FROM: 'ProfJero <profjero.org@gmail.com>' } as Env).problem), /free-mail/);
  assert.equal(emailConfigSummary({ ...h.env, GMAIL_USER: 'profjero.org@gmail.com', GMAIL_APP_PASSWORD: 'x' } as Env).transport, 'gmail');
  assert.equal(emailConfigSummary(h.env).problem, null);
});

await step('email deliverability: plain text + HTML for every email, clean subjects, no images or shorteners', async () => {
  const { quotedPrintable, buildMessage } = await import('../src/lib/smtp');
  const { composeEmail, cleanSubject } = await import('../src/services/emailTemplate');
  // Quoted-printable: short lines, accents and "=" encoded, reversible.
  const qp = quotedPrintable(`${'x'.repeat(200)} GH₵20 = paid `);
  assert.ok(qp.split('\r\n').every((l) => l.length <= 76), 'lines ≤ 76');
  assert.match(qp, /=E2=82=B5/);
  assert.match(qp, /=3D/);
  assert.match(qp, /=20$/, 'trailing space encoded');
  const decoded = new TextDecoder().decode(Uint8Array.from(
    qp.replace(/=\r\n/g, '').replace(/=([0-9A-F]{2})|[\s\S]/g, (m, hex) => (hex ? String.fromCharCode(parseInt(hex, 16)) : m)),
    (ch) => ch.charCodeAt(0),
  ));
  assert.equal(decoded, `${'x'.repeat(200)} GH₵20 = paid `);

  assert.equal(cleanSubject('Payment received!!! 🎉'), 'Payment received');
  assert.ok(cleanSubject('a'.repeat(120)).length <= 78);

  const e = composeEmail({ name: 'Ama', heading: 'Payment received', paragraphs: ['GH₵20.00 received.'], action: { label: 'Open', href: 'https://profjeroconnect.pages.dev/wallet' }, footer: 'Why you got this.' });
  assert.match(e.text, /^Hi Ama,/);
  assert.match(e.text, /Open: https:\/\/profjeroconnect\.pages\.dev\/wallet/);
  assert.match(e.html, /Or open: <a href="https:\/\/profjeroconnect\.pages\.dev\/wallet"/);
  assert.doesNotMatch(e.html, /<img|bit\.ly|tinyurl/i);
  const raw = buildMessage({ user: 'profjero.org@gmail.com', pass: '', fromName: 'ProfJero Connect', to: ['a@example.com'], subject: 'Hi', ...e, replyTo: 'help@example.com' });
  assert.match(raw, /^Reply-To: help@example\.com$/m);

  // Every real email the platform sent in this run had both parts and a plain subject.
  const sent: Array<{ to: string[]; subject: string; text: string; html?: string }> = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url === 'https://api.resend.com/emails') sent.push(JSON.parse(String(init!.body)));
    return realFetch(input, init);
  }) as typeof fetch;
  try {
    const root = await h.token('root', 'root@ops.example');
    await call('PUT', '/admin/settings/notifications', { token: root, body: { ...(await call('GET', '/admin/settings', { token: root })).body.settings.notifications, adminAlertEmails: ['ops1@example.com', 'ops2@example.com'], emailOnNewCustomer: true } });
    await h.signUp('mailcheck', 'mailcheck@example.com', 'Mail Check Org');
    await call('POST', '/admin/system/test-email', { token: root });
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.ok(sent.length >= 2, `emails sent: ${sent.length}`);
  for (const m of sent) {
    assert.ok(m.text && m.html, `both parts: ${m.subject}`);
    assert.equal(m.subject, cleanSubject(m.subject));
    assert.doesNotMatch(m.html!, /<img/i);
  }
  // Operator alerts go one per admin, never a shared To: line.
  const adminMails = sent.filter((m) => m.subject.startsWith('Admin alert:'));
  assert.ok(adminMails.every((m) => m.to.length === 1));
});

await step('messages with no receipt are settled by the 30-minute check with the provider', async () => {
  const LIVE2: Partial<Env> = { SMS_PROVIDER: 'arkesel', ARKESEL_API_KEY: 'k' };
  cloud.provider.mode = 'ok';
  const before = Number(walletOf(kojo.pid).availableUnits);
  const sent = await call('POST', '/customer/sms/send', { token: kojo.token, headers: { 'Idempotency-Key': ikey() }, body: { senderId: 'KOJOSTORE', message: 'Your parcel is ready.', recipients: ['0241112297', '0241112298'] }, env: LIVE2 });
  assert.equal(sent.status, 201, JSON.stringify(sent.body));
  await drainBackground();
  const recs = cloud.list('smsRecords').filter((x) => x.data.batchId === sent.body.batch.id);
  assert.equal(recs.length, 2);
  // No receipt arrives; an hour passes; the provider knows one delivered, one still pending.
  const old = new Date(Date.now() - 60 * 60_000).toISOString();
  for (const r of recs) cloud.put(`smsRecords/${r.id}`, { ...cloud.get(`smsRecords/${r.id}`)!, updatedAt: old });
  cloud.provider.reports.set(String(recs[0].data.providerMessageId), 'DELIVERED');
  cloud.provider.reports.set(String(recs[1].data.providerMessageId), 'SUBMITTED');
  const { pollPendingDeliveries } = await import('../src/services/deliveryPoll');
  const r = await pollPendingDeliveries({ ...h.env, ...LIVE2 } as Env);
  assert.ok(r.polled >= 2 && r.updated >= 1, JSON.stringify(r));
  assert.equal(cloud.get(`smsRecords/${recs[0].id}`)!.status, 'delivered');
  assert.equal(cloud.get(`smsRecords/${recs[1].id}`)!.status, 'submitted');
  assert.ok(String(cloud.get(`smsRecords/${recs[1].id}`)!.updatedAt) > old, 'touched so the next run moves on');
  // Running again changes nothing and charges nothing twice.
  await pollPendingDeliveries({ ...h.env, ...LIVE2 } as Env);
  assert.equal(before - Number(walletOf(kojo.pid).availableUnits), 2);
  assertIntegrity();
  // The mock provider has nothing to ask.
  assert.equal((await pollPendingDeliveries(h.env)).polled, 0);
});

// The SMS provider's cost per unit, as set on Providers.
cloud.put('providers/sms_gw_01', { service: 'sms', label: 'SMS gateway', status: 'active', costPerUnitGhs: 0.025, driver: 'arkesel', updatedAt: new Date().toISOString(), updatedBy: 'root' });

await step('the admin project page shows real wallet, SMS, money, events and limits', async () => {
  const r = await call('GET', `/admin/projects/${kojo.pid}/overview?days=30`, { token: rootTok });
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
  assert.equal(r.body.wallet.ok, true);
  assert.equal(r.body.wallet.data.availableUnits, Number(walletOf(kojo.pid).availableUnits));
  assert.equal(r.body.transactions.ok, true);
  assert.ok(r.body.transactions.data.length > 0);
  assert.equal(r.body.sms.ok, true);
  assert.ok(r.body.sms.data.sent > 0);
  assert.equal(r.body.sms.data.series.length, 30);
  assert.equal(r.body.sms.data.providerCostGhs, Math.round(r.body.sms.data.unitsUsed * 0.025 * 100) / 100);
  assert.equal(r.body.payments.ok, true);
  assert.ok(r.body.payments.data.count >= 1);
  assert.equal(r.body.limits.maxRecipientsPerSend > 0, true);
  assert.equal(r.body.events.ok, true);
  assert.equal((await call('GET', '/admin/projects/nope/overview', { token: rootTok })).status, 404);
});

await step('reports: SMS and data profit are separate, and the overall profit adds them up', async () => {
  const { resetProfitReportCache } = await import('../src/services/profitReport');
  resetProfitReportCache();
  const r = await call('GET', '/admin/reports/profit?days=30', { token: rootTok });
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
  const { sms, data, overall, fees } = r.body;
  assert.ok(sms.payments >= 1 && sms.unitsSent > 0);
  const near = (a: number, b: number) => assert.ok(Math.abs(a - b) <= 0.011, `${a} vs ${b}`);
  near(sms.gatewayFeeGhs, sms.chargedGhs * fees.gatewayFeePercent / 100);
  near(sms.netReceivedGhs, sms.chargedGhs - sms.gatewayFeeGhs);
  near(sms.providerCostGhs, sms.unitsSent * 0.025);
  near(sms.profitGhs, sms.netReceivedGhs - sms.providerCostGhs);
  near(overall.profitGhs, sms.profitGhs + data.profitGhs);
  assert.equal(r.body.series.length, 30);
  // Roles: finance yes, viewer no.
  await h.seedAdmin('fin', 'finance');
  assert.equal((await call('GET', '/admin/reports/profit?days=7', { token: await h.token('fin', 'fin@ops.example') })).status, 200);
  await h.seedAdmin('view2', 'viewer');
  assert.equal((await call('GET', '/admin/reports/profit?days=7', { token: await h.token('view2', 'view2@ops.example') })).status, 403);
});

await step('email failures raise a red bell alert: 3 in a row, any in the last hour, or a broken setup', async () => {
  const { sendEmail } = await import('../src/services/mailer');
  const root = await h.token('root', 'root@ops.example');
  const emailAlert = async () => {
    const r = await call('GET', '/admin/alerts', { token: root });
    return r.body.alerts.find((a: { id: string }) => a.id === 'email_failing') as { severity: string; body: string; count: number } | undefined;
  };
  cloud.put('systemStatus/email', { lastOkAt: new Date().toISOString(), consecutiveFailures: 0 });
  assert.equal(await emailAlert(), undefined);

  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url === 'https://api.resend.com/emails') return new Response('{"message":"Invalid `from` field"}', { status: 422 });
    return realFetch(input, init);
  }) as typeof fetch;
  try {
    for (let i = 0; i < 3; i++) {
      const r = await sendEmail(h.env, { to: ['owner@example.com'], subject: 'Receipt', text: 'x' });
      assert.equal(r.ok, false);
    }
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(cloud.get('systemStatus/email')!.consecutiveFailures, 3);
  const a = await emailAlert();
  assert.equal(a?.severity, 'error');
  assert.equal(a?.count, 3);
  assert.match(a!.body, /last 3 emails failed/);
  assert.match(a!.body, /Invalid `from` field/);

  // A success resets the streak; the alert stays while the failure is under an hour old.
  assert.equal((await sendEmail(h.env, { to: ['owner@example.com'], subject: 'Receipt', text: 'x' })).ok, true);
  assert.equal(cloud.get('systemStatus/email')!.consecutiveFailures, 0);
  assert.ok(await emailAlert());
  cloud.put('systemStatus/email', { ...cloud.get('systemStatus/email')!, lastErrorAt: new Date(Date.now() - 2 * 3600_000).toISOString() });
  assert.equal(await emailAlert(), undefined);

  // A broken setup is flagged even before anything is sent.
  const env = h.env as Env & { EMAIL_FROM?: string };
  const saved = env.EMAIL_FROM;
  env.EMAIL_FROM = 'not an address';
  try {
    assert.match((await emailAlert())!.body, /EMAIL_FROM is not a valid address/);
  } finally {
    env.EMAIL_FROM = saved;
  }
});

// =====================================================================
section('Sender IDs: limits, house names and network status (Task 8)');
// =====================================================================

await step('provider status words map correctly; unknown words stay "in review" and are kept for diagnosis', async () => {
  const { mapProviderVerificationStatus } = await import('../src/providers/arkeselSenderIds');
  assert.equal(mapProviderVerificationStatus('approved'), 'approved');
  assert.equal(mapProviderVerificationStatus('Approved '), 'approved');
  assert.equal(mapProviderVerificationStatus('VERIFIED'), 'approved');
  assert.equal(mapProviderVerificationStatus('active'), 'approved');
  assert.equal(mapProviderVerificationStatus('declined'), 'rejected');
  assert.equal(mapProviderVerificationStatus('blocked'), 'block');
  assert.equal(mapProviderVerificationStatus('under review'), 'pending');
  assert.equal(mapProviderVerificationStatus('something-new'), 'pending');
});

await step('an approved name the provider still lists as "in review" is corrected by the first accepted message (old "Provider verifying" fixed)', async () => {
  const LIVE: Partial<Env> = { SMS_PROVIDER: 'arkesel', ARKESEL_API_KEY: 'k' };
  const pj = await h.signUp('pjowner', 'owner@pj.example', 'ProfJero Digital Studio');
  const pid = projectOf('pjowner');
  seedWallet(cloud, pid, 100);
  await call('POST', '/customer/sender-ids', { token: pj, body: { value: 'PJDIGI', purpose: 'Business Notifications', description: D2 } });
  // An old record: first message accepted, assignment stuck on "pending",
  // no registration record yet.
  cloud.put(`senderIdAssignments/${pid}__PJDIGI`, { ...cloud.get(`senderIdAssignments/${pid}__PJDIGI`)!, providerStatus: 'pending' });
  let list = await call('GET', '/customer/sender-ids', { token: pj, env: LIVE });
  assert.equal(list.body.senderIds[0].providerStatus, 'verified', 'an accepted message already proves it works');
  // Registration approved at the provider → verified, never "Provider verifying".
  cloud.put('senderIds/PJDIGI', { ...cloud.get('senderIds/PJDIGI')!, providerRegistration: { status: 'approved', message: null, comment: null, submittedAt: null, reviewedAt: null, checkedAt: new Date().toISOString() } });
  cloud.put(`senderIdAssignments/${pid}__PJDIGI`, { ...cloud.get(`senderIdAssignments/${pid}__PJDIGI`)!, providerStatus: 'not_sent' });
  list = await call('GET', '/customer/sender-ids', { token: pj, env: LIVE });
  assert.equal(list.body.senderIds[0].providerStatus, 'verified');
  // Dashboard: no "send a first message" nag for it.
  const ov = await call('GET', '/customer/overview', { token: pj, env: LIVE });
  assert.ok(!ov.body.attention.some((a: { id: string }) => a.id === 'sender_first_send'), JSON.stringify(ov.body.attention));

  // A stale "in review" registration plus an accepted send → both corrected.
  cloud.put('senderIds/PJDIGI', { ...cloud.get('senderIds/PJDIGI')!, providerRegistration: { status: 'error', message: 'timeout', comment: null, submittedAt: null, reviewedAt: null, checkedAt: new Date().toISOString() } });
  cloud.provider.mode = 'ok';
  const sent = await call('POST', '/customer/sms/send', { token: pj, headers: { 'Idempotency-Key': ikey() }, body: { senderId: 'PJDIGI', message: 'Hello', recipients: ['0241110001'] }, env: LIVE });
  assert.equal(sent.status, 201, JSON.stringify(sent.body));
  await drainBackground();
  assert.equal((cloud.get('senderIds/PJDIGI')!.providerRegistration as { status: string }).status, 'approved');
  assert.equal(cloud.get(`senderIdAssignments/${pid}__PJDIGI`)!.providerStatus, 'verified');
});

await step('admins set the network status by hand with a note; the sync keeps it unless the provider rejects', async () => {
  const root = await h.token('root', 'root@ops.example');
  const tok = await h.signUp('manual1', 'manual1@example.com', 'Manual Traders');
  await call('POST', '/customer/sender-ids', { token: tok, body: { value: 'MANUALTR', purpose: 'Business Notifications', description: D2 }, env: ARK });
  assert.equal((cloud.get('senderIds/MANUALTR')!.providerRegistration as { status: string }).status, 'pending');
  // Validation: a note is required; roles are enforced.
  assert.equal((await call('POST', '/admin/sender-ids/MANUALTR/network-status', { token: root, body: { status: 'verified' }, env: ARK })).status, 400);
  assert.equal((await call('POST', '/admin/sender-ids/MANUALTR/network-status', { token: root, body: { status: 'nope', note: 'x x x' }, env: ARK })).status, 400);
  await h.seedAdmin('viewer1', 'viewer');
  assert.equal((await call('POST', '/admin/sender-ids/MANUALTR/network-status', { token: await h.token('viewer1', 'viewer1@ops.example'), body: { status: 'verified', note: 'Confirmed on dashboard' }, env: ARK })).status, 403);

  const set = await call('POST', '/admin/sender-ids/MANUALTR/network-status', { token: root, body: { status: 'verified', note: 'Confirmed approved on the provider dashboard' }, env: ARK });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  const reg = cloud.get('senderIds/MANUALTR')!.providerRegistration as Record<string, unknown>;
  assert.equal(reg.status, 'approved');
  assert.equal(reg.manual, true);
  assert.equal(reg.manualNote, 'Confirmed approved on the provider dashboard');
  // Customer badge follows; sending is allowed.
  assert.equal((await call('GET', '/customer/sender-ids', { token: tok, env: ARK })).body.senderIds[0].providerStatus, 'verified');
  // Audited.
  assert.ok(cloud.list('auditLogs').some((d) => d.data.action === 'Set Sender ID network status by hand' && d.data.targetId === 'MANUALTR'));
  // The provider still says "pending": the sync keeps the manual status.
  await refreshProviderRegistrations({ ...h.env, ...ARK } as Env);
  const sync = await call('POST', '/admin/sender-ids/MANUALTR/provider-sync', { token: root, body: {}, env: ARK });
  assert.equal(sync.body.providerRegistration.status, 'approved');
  assert.equal(sync.body.providerRegistration.manual, true);
  // A provider rejection wins over the manual status.
  cloud.provider.senderIds.get('MANUALTR')!.status = 'rejected';
  cloud.provider.senderIds.get('MANUALTR')!.comment = 'Not allowed';
  const sync2 = await call('POST', '/admin/sender-ids/MANUALTR/provider-sync', { token: root, body: {}, env: ARK });
  assert.equal(sync2.body.providerRegistration.status, 'rejected');
  assert.equal((await call('GET', '/customer/sender-ids', { token: tok, env: ARK })).body.senderIds[0].providerStatus, 'rejected');
  // Clearing a manual status reads the provider again.
  cloud.provider.senderIds.get('MANUALTR')!.status = 'pending';
  await call('POST', '/admin/sender-ids/MANUALTR/network-status', { token: root, body: { status: 'review', note: 'Re-submitted to the networks' }, env: ARK });
  const cleared = await call('DELETE', '/admin/sender-ids/MANUALTR/network-status', { token: root, env: ARK });
  assert.equal(cleared.status, 200, JSON.stringify(cleared.body));
  assert.equal(cleared.body.providerRegistration.status, 'pending');
  assert.ok(!cleared.body.providerRegistration.manual);
});

await step('Sender ID limit: platform default, per-account override and unlimited; enforced on the server', async () => {
  const root = await h.token('root', 'root@ops.example');
  const cur = (await call('GET', '/admin/settings', { token: root })).body.settings.sms;
  assert.equal(cur.maxSenderIdsPerAccount, 5, 'default is 5');
  await call('PUT', '/admin/settings/sms', { token: root, body: { ...cur, maxSenderIdsPerAccount: 2 } });
  const tok = await h.signUp('limit1', 'limit1@example.com', 'Limit Ventures');
  const pid = projectOf('limit1');
  const req = (value: string) => call('POST', '/customer/sender-ids', { token: tok, body: { value, purpose: 'Business Notifications', description: D2 } });
  assert.equal((await req('LIMITONE')).status, 201);
  let list = await call('GET', '/customer/sender-ids', { token: tok });
  assert.deepEqual(list.body.limit, { used: 1, max: 2 });
  assert.equal((await req('LIMITTWO')).status, 201);
  const third = await req('LIMITTRE');
  assert.equal(third.status, 409);
  assert.match(third.body.error.message, /limit of 2 Sender IDs/);
  // Account override: higher.
  const patch = await call('PATCH', `/admin/projects/${pid}`, { token: root, body: { senderIdLimit: 3 } });
  assert.equal(patch.status, 200, JSON.stringify(patch.body));
  assert.equal(patch.body.project.senderIdLimit, 3);
  assert.equal((await req('LIMITTRE')).status, 201);
  assert.equal((await req('LIMITFOR')).status, 409);
  // Unlimited.
  await call('PATCH', `/admin/projects/${pid}`, { token: root, body: { senderIdLimit: -1 } });
  assert.equal((await req('LIMITFOR')).status, 201);
  list = await call('GET', '/customer/sender-ids', { token: tok });
  assert.deepEqual(list.body.limit, { used: 4, max: null });
  // Lower than in use: no new requests, existing ones kept.
  await call('PATCH', `/admin/projects/${pid}`, { token: root, body: { senderIdLimit: 1 } });
  assert.equal((await req('LIMITFIV')).status, 409);
  assert.equal((await call('GET', '/customer/sender-ids', { token: tok })).body.senderIds.length, 4);
  // Invalid overrides are refused.
  assert.equal((await call('PATCH', `/admin/projects/${pid}`, { token: root, body: { senderIdLimit: -5 } })).status, 400);
  await call('PUT', '/admin/settings/sms', { token: root, body: { ...cur } });
  h.reset();
});

await step('house names: customers can never request PJ-Connect; an admin assigns it to the owner\'s account, which can then send with it', async () => {
  const root = await h.token('root', 'root@ops.example');
  const owner = await h.token('pjowner', 'owner@pj.example');
  const ownerPid = projectOf('pjowner');
  const other = await h.signUp('notowner', 'notowner@example.com', 'Other Co');
  // Customers: refused, in any letter case or spacing.
  for (const v of ['PJ-Connect', 'pjconnect', 'PJ Connect']) {
    const r = await call('POST', '/customer/sender-ids', { token: owner, body: { value: v, purpose: 'Business Notifications', description: D2 } });
    assert.equal(r.status, 400, v);
    assert.match(r.body.error.message, /reserved/);
  }
  // Admin assigns it to the owner's account.
  assert.equal((await call('POST', '/admin/sender-ids/PJ-Connect/assign', { token: root, body: {} })).status, 400);
  assert.equal((await call('POST', '/admin/sender-ids/PJ-Connect/assign', { token: root, body: { projectId: 'nope' } })).status, 404);
  const a = await call('POST', '/admin/sender-ids/PJ-Connect/assign', { token: root, body: { projectId: ownerPid, notes: 'House Sender ID' } });
  assert.equal(a.status, 201, JSON.stringify(a.body));
  assert.equal(a.body.senderId.status, 'approved');
  assert.equal(a.body.senderId.reserved, true);
  assert.equal(a.body.senderId.assignments[0].status, 'approved');
  assert.ok(cloud.list('auditLogs').some((d) => d.data.action === 'Assigned Sender ID to account' && d.data.targetId === 'PJ-Connect'));
  // Assigning again is refused politely.
  assert.equal((await call('POST', '/admin/sender-ids/PJ-Connect/assign', { token: root, body: { projectId: ownerPid } })).status, 409);
  // The owner sees it (house names don't count towards the limit) and can send with it.
  const list = await call('GET', '/customer/sender-ids', { token: owner });
  assert.ok(list.body.senderIds.some((s: { value: string; status: string }) => s.value === 'PJ-Connect' && s.status === 'approved'));
  assert.equal(list.body.limit.used, 1, 'PJDIGI only');
  cloud.provider.mode = 'ok';
  const sent = await call('POST', '/customer/sms/send', { token: owner, headers: { 'Idempotency-Key': ikey() }, body: { senderId: 'PJ-Connect', message: 'Your data bundle is ready.', recipients: ['0241110002'] } });
  assert.equal(sent.status, 201, JSON.stringify(sent.body));
  // Admin Send SMS bills the chosen account's wallet with the same rules.
  const before = Number(walletOf(ownerPid).availableUnits);
  const adminSend = await call('POST', `/admin/projects/${ownerPid}/sms/send`, { token: root, headers: { 'Idempotency-Key': ikey() }, body: { senderId: 'PJ-Connect', message: 'Service update from ProfJero.', recipients: ['0241110003'] } });
  assert.equal(adminSend.status, 201, JSON.stringify(adminSend.body));
  await drainBackground();
  assert.equal(Number(walletOf(ownerPid).availableUnits), before - 1);
  // Everyone else: can't request it, can't send with it.
  const r = await call('POST', '/customer/sender-ids', { token: other, body: { value: 'PJ-Connect', purpose: 'Business Notifications', description: D2 } });
  assert.equal(r.status, 400);
  seedWallet(cloud, projectOf('notowner'), 10);
  const s = await call('POST', '/customer/sms/send', { token: other, headers: { 'Idempotency-Key': ikey() }, body: { senderId: 'PJ-Connect', message: 'Hi', recipients: ['0241110004'] } });
  assert.equal(s.status, 400);
  assert.match(s.body.error.message, /not assigned to this project/);
  assertIntegrity();
});

// =====================================================================
section('SMS pricing: profit per unit and the service charge on every SMS purchase');
// =====================================================================

await step('pricing economics: money roles only; cost and fees come from settings and the provider', async () => {
  const root = await h.token('root', 'root@ops.example');
  const e = await call('GET', '/admin/pricing/sms/economics', { token: root });
  assert.equal(e.status, 200, JSON.stringify(e.body));
  assert.equal(e.body.gatewayFeePercent, 1.98);
  assert.equal(e.body.serviceChargePercent, 2);
  assert.ok('costPerUnitGhs' in e.body);
  assert.equal((await call('GET', '/admin/pricing/sms/economics', { token: await h.token('viewer1', 'viewer1@ops.example') })).status, 403);
});

await step('API and admin-started SMS top-ups carry the 2% service charge at the gateway only', async () => {
  const before = cloud.list('payments').length;
  const r = await call('POST', '/v1/payments', { token: secretKey, headers: { 'Idempotency-Key': ikey('pay') }, body: { packageId: 'starter', email: 'billing@kojo.example' } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.payment.amountGhs, 20, 'the customer-facing price is unchanged');
  // Field names and wording only: random references are hex and may contain "fee" by chance.
  const words: string[] = [];
  const walk = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { words.push(k); walk(x); }
    else if (typeof v === 'string' && !/^[a-z]{2,4}_[0-9a-f]+$|^https?:\/\//i.test(v)) words.push(v);
  };
  walk(r.body);
  assert.ok(!words.some((w) => /charge|fee/i.test(w)), `nothing about the charge in the response: ${words.filter((w) => /charge|fee/i.test(w))}`);
  const doc = cloud.list('payments').find((p) => p.id === r.body.payment.reference || p.data.reference === r.body.payment.reference)!;
  assert.equal(doc.data.chargePesewas, 2040, 'gateway charged GH₵20.40');
  const root = await h.token('root', 'root@ops.example');
  const a = await call('POST', '/admin/payments/initiate', { token: root, body: { projectId: kojo.pid, customerEmail: 'billing@kojo.example', packageId: 'starter' } });
  assert.equal(a.status, 201, JSON.stringify(a.body));
  const adoc = cloud.list('payments').find((p) => p.id === a.body.payment.reference || p.data.reference === a.body.payment.reference)!;
  assert.equal(adoc.data.chargePesewas, 2040);
  assert.ok(cloud.list('payments').length >= before + 2);
  // The webhook must report the full charged amount to credit.
  const raw = JSON.stringify({ event: 'charge.success', data: { reference: r.body.payment.reference, amount: 2040, currency: 'GHS' } });
  const w = await call('POST', '/webhooks/paystack', { raw, headers: { 'x-paystack-signature': createHmac('sha512', PAYSTACK_SECRET).update(raw).digest('hex') } });
  assert.equal(w.status, 200);
  assert.equal((await call('GET', `/v1/payments/${r.body.payment.reference}`, { token: secretKey })).body.payment.status, 'success');
  assertIntegrity();
});

section('Terms, Privacy and business details (Task 3)');

await step('GET /public/business serves the business details, and the registration number appears once set', async () => {
  const d = await call('GET', '/public/business');
  assert.equal(d.status, 200, JSON.stringify(d.body));
  assert.equal(d.body.business.legalName, 'ProfJero Digital Studio');
  assert.equal(d.body.business.address, 'Cape Coast, Ghana');
  assert.equal(d.body.business.phone, '0551365207');
  assert.equal(d.body.business.whatsapp, '233551365207', 'WhatsApp follows the support phone');
  assert.equal(d.body.business.email, 'profjero.org@gmail.com');
  assert.equal(d.body.business.registrationNumber, null, 'left out until the admin fills it in');
  const root = await h.token('root', 'root@ops.example');
  const cur = (await call('GET', '/admin/settings', { token: root })).body.settings.general;
  const put = await call('PUT', '/admin/settings/general', { token: root, body: { ...cur, registrationNumber: 'CS123456789', address: 'Cape Coast, Ghana.' } });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  assert.equal((await call('GET', '/public/business')).body.business.registrationNumber, 'CS123456789');
  assert.equal((await call('GET', '/public/business')).body.business.address, 'Cape Coast, Ghana', 'a trailing full stop is dropped so it never doubles up');
  const viewer = await call('PUT', '/admin/settings/general', { token: await h.token('viewer1', 'viewer1@ops.example'), body: { ...cur, registrationNumber: 'HACK' } });
  assert.ok(viewer.status === 403 || viewer.status === 401, 'only admins change business details');
  await call('PUT', '/admin/settings/general', { token: root, body: { ...cur, registrationNumber: null, address: cur.address ?? null } });
  assert.equal((await call('GET', '/public/business')).body.business.registrationNumber, null);
});

await step('an address saved without a space after the comma is tidied ("Cape Coast,Ghana" → "Cape Coast, Ghana")', async () => {
  const root = await h.token('root', 'root@ops.example');
  const cur = (await call('GET', '/admin/settings', { token: root })).body.settings.general;
  const r = await call('PUT', '/admin/settings/general', { token: root, body: { ...cur, address: 'Cape Coast,Ghana' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await call('GET', '/admin/settings', { token: root })).body.settings.general.address, 'Cape Coast, Ghana');
  assert.equal((await call('GET', '/public/business')).body.business.address, 'Cape Coast, Ghana');
  await call('PUT', '/admin/settings/general', { token: root, body: cur });
});

await step('home page extras: no stats or testimonials until set in admin; stats are real counts; WhatsApp falls back to the support phone', async () => {
  const root = await h.token('root', 'root@ops.example');
  const cur = (await call('GET', '/admin/settings', { token: root })).body.settings.general;
  const off = (await call('GET', '/public/home')).body;
  assert.equal(off.stats, null, 'stats stay hidden by default');
  assert.deepEqual(off.testimonials, []);
  assert.match(off.whatsapp, /^233\d{9}$/);
  // Made-up quotes can't slip in empty: each needs a real quote and a name.
  const bad = await call('PUT', '/admin/settings/general', { token: root, body: { ...cur, homeTestimonials: [{ quote: 'ok', name: '' }] } });
  assert.equal(bad.status, 400);
  const viewer = await h.token('viewer', 'viewer@ops.example');
  assert.equal((await call('PUT', '/admin/settings/general', { token: viewer, body: { ...cur, homeShowStats: true } })).status, 403);
  const r = await call('PUT', '/admin/settings/general', {
    token: root,
    body: { ...cur, homeShowStats: true, whatsappNumber: '0201234567', homeTestimonials: [{ quote: 'Our parents now get fee reminders on time.', name: 'Test School', role: null }] },
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const on = (await call('GET', '/public/home')).body;
  const delivered = [...cloud.docs.keys()].filter((k) => k.startsWith('dataOrders/') && cloud.get(k)!.orderStatus === 'delivered').length;
  assert.equal(on.stats.bundlesDelivered, delivered, 'the count comes from the database');
  assert.equal(typeof on.stats.smsDelivered, 'number');
  assert.equal(on.whatsapp, '233201234567');
  assert.equal(on.testimonials[0].name, 'Test School');
  await call('PUT', '/admin/settings/general', { token: root, body: cur });
});

await step('a changed sign-in email is copied into our records at the next request (old receipts untouched)', async () => {
  const old = await h.signUp('mover', 'mover.old@example.com', 'Mover Ltd');
  const me = await call('GET', '/customer/me', { token: old });
  const projectId = me.body.customer.projectId;
  assert.equal(cloud.get(`projects/${projectId}`)!.contactEmail, 'mover.old@example.com');
  cloud.put('payments/pay_mover_old', { projectId, email: 'mover.old@example.com', status: 'success' });
  // Unconfirmed new address: nothing changes.
  const unverified = await h.token('mover', 'mover.new@example.com', { claims: { email_verified: false } });
  await call('GET', '/customer/me', { token: unverified });
  assert.equal(cloud.get('customers/mover')!.email, 'mover.old@example.com');
  // Confirmed: the API uses it at once and updates the records.
  const fresh = await h.token('mover', 'mover.new@example.com');
  const r = await call('GET', '/customer/me', { token: fresh });
  assert.equal(r.body.customer.email, 'mover.new@example.com');
  await new Promise((res) => setTimeout(res, 50));
  assert.equal(cloud.get('customers/mover')!.email, 'mover.new@example.com');
  assert.equal(cloud.get('customers/mover')!.previousEmail, 'mover.old@example.com');
  assert.equal(cloud.get(`projects/${projectId}`)!.contactEmail, 'mover.new@example.com');
  assert.equal(cloud.get('payments/pay_mover_old')!.email, 'mover.old@example.com', 'old receipts keep the old address');
  // Admins too.
  const rootNew = await h.token('root', 'root.new@ops.example');
  await call('GET', '/admin/me', { token: rootNew });
  await new Promise((res) => setTimeout(res, 50));
  assert.equal(cloud.get('admins/root')!.email, 'root.new@ops.example');
  await h.token('root', 'root@ops.example').then((t) => call('GET', '/admin/me', { token: t }));
  await new Promise((res) => setTimeout(res, 50));
  assert.equal(cloud.get('admins/root')!.email, 'root@ops.example');
});

await step("a super admin can mark an owner's sign-in email verified; it is audited and copied into our records", async () => {
  const root = await h.token('root', 'root@ops.example');
  const t = await h.signUp('switcher', 'switcher.old@example.com', 'Switcher Ltd');
  const projectId = (await call('GET', '/customer/me', { token: t })).body.customer.projectId;
  cloud.authUsers.set('switcher.new@example.com', { uid: 'switcher', disabled: false });
  const viewer = await h.token('viewer', 'viewer@ops.example');
  assert.equal((await call('POST', `/admin/projects/${projectId}/owner/verify-email`, { token: viewer, body: {} })).status, 403);
  const r = await call('POST', `/admin/projects/${projectId}/owner/verify-email`, { token: root, body: {} });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.email, 'switcher.new@example.com');
  assert.equal(r.body.previousEmail, 'switcher.old@example.com');
  assert.equal((cloud.authUsers.get('switcher.new@example.com') as { emailVerified?: boolean }).emailVerified, true);
  assert.equal(cloud.get('customers/switcher')!.email, 'switcher.new@example.com');
  assert.equal(cloud.get(`projects/${projectId}`)!.contactEmail, 'switcher.new@example.com');
  assert.ok(cloud.list('auditLogs').some((d) => d.data.action === "Marked owner's email verified" && d.data.targetId === projectId));
  assert.equal((await call('POST', '/admin/projects/nope/owner/verify-email', { token: root, body: {} })).status, 404);
});

// =====================================================================
section('Unknown messages: no more "unknown" at the request limit; settling from the provider report; resending');
// =====================================================================

const LIVE_ENV = { ...h.env, SMS_PROVIDER: 'arkesel', ARKESEL_API_KEY: 'k' } as Env;

await step('Workers Free plan: a personalised send at the request limit leaves nothing "unknown" and sends each message once', async () => {
  const { runCounted } = await import('../src/lib/subrequests');
  const { sendSmsBatch } = await import('../src/services/sms');
  const { normalizePhone } = await import('../src/lib/phone');
  const list = numbers(80, 7000).slice(0, 60).map(normalizePhone);
  const personalized = new Map(list.map((p, i) => [p, `Merry Christmas, friend number ${i}!`]));
  const batchId = `t_personal_${Date.now()}`;
  const calls0 = cloud.provider.calls;
  await runCounted('test send', 50, () => sendSmsBatch(LIVE_ENV, { projectId: ama.pid, apiKeyId: null, senderId: 'AMASHOP', message: 'Merry Christmas, friend number {n}!', recipients: list, personalized, idempotencyKey: batchId, actor: 'test' }));
  let runs = 1;
  for (let i = 0; i < 30 && cloud.get(`smsBatches/${batchId}`)!.status === 'submitting'; i++) {
    await runCounted('cron test', 50, () => resumeStalledBatches(LIVE_ENV));
    runs++;
  }
  const recs = cloud.list('smsRecords').filter((x) => x.data.batchId === batchId);
  assert.equal(recs.filter((x) => x.data.status === 'unknown').length, 0, 'no message left unknown');
  assert.equal(recs.filter((x) => x.data.status === 'submitted').length, 60);
  assert.ok(recs.every((x) => x.data.providerMessageId), 'every message keeps its provider ID');
  assert.equal(cloud.provider.calls - calls0, 60, 'one provider call per message, none repeated');
  assert.equal(cloud.get(`smsBatches/${batchId}`)!.status, 'completed');
  assert.ok(runs > 1, 'it took more than one run, as on the free plan');
  assertIntegrity();
});

/** A finished batch rewound to the 25 Dec state: every message unknown, no provider ID, units still held. */
async function stuckBatch(recipients: string[], message = 'Season greetings from Ama Shop') {
  const r = await call('POST', '/customer/sms/send', { token: ama.token, headers: { 'Idempotency-Key': ikey() }, body: { senderId: 'AMASHOP', message, recipients }, env: { SMS_PROVIDER: 'arkesel', ARKESEL_API_KEY: 'k' } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  await drainBackground();
  const batchId = r.body.batch.id as string;
  for (const x of cloud.list('smsRecords').filter((x) => x.data.batchId === batchId)) {
    cloud.put(`smsRecords/${x.id}`, { ...x.data, status: 'unknown', unitsCharged: 0, unitsReleased: 0, providerMessageId: null, providerError: 'Delivery was interrupted; outcome unknown.' });
  }
  for (const t of cloud.list('walletTransactions')) if (t.data.batchId === batchId && t.data.type !== 'reserve') cloud.docs.delete(`walletTransactions/${t.id}`);
  const ledger = cloud.list('walletTransactions').filter((t) => t.data.projectId === ama.pid);
  cloud.put(`wallets/${ama.pid}`, { ...walletOf(ama.pid), availableUnits: ledger.reduce((s, t) => s + Number(t.data.availableDelta), 0), reservedUnits: ledger.reduce((s, t) => s + Number(t.data.reservedDelta), 0) });
  cloud.put(`smsBatches/${batchId}`, { ...cloud.get(`smsBatches/${batchId}`)!, status: 'partial', submittedCount: 0, unknownCount: recipients.length, totalUnitsCharged: 0 });
  assertIntegrity();
  return batchId;
}

await step("settling from the provider's report: delivered are charged, failed and never-sent are returned, once; then only the never-sent are resent", async () => {
  const nums = numbers(8, 8100).slice(0, 6);
  const batchId = await stuckBatch(nums);
  const local = (p: string) => '0' + p.replace(/^\+233/, '');
  const rows = [
    { phone: local(nums[0]), status: 'Delivered' },
    { phone: nums[1], status: 'DELIVERED' },
    { phone: local(nums[2]), status: 'Sent' },
    { phone: local(nums[3]), status: 'Failed' },
    { phone: '0209999999', status: 'Delivered' }, // someone else's message
    { phone: 'Recipient', status: 'Status' }, // a header row
  ];
  const before = walletOf(ama.pid);
  const viewer = await h.token('viewer', 'viewer@ops.example');
  assert.equal((await call('POST', `/admin/sms/batches/${batchId}/settle`, { token: viewer, body: { rows } })).status, 403, 'viewers cannot settle');

  // Listed under "needs settling" at any age (the SMS Logs page only loads the latest 200 sends).
  const stuckList = await call('GET', '/admin/sms/batches?needsSettling=1', { token: rootTok });
  assert.equal(stuckList.status, 200, JSON.stringify(stuckList.body));
  assert.ok(stuckList.body.batches.some((b: { id: string; unknownCount: number }) => b.id === batchId && b.unknownCount > 0));

  const pv = await call('POST', `/admin/sms/batches/${batchId}/settle-preview`, { token: rootTok, body: { rows } });
  assert.equal(pv.status, 200, JSON.stringify(pv.body));
  assert.deepEqual([pv.body.charged, pv.body.returned, pv.body.notSent, pv.body.unmatchedRows, pv.body.unreadableRows], [3, 1, 2, 1, 1]);
  assert.deepEqual(walletOf(ama.pid), before, 'a preview moves nothing');

  const ap = await call('POST', `/admin/sms/batches/${batchId}/settle`, { token: rootTok, body: { rows } });
  assert.equal(ap.status, 200, JSON.stringify(ap.body));
  const w = walletOf(ama.pid);
  assert.equal(Number(w.reservedUnits), Number(before.reservedUnits) - 6, 'all six units leave "reserved"');
  assert.equal(Number(w.availableUnits), Number(before.availableUnits) + 3, 'three come back: one failed, two never sent');
  const recs = cloud.list('smsRecords').filter((x) => x.data.batchId === batchId);
  assert.equal(recs.filter((x) => x.data.status === 'delivered').length, 2);
  assert.equal(recs.filter((x) => x.data.status === 'submitted').length, 1);
  assert.equal(recs.filter((x) => x.data.notSent === true).length, 2);
  const b = cloud.get(`smsBatches/${batchId}`)!;
  assert.deepEqual([b.unknownCount, b.submittedCount, b.failedCount, b.status], [0, 3, 3, 'partial']);
  assert.ok(cloud.list('auditLogs').some((d) => d.data.action === "Settled unknown messages from the provider's report" && d.data.targetId === batchId));
  assert.ok(cloud.list('notifications').some((d) => d.id.includes(`sms_settled__${batchId}`) || d.data.title === '2 messages were not sent'));
  assert.equal((await call('POST', `/admin/sms/batches/${batchId}/settle`, { token: rootTok, body: { rows } })).status, 409, 'a batch is settled once');
  assertIntegrity();

  // The customer sees exactly which messages were never sent.
  const list = await call('GET', `/customer/sms/batches/${batchId}/unsent`, { token: ama.token });
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.pending.map((x: { recipient: string }) => x.recipient).sort(), [nums[4], nums[5]].map((p) => p.replace(/^\+/, '')).sort());
  const other = await ready('kofi_settle', 'KOFIPAY', 50);
  assert.equal((await call('GET', `/customer/sms/batches/${batchId}/unsent`, { token: other.token })).status, 404, "another customer can't see it");
  assert.equal((await call('POST', `/customer/sms/batches/${batchId}/resend-unsent`, { token: other.token, body: {} })).status, 404);

  const sent0 = cloud.provider.sent;
  const avail0 = Number(walletOf(ama.pid).availableUnits);
  const rs = await call('POST', `/customer/sms/batches/${batchId}/resend-unsent`, { token: ama.token, body: {}, env: { SMS_PROVIDER: 'arkesel', ARKESEL_API_KEY: 'k' } });
  assert.equal(rs.status, 200, JSON.stringify(rs.body));
  await drainBackground();
  assert.equal(rs.body.count, 2);
  assert.equal(rs.body.batch.id, `${batchId}__resend`);
  assert.equal(cloud.provider.sent - sent0, 2, 'only the two never-sent messages go out');
  assert.equal(Number(walletOf(ama.pid).availableUnits), avail0 - 2, 'charged normally');
  assert.equal(cloud.get(`smsBatches/${batchId}__resend`)!.resendOf, batchId);
  // A second tap (or the admin doing it too) sends nothing more.
  const again = await call('POST', `/customer/sms/batches/${batchId}/resend-unsent`, { token: ama.token, body: {}, env: { SMS_PROVIDER: 'arkesel', ARKESEL_API_KEY: 'k' } });
  assert.equal(again.status, 200);
  assert.equal(again.body.replayed, true);
  const adminAgain = await call('POST', `/admin/sms/batches/${batchId}/resend-unsent`, { token: rootTok, body: {}, env: { SMS_PROVIDER: 'arkesel', ARKESEL_API_KEY: 'k' } });
  assert.equal(adminAgain.status, 200);
  await drainBackground();
  assert.equal(cloud.provider.sent - sent0, 2, 'no duplicates');
  const after = await call('GET', `/customer/sms/batches/${batchId}/unsent`, { token: ama.token });
  assert.deepEqual([after.body.pending.length, after.body.resent.length, after.body.resendBatchId], [0, 2, `${batchId}__resend`]);
  const detail = await call('GET', `/customer/sms/batches/${batchId}`, { token: ama.token });
  assert.equal(detail.body.records.filter((r: { notSent?: boolean; resentBatchId?: string }) => r.notSent && r.resentBatchId).length, 2);
  assertIntegrity();
});

await step('settle preview: units held match the message length, balance before/after; API shows final statuses; goodwill resend is free; API sends need an admin to resend', async () => {
  const long = 'Our shop opens at 8am on Monday. ' .repeat(6).trim(); // > 160 characters: 2 units each
  assert.ok(long.length > 160 && long.length <= 306);
  const nums = numbers(8, 8402).slice(0, 4);
  assert.equal(nums.length, 4);
  const batchId = await stuckBatch(nums, long);
  // Mark it as sent through the API, like a reseller's integration.
  cloud.put(`smsBatches/${batchId}`, { ...cloud.get(`smsBatches/${batchId}`)!, apiKeyId: 'key_ama_server' });
  const key = (await call('POST', '/customer/api-keys', { token: ama.token, body: { name: 'server' } })).body.apiKey.plaintext as string;
  const viaApi = async () => (await call('GET', `/v1/sms/batches/${batchId}`, { token: key })).body.records as { recipient: string; status: string; notSent?: boolean }[];
  assert.ok((await viaApi()).every((r) => r.status === 'unknown'), 'before settling the API says "unknown"');

  const local = (p: string) => '0' + p.replace(/^\+233/, '');
  const rows = [{ phone: local(nums[0]), status: 'Delivered' }, { phone: local(nums[1]), status: 'Delivered' }];
  const w0 = walletOf(ama.pid);
  const pv = await call('POST', `/admin/sms/batches/${batchId}/settle-preview`, { token: rootTok, body: { rows } });
  assert.equal(pv.status, 200, JSON.stringify(pv.body));
  assert.deepEqual(pv.body.unitCheck, { reservedForTheseMessages: 8, expectedFromText: 8, mismatched: [] }, '2 units × 4 messages held, as the text needs');
  assert.deepEqual([pv.body.unitsCharged, pv.body.unitsReturned], [4, 4]);
  assert.deepEqual(pv.body.wallet, {
    before: { available: Number(w0.availableUnits), reserved: Number(w0.reservedUnits) },
    after: { available: Number(w0.availableUnits) + 4, reserved: Number(w0.reservedUnits) - 8 },
  });
  assert.equal((await call('POST', `/admin/sms/batches/${batchId}/settle`, { token: rootTok, body: { rows } })).status, 200);
  const w1 = walletOf(ama.pid);
  assert.deepEqual([Number(w1.availableUnits), Number(w1.reservedUnits)], [pv.body.wallet.after.available, pv.body.wallet.after.reserved], 'the preview was exact');
  const ledger = cloud.list('walletTransactions').filter((t) => t.data.batchId === batchId);
  assert.equal(ledger.filter((t) => t.data.type === 'reserve').length, 1, 'reserved once');
  assert.equal(ledger.filter((t) => t.data.type === 'confirm').reduce((s, t) => s + Number(t.data.reservedDelta), 0), -4, 'charged once: 2 delivered × 2 units');

  // The API now reports the final status of each message.
  const recs = await viaApi();
  assert.deepEqual(recs.map((r) => (r.notSent ? 'not_sent' : r.status)).sort(), ['delivered', 'delivered', 'not_sent', 'not_sent']);

  // Sent through the API: the customer can't one-tap resend; an admin can, free of charge.
  const cust = await call('POST', `/customer/sms/batches/${batchId}/resend-unsent`, { token: ama.token, body: {}, env: { SMS_PROVIDER: 'arkesel', ARKESEL_API_KEY: 'k' } });
  assert.equal(cust.status, 403);
  assert.equal((await call('GET', `/customer/sms/batches/${batchId}/unsent`, { token: ama.token })).body.viaApi, true);
  const avail0 = Number(walletOf(ama.pid).availableUnits);
  const sent0 = cloud.provider.sent;
  const free = await call('POST', `/admin/sms/batches/${batchId}/resend-unsent`, { token: rootTok, body: { free: true }, env: { SMS_PROVIDER: 'arkesel', ARKESEL_API_KEY: 'k' } });
  assert.equal(free.status, 200, JSON.stringify(free.body));
  await drainBackground();
  assert.deepEqual([free.body.count, free.body.freeUnits], [2, 4]);
  assert.equal(cloud.provider.sent - sent0, 2);
  assert.equal(Number(walletOf(ama.pid).availableUnits), avail0, 'free of charge: credited, then used by the resend');
  assert.ok(cloud.list('walletTransactions').some((t) => t.id === `goodwill__${batchId}__resend` && t.data.availableDelta === 4 && /goodwill/i.test(String(t.data.description))));
  const audit = cloud.list('auditLogs').find((d) => d.data.action === 'Resent never-sent messages' && d.data.targetId === batchId);
  assert.equal((audit?.data.details as { free?: boolean } | undefined)?.free, true, 'the audit entry says it was free');
  // A repeat credits nothing more.
  assert.equal((await call('POST', `/admin/sms/batches/${batchId}/resend-unsent`, { token: rootTok, body: { free: true }, env: { SMS_PROVIDER: 'arkesel', ARKESEL_API_KEY: 'k' } })).body.replayed, true);
  assert.equal(Number(walletOf(ama.pid).availableUnits), avail0);
  assertIntegrity();
});

await step('messages with no provider ID are not auto-released at 7 days (only the export can settle them); released at 30', async () => {
  const nums = numbers(6, 8502).slice(0, 2);
  assert.equal(nums.length, 2);
  const batchId = await stuckBatch(nums);
  const { runReconciliation } = await import('../src/services/cron');
  const w0 = walletOf(ama.pid);
  const age = (days: number) => {
    for (const r of cloud.list('smsRecords').filter((x) => x.data.batchId === batchId)) cloud.put(`smsRecords/${r.id}`, { ...r.data, createdAt: new Date(Date.now() - days * 86400_000).toISOString() });
  };
  age(8);
  await runReconciliation({ ...h.env, SMS_PROVIDER: 'arkesel', ARKESEL_API_KEY: 'k' } as Env);
  assert.deepEqual(walletOf(ama.pid), w0, 'still held at 8 days');
  age(31);
  await runReconciliation({ ...h.env, SMS_PROVIDER: 'arkesel', ARKESEL_API_KEY: 'k' } as Env);
  assert.equal(Number(walletOf(ama.pid).availableUnits), Number(w0.availableUnits) + 2, 'released at 30 days');
  assertIntegrity();
});

await step('a file with none of the batch numbers is refused; delivery reports nobody matched are kept for 30 days', async () => {
  const batchId = await stuckBatch(numbers(4, 8300).slice(0, 2));
  const r = await call('POST', `/admin/sms/batches/${batchId}/settle`, { token: rootTok, body: { rows: [{ phone: '0209999999', status: 'Delivered' }] } });
  assert.equal(r.status, 400);
  assert.match(r.body.error?.message ?? r.body.message ?? JSON.stringify(r.body), /match/);
  const dlr = await call('GET', '/webhooks/arkesel/r/orphsec?sms_id=lost-123&status=DELIVERED', { env: { ARKESEL_WEBHOOK_SECRET: 'orphsec' } });
  assert.equal(dlr.status, 200, JSON.stringify(dlr.body));
  assert.equal(cloud.get('smsOrphanReports/lost-123')?.status, 'delivered');
});


section('WhatsApp Channel');

await step('WhatsApp Channel link: on by default, only real channel links accepted, empty hides it everywhere', async () => {
  const root = await h.token('root', 'root@ops.example');
  const def = 'https://whatsapp.com/channel/0029VbEdz7jD38CaoRZJRl1x';
  assert.equal((await call('GET', '/public/business')).body.business.whatsappChannel, def, 'default channel');
  assert.equal((await call('GET', '/public/home')).body.whatsappChannel, def);
  const cur = (await call('GET', '/admin/settings', { token: root })).body.settings.general;
  for (const bad of ['https://example.com/channel/0029VbEdz7jD38CaoRZJRl1x', 'http://whatsapp.com/channel/0029VbEdz7jD38CaoRZJRl1x', 'https://wa.me/233551365207', 'javascript:alert(1)', 'https://whatsapp.com/channel/x" onmouseover="1']) {
    const r = await call('PUT', '/admin/settings/general', { token: root, body: { ...cur, whatsappChannelUrl: bad } });
    assert.equal(r.status, 400, `rejected: ${bad}`);
  }
  assert.equal((await call('GET', '/public/business')).body.business.whatsappChannel, def, 'a rejected link changes nothing');
  const other = 'https://www.whatsapp.com/channel/0029VaAbCdEfGhIjKlMnOp12';
  assert.equal((await call('PUT', '/admin/settings/general', { token: root, body: { ...cur, whatsappChannelUrl: other } })).status, 200);
  assert.equal((await call('GET', '/public/business')).body.business.whatsappChannel, other);
  assert.equal((await call('PUT', '/admin/settings/general', { token: root, body: { ...cur, whatsappChannelUrl: null } })).status, 200);
  assert.equal((await call('GET', '/public/business')).body.business.whatsappChannel, null, 'cleared: hidden everywhere');
  assert.equal((await call('GET', '/public/home')).body.whatsappChannel, null);
  await call('PUT', '/admin/settings/general', { token: root, body: { ...cur, whatsappChannelUrl: def } });
});

section('Announcements');

await step('admins schedule banners, pop-ups and "new version" prompts; only live ones for the right site are served, with no database read per view', async () => {
  const viewer = await h.seedAdmin('ann_viewer', 'viewer');
  const finance = await h.seedAdmin('ann_fin', 'finance');
  assert.equal((await call('POST', '/admin/announcements', { token: finance, body: { kind: 'banner', title: 'Nope', message: '', level: 'info', audience: 'everyone', sites: ['customer'], startsAt: new Date().toISOString(), endsAt: null, frequency: 'once' } })).status, 403, 'finance cannot publish');
  const soon = new Date(Date.now() - 60_000).toISOString();
  const base = { message: 'Data purchases pause on Sunday 01:00-02:00.', level: 'warning', audience: 'everyone', sites: ['customer'], startsAt: soon, endsAt: null, frequency: 'once', minOpenMinutes: 15 };
  // Viewers and finance can't publish; bad links and bad dates are refused.
  assert.equal((await call('POST', '/admin/announcements', { token: viewer, body: { ...base, kind: 'banner', title: 'Nope' } })).status, 403);
  const js = await call('POST', '/admin/announcements', { token: rootTok, body: { ...base, kind: 'banner', title: 'X', buttonText: 'Go', buttonUrl: 'javascript:alert(1)' } });
  assert.equal(js.status, 400, 'javascript: links are refused');
  const proto = await call('POST', '/admin/announcements', { token: rootTok, body: { ...base, kind: 'banner', title: 'X', buttonText: 'Go', buttonUrl: '//evil.example' } });
  assert.equal(proto.status, 400, 'protocol-relative links are refused');
  const backwards = await call('POST', '/admin/announcements', { token: rootTok, body: { ...base, kind: 'banner', title: 'X', endsAt: new Date(Date.now() - 3600_000).toISOString() } });
  assert.equal(backwards.status, 400, 'an end before the start is refused');

  const banner = await call('POST', '/admin/announcements', { token: rootTok, body: { ...base, kind: 'banner', title: 'Scheduled maintenance', buttonText: 'Details', buttonUrl: '/data', closeText: '  Thanks  ' } });
  assert.equal(banner.status, 201, JSON.stringify(banner.body));
  const later = await call('POST', '/admin/announcements', { token: rootTok, body: { ...base, kind: 'popup', title: 'Checkers are here', level: 'info', startsAt: new Date(Date.now() + 86400_000).toISOString() } });
  assert.equal(later.status, 201);
  const adminOnly = await call('POST', '/admin/announcements', { token: rootTok, body: { ...base, kind: 'update', title: 'Refresh for the new reports', sites: ['admin'], minOpenMinutes: 30 } });
  assert.equal(adminOnly.status, 201);
  assert.ok(cloud.list('auditLogs').some((a) => a.data.action === 'Published an announcement'), 'audited');

  // Customer site: only the live banner (the pop-up starts tomorrow; the prompt is for admins).
  const pub = await call('GET', '/public/announcements');
  assert.equal(pub.status, 200);
  assert.deepEqual(pub.body.announcements.map((a: { title: string }) => a.title), ['Scheduled maintenance']);
  assert.equal(pub.body.announcements[0].createdBy, undefined, 'who wrote it is not public');
  assert.equal(pub.body.announcements[0].closeText, 'Thanks', 'close button text is served, trimmed');
  const tooLong = await call('POST', '/admin/announcements', { token: rootTok, body: { ...base, kind: 'banner', title: 'X', closeText: 'x'.repeat(25) } });
  assert.equal(tooLong.status, 400, 'close button text is at most 24 characters');
  const adm = await call('GET', '/admin/announcements/active', { token: viewer });
  assert.deepEqual(adm.body.announcements.map((a: { title: string; minOpenMinutes: number }) => [a.title, a.minOpenMinutes]), [['Refresh for the new reports', 30]]);

  // Page views come from the shared cache: no database reads.
  await call('GET', '/public/announcements');
  const before = cloud.firestoreCalls;
  for (let i = 0; i < 5; i++) await call('GET', '/public/announcements');
  assert.equal(cloud.firestoreCalls - before, 0, 'no database read per page view');

  // Edit (show again bumps the revision), then end it: gone for everyone.
  const id = banner.body.announcement.id as string;
  const ed = await call('PUT', `/admin/announcements/${id}`, { token: rootTok, body: { ...base, kind: 'banner', title: 'Maintenance moved to 02:00', showAgain: true } });
  assert.equal(ed.status, 200, JSON.stringify(ed.body));
  assert.equal(ed.body.announcement.rev, 2);
  assert.equal((await call('POST', `/admin/announcements/${id}/end`, { token: viewer, body: {} })).status, 403);
  const end = await call('POST', `/admin/announcements/${id}/end`, { token: rootTok, body: {} });
  assert.equal(end.status, 200);
  assert.deepEqual((await call('GET', '/public/announcements')).body.announcements, []);
  const list = await call('GET', '/admin/announcements', { token: viewer });
  assert.deepEqual(list.body.announcements.map((a: { status: string }) => a.status).sort(), ['ended', 'live', 'scheduled']);
  assert.equal((await call('PUT', `/admin/announcements/${id}`, { token: rootTok, body: { ...base, kind: 'banner', title: 'Again' } })).status, 409, 'an ended one cannot be edited');
});

await step('choosing what to show: urgent banners stay; one pop-up per visit, never at checkout; "new version" only for pages open long enough', async () => {
  const at = Date.parse('2026-12-27T12:00:00Z');
  const mk = (o: Partial<PublicAnnouncement>): PublicAnnouncement => ({ id: `ann_${o.title ?? 'x'}`.toLowerCase().replace(/[^a-z0-9_]/g, '') + 'aaaaaa', kind: 'banner', title: 'x', message: '', buttonText: null, buttonUrl: null, level: 'info', audience: 'everyone', startsAt: new Date(at - 3600_000).toISOString(), endsAt: null, frequency: 'once', minOpenMinutes: 15, rev: 1, ...o });
  const live = [
    mk({ title: 'info', level: 'info' }),
    mk({ title: 'urgent', level: 'urgent' }),
    mk({ title: 'members', audience: 'signed_in' }),
    mk({ title: 'pop', kind: 'popup' }),
    mk({ title: 'upd', kind: 'update', startsAt: new Date(at - 10 * 60_000).toISOString(), minOpenMinutes: 20 }),
  ];
  const ctx = { signedIn: false, path: '/', loadedAt: at - 40 * 60_000, now: at, dismissed: () => false, popupShownThisVisit: false };
  let r = pickAnnouncements(live, ctx);
  assert.deepEqual(r.banners.map((a) => a.title), ['urgent', 'info'], 'urgent first; signed-in-only hidden from visitors');
  assert.equal(r.popup?.title, 'pop');
  assert.equal(r.update?.title, 'upd', 'page opened 40 min ago, before the prompt started');
  r = pickAnnouncements(live, { ...ctx, dismissed: () => true });
  assert.deepEqual(r.banners.map((a) => a.title), ['urgent'], 'urgent banners cannot be dismissed');
  assert.equal(pickAnnouncements(live, { ...ctx, path: '/data' }).popup, null, 'no pop-up at checkout');
  assert.equal(pickAnnouncements(live, { ...ctx, path: '/services/checkers' }).popup, null);
  assert.equal(pickAnnouncements(live, { ...ctx, popupShownThisVisit: true }).popup, null, 'one per visit');
  assert.equal(pickAnnouncements(live, { ...ctx, loadedAt: at - 60_000 }).update, null, 'just loaded: already has the new version');
  assert.equal(pickAnnouncements(live, { ...ctx, loadedAt: at - 15 * 60_000 }).update, null, 'opened before it started, but not open 20 minutes yet');
  assert.ok(pickAnnouncements(live, { ...ctx, signedIn: true }).banners.some((a) => a.title === 'members'));
});

finish('Features suite');
