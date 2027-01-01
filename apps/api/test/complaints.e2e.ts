/**
 * "Report a problem" on delivered data orders: DataPlug's Complaints API,
 * OrderMart's "not received" reports, EliteDataGH handled by hand, provider
 * refunds going to Refunds needing action (never an automatic customer
 * refund), the no-answer alert, and guest access by the private link only.
 * Everything runs against fake providers: no real orders or money.
 *
 *   npm run test:complaints --workspace=@profjero/api
 */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { PAYSTACK_SECRET, createHarness, drainBackground, finish, section, step } from './harness';
import worker from '../src/index';
import { clearRoutingMemo, syncProviderPrices } from '../src/services/dataRouting';
import { resetAlertsCache } from '../src/services/alerts';
import { runComplaintChecks } from '../src/services/complaints';
import type { Env } from '../src/types/env';

const OM_TOKEN = 'omtok_abcdefghijklmnop';
const DP_TOKEN = 'dptok_abcdefghijklmnop';
const OM_SECRET = 'whsec_om_test';
const DP_SECRET = 'dp_secret_test';
const h = await createHarness({
  ORDERMART_API_KEY: 'omk_test_123',
  ORDERMART_WEBHOOK_SECRET: OM_SECRET,
  ORDERMART_WEBHOOK_TOKEN: OM_TOKEN,
  DATAPLUG_API_KEY: 'dp_key_123',
  DATAPLUG_WEBHOOK_SECRET: DP_SECRET,
  DATAPLUG_WEBHOOK_TOKEN: DP_TOKEN,
});
const { cloud, call } = h;
await h.seedAdmin('root', 'super_admin');
await h.seedAdmin('viewer', 'viewer');
const root = await h.token('root', 'root@ops.example');
const viewer = await h.token('viewer', 'viewer@ops.example');
await call('PUT', '/admin/settings/security', { token: root, body: { customerSignupsEnabled: true, customerSendsPerMinute: 600, customerRequestsPerMinute: 6000 } });
h.reset();

async function section_(name: string, patch: Record<string, unknown>) {
  const cur = await call('GET', '/admin/settings', { token: root });
  const r = await call('PUT', `/admin/settings/${name}`, { token: root, body: { ...cur.body.settings[name], ...patch } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
}
const providersCfg = (om: boolean, dp: boolean, ed = false) => ({
  elitedata: { enabled: ed, lowBalanceGhs: null, maxPerMinute: 120 },
  ordermart: { enabled: om, lowBalanceGhs: 50, maxPerMinute: 300 },
  dataplug: { enabled: dp, lowBalanceGhs: 50, maxPerMinute: 50 },
});
function freshGuards() {
  for (const id of ['dataProvider', 'dataProvider_ordermart', 'dataProvider_dataplug']) {
    const cur = cloud.get(`systemStatus/${id}`) ?? {};
    cloud.put(`systemStatus/${id}`, { ...cur, open: false, consecutiveFailures: 0, minute: '', minuteCount: 0 });
  }
}
await section_('payments', { dataProviderMaxPerMinute: 120, dataCircuitThreshold: 20 });
await section_('notifications', { adminAlertEmails: ['ops@profjero.example'], emailOnIncidents: true });
await call('POST', '/admin/providers/data/sync', { token: root, body: {} });
for (const id of ['mtn_1gb', 'mtn_5gb', 'tel_2gb', 'at_3gb']) await call('PUT', `/admin/providers/data/bundles/${id}/availability`, { token: root, body: { available: true } });
await section_('dataRouting', { mode: 'priority', priority: ['dataplug', 'ordermart', 'elitedata'], providers: providersCfg(true, true), mtnPrecheck: false });

await syncProviderPrices(h.env, { force: true, only: 'ordermart' });
await syncProviderPrices(h.env, { force: true, only: 'dataplug' });

let seq = 0;
const ikey = () => `cmp-${Date.now()}-${++seq}-xxxx`;
const scheduled = worker.scheduled as (c: unknown, e: Env, x: unknown) => Promise<void>;
async function drainHandoffs() {
  let n = 0;
  while (cloud.list('dataOrders').some((d) => d.data.continueAt) && n < 5) {
    await scheduled({ cron: '*/5 * * * *', scheduledTime: Date.UTC(2026, 0, 1, 10, 5), noRetry() {} }, h.env, { waitUntil() {}, passThroughOnException() {} });
    n++;
  }
}
const paidWebhook = async (reference: string) => {
  const raw = JSON.stringify({ event: 'charge.success', data: { reference, amount: cloud.gatewayAmounts.get(reference) ?? 0, currency: 'GHS', status: 'success' } });
  const r = await call('POST', '/webhooks/paystack', { raw, headers: { 'x-paystack-signature': createHmac('sha512', PAYSTACK_SECRET).update(raw).digest('hex') } });
  await drainBackground();
  await drainHandoffs();
  return r;
};
const buyers: string[] = [];
for (let i = 1; i <= 4; i++) buyers.push(await h.signUp(`cbuyer${i}`, `cbuyer${i}@example.com`, `Complaint Buyer ${i}`));
let turn = 0;
const order = (id: string) => cloud.get(`dataOrders/${id}`)!;
const complaint = (id: string) => cloud.get(`dataComplaints/${id}`);

/** Buy, pay, and get it delivered by the provider first in priority. Returns [orderId, token]. */
async function delivered(recipient: string, first: 'dataplug' | 'ordermart'): Promise<[string, string]> {
  freshGuards();
  clearRoutingMemo();
  await section_('dataRouting', { priority: first === 'dataplug' ? ['dataplug', 'ordermart', 'elitedata'] : ['ordermart', 'dataplug', 'elitedata'] });
  cloud.dataplug.mode = 'delivered';
  cloud.ordermart.mode = 'delivered';
  const token = buyers[turn++ % buyers.length];
  const r = await call('POST', '/customer/data/orders', { token, headers: { 'Idempotency-Key': ikey() }, body: { bundleId: 'mtn_1gb', recipientNumber: recipient } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  await paidWebhook(r.body.order.id);
  const id = r.body.order.id as string;
  if (order(id).orderStatus !== 'delivered') {
    // DataPlug answers "processing" at purchase even when it delivers: its event closes the order.
    await dpEvent({ order_id: order(id).providerOrderId, status: 'delivered', network: 'mtn', size_gb: 1, customer_number: recipient });
  }
  assert.equal(order(id).orderStatus, 'delivered', `${first} order delivered: ${JSON.stringify([order(id).holdReason, order(id).providerError, order(id).provider])}`);
  assert.equal(order(id).provider, first);
  return [id, token];
}

function dpEvent(data: Record<string, unknown>, opts: { event?: string; id?: string; secret?: string } = {}) {
  const event = opts.event ?? 'order.status_changed';
  const raw = JSON.stringify({ id: opts.id ?? `evt_${++seq}`, event, created_at: new Date().toISOString(), data });
  const ts = Math.floor(Date.now() / 1000);
  const sig = createHmac('sha256', opts.secret ?? DP_SECRET).update(`${ts}.${raw}`).digest('hex');
  return call('POST', `/webhooks/data/dataplug/${DP_TOKEN}`, {
    raw,
    headers: { 'X-Webhook-Event': event, 'X-Webhook-Id': opts.id ?? `evt_dp_${seq}`, 'X-Webhook-Timestamp': String(ts), 'X-Webhook-Signature': `sha256=${sig}` },
  }).then(async (r) => {
    await drainBackground();
    return r;
  });
}
function omEvent(type: string, data: Record<string, unknown>) {
  const raw = JSON.stringify({ id: `evt_${++seq}`, type, created_at: new Date().toISOString(), data });
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac('sha256', OM_SECRET).update(`${t}.${raw}`).digest('hex');
  return call('POST', `/webhooks/data/ordermart/${OM_TOKEN}`, { raw, headers: { 'X-OrderMart-Signature': `t=${t},v1=${v1}`, 'X-OrderMart-Event': type, 'X-OrderMart-Delivery': `dlv_${seq}` } }).then(async (r) => {
    await drainBackground();
    return r;
  });
}
const report = (id: string, token: string, body: Record<string, unknown> = {}) =>
  call('POST', `/customer/data/orders/${id}/complaint`, { token, body: { issue: 'not_received', details: 'The data never showed on my balance after an hour.', ...body } });

// =====================================================================
section('Who can report, and when');
// =====================================================================

await step('the report option shows only on delivered orders, within the window', async () => {
  freshGuards();
  cloud.dataplug.mode = 'processing';
  const token = buyers[0];
  const r = await call('POST', '/customer/data/orders', { token, headers: { 'Idempotency-Key': ikey() }, body: { bundleId: 'mtn_1gb', recipientNumber: '0241110001' } });
  await paidWebhook(r.body.order.id);
  const pending = await call('GET', `/customer/data/orders/${r.body.order.id}/complaint`, { token });
  assert.equal(pending.status, 200);
  assert.deepEqual([pending.body.canReport, pending.body.complaint], [false, null]);
  assert.match(pending.body.reason, /once the order shows as delivered/);
  const refused = await report(r.body.order.id, token);
  assert.equal(refused.status, 409);

  const [id, tok] = await delivered('0241110002', 'dataplug');
  const v = await call('GET', `/customer/data/orders/${id}/complaint`, { token: tok });
  assert.equal(v.body.canReport, true);
  assert.ok(Date.parse(v.body.reportUntil) > Date.now() + 6 * 86_400_000, '7-day window');
  // Past the window: no report.
  cloud.put(`dataOrders/${id}`, { ...order(id), completedAt: new Date(Date.now() - 8 * 86_400_000).toISOString() });
  const late = await call('GET', `/customer/data/orders/${id}/complaint`, { token: tok });
  assert.equal(late.body.canReport, false);
  assert.match(late.body.reason, /up to 7 days after delivery/);
  assert.equal((await report(id, tok)).status, 409);
});

await step('OrderMart orders can be reported for 3 days at most (their limit)', async () => {
  const [id, tok] = await delivered('0241110003', 'ordermart');
  cloud.put(`dataOrders/${id}`, { ...order(id), completedAt: new Date(Date.now() - 4 * 86_400_000).toISOString() });
  const v = await call('GET', `/customer/data/orders/${id}/complaint`, { token: tok });
  assert.equal(v.body.canReport, false);
  assert.match(v.body.reason, /up to 3 days/);
});

await step('another customer can\'t see or report someone else\'s order; bad input is refused', async () => {
  const [id, tok] = await delivered('0241110004', 'dataplug');
  const other = buyers.find((b) => b !== tok)!;
  assert.equal((await call('GET', `/customer/data/orders/${id}/complaint`, { token: other })).status, 404);
  assert.equal((await report(id, other)).status, 404);
  assert.equal((await report(id, tok, { details: 'short' })).status, 400);
  assert.equal((await report(id, tok, { issue: 'angry' })).status, 400);
  assert.equal(complaint(id), null);
});

// =====================================================================
section('DataPlug complaints');
// =====================================================================

let dpOrder = '';
let dpTok = '';
await step('a report goes to DataPlug with our short reference, once per order (a repeat returns the same one)', async () => {
  [dpOrder, dpTok] = await delivered('0241110010', 'dataplug');
  const r = await report(dpOrder, dpTok, { issue: 'partial', owingAirtime: true });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.complaint.status, 'received');
  assert.equal(cloud.dataplug.complaints.size, 1);
  const sent = [...cloud.dataplug.complaints.values()][0];
  assert.equal(sent.order_id, order(dpOrder).providerOrderId);
  assert.equal(sent.external_reference, order(dpOrder).ref ?? dpOrder);
  assert.equal(sent.issue, 'partial');
  const again = await report(dpOrder, dpTok, { details: 'A second try at reporting the same order.' });
  assert.equal(again.status, 201);
  assert.equal(cloud.dataplug.complaints.size, 1, 'no second complaint at DataPlug');
  assert.equal(complaint(dpOrder)!.providerComplaintId, sent.complaint_id);
  assert.ok(!/dataplug/i.test(JSON.stringify(again.body)), 'the customer never sees the provider name');
  assert.ok(cloud.emails.some((e) => /Problem reported on/.test(e.subject)), 'admins are told');
});

await step('a signed complaint.updated webhook brings in support\'s question; the customer answers through DataPlug', async () => {
  const c = [...cloud.dataplug.complaints.values()][0];
  c.status = 'in_progress';
  c.replies.push({ reply_id: 'rep_1', message: 'Please send the time you checked your balance.', needs_your_response: true, your_response: null, created_at: new Date().toISOString() });
  // A bad signature is refused and changes nothing.
  const bad = await dpEvent({ complaint_id: c.complaint_id, status: 'in_progress', change: 'reply' }, { event: 'complaint.updated', secret: 'wrong' });
  assert.equal(bad.status, 401);
  assert.equal(complaint(dpOrder)!.status, 'received');
  const ok = await dpEvent({ complaint_id: c.complaint_id, type: 'order', order_id: c.order_id, status: 'in_progress', change: 'reply' }, { event: 'complaint.updated' });
  assert.equal(ok.status, 200);
  const v = await call('GET', `/customer/data/orders/${dpOrder}/complaint`, { token: dpTok });
  assert.equal(v.body.complaint.status, 'needs_reply');
  assert.equal(v.body.complaint.messages.at(-1).from, 'support');
  assert.equal(v.body.complaint.messages.at(-1).needsResponse, true);
  const ans = await call('POST', `/customer/data/orders/${dpOrder}/complaint/reply`, { token: dpTok, body: { message: 'Around 9 pm, right after paying.' } });
  assert.equal(ans.status, 200, JSON.stringify(ans.body));
  assert.equal(c.replies[0].your_response, 'Around 9 pm, right after paying.');
  assert.equal(ans.body.complaint.status, 'checking');
  assert.equal(ans.body.complaint.messages.filter((m: { message: string }) => m.message === 'Around 9 pm, right after paying.').length, 1, 'the answer shows once');
});

await step('DataPlug resolving the complaint closes it with support\'s answer; nothing is refunded', async () => {
  const c = [...cloud.dataplug.complaints.values()][0];
  c.status = 'resolved';
  c.replies.push({ reply_id: 'rep_2', message: 'We resent the bundle to the number.', needs_your_response: false, your_response: null, created_at: new Date().toISOString() });
  await dpEvent({ complaint_id: c.complaint_id, status: 'resolved', change: 'status' }, { event: 'complaint.updated' });
  const st = complaint(dpOrder)!;
  assert.deepEqual([st.status, st.outcome, st.open], ['resolved', 'closed', false]);
  assert.match(String(st.outcomeText), /resent the bundle/);
  assert.equal(order(dpOrder).orderStatus, 'delivered');
  assert.equal(cloud.refunds.length, 0);
});

await step('DataPlug refunding a reported order sends it to Refunds needing action, with no customer refund', async () => {
  const [id, tok] = await delivered('0241110011', 'dataplug');
  assert.equal((await report(id, tok)).status, 201);
  const refundsBefore = cloud.refunds.length;
  await dpEvent({ order_id: order(id).providerOrderId, status: 'refunded', network: 'mtn', size_gb: 1, customer_number: '0241110011' });
  const o = order(id);
  assert.deepEqual([o.orderStatus, o.paymentStatus, o.providerConfirmedNotReceived], ['failed', 'paid', true]);
  assert.match(String(o.refundError), /Provider refunded us/);
  assert.equal(cloud.refunds.length, refundsBefore, 'the customer is not refunded automatically');
  assert.deepEqual([complaint(id)!.outcome, complaint(id)!.status], ['provider_refunded', 'resolved']);
  const list = await call('GET', '/admin/providers/data/orders?refunds=1', { token: root });
  assert.ok(list.body.orders.some((x: { id: string }) => x.id === id), 'listed in Refunds needing action');
  // Refund again goes straight to the gateway (the provider already confirmed), once.
  const rf = await call('POST', `/admin/providers/data/orders/${id}/refund`, { token: root });
  assert.equal(rf.status, 200, JSON.stringify(rf.body));
  assert.equal(order(id).orderStatus, 'refunded');
  assert.equal(cloud.refunds.length, refundsBefore + 1);
});

await step('with no webhook at all, the 6-hourly check brings in DataPlug\'s reply, question and resolution', async () => {
  const [id, tok] = await delivered('0241110013', 'dataplug');
  assert.equal((await report(id, tok)).status, 201);
  const cid = complaint(id)!.providerComplaintId as string;
  const c = cloud.dataplug.complaints.get(cid)!;
  const gets = () => cloud.dataplug.requests.filter((r) => r.startsWith('GET /api-complaints') && r.includes(cid)).length;
  const backdate = (hours: number) => cloud.put(`dataComplaints/${id}`, { ...complaint(id)!, lastCheckedAt: new Date(Date.now() - hours * 3600_000).toISOString() });
  // Support asks a question; no webhook is sent.
  c.status = 'in_progress';
  c.replies.push({ reply_id: 'rep_poll_1', message: 'Which phone did you check the balance on?', needs_your_response: true, your_response: null, created_at: new Date().toISOString() });
  // Checked less than 6 hours ago: not asked again yet (saves requests).
  backdate(5);
  const g0 = gets();
  await runComplaintChecks(h.env);
  assert.equal(gets(), g0, 'no lookup before 6 hours');
  assert.equal(complaint(id)!.status, 'received');
  // After 6 hours: one lookup picks up the question and the customer is told.
  backdate(6.1);
  await runComplaintChecks(h.env);
  assert.equal(gets(), g0 + 1);
  assert.equal(complaint(id)!.status, 'needs_reply');
  assert.ok(cloud.list('notifications').some((n) => String(n.data.title).includes('Support has a question')), 'customer notified');
  // Resolved at DataPlug, still no webhook: the next 6-hourly check closes it.
  c.status = 'resolved';
  c.replies.push({ reply_id: 'rep_poll_2', message: 'Confirmed delivered on the network side.', needs_your_response: false, your_response: null, created_at: new Date().toISOString() });
  backdate(6.1);
  await runComplaintChecks(h.env);
  assert.deepEqual([complaint(id)!.status, complaint(id)!.outcome, complaint(id)!.open], ['resolved', 'closed', false]);
  // Resolved complaints are never looked up again.
  const g1 = gets();
  backdate(48);
  await runComplaintChecks(h.env);
  assert.equal(gets(), g1);
});

await step('DataPlug down when reporting: the report is kept and sent by the hourly job', async () => {
  const [id, tok] = await delivered('0241110012', 'dataplug');
  cloud.dataplug.complaintsDown = true;
  const r = await report(id, tok);
  assert.equal(r.status, 201);
  assert.equal(complaint(id)!.submitPending, true);
  assert.equal(complaint(id)!.providerComplaintId, null);
  cloud.dataplug.complaintsDown = false;
  await runComplaintChecks(h.env);
  assert.equal(complaint(id)!.submitPending, false);
  assert.ok(complaint(id)!.providerComplaintId);
});

// =====================================================================
section('OrderMart "not received" reports');
// =====================================================================

await step('a report goes to OrderMart as a "not received" report; confirmed_sent closes it with the network\'s answer', async () => {
  const [id, tok] = await delivered('0241110020', 'ordermart');
  const r = await report(id, tok);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const omId = order(id).providerOrderId as string;
  assert.ok(cloud.ordermart.reports.has(omId));
  assert.match(cloud.ordermart.reports.get(omId)!.note, /^Not received: The data never showed/);
  assert.equal(complaint(id)!.status, 'checking');
  // Hourly check: a status we don't know yet stays "checking".
  cloud.ordermart.reports.get(omId)!.status = 'escalated_new_thing';
  cloud.put(`dataComplaints/${id}`, { ...complaint(id)!, lastCheckedAt: new Date(Date.now() - 2 * 3600_000).toISOString() });
  await runComplaintChecks(h.env);
  assert.equal(complaint(id)!.status, 'checking');
  cloud.ordermart.reports.get(omId)!.status = 'confirmed_sent';
  cloud.put(`dataComplaints/${id}`, { ...complaint(id)!, lastCheckedAt: new Date(Date.now() - 2 * 3600_000).toISOString() });
  await runComplaintChecks(h.env);
  assert.deepEqual([complaint(id)!.status, complaint(id)!.outcome], ['resolved', 'confirmed_sent']);
  assert.equal(order(id).orderStatus, 'delivered');
});

await step('OrderMart "resolved" (sent after the report) closes it as resent', async () => {
  const [id, tok] = await delivered('0241110021', 'ordermart');
  await report(id, tok);
  const o = cloud.ordermart.orders.get(id)!;
  await omEvent('order.delivered', { id: o.id, order_id: o.id, reference: id, phone_number: o.phone_number, bundle: o.bundle, amount: o.amount, status: 'delivered', refunded: false, report: { status: 'resolved', status_text: 'It has now been sent to the number.' } });
  assert.deepEqual([complaint(id)!.status, complaint(id)!.outcome], ['resolved', 'resent']);
});

await step('OrderMart refunding a report (order.refunded) sends the order to Refunds needing action, no customer refund', async () => {
  const [id, tok] = await delivered('0241110022', 'ordermart');
  await report(id, tok);
  const before = cloud.refunds.length;
  const o = cloud.ordermart.orders.get(id)!;
  const r = await omEvent('order.refunded', { id: o.id, order_id: o.id, reference: id, phone_number: o.phone_number, bundle: o.bundle, amount: o.amount, status: 'delivered', refunded: true, report: { status: 'refunded', status_text: 'It was not received.' } });
  assert.equal(r.status, 200);
  assert.deepEqual([order(id).orderStatus, order(id).providerConfirmedNotReceived], ['failed', true]);
  assert.equal(cloud.refunds.length, before);
  assert.equal(complaint(id)!.outcome, 'provider_refunded');
  // The admin resolves it by replacing the data instead of refunding.
  const m = await call('POST', `/admin/providers/data/orders/${id}/mark-replaced`, { token: root, body: { note: 'Sent 1GB from our own line' } });
  assert.equal(m.status, 200, JSON.stringify(m.body));
  assert.equal(cloud.refunds.length, before);
});

await step('OrderMart refuses a late report: it is handled by hand in admin', async () => {
  const [id, tok] = await delivered('0241110023', 'ordermart');
  cloud.ordermart.reportMode = 'tooLate';
  await report(id, tok);
  cloud.ordermart.reportMode = 'ok';
  assert.deepEqual([complaint(id)!.manual, complaint(id)!.providerError], [true, 'REPORT_TOO_LATE']);
});

// =====================================================================
section('EliteDataGH, admin actions and alerts');
// =====================================================================

await step('an EliteDataGH order has no complaints API: handled by hand, with the outcome recorded by an admin', async () => {
  const [id, tok] = await delivered('0241110030', 'dataplug');
  // Pretend EliteDataGH delivered it.
  cloud.put(`dataOrders/${id}`, { ...order(id), provider: 'elitedata' });
  await report(id, tok, { details: 'My data did not arrive at all today.' });
  const c = complaint(id)!;
  assert.equal(c.manual, true);
  assert.match(String(c.manualReason), /no complaints API/);
  resetAlertsCache();
  const bell = await call('GET', '/admin/alerts', { token: root });
  assert.ok(JSON.stringify(bell.body).includes('data_complaints'), 'the bell shows complaints to handle');
  // Viewers can't act; support/admin can.
  assert.equal((await call('POST', `/admin/providers/data/complaints/${id}/outcome`, { token: viewer, body: { outcome: 'confirmed_sent', note: 'Elite says sent' } })).status, 403);
  const reply = await call('POST', `/admin/providers/data/complaints/${id}/reply`, { token: root, body: { message: 'We are checking with the network now.' } });
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  const cv = await call('GET', `/customer/data/orders/${id}/complaint`, { token: tok });
  assert.equal(cv.body.complaint.messages.at(-1).from, 'team');
  const out = await call('POST', `/admin/providers/data/complaints/${id}/outcome`, { token: root, body: { outcome: 'confirmed_sent', note: 'EliteDataGH support confirmed delivery at 14:02' } });
  assert.equal(out.status, 200, JSON.stringify(out.body));
  assert.equal(out.body.complaint.outcome, 'confirmed_sent');
  assert.equal(out.body.complaint.providerLabel, 'EliteDataGH');
  const list = await call('GET', '/admin/providers/data/complaints?filter=all', { token: root });
  assert.equal(list.status, 200);
  assert.ok(list.body.complaints.length >= 5);
  assert.equal((await call('GET', '/admin/providers/data/complaints', { token: viewer })).status, 403);
});

await step('no answer for 48 hours raises one alert (bell + email), not one per hourly run', async () => {
  const [id, tok] = await delivered('0241110031', 'dataplug');
  await report(id, tok);
  const old = new Date(Date.now() - 49 * 3600_000).toISOString();
  cloud.put(`dataComplaints/${id}`, { ...complaint(id)!, createdAt: old, lastProviderUpdateAt: null, lastCheckedAt: new Date().toISOString() });
  const emails0 = cloud.emails.length;
  const r = await runComplaintChecks(h.env);
  assert.ok(r.alerted >= 1);
  assert.ok(cloud.emails.slice(emails0).some((e) => /without an answer for 48 hours/.test(e.subject)));
  const emails1 = cloud.emails.length;
  await runComplaintChecks(h.env);
  assert.equal(cloud.emails.slice(emails1).filter((e) => /without an answer/.test(e.subject)).length, 0, 'alerted once');
  resetAlertsCache();
  const bell = await call('GET', '/admin/alerts', { token: root });
  const a = (bell.body.alerts as Array<{ id: string; severity: string }>).find((x) => x.id === 'data_complaints');
  assert.equal(a?.severity, 'error');
});

await step('with nothing open the hourly check costs one read and no provider calls', async () => {
  for (const d of cloud.list('dataComplaints')) cloud.put(`dataComplaints/${d.id}`, { ...d.data, open: false, status: 'resolved' });
  const n0 = cloud.dataplug.requests.length + cloud.ordermart.requests.length;
  const r = await runComplaintChecks(h.env);
  assert.equal(r.open, 0);
  assert.equal(cloud.dataplug.requests.length + cloud.ordermart.requests.length, n0);
});

// =====================================================================
section('Guests');
// =====================================================================

await step('guests report with the private order link only; a short reference never opens a report', async () => {
  freshGuards();
  clearRoutingMemo();
  await section_('dataRouting', { priority: ['dataplug', 'ordermart', 'elitedata'] });
  cloud.dataplug.mode = 'delivered';
  const g = await call('POST', '/public/data/orders', { headers: { 'Idempotency-Key': ikey(), 'CF-Connecting-IP': '10.9.0.7' }, body: { bundleId: 'mtn_1gb', recipientNumber: '0241110040', email: 'guest.buyer@example.com' } });
  assert.equal(g.status, 201, JSON.stringify(g.body));
  const id = g.body.order.id as string;
  await paidWebhook(id);
  if (order(id).orderStatus !== 'delivered') await dpEvent({ order_id: order(id).providerOrderId, status: 'delivered', network: 'mtn', size_gb: 1, customer_number: '0241110040' });
  assert.equal(order(id).orderStatus, 'delivered');
  const ref = order(id).ref as string;
  assert.ok(ref);
  assert.equal((await call('GET', `/public/data/orders/${encodeURIComponent(ref)}/complaint`, {})).status, 404);
  assert.equal((await call('POST', `/public/data/orders/${encodeURIComponent(ref)}/complaint`, { body: { details: 'Trying with the short reference only.' } })).status, 404);
  const ok = await call('POST', `/public/data/orders/${id}/complaint`, { body: { details: 'Bought for my brother, he has not received it.' } });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal(ok.body.complaint.status, 'received');
  assert.ok(!/dataplug|ordermart|elite/i.test(JSON.stringify(ok.body)));
});

finish('complaints');
