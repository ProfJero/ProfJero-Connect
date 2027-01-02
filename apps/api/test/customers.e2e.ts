/**
 * Customer list and marketing consent.
 *
 * - The offers box starts unticked; a tick saves the exact wording and source.
 * - Only the buyer's own contact is listed: a data bundle's recipient
 *   number never is, unless a guest ticked the box AND said it is theirs.
 * - Opted-out and never-opted-in people are never in a group send.
 * - An opt-out (stop page, account, prompt) works everywhere, at once.
 * - Support, finance and viewer see masked numbers and can't send; only
 *   the owner can export.
 * - HQ gets counts only.
 *
 *   npm run test:customers --workspace=@profjero/api
 */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { MARKETING_WORDING } from '@profjero/shared';
import { PAYSTACK_SECRET, createHarness, finish, section, seedApprovedSenderId, seedPricing, seedWallet, step } from './harness';
import { clearPublicMemo } from '../src/lib/publicMemo';
import { resetSettingsCache } from '../src/services/settings';
import { resetSupplierCaches } from '../src/services/vasSupplier';

const HQ_KEY = 'hq_test_key_0123456789abcdef0123456789';
const h = await createHarness({
  IDATAGH_API_KEY: 'idg_test_key',
  IDATAGH_WEBHOOK_TOKEN: 'igwh_test_token_0123456789',
  CHECKER_PIN_KEY: 'test-checker-pin-key-0123456789abcdef',
  HQ_SUMMARY_KEY: HQ_KEY,
});
const { cloud, call } = h;
seedPricing(cloud);
await h.seedAdmin('root', 'super_admin');
await h.seedAdmin('adm', 'admin');
await h.seedAdmin('fin', 'finance');
await h.seedAdmin('sup', 'support');
await h.seedAdmin('view', 'viewer');
const root = await h.token('root', 'root@ops.example');
const adm = await h.token('adm', 'adm@ops.example');
const fin = await h.token('fin', 'fin@ops.example');
const sup = await h.token('sup', 'sup@ops.example');
const view = await h.token('view', 'view@ops.example');
await call('PUT', '/admin/settings/security', { token: root, body: { customerSignupsEnabled: true, customerSendsPerMinute: 600, customerRequestsPerMinute: 6000 } });
const cur = await call('GET', '/admin/settings', { token: root });
await call('PUT', '/admin/settings/payments', { token: root, body: { ...cur.body.settings.payments, dataProviderMaxPerMinute: 120, dataCircuitThreshold: 20 } });
assert.equal((await call('PUT', '/admin/settings/checkers', { token: root, body: { ...cur.body.settings.checkers, products: { bece: { enabled: true, priceGhs: 12 }, wassce: { enabled: false, priceGhs: null } } } })).status, 200);
h.reset();
assert.equal((await call('POST', '/admin/providers/data/sync', { token: root, body: {} })).status, 200);
await call('PUT', '/admin/providers/data/bundles/mtn_5gb/availability', { token: root, body: { available: true } });
await call('PATCH', '/admin/providers/data/bundles/mtn_5gb', { token: root, body: { sellPriceGhs: 26 } });

let seq = 0;
const ikey = () => `cust-${Date.now()}-${++seq}-xxxx`;
let ipSeq = 0;
const freshIp = () => ({ 'CF-Connecting-IP': `10.8.${Math.floor(ipSeq / 250)}.${(ipSeq++ % 250) + 1}` });
const paid = (reference: string) => {
  const raw = JSON.stringify({ event: 'charge.success', data: { reference, amount: cloud.gatewayAmounts.get(reference) ?? 0, currency: 'GHS', status: 'success' } });
  return call('POST', '/webhooks/paystack', { raw, headers: { 'x-paystack-signature': createHmac('sha512', PAYSTACK_SECRET).update(raw).digest('hex') } });
};
const fresh = () => {
  resetSettingsCache();
  clearPublicMemo();
  resetSupplierCaches();
  cloud.put('systemStatus/dataProvider', { open: false, consecutiveFailures: 0, minute: '', minuteCount: 0 });
  cloud.put('systemStatus/vasSupplier_idatagh', { paused: false, minute: '', minuteCount: 0 });
};
const buyers = () => cloud.list('buyers');
const buyer = (id: string) => cloud.get(`buyers/${id}`);
const allBuyerText = () => JSON.stringify(buyers());
async function guestData(recipientNumber: string, extra: Record<string, unknown> = {}) {
  fresh();
  const r = await call('POST', '/public/data/orders', { headers: { 'Idempotency-Key': ikey(), ...freshIp() }, body: { bundleId: 'mtn_5gb', recipientNumber, ...extra } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.order.id as string;
}
const projectOf = async (token: string) => (await call('GET', '/customer/me', { token })).body.customer.projectId as string;

const ama = await h.signUp('ama', 'ama@example.com', 'Ama Bakery');
const amaPid = await projectOf(ama);

// =====================================================================
section('Consent at checkout');
// =====================================================================

await step('a new member is on the list at sign-up, with offers not asked (off)', async () => {
  const b = buyer(`m_${amaPid}`);
  assert.ok(b, 'listed');
  assert.equal(b!.kind, 'member');
  assert.equal(b!.optedIn, undefined, 'no consent recorded');
  assert.equal(b!.lastPurchaseAt, '');
});

await step('the box starts unticked: a guest who ignores it is not listed, and the recipient number is never listed', async () => {
  const id = await guestData('0241110001', { email: 'kofi@example.com' });
  await paid(id);
  assert.equal(cloud.get(`dataOrders/${id}`)!.paymentStatus, 'paid');
  assert.equal(buyers().filter((d) => d.data.kind === 'guest').length, 0);
  assert.ok(!allBuyerText().includes('233241110001'));
});

await step('a guest ticks the box but the number is someone else’s: listed by email only; the recipient number is not stored', async () => {
  const id = await guestData('0241110002', { email: 'Esi@Example.com', marketing: { optIn: true, ownNumber: false } });
  assert.equal(buyers().filter((d) => d.data.kind === 'guest').length, 0, 'nothing listed before payment');
  await paid(id);
  const g = buyers().filter((d) => d.data.kind === 'guest');
  assert.equal(g.length, 1);
  assert.equal(g[0].data.email, 'esi@example.com');
  assert.equal(g[0].data.phone, undefined);
  assert.equal(g[0].data.optedIn, true);
  assert.equal(g[0].data.consentSource, 'checkout_data');
  assert.equal(g[0].data.consentWording, MARKETING_WORDING, 'the exact wording is saved');
  assert.ok(g[0].data.consentAt);
  assert.ok(!allBuyerText().includes('233241110002'), 'recipient number not on the list');
});

await step('a guest ticks and says the number is theirs: listed by that number; a replayed webhook does not count twice', async () => {
  const id = await guestData('0241110003', { marketing: { optIn: true, ownNumber: true } });
  await paid(id);
  await paid(id);
  const b = buyer('p_233241110003')!;
  assert.equal(b.optedIn, true);
  assert.equal(b.phone, '233241110003');
  assert.equal(b.orders, 1);
  assert.equal(b.totalPaidPesewas, 2600);
  assert.equal(b.svcData, true);
});

await step('ownNumber without the tick lists nothing (the tick is what counts)', async () => {
  const id = await guestData('0241110004', { marketing: { optIn: false, ownNumber: true } });
  await paid(id);
  assert.equal(buyer('p_233241110004'), null);
});

await step('a listed guest buying again without ticking: totals go up, consent is unchanged', async () => {
  // They opted out in between: buying again never turns offers back on.
  assert.equal((await call('POST', '/public/offers/stop', { headers: freshIp(), body: { contact: '024 111 0003' } })).status, 200);
  const id = await guestData('0241110003', { email: undefined });
  // Recipient-only checkout without the tick: not linked to the listing (the number may not be theirs).
  await paid(id);
  assert.equal(buyer('p_233241110003')!.orders, 1);
  assert.equal(buyer('p_233241110003')!.optedIn, false);
  // A checker bought with the same own phone IS theirs: counted, still opted out.
  fresh();
  const c = await call('POST', '/public/checkers/orders', { headers: { 'Idempotency-Key': ikey(), ...freshIp() }, body: { exam: 'bece', phone: '0241110003' } });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  await paid(c.body.order.id);
  const b = buyer('p_233241110003')!;
  assert.equal(b.orders, 2);
  assert.equal(b.svcCheckers, true);
  assert.equal(b.optedIn, false, 'still opted out');
  assert.ok(b.optedOutAt);
});

await step('a guest checker buyer who ticks is listed by their own phone', async () => {
  fresh();
  const c = await call('POST', '/public/checkers/orders', { headers: { 'Idempotency-Key': ikey(), ...freshIp() }, body: { exam: 'bece', phone: '0551230001', marketing: { optIn: true } } });
  await paid(c.body.order.id);
  const b = buyer('p_233551230001')!;
  assert.equal(b.optedIn, true);
  assert.equal(b.consentSource, 'checkout_checker');
});

await step('members: every purchase counts; the tick at checkout turns offers on (data, checker, SMS top-up)', async () => {
  fresh();
  const d = await call('POST', '/customer/data/orders', { token: ama, headers: { 'Idempotency-Key': ikey() }, body: { bundleId: 'mtn_5gb', recipientNumber: '0201234000' } });
  assert.equal(d.status, 201, JSON.stringify(d.body));
  await paid(d.body.order.id);
  let b = buyer(`m_${amaPid}`)!;
  assert.equal(b.orders, 1);
  assert.notEqual(b.optedIn, true, 'no tick, still off');
  assert.ok(!allBuyerText().includes('233201234000'), 'a member’s recipient number is never listed');
  fresh();
  const s = await call('POST', '/customer/payments', { token: ama, headers: { 'Idempotency-Key': ikey() }, body: { packageId: 'starter', marketing: { optIn: true } } });
  assert.equal(s.status, 201, JSON.stringify(s.body));
  await paid(s.body.payment.reference);
  b = buyer(`m_${amaPid}`)!;
  assert.equal(b.orders, 2);
  assert.equal(b.svcSms, true);
  assert.equal(b.optedIn, true);
  assert.equal(b.consentSource, 'checkout_sms');
  assert.equal(b.totalPaidPesewas, 2600 + 2000);
});

// =====================================================================
section('Member settings and the one-time prompt');
// =====================================================================

const yaw = await h.signUp('yaw', 'yaw@example.com', 'Yaw Tech');
const yawPid = await projectOf(yaw);

await step('the prompt shows until answered; "No thanks" saves a no (offers stay off)', async () => {
  const a = await call('GET', '/customer/me/marketing', { token: yaw });
  assert.deepEqual([a.body.optIn, a.body.promptAnswered, a.body.wording], [false, false, MARKETING_WORDING]);
  const no = await call('PUT', '/customer/me/marketing', { token: yaw, body: { optIn: false, source: 'prompt' } });
  assert.equal(no.status, 200);
  assert.deepEqual([no.body.optIn, no.body.promptAnswered], [false, true]);
  assert.ok(buyer(`m_${yawPid}`)!.saidNoAt);
});

await step('Settings → Notifications: turning offers on saves the wording and source; off is an opt-out', async () => {
  const on = await call('PUT', '/customer/me/marketing', { token: yaw, body: { optIn: true, source: 'account' } });
  assert.equal(on.body.optIn, true);
  assert.equal(buyer(`m_${yawPid}`)!.consentSource, 'account');
  assert.equal(buyer(`m_${yawPid}`)!.consentWording, MARKETING_WORDING);
  const off = await call('PUT', '/customer/me/marketing', { token: yaw, body: { optIn: false, source: 'account' } });
  assert.equal(off.body.optIn, false);
  assert.ok(buyer(`m_${yawPid}`)!.optedOutAt);
  await call('PUT', '/customer/me/marketing', { token: yaw, body: { optIn: true } });
});

await step('signed-out visitors cannot read or change anyone’s choice', async () => {
  assert.equal((await call('GET', '/customer/me/marketing')).status, 401);
  assert.equal((await call('PUT', '/customer/me/marketing', { body: { optIn: true } })).status, 401);
});

// =====================================================================
section('Stop link');
// =====================================================================

await step('the stop page opts out by phone or email everywhere it is listed; the reply never says whether it was listed', async () => {
  cloud.put(`buyers/m_memberx`, { kind: 'member', projectId: 'memberx', phone: '233551239999', optedIn: true, lastPurchaseAt: '' });
  cloud.put('buyers/p_233551239999', { kind: 'guest', phone: '233551239999', optedIn: true, lastPurchaseAt: '2026-12-01T00:00:00.000Z' });
  const r = await call('POST', '/public/offers/stop', { headers: freshIp(), body: { contact: '+233 55 123 9999' } });
  const unknown = await call('POST', '/public/offers/stop', { headers: freshIp(), body: { contact: '0209990000' } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, unknown.body);
  assert.equal(buyer('m_memberx')!.optedIn, false);
  assert.equal(buyer('p_233551239999')!.optedIn, false);
  assert.equal(buyer('p_233551239999')!.optOutSource, 'stop_link');
  const e = await call('POST', '/public/offers/stop', { headers: freshIp(), body: { contact: 'ESI@example.com' } });
  assert.equal(e.status, 200);
  assert.equal(buyers().find((d) => d.data.email === 'esi@example.com')!.data.optedIn, false);
  assert.equal((await call('POST', '/public/offers/stop', { headers: freshIp(), body: { contact: 'x' } })).status, 400);
});

// =====================================================================
section('Admin: who sees what');
// =====================================================================

await step('super admin and admin see full numbers; support, finance and viewer see them masked', async () => {
  const full = await call('GET', '/admin/customers', { token: adm });
  assert.equal(full.status, 200, JSON.stringify(full.body));
  assert.ok(full.body.customers.some((c: { phone: string | null }) => c.phone === '0551230001'));
  assert.equal(full.body.canSend, true);
  assert.equal(full.body.canExport, false);
  for (const t of [sup, fin, view]) {
    const r = await call('GET', '/admin/customers', { token: t });
    assert.equal(r.status, 200);
    assert.equal(r.body.canSend, false);
    const leak = JSON.stringify(r.body).match(/0551230001|233551230001|esi@example\.com/); assert.ok(!leak, `masked: ${leak?.[0]} in ${JSON.stringify(r.body).slice(0, 600)}`);
    assert.ok(r.body.customers.some((c: { phone: string | null }) => c.phone === '055 ••• 0001'));
  }
});

await step('search by exact phone or email; filters by service and consent', async () => {
  const s = await call('GET', '/admin/customers?q=055%20123%200001', { token: root });
  assert.equal(s.body.customers.length, 1);
  const chk = await call('GET', '/admin/customers?service=checkers', { token: root });
  assert.ok(chk.body.customers.every((c: { services: string[] }) => c.services.includes('checkers')));
  const out = await call('GET', '/admin/customers?consent=opted_out', { token: root });
  assert.ok(out.body.customers.length >= 2 && out.body.customers.every((c: { consent: string }) => c.consent === 'opted_out'));
});

await step('only the owner can export, and each export is in the audit log', async () => {
  assert.equal((await call('POST', '/admin/customers/export', { token: adm, body: {} })).status, 403);
  assert.equal((await call('POST', '/admin/customers/export', { token: fin, body: {} })).status, 403);
  const r = await call('POST', '/admin/customers/export', { token: root, body: {} });
  assert.equal(r.status, 200);
  const csv = typeof r.body === 'string' ? r.body : String(r.body ?? '');
  assert.match(csv, /^Name,Phone,Email/);
  assert.ok(cloud.list('auditLogs').some((d) => d.data.action === 'Exported the customer list'));
});

await step('support, finance and viewer cannot preview, send, save groups or run the backfill', async () => {
  for (const t of [sup, fin, view]) {
    assert.equal((await call('POST', '/admin/customers/groups/data_buyers/preview', { token: t, body: { message: 'Hi' } })).status, 403);
    assert.equal((await call('POST', '/admin/customers/groups/data_buyers/send', { token: t, headers: { 'Idempotency-Key': ikey() }, body: { projectId: 'x', senderId: 'PROFJERO', message: 'Hello there' } })).status, 403);
    assert.equal((await call('POST', '/admin/customers/groups', { token: t, body: { name: 'Mine', filter: {} } })).status, 403);
    assert.equal((await call('POST', '/admin/customers/backfill', { token: t })).status, 403);
  }
  assert.equal((await call('POST', '/admin/customers/backfill', { token: adm })).status, 403, 'owner only');
});

// =====================================================================
section('Group sends');
// =====================================================================

const owner = await h.signUp('owner', 'owner@example.com', 'ProfJero Digital');
const ownerPid = await projectOf(owner);
seedApprovedSenderId(cloud, ownerPid, 'PROFJERO');
seedWallet(cloud, ownerPid, 1000);
const recent = new Date(Date.now() - 86_400_000).toISOString();
cloud.put('buyers/p_233201000001', { kind: 'guest', phone: '233201000001', optedIn: true, svcData: true, lastPurchaseAt: recent });
cloud.put('buyers/p_233201000002', { kind: 'guest', phone: '233201000002', optedIn: false, optedOutAt: recent, svcData: true, lastPurchaseAt: recent });
cloud.put('buyers/m_nevr', { kind: 'member', phone: '233201000003', svcData: true, lastPurchaseAt: recent });
cloud.put('buyers/m_said', { kind: 'member', phone: '233201000004', saidNoAt: recent, svcData: true, lastPurchaseAt: recent });
cloud.put('buyers/e_0123456789abcdef01234567', { kind: 'guest', email: 'only@example.com', optedIn: true, svcData: true, lastPurchaseAt: recent });

const setMarketing = async (patch: Record<string, unknown>) => {
  const s = await call('GET', '/admin/settings', { token: root });
  const r = await call('PUT', '/admin/settings/marketing', { token: root, body: { ...s.body.settings.marketing, ...patch } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  resetSettingsCache();
};
await setMarketing({ sendFromHour: 0, sendUntilHour: 24, defaultProjectId: ownerPid });

let firstBatch = '';
await step('the preview counts only opted-in people with a number, and shows the stop line and units', async () => {
  const p = await call('POST', '/admin/customers/groups/data_buyers/preview', { token: adm, body: { message: 'New MTN prices this week at ProfJero Connect.' } });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  // Opted in, data buyers, with a number: only 0201000001 (…03 opted out; Ama and the email-only guest have no number).
  assert.equal(p.body.recipients, 1, JSON.stringify(p.body));
  assert.equal(p.body.emailOnly, 2, 'kept, but not texted');
  assert.match(p.body.text, /Stop offers: .+\/stop$/);
  assert.equal(p.body.units, p.body.recipients * p.body.segmentsPerText);
  assert.equal(p.body.defaultProjectId, ownerPid);
  assert.equal(p.body.canSendNow, true, JSON.stringify(p.body.reasons));
});

await step('a send reaches only opted-in people (never opted-out, never-asked or said-no) and every text ends with the stop line', async () => {
  const r = await call('POST', '/admin/customers/groups/data_buyers/send', { token: adm, headers: { 'Idempotency-Key': ikey() }, body: { projectId: ownerPid, senderId: 'PROFJERO', message: 'New MTN prices this week at ProfJero Connect.' } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  firstBatch = r.body.batchId;
  const recs = cloud.list('smsRecords').filter((d) => d.data.batchId === firstBatch);
  const to = recs.map((d) => String(d.data.recipient));
  assert.ok(to.includes('233201000001'));
  for (const never of ['233201000002', '233201000003', '233201000004', '233241110003', '233551239999']) assert.ok(!to.includes(never), `${never} must not get offers`);
  for (const d of recs) assert.match(String(d.data.message ?? d.data.text ?? ''), /Stop offers: /);
  assert.equal(buyer('p_233201000001')!.offersToday, 1);
  assert.ok(cloud.list('marketingSends').some((d) => d.data.batchId === firstBatch && d.data.groupId === 'data_buyers'));
  assert.ok(cloud.list('auditLogs').some((d) => d.data.action === 'Sent an offer to a customer group'));
});

await step('each group once a day, and one offer per person per day across groups', async () => {
  const again = await call('POST', '/admin/customers/groups/data_buyers/send', { token: adm, headers: { 'Idempotency-Key': ikey() }, body: { projectId: ownerPid, senderId: 'PROFJERO', message: 'Second offer today.' } });
  assert.equal(again.status, 409);
  assert.match(again.body.error.message, /already had/);
  const other = await call('POST', '/admin/customers/groups/recent_30/preview', { token: adm, body: { message: 'Another one.' } });
  assert.ok(other.body.alreadyHadOfferToday >= 1, JSON.stringify(other.body));
});

await step('outside the sending hours nothing is sent; a test text to the owner still works', async () => {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Accra', hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
  await setMarketing(hour >= 1 ? { sendFromHour: 0, sendUntilHour: hour } : { sendFromHour: 1, sendUntilHour: 24 });
  const r = await call('POST', '/admin/customers/groups/sms_clients/send', { token: adm, headers: { 'Idempotency-Key': ikey() }, body: { projectId: ownerPid, senderId: 'PROFJERO', message: 'Outside hours.' } });
  assert.equal(r.status, 409);
  assert.match(r.body.error.message, /between/);
  const t = await call('POST', '/admin/customers/groups/sms_clients/send', { token: adm, headers: { 'Idempotency-Key': ikey() }, body: { projectId: ownerPid, senderId: 'PROFJERO', message: 'Outside hours.', testNumber: '0551365207' } });
  assert.equal(t.status, 201, JSON.stringify(t.body));
  assert.equal(t.body.recipients, 1);
  await setMarketing({ sendFromHour: 0, sendUntilHour: 24 });
});

await step('blocked wording is refused before anything is sent', async () => {
  const s = await call('GET', '/admin/settings', { token: root });
  const rules = s.body.settings.sms.contentRules;
  await call('PUT', '/admin/settings/sms', { token: root, body: { ...s.body.settings.sms, contentRules: [...rules, { id: 'r_test', pattern: 'forbiddenword', kind: 'word', action: 'block', reason: 'test block' }] } });
  resetSettingsCache();
  const p = await call('POST', '/admin/customers/groups/sms_clients/preview', { token: adm, body: { message: 'This has forbiddenword in it.' } });
  assert.equal(p.body.canSendNow, false);
  await call('PUT', '/admin/settings/sms', { token: root, body: { ...s.body.settings.sms, contentRules: rules } });
  resetSettingsCache();
});

await step('saved groups: create from filters, built-ins can’t be deleted', async () => {
  const g = await call('POST', '/admin/customers/groups', { token: adm, body: { name: 'Big spenders', filter: { minSpentGhs: 20 } } });
  assert.equal(g.status, 201, JSON.stringify(g.body));
  const list = await call('GET', '/admin/customers/groups', { token: sup });
  assert.equal(list.status, 200);
  assert.ok(list.body.groups.some((x: { name: string }) => x.name === 'Big spenders'));
  assert.equal(list.body.groups.filter((x: { builtIn: boolean }) => x.builtIn).length, 5);
  assert.equal((await call('DELETE', '/admin/customers/groups/data_buyers', { token: adm })).status, 409);
  assert.equal((await call('DELETE', `/admin/customers/groups/${g.body.group.id}`, { token: adm })).status, 200);
});

// =====================================================================
section('Backfill and HQ');
// =====================================================================

await step('backfill: the dry run reports reads; the run adds past purchase history and never consent; a second run changes nothing', async () => {
  // A member who bought before the customer list existed (no `marketing` on the order, no listing).
  cloud.put('customers/olduid', { uid: 'olduid', projectId: 'oldproj', email: 'old@example.com', organisationName: 'Old Shop', phone: '0244000111' });
  cloud.put('dataOrders/pjd_old1', { projectId: 'oldproj', paymentStatus: 'paid', amountPesewas: 1500, paymentConfirmedAt: '2026-11-02T10:00:00.000Z', createdAt: '2026-11-02T10:00:00.000Z' });
  cloud.put('payments/pjc_old1', { projectId: 'oldproj', status: 'success', amountPesewas: 2000, paidAt: '2026-11-05T10:00:00.000Z', createdAt: '2026-11-05T10:00:00.000Z' });
  const dry = await call('GET', '/admin/customers/backfill', { token: root });
  assert.equal(dry.status, 200);
  assert.equal(dry.body.dryRun, true);
  assert.ok(dry.body.reads > 0);
  assert.equal(buyer('m_oldproj'), null, 'the dry run writes nothing');
  const run = await call('POST', '/admin/customers/backfill', { token: root });
  assert.equal(run.status, 200, JSON.stringify(run.body));
  const b = buyer('m_oldproj')!;
  assert.deepEqual([b.orders, b.totalPaidPesewas, b.svcData, b.svcSms, b.lastPurchaseAt], [1 + 1, 3500, true, true, '2026-11-05T10:00:00.000Z']);
  assert.equal(b.optedIn, undefined, 'never consent');
  assert.equal(b.consentAt, undefined);
  // Ama's orders were counted when paid: not counted again.
  const amaBefore = buyer(`m_${amaPid}`)!.orders;
  assert.equal(amaBefore, 2);
  const again = await call('POST', '/admin/customers/backfill', { token: root });
  assert.equal(again.body.updated, 0);
  assert.equal(buyer('m_oldproj')!.orders, 2);
  assert.equal(buyer(`m_${amaPid}`)!.orders, 2);
});

await step('HQ gets the three counts only: no names, numbers or emails', async () => {
  const r = await call('GET', '/hq/summary?part=status', { headers: { Authorization: `Bearer ${HQ_KEY}` } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const c = r.body.customers;
  assert.deepEqual(Object.keys(c).sort(), ['newThisMonth', 'optedIn', 'total']);
  assert.equal(c.total, buyers().length);
  assert.equal(c.optedIn, buyers().filter((d) => d.data.optedIn === true).length);
  const text = JSON.stringify(r.body);
  for (const bad of ['233201000001', 'only@example.com', 'Ama Bakery', 'esi@example.com']) assert.ok(!text.includes(bad), bad);
});

// =====================================================================
section('Second chance on the order page');
// =====================================================================

const askFor = async (kind: string, order: string) => (await call('GET', `/public/offers/ask?kind=${kind}&order=${order}`)).body;
const answer = (body: Record<string, unknown>) => call('POST', '/public/offers/ask', { headers: freshIp(), body });

await step('a guest who did not tick is asked once on the paid order page; "Yes" + own number lists them with the same consent record', async () => {
  const id = await guestData('0241120001', { email: 'yaw@example.com' });
  assert.equal((await askFor('data', id)).ask, false, 'not before payment');
  await paid(id);
  const a = await askFor('data', id);
  assert.equal(a.ask, true);
  assert.equal(a.ownNumberFor, '024****001', 'the number is shown partly hidden, as on the page');
  assert.equal(a.hasEmail, true);
  const r = await answer({ kind: 'data', order: id, yes: true, ownNumber: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.listed, true);
  const b = buyer('p_233241120001')!;
  assert.equal(b.optedIn, true);
  assert.equal(b.consentSource, 'order_page');
  assert.equal(b.consentWording, MARKETING_WORDING);
  assert.ok(b.consentAt);
  assert.equal(b.email, 'yaw@example.com');
  assert.equal(b.orders, 1, 'the purchase is counted once');
  assert.equal(b.svcData, true);
  assert.equal((await askFor('data', id)).ask, false, 'never asked again on that order');
  const again = await answer({ kind: 'data', order: id, yes: true, ownNumber: true });
  assert.equal(again.body.listed, false);
  assert.equal(buyer('p_233241120001')!.orders, 1, 'answering twice changes nothing');
});

await step('"Yes" but not their own number: the data number is never listed (email only, or nothing)', async () => {
  const id = await guestData('0241120002', { email: 'abena@example.com' });
  await paid(id);
  await answer({ kind: 'data', order: id, yes: true, ownNumber: false });
  assert.ok(!allBuyerText().includes('233241120002'));
  assert.equal(buyers().find((d) => d.data.email === 'abena@example.com')!.data.optedIn, true);
  const id2 = await guestData('0241120003');
  await paid(id2);
  const r = await answer({ kind: 'data', order: id2, yes: true, ownNumber: false });
  assert.equal(r.body.listed, false);
  assert.ok(!allBuyerText().includes('233241120003'));
});

await step('"No thanks" is remembered: not asked again on that order, and not for 90 days on a listed contact', async () => {
  const id = await guestData('0241120004');
  await paid(id);
  await answer({ kind: 'data', order: id, yes: false });
  assert.equal(cloud.get(`dataOrders/${id}`)!.offersAsk, 'no');
  assert.equal(buyer('p_233241120004'), null, 'a no never creates a listing');
  // A checker buyer already listed (not opted in) who says no: quiet for 90 days on their next order.
  cloud.put('buyers/p_233551240001', { kind: 'guest', phone: '233551240001', optedIn: false, lastPurchaseAt: '2026-12-01T00:00:00.000Z', orders: 1 });
  fresh();
  const c1 = await call('POST', '/public/checkers/orders', { headers: { 'Idempotency-Key': ikey(), ...freshIp() }, body: { exam: 'bece', phone: '0551240001' } });
  await paid(c1.body.order.id);
  assert.equal((await askFor('checker', c1.body.order.id)).ask, true);
  await answer({ kind: 'checker', order: c1.body.order.id, yes: false });
  assert.ok(buyer('p_233551240001')!.saidNoAt);
  fresh();
  const c2 = await call('POST', '/public/checkers/orders', { headers: { 'Idempotency-Key': ikey(), ...freshIp() }, body: { exam: 'bece', phone: '0551240001' } });
  await paid(c2.body.order.id);
  assert.equal((await askFor('checker', c2.body.order.id)).ask, false);
});

await step('never shown to anyone who ticked, opted in, opted out, or to members', async () => {
  const ticked = await guestData('0241120005', { marketing: { optIn: true, ownNumber: true } });
  await paid(ticked);
  assert.equal((await askFor('data', ticked)).ask, false, 'ticked at checkout');
  // Opted out via the stop link: their next checker order does not ask.
  await call('POST', '/public/offers/stop', { headers: freshIp(), body: { contact: '0551240002' } });
  cloud.put('buyers/p_233551240002', { kind: 'guest', phone: '233551240002', optedIn: false, optedOutAt: '2026-12-20T00:00:00.000Z', lastPurchaseAt: '2026-12-01T00:00:00.000Z' });
  fresh();
  const c = await call('POST', '/public/checkers/orders', { headers: { 'Idempotency-Key': ikey(), ...freshIp() }, body: { exam: 'bece', phone: '0551240002' } });
  await paid(c.body.order.id);
  assert.equal((await askFor('checker', c.body.order.id)).ask, false, 'opted out');
  // Already opted in.
  const c3 = await call('POST', '/public/checkers/orders', { headers: { 'Idempotency-Key': ikey(), ...freshIp() }, body: { exam: 'bece', phone: '0551230001' } });
  await paid(c3.body.order.id);
  assert.equal((await askFor('checker', c3.body.order.id)).ask, false, 'opted in');
  assert.equal(buyer('p_233551230001')!.consentSource, 'checkout_checker', 'the original consent record is unchanged');
  // A member's order.
  fresh();
  const m = await call('POST', '/customer/data/orders', { token: ama, headers: { 'Idempotency-Key': ikey() }, body: { bundleId: 'mtn_5gb', recipientNumber: '0241120006' } });
  await paid(m.body.order.id);
  assert.equal((await askFor('data', m.body.order.id)).ask, false, 'members use Settings');
  const r = await answer({ kind: 'data', order: m.body.order.id, yes: true, ownNumber: true });
  assert.equal(r.body.listed, false);
});

await step('never on a failed or refunded order; bad or mismatched order IDs are refused', async () => {
  const id = await guestData('0241120007');
  await paid(id);
  cloud.put(`dataOrders/${id}`, { ...cloud.get(`dataOrders/${id}`)!, orderStatus: 'refunded' });
  assert.equal((await askFor('data', id)).ask, false);
  assert.equal((await answer({ kind: 'data', order: id, yes: true, ownNumber: true })).body.listed, false);
  assert.equal((await askFor('data', 'pjd_nope')).ask, false);
  assert.equal((await answer({ kind: 'checker', order: id, yes: true })).status, 400);
  assert.equal((await answer({ kind: 'data', order: '../x', yes: true })).status, 400);
});


finish('Customer list');
