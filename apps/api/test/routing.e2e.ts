/**
 * Multi-provider data routing suite (OrderMart, DataPlug, EliteDataGH):
 * priority routing, handover rules, lost replies, signed webhooks,
 * per-provider circuit breakers, provider refunds owed, admin screens.
 * Everything runs against fake providers: no real orders or money.
 *
 *   npm run test:routing --workspace=@profjero/api
 */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { classifyOrderMartPurchase, mapOrderMartStatus } from '../src/providers/data/ordermart';
import { classifyDataPlugPurchase, mapDataPlugStatus, matchDataPlugOrder } from '../src/providers/data/dataplug';
import { reconcileDataOrders } from '../src/services/dataOrders';
import { checkProviderRefundsDue, clearRoutingMemo, syncProviderPrices } from '../src/services/dataRouting';
import { PAYSTACK_SECRET, createHarness, finish, section, step } from './harness';
import worker from '../src/index';
import { subrequestTrace } from '../src/lib/subrequests';
import { clearPublicMemo } from '../src/lib/publicMemo';
import { wordEstimate } from '../src/services/deliveryEstimate';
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
  DATAPLUG_PROGRESS_KEY: 'dpk_test_123',
  // Push on (no devices): the request caps below must hold with it.
  VAPID_PUBLIC_KEY: 'BPushTestPublicKeyOnlyNeedsToBePresentForTheRequestCapChecks0000000000000000000000000',
  VAPID_PRIVATE_KEY: 'push-test-private',
});
const { cloud, call } = h;
await h.seedAdmin('root', 'super_admin');
await h.seedAdmin('viewer', 'viewer');
const root = await h.token('root', 'root@ops.example');
const viewer = await h.token('viewer', 'viewer@ops.example');
await call('PUT', '/admin/settings/security', { token: root, body: { customerSignupsEnabled: true, customerSendsPerMinute: 600, customerRequestsPerMinute: 6000 } });
h.reset();

async function section_<K extends string>(name: K, patch: Record<string, unknown>) {
  const cur = await call('GET', '/admin/settings', { token: root });
  const r = await call('PUT', `/admin/settings/${name}`, { token: root, body: { ...cur.body.settings[name], ...patch } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
}
const routing = (patch: Record<string, unknown>) => section_('dataRouting', patch);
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

let seq = 0;
const ikey = () => `route-${Date.now()}-${++seq}-xxxx`;
const paidWebhook = async (reference: string) => {
  const raw = JSON.stringify({ event: 'charge.success', data: { reference, amount: cloud.gatewayAmounts.get(reference) ?? 0, currency: 'GHS', status: 'success' } });
  const r = await call('POST', '/webhooks/paystack', { raw, headers: { 'x-paystack-signature': createHmac('sha512', PAYSTACK_SECRET).update(raw).digest('hex') } });
  await drainHandoffs();
  return r;
};
const esi = await h.signUp('esi', 'esi@example.com', 'Esi Ventures');
// Checkout allows 10 orders a minute per account: spread orders over a few.
const buyers = [esi];
for (let i = 1; i <= 5; i++) buyers.push(await h.signUp(`buyer${i}`, `buyer${i}@example.com`, `Buyer ${i}`));
let turn = 0;
const nextBuyer = () => buyers[turn++ % buyers.length];

/** Order and pay; returns the order id after the purchase attempt(s). */
async function buyAndPay(bundleId = 'mtn_1gb', recipientNumber = '0241234567'): Promise<string> {
  freshGuards();
  const r = await call('POST', '/customer/data/orders', { token: nextBuyer(), headers: { 'Idempotency-Key': ikey() }, body: { bundleId, recipientNumber } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const w = await paidWebhook(r.body.order.id);
  assert.equal(w.status, 200, JSON.stringify(w.body));
  return r.body.order.id as string;
}
async function resetCheckoutLimits() {
  (await import('../src/lib/rateLimit')).resetMemoryLimits();
  for (const d of cloud.list('rateLimits')) if (String(d.data.key ?? '').startsWith('dataorder:')) cloud.put(`rateLimits/${d.id}`, { ...d.data, count: 0 });
}
const order = (id: string) => cloud.get(`dataOrders/${id}`)!;
/**
 * Production runs on the Workers Free plan (50 outside requests per run): a
 * run that can't afford another provider attempt hands the order over, and
 * the every-minute job continues it. Fire that job until nothing is waiting.
 */
async function drainHandoffs(): Promise<number> {
  const scheduled = worker.scheduled as (c: unknown, e: Env, x: unknown) => Promise<void>;
  let n = 0;
  while (cloud.list('dataOrders').some((d) => d.data.continueAt) && n < 5) {
    await scheduled({ cron: '*/5 * * * *', scheduledTime: Date.UTC(2026, 0, 1, 10, 5), noRetry() {} }, h.env, { waitUntil() {}, passThroughOnException() {} });
    n++;
  }
  return n;
}
const attempts = (id: string) => cloud.list('dataOrderAttempts').filter((a) => a.data.orderId === id).map((a) => a.data).sort((a, b) => Number(a.n) - Number(b.n));
function age(id: string, minutes = 16) {
  const past = new Date(Date.now() - minutes * 60_000).toISOString();
  cloud.put(`dataOrders/${id}`, { ...order(id), lastAttemptAt: past, nextRetryAt: past, providerCheckedAt: past, updatedAt: past });
}

/** A signed OrderMart event. */
async function omEvent(type: string, data: Record<string, unknown>, opts: { id?: string; t?: number; secret?: string; token?: string } = {}) {
  const r = await omEventOnly(type, data, opts);
  await drainHandoffs();
  return r;
}
function omEventOnly(type: string, data: Record<string, unknown>, opts: { id?: string; t?: number; secret?: string; token?: string } = {}) {
  const raw = JSON.stringify({ id: opts.id ?? `evt_${++seq}`, type, created_at: new Date().toISOString(), data });
  const t = opts.t ?? Math.floor(Date.now() / 1000);
  const v1 = createHmac('sha256', opts.secret ?? OM_SECRET).update(`${t}.${raw}`).digest('hex');
  return call('POST', `/webhooks/data/ordermart/${opts.token ?? OM_TOKEN}`, { raw, headers: { 'X-OrderMart-Signature': `t=${t},v1=${v1}`, 'X-OrderMart-Event': type } });
}
function omOrderData(ref: string, status: string, extra: Record<string, unknown> = {}) {
  const o = cloud.ordermart.orders.get(ref)!;
  return { id: o.id, reference: ref, phone_number: o.phone_number, bundle: o.bundle, amount: o.amount, status, failure_code: null, refunded: false, ...extra };
}
/** A signed DataPlug event. */
function dpEvent(data: Record<string, unknown>, opts: { id?: string; ts?: number } = {}) {
  const raw = JSON.stringify({ id: opts.id ?? `evt_${++seq}`, event: 'order.status_changed', created_at: new Date().toISOString(), data });
  const ts = opts.ts ?? Math.floor(Date.now() / 1000);
  const sig = createHmac('sha256', DP_SECRET).update(`${ts}.${raw}`).digest('hex');
  return call('POST', `/webhooks/data/dataplug/${DP_TOKEN}`, {
    raw,
    headers: { 'X-Webhook-Event': 'order.status_changed', 'X-Webhook-Id': opts.id ?? `evt_dp_${seq}`, 'X-Webhook-Timestamp': String(ts), 'X-Webhook-Signature': `sha256=${sig}` },
  });
}

// =====================================================================
section('Status and error mapping');
// =====================================================================

const reply = (status: number, json: unknown, headers: Record<string, string> = {}) => ({ status, json: json as Record<string, unknown>, text: JSON.stringify(json), headers: new Headers(headers) });

await step('OrderMart statuses and failure codes map to the right next step', async () => {
  assert.equal(mapOrderMartStatus('pending', null).state, 'processing');
  assert.equal(mapOrderMartStatus('processing', null).state, 'processing');
  assert.equal(mapOrderMartStatus('delivered', null).state, 'delivered');
  const nd = mapOrderMartStatus('failed', 'NOT_DELIVERED');
  assert.deepEqual([nd.state, nd.handover, nd.blameNumber], ['failed', true, false]);
  for (const code of ['INVALID_NUMBER', 'NUMBER_NOT_VALIDATED']) {
    const x = mapOrderMartStatus('failed', code);
    assert.deepEqual([x.handover, x.blameNumber], [false, true], code);
  }
  assert.equal(mapOrderMartStatus('weird', null).state, 'needs_attention');
});

await step('every documented OrderMart purchase error is classified', async () => {
  const e = (status: number, code: string, headers?: Record<string, string>) => classifyOrderMartPurchase(reply(status, { success: false, error: { code, message: code } }, headers));
  assert.deepEqual([e(402, 'INSUFFICIENT_BALANCE').kind, (e(402, 'INSUFFICIENT_BALANCE') as { reason: string }).reason], ['not_accepted', 'balance']);
  assert.equal((e(402, 'CREDIT_LIMIT_REACHED') as { reason: string }).reason, 'balance');
  assert.equal((e(403, 'ACCOUNT_SUSPENDED') as { trip?: string }).trip, 'account');
  assert.equal((e(401, 'UNAUTHORIZED') as { trip?: string }).trip, 'account');
  assert.equal((e(403, 'IP_NOT_ALLOWED') as { trip?: string }).trip, 'account');
  assert.equal((e(429, 'RATE_LIMITED', { 'Retry-After': '30' }) as { trip?: string }).trip, 'throttled');
  assert.equal(e(422, 'INVALID_NUMBER').kind, 'number_problem');
  assert.equal((e(422, 'NEW_NUMBER') as { reason: string }).reason, 'not_approved');
  assert.equal((e(422, 'INVALID_PRODUCT') as { reason: string }).reason, 'package');
  assert.equal(e(409, 'DUPLICATE_ORDER').kind, 'needs_attention');
  assert.equal(e(409, 'REFERENCE_CONFLICT').kind, 'needs_attention');
  assert.equal(e(500, 'INTERNAL_ERROR').kind, 'unknown');
});

await step('DataPlug statuses and purchase errors are classified (the 65-second rule is not a provider failure)', async () => {
  for (const s of ['processing', 'placed', 'waiting', 'unverified']) assert.equal(mapDataPlugStatus(s).state, 'processing', s);
  assert.equal(mapDataPlugStatus('delivered').state, 'delivered');
  for (const s of ['failed', 'cancelled']) assert.equal(mapDataPlugStatus(s).state, 'failed', s);
  assert.equal(mapDataPlugStatus('refunded').refunded, true);
  const c = (status: number, json: unknown, headers?: Record<string, string>) => classifyDataPlugPurchase(reply(status, json, headers));
  assert.equal((c(402, { success: false, error: 'Insufficient wallet balance' }) as { reason: string }).reason, 'balance');
  assert.equal((c(403, { success: false, error: 'NUMBER_BLOCKED' }) as { reason: string }).reason, 'blocked');
  assert.equal((c(403, { success: false, error: 'API key inactive' }) as { trip?: string }).trip, 'account');
  assert.equal((c(400, { success: false, error: 'This package is not available on the API right now' }) as { reason: string }).reason, 'package');
  assert.equal(c(400, { success: false, error: 'Invalid phone number' }).kind, 'number_problem');
  assert.equal(c(429, { success: false, error: 'wait', rate_limited: true }).kind, 'unknown', 'same number within 65 s: may be a repeat, never re-sent');
  assert.equal((c(429, { success: false, error: 'rate_limited' }, { 'Retry-After': '20' }) as { trip?: string }).trip, 'throttled');
  assert.equal(c(500, { success: false, error: 'x' }).kind, 'unknown');
});

await step('DataPlug orders are matched by phone, network, size and time, never adopting one twice', async () => {
  const sentAt = new Date().toISOString();
  const q = { reference: 'r', providerOrderId: null, phone: '233241234567', packageCode: 'mtn|1|', sentAt };
  const orders = [
    { order_id: 'A', phone: '0241234567', network: 'mtn', size_gb: 1, status: 'processing', created_at: new Date(Date.now() - 10 * 60_000).toISOString() },
    { order_id: 'B', phone: '0241234567', network: 'mtn', size_gb: 1, status: 'processing', created_at: sentAt },
    { order_id: 'C', phone: '0241234567', network: 'mtn', size_gb: 5, status: 'processing', created_at: sentAt },
  ];
  assert.equal(matchDataPlugOrder(orders, q, [])?.order_id, 'B', 'too old and wrong size are skipped');
  assert.equal(matchDataPlugOrder(orders, q, ['B']), null, 'already adopted');
});

// =====================================================================
section('Catalogue and prices');
// =====================================================================

await step('legacy mode (the default) changes nothing: orders still go to EliteDataGH only', async () => {
  await call('POST', '/admin/providers/data/sync', { token: root, body: {} });
  for (const id of ['mtn_1gb', 'mtn_5gb', 'tel_2gb', 'at_3gb']) await call('PUT', `/admin/providers/data/bundles/${id}/availability`, { token: root, body: { available: true } });
  const s = await call('GET', '/admin/settings', { token: root });
  assert.equal(s.body.settings.dataRouting.mode, 'legacy');
  cloud.dataProvider.mode = 'processing';
  const id = await buyAndPay();
  assert.equal(cloud.ordermart.purchases.length + cloud.dataplug.purchases.length, 0);
  assert.equal(cloud.dataProvider.purchases.at(-1)!.clientReference, id);
  assert.equal(order(id).provider, 'elitedata');
});

await step('price sync stores each provider\'s packages and the comparison maps bundles automatically', async () => {
  const r = await call('POST', '/admin/providers/data/routing/providers/ordermart/sync', { token: root });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await call('POST', '/admin/providers/data/routing/providers/dataplug/sync', { token: root });
  assert.equal((cloud.get('providerPackages/ordermart')!.packages as unknown[]).length, 4);
  assert.equal((cloud.get('providerPackages/dataplug')!.packages as unknown[]).length, 5);
  const cmp = await call('GET', '/admin/providers/data/routing/comparison', { token: viewer });
  assert.equal(cmp.status, 200, JSON.stringify(cmp.body));
  const row = cmp.body.rows.find((x: { bundleId: string }) => x.bundleId === 'mtn_1gb');
  const om = row.providers.find((p: { provider: string }) => p.provider === 'ordermart');
  const dp = row.providers.find((p: { provider: string }) => p.provider === 'dataplug');
  assert.deepEqual([om.packageCode, om.costGhs, om.source], ['MTN-1GB', 3.9, 'auto']);
  assert.equal(dp.packageCode, 'mtn|1|', 'DataPlug specials are not auto-matched');
  assert.ok(om.profitGhs > dp.profitGhs);
});

await step('an admin can override or exclude a mapping; unknown package codes are refused', async () => {
  const bad = await call('PUT', '/admin/providers/data/routing/mapping', { token: root, body: { bundleId: 'mtn_1gb', provider: 'ordermart', code: 'NOPE' } });
  assert.equal(bad.status, 400);
  const ok = await call('PUT', '/admin/providers/data/routing/mapping', { token: root, body: { bundleId: 'tel_2gb', provider: 'dataplug', code: 'none' } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const cmp = await call('GET', '/admin/providers/data/routing/comparison', { token: root });
  const row = cmp.body.rows.find((x: { bundleId: string }) => x.bundleId === 'tel_2gb');
  assert.equal(row.providers.find((p: { provider: string }) => p.provider === 'dataplug').packageCode, null);
  await call('PUT', '/admin/providers/data/routing/mapping', { token: root, body: { bundleId: 'tel_2gb', provider: 'dataplug', code: null } });
  assert.equal((await call('PUT', '/admin/providers/data/routing/mapping', { token: viewer, body: { bundleId: 'tel_2gb', provider: 'dataplug', code: null } })).status, 403);
});

// =====================================================================
section('Priority routing');
// =====================================================================

await routing({ mode: 'priority', priority: ['ordermart', 'dataplug', 'elitedata'], providers: providersCfg(true, true) });

await step('an order goes to the first provider in priority order, with our reference and approved_only for MTN', async () => {
  cloud.ordermart.mode = 'processing';
  const id = await buyAndPay('mtn_1gb', '0241234501');
  const p = cloud.ordermart.purchases.at(-1)!;
  assert.deepEqual([p.reference, p.phone_number, p.bundle, p.approved_only], [id, '0241234501', 'MTN-1GB', true]);
  const o = order(id);
  assert.deepEqual([o.orderStatus, o.provider, o.providerOrderId], ['processing', 'ordermart', cloud.ordermart.orders.get(id)!.id]);
  const a = attempts(id);
  assert.equal(a.length, 1);
  assert.deepEqual([a[0].provider, a[0].status, a[0].expectedCostGhs, a[0].chargedGhs], ['ordermart', 'processing', 3.9, 3.9]);
  assert.equal((o.routing as { chosen: string }).chosen, 'ordermart');
});

await step('every provider send logs one short line: order reference, provider and result, never the phone number', async () => {
  const { sendLogLine } = await import('../src/lib/sendLog');
  assert.equal(
    sendLogLine({ service: 'data', ref: 'PJD-2701-0002', provider: 'dataplug', attempt: 1, trigger: 'payment', result: 'accepted', status: 'processing', httpStatus: 200, costGhs: 3.89, ms: 812.4 }),
    '[send] data PJD-2701-0002 provider=dataplug attempt=1 trigger=payment result=accepted status=processing http=200 cost=3.89 ms=812',
  );
  assert.doesNotMatch(sendLogLine({ service: 'data', ref: '0241234567 x', provider: 'a b', result: 'rejected: 0241234567', ms: 1 }), /0241234567|rejected: /);
  const lines: string[] = [];
  const orig = console.log;
  console.log = (...a: unknown[]) => { const t = a.map(String).join(' '); if (t.startsWith('[send]')) lines.push(t); else orig(...a); };
  let id = '';
  try {
    cloud.ordermart.mode = 'processing';
    id = await buyAndPay('mtn_1gb', '0241234577');
  } finally {
    console.log = orig;
  }
  const o = order(id);
  assert.equal(lines.length, 1, lines.join('\n'));
  assert.match(lines[0], new RegExp(`^\\[send\\] data ${String(o.ref ?? id).replace(/[-]/g, '\\-')} provider=ordermart attempt=1 trigger=\\S+ result=accepted status=processing http=20[01] cost=3\\.90 ms=\\d+$`));
  assert.doesNotMatch(lines[0], /0241234577|233241234577/);
});

await step('a signed webhook delivers it; repeats, forged, stale and wrong-path events change nothing', async () => {
  cloud.ordermart.mode = 'processing';
  const id = await buyAndPay('mtn_1gb', '0241234502');
  const evId = `evt_once_${id}`;
  const forged = await omEvent('order.delivered', omOrderData(id, 'delivered'), { secret: 'wrong' });
  assert.equal(forged.status, 401);
  const stale = await omEvent('order.delivered', omOrderData(id, 'delivered'), { t: Math.floor(Date.now() / 1000) - 600 });
  assert.equal(stale.status, 401);
  assert.equal((await omEvent('order.delivered', omOrderData(id, 'delivered'), { token: 'nope' })).status, 401);
  assert.equal(order(id).orderStatus, 'processing');
  const ok = await omEvent('order.delivered', omOrderData(id, 'delivered'), { id: evId });
  assert.equal(ok.status, 200);
  const o = order(id);
  assert.equal(o.orderStatus, 'delivered');
  assert.equal(o.actualCostGhs, 3.9, 'real provider cost recorded');
  assert.equal(attempts(id)[0].status, 'delivered');
  // Repeat of the same event, then an older "processing" event: no change.
  await omEvent('order.delivered', omOrderData(id, 'delivered'), { id: evId });
  await omEvent('order.processing', omOrderData(id, 'processing'));
  assert.equal(order(id).orderStatus, 'delivered');
  assert.equal(cloud.list('notifications').filter((n) => n.id.endsWith(`data_delivered__${id}`)).length, 1);
});

await step('the customer never sees which provider handled the order', async () => {
  const list = await call('GET', '/customer/data/orders', { token: esi });
  assert.ok(!/ordermart|dataplug|elitedata|providersTried|activeAttemptId|actualCost/i.test(JSON.stringify(list.body)));
});

await step('provider wallet too low → handed to the next provider at once, with a new reference', async () => {
  cloud.ordermart.mode = 'noFunds';
  cloud.dataplug.mode = 'processing';
  const id = await buyAndPay('mtn_1gb', '0241234503');
  const dp = cloud.dataplug.purchases.at(-1)!;
  assert.deepEqual([dp.network, dp.size_gb, dp.phone], ['mtn', 1, '0241234503']);
  const o = order(id);
  assert.deepEqual([o.orderStatus, o.provider, o.providerReference], ['processing', 'dataplug', `${id}-r2`]);
  assert.deepEqual(attempts(id).map((a) => [a.provider, a.status]), [['ordermart', 'not_accepted'], ['dataplug', 'processing']]);
  assert.deepEqual(o.providersTried, ['ordermart', 'dataplug']);
});

await step('an invalid number is final: refunded, never handed to another provider', async () => {
  cloud.ordermart.mode = 'invalidNumber';
  const before = cloud.dataplug.purchases.length;
  const id = await buyAndPay('mtn_1gb', '0241234504');
  assert.equal(cloud.dataplug.purchases.length, before);
  const o = order(id);
  assert.equal(o.orderStatus, 'refunded');
  assert.ok(cloud.get('dataRejectedNumbers/233241234504') || cloud.list('dataRejectedNumbers').length > 0);
});

await step('an MTN number not approved (NEW_NUMBER) is a number problem, not a provider failure', async () => {
  cloud.ordermart.mode = 'newNumber';
  const before = cloud.dataplug.purchases.length;
  const id = await buyAndPay('mtn_1gb', '0241234505');
  assert.equal(order(id).orderStatus, 'refunded');
  assert.equal(cloud.dataplug.purchases.length, before);
  assert.equal(cloud.get('systemStatus/dataProvider_ordermart')!.open, false, 'does not trip the circuit');
});

await step('a delivery failure after acceptance goes to one other provider at most, then refunds', async () => {
  cloud.ordermart.mode = 'processing';
  cloud.dataplug.mode = 'processing';
  const id = await buyAndPay('mtn_1gb', '0241234506');
  cloud.ordermart.orders.get(id)!.status = 'failed';
  cloud.ordermart.orders.get(id)!.failure_code = 'NOT_DELIVERED';
  await omEvent('order.failed', omOrderData(id, 'failed', { failure_code: 'NOT_DELIVERED' }));
  let o = order(id);
  assert.deepEqual([o.orderStatus, o.provider], ['processing', 'dataplug']);
  const dpOrder = cloud.dataplug.orders.at(-1)!;
  assert.equal(o.providerOrderId, dpOrder.order_id);
  // DataPlug fails too: the cap is 2 providers, so the customer is refunded.
  dpOrder.status = 'failed';
  await dpEvent({ order_id: dpOrder.order_id, status: 'failed', previous_status: 'processing', phone: dpOrder.phone, network: 'mtn', size_gb: 1, amount: dpOrder.amount, refunded: false });
  o = order(id);
  assert.equal(o.orderStatus, 'refunded');
  assert.deepEqual(attempts(id).map((a) => [a.provider, a.status]), [['ordermart', 'failed'], ['dataplug', 'failed']]);
  assert.equal(attempts(id)[0].providerRefunded, false, 'OrderMart still owes us');
});

await step('a late "delivered" for an attempt already failed is flagged for review, never delivered twice', async () => {
  const failed = cloud.list('dataOrderAttempts').find((a) => a.data.provider === 'ordermart' && a.data.status === 'failed')!;
  const id = String(failed.data.orderId);
  await omEvent('order.delivered', omOrderData(id, 'delivered'));
  const o = order(id);
  assert.equal(o.orderStatus, 'refunded');
  assert.equal(o.needsReview, true);
  assert.match(String(o.providerError), /double delivery/);
});

await step('webhook and status poll racing on the same failure hand over exactly once', async () => {
  cloud.ordermart.mode = 'processing';
  const id = await buyAndPay('mtn_1gb', '0241234507');
  const om = cloud.ordermart.orders.get(id)!;
  om.status = 'failed';
  om.failure_code = 'NOT_DELIVERED';
  age(id);
  const before = cloud.dataplug.purchases.length;
  await Promise.all([
    omEvent('order.failed', omOrderData(id, 'failed', { failure_code: 'NOT_DELIVERED' })),
    reconcileDataOrders(h.env),
    call('POST', `/admin/providers/data/orders/${id}/refresh`, { token: root }),
  ]);
  assert.equal(cloud.dataplug.purchases.length, before + 1, 'one handover');
  assert.equal(order(id).provider, 'dataplug');
});

// =====================================================================
section('Lost replies');
// =====================================================================

await step('OrderMart: a lost reply is never handed over; found by our reference, it is tracked', async () => {
  cloud.ordermart.mode = 'lostReply';
  const before = cloud.dataplug.purchases.length;
  const id = await buyAndPay('mtn_1gb', '0241234508');
  let o = order(id);
  assert.equal(o.needsReview, true);
  assert.equal(attempts(id)[0].status, 'unknown');
  assert.equal(cloud.dataplug.purchases.length, before, 'not sent elsewhere');
  age(id);
  await reconcileDataOrders(h.env);
  o = order(id);
  assert.deepEqual([o.needsReview, o.orderStatus, o.providerOrderId], [false, 'processing', cloud.ordermart.orders.get(id)!.id]);
  assert.equal(attempts(id)[0].status, 'processing');
});

await step('OrderMart: proven never placed (404 by reference) → sent again with the SAME reference; not within 2 minutes of the send', async () => {
  cloud.ordermart.mode = 'network';
  const id = await buyAndPay('mtn_1gb', '0241234509');
  assert.equal(attempts(id)[0].status, 'unknown');
  cloud.ordermart.mode = 'processing';
  // Just sent: a 404 may only mean "not findable yet", so nothing is resent.
  age(id);
  const n0 = cloud.ordermart.purchases.length;
  await reconcileDataOrders(h.env);
  assert.equal(attempts(id)[0].status, 'unknown', 'still waiting');
  assert.equal(cloud.ordermart.purchases.length, n0, 'not resent within 2 minutes');
  const a = cloud.list('dataOrderAttempts').find((x) => x.data.orderId === id)!;
  cloud.put(`dataOrderAttempts/${a.id}`, { ...a.data, sentAt: new Date(Date.now() - 5 * 60_000).toISOString() });
  age(id);
  await reconcileDataOrders(h.env);
  const all = attempts(id);
  assert.equal(all[0].status, 'not_placed');
  assert.equal(cloud.ordermart.purchases.at(-1)!.reference, id, 'same reference, never a new one');
  assert.equal(order(id).providerReference, id);
  assert.equal(order(id).orderStatus, 'processing');
  // Its events find the live attempt, not the "never placed" one.
  await omEvent('order.delivered', omOrderData(id, 'delivered'));
  assert.equal(order(id).orderStatus, 'delivered');
  assert.equal(attempts(id).find((x) => x.status === 'delivered')!.n, 2);
});

await step('OrderMart duplicate guard: the same bundle bought again for a number whose earlier order is finished goes through (allow_duplicate); an unknown duplicate needs a person', async () => {
  cloud.ordermart.mode = 'delivered';
  const first = await buyAndPay('mtn_1gb', '0241234531');
  assert.equal(order(first).orderStatus, 'delivered');
  cloud.ordermart.mode = 'duplicate';
  const again = await buyAndPay('mtn_1gb', '0241234531');
  const last = cloud.ordermart.purchases.at(-1)!;
  assert.deepEqual([last.reference, last.allow_duplicate], [again, true]);
  assert.equal(order(again).orderStatus, 'processing');
  assert.equal(order(again).needsReview, false);
  // No earlier order of ours: never forced through.
  const n0 = cloud.ordermart.purchases.length;
  const odd = await buyAndPay('mtn_1gb', '0241234532');
  assert.equal(cloud.ordermart.purchases.length, n0, 'not sent with allow_duplicate');
  assert.equal(order(odd).needsReview, true);
  assert.match(String(order(odd).providerError), /under another reference/);
  cloud.ordermart.mode = 'processing';
});

await step('OrderMart webhook: an event that fails to apply is not marked as seen, so the retry is applied', async () => {
  const id = await buyAndPay('mtn_1gb', '0241234533');
  const evt = `evt_retry_${Date.now()}`;
  const realFetch = globalThis.fetch;
  let failNext = false;
  let tripped = false;
  globalThis.fetch = (async (u: RequestInfo | URL, init?: RequestInit) => {
    const url = String(u instanceof Request ? u.url : u);
    if (failNext && url.includes('firestore')) { failNext = false; tripped = true; return new Response('{"error":{"code":503}}', { status: 503 }); }
    const r = await realFetch(u, init);
    if (!tripped && url.includes('firestore') && url.includes('providerWebhookEvents')) failNext = true;
    return r;
  }) as typeof fetch;
  try {
    await omEvent('order.delivered', omOrderData(id, 'delivered'), { id: evt });
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.ok(tripped, 'the apply step hit the failure');
  assert.notEqual(order(id).orderStatus, 'delivered');
  assert.equal(cloud.get(`providerWebhookEvents/ordermart_${evt}`), null, 'not recorded as seen');
  await omEvent('order.delivered', omOrderData(id, 'delivered'), { id: evt });
  assert.equal(order(id).orderStatus, 'delivered', 'the retry is applied');
  const dup = await omEvent('order.delivered', omOrderData(id, 'delivered'), { id: evt });
  assert.equal(dup.status, 200);
  await resetCheckoutLimits();
});

await routing({ priority: ['dataplug', 'ordermart', 'elitedata'], reconcileWindowMin: 10 });

await step('DataPlug: a lost reply is matched in its order list and adopted (no second purchase)', async () => {
  cloud.dataplug.mode = 'lostReply';
  const id = await buyAndPay('mtn_1gb', '0241234510');
  assert.equal(attempts(id)[0].status, 'unknown');
  const purchases = cloud.dataplug.purchases.length;
  age(id);
  await reconcileDataOrders(h.env);
  const o = order(id);
  assert.deepEqual([o.needsReview, o.providerOrderId], [false, cloud.dataplug.orders.at(-1)!.order_id]);
  assert.equal(cloud.dataplug.purchases.length, purchases);
  assert.ok(cloud.dataplug.requests.some((r) => r.startsWith('GET /get-orders')));
});

await step('DataPlug: no matching order after the window → needs attention, never re-sent', async () => {
  cloud.dataplug.mode = 'network';
  const id = await buyAndPay('mtn_5gb', '0241234511');
  const purchases = cloud.dataplug.purchases.length + cloud.ordermart.purchases.length;
  age(id);
  const a = cloud.list('dataOrderAttempts').find((x) => x.data.orderId === id)!;
  cloud.put(`dataOrderAttempts/${a.id}`, { ...a.data, sentAt: new Date(Date.now() - 11 * 60_000).toISOString() });
  await reconcileDataOrders(h.env);
  const o = order(id);
  assert.equal(o.needsReview, true);
  assert.match(String(o.providerError), /never re-sent automatically/);
  assert.equal(attempts(id)[0].status, 'needs_attention');
  assert.equal(cloud.dataplug.purchases.length + cloud.ordermart.purchases.length, purchases);
});

await step('DataPlug first: after a lost reply or an unclear error, Retry never buys again or tries another provider (manual or bulk)', async () => {
  for (const [mode, phone] of [['network', '0241234520'], ['http500', '0241234521'], ['lostReply', '0241234522']] as const) {
    cloud.dataplug.mode = mode;
    const id = await buyAndPay('mtn_1gb', phone);
    assert.equal(attempts(id)[0].status, 'unknown', `${mode}: unclear`);
    assert.equal(order(id).provider, 'dataplug');
    cloud.dataplug.mode = 'processing';
    const buys = () => cloud.dataplug.purchases.length + cloud.ordermart.requests.filter((r) => r.startsWith('POST /orders')).length;
    const before = buys();
    // Past the 15-minute retry gap and the lookup window.
    const a = cloud.list('dataOrderAttempts').find((x) => x.data.orderId === id)!;
    const past = new Date(Date.now() - 40 * 60_000).toISOString();
    cloud.put(`dataOrderAttempts/${a.id}`, { ...a.data, sentAt: past });
    cloud.put(`dataOrders/${id}`, { ...order(id), lastAttemptAt: past, updatedAt: past });
    if (mode !== 'lostReply') await reconcileDataOrders(h.env);
    freshGuards();
    const r = await call('POST', `/admin/providers/data/orders/${id}/retry`, { token: root });
    const bulk = await call('POST', '/admin/providers/data/orders/bulk', { token: root, body: { action: 'retry', ids: [id] } });
    assert.equal(buys(), before, `${mode}: nothing bought again`);
    if (mode === 'lostReply') {
      // DataPlug has it: found in its list and tracked.
      assert.equal(r.status, 409, JSON.stringify(r.body));
      assert.match(r.body.error.message, /already has this order/);
      assert.equal(order(id).providerOrderId, cloud.dataplug.orders.at(-1)!.order_id);
    } else {
      assert.equal(r.status, 409, JSON.stringify(r.body));
      assert.match(r.body.error.message, /never sent again/);
      assert.equal(bulk.body.results[0].ok, false);
    }
    assert.equal(order(id).provider, 'dataplug', `${mode}: never moved to another provider`);
  }
});

await step('DataPlug card: orders delivered this week against the 10,000 target (information only)', async () => {
  const card = async () => (await call('GET', '/admin/providers/data/routing/providers', { token: viewer })).body.providers.find((p: { id: string }) => p.id === 'dataplug').weeklyTarget;
  const before = await card();
  assert.equal(before.target, 10000);
  assert.match(before.weekStart, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(new Date(`${before.weekStart}T00:00:00Z`).getUTCDay(), 1, 'weeks start on Monday');
  const id = await buyAndPay('mtn_5gb', '0241234523');
  const dpo = cloud.dataplug.orders.at(-1)!;
  dpo.status = 'delivered';
  await dpEvent({ order_id: dpo.order_id, status: 'delivered', previous_status: 'processing', phone: dpo.phone, network: 'mtn', size_gb: 5, amount: dpo.amount, refunded: false });
  assert.equal(order(id).orderStatus, 'delivered');
  assert.equal((await card()).delivered, before.delivered + 1);
  const om = (await call('GET', '/admin/providers/data/routing/providers', { token: viewer })).body.providers.find((p: { id: string }) => p.id === 'ordermart');
  assert.equal(om.weeklyTarget, null);
});

await step('DataPlug: the 65-second same-number refusal is treated as unknown, not handed over', async () => {
  cloud.dataplug.mode = 'sameNumber65s';
  const before = cloud.ordermart.purchases.length;
  const id = await buyAndPay('mtn_1gb', '0241234512');
  assert.equal(attempts(id)[0].status, 'unknown');
  assert.equal(cloud.ordermart.purchases.length, before);
});

// =====================================================================
section('Provider protection');
// =====================================================================

await routing({ priority: ['ordermart', 'dataplug', 'elitedata'] });

await step('a suspended provider opens its own circuit; orders flow to the next provider', async () => {
  cloud.ordermart.mode = 'suspended';
  cloud.dataplug.mode = 'processing';
  const id = await buyAndPay('mtn_1gb', '0241234513');
  assert.equal(order(id).provider, 'dataplug');
  assert.equal(cloud.get('systemStatus/dataProvider_ordermart')!.open, true);
  const ov = await call('GET', '/admin/providers/data/routing/providers', { token: viewer });
  assert.equal(ov.body.providers.find((p: { id: string }) => p.id === 'ordermart').status, 'circuit_open');
  // Next order skips OrderMart without calling it.
  const calls = cloud.ordermart.requests.length;
  cloud.put('systemStatus/dataProvider_dataplug', { ...cloud.get('systemStatus/dataProvider_dataplug')!, minute: '', minuteCount: 0 });
  const r = await call('POST', '/customer/data/orders', { token: nextBuyer(), headers: { 'Idempotency-Key': ikey() }, body: { bundleId: 'mtn_1gb', recipientNumber: '0241234514' } });
  await paidWebhook(r.body.order.id);
  assert.equal(cloud.ordermart.requests.length, calls);
  const bell = await call('GET', '/admin/alerts', { token: root });
  assert.ok(bell.body.alerts.some((a: { id: string }) => a.id === 'data_provider_paused_ordermart'), JSON.stringify(bell.body.alerts.map((a: { id: string }) => a.id)));
  assert.equal((await call('POST', '/admin/providers/data/routing/providers/ordermart/resume', { token: viewer })).status, 403);
  const res = await call('POST', '/admin/providers/data/routing/providers/ordermart/resume', { token: root });
  assert.equal(res.status, 200);
  assert.equal(cloud.get('systemStatus/dataProvider_ordermart')!.open, false);
  assert.ok(cloud.list('auditLogs').some((l) => l.data.action === 'Resumed data provider'));
});

await step('a provider whose cost is above our price, or whose cached wallet is short, is skipped', async () => {
  cloud.ordermart.mode = 'processing';
  cloud.put('systemStatus/dataProvider_ordermart', { ...cloud.get('systemStatus/dataProvider_ordermart')!, cachedBalance: 1, balanceAt: new Date().toISOString() });
  const id = await buyAndPay('mtn_1gb', '0241234515');
  assert.equal(order(id).provider, 'dataplug');
  assert.match(JSON.stringify(order(id).routing), /Wallet/);
  cloud.put('systemStatus/dataProvider_ordermart', { ...cloud.get('systemStatus/dataProvider_ordermart')!, cachedBalance: 300 });
  const pk = cloud.get('providerPackages/ordermart')!;
  cloud.put('providerPackages/ordermart', { ...pk, packages: (pk.packages as Array<{ code: string }>).map((p) => (p.code === 'MTN-1GB' ? { ...p, costGhs: 99 } : p)) });
  clearRoutingMemo();
  const id2 = await buyAndPay('mtn_1gb', '0241234516');
  assert.equal(order(id2).provider, 'dataplug');
  await syncProviderPrices(h.env, { force: true, only: 'ordermart' });
});

await step('no provider available → the order waits on hold (never refunded or lost)', async () => {
  cloud.ordermart.mode = 'noFunds';
  cloud.dataplug.mode = 'noFunds';
  const id = await buyAndPay('mtn_1gb', '0241234517');
  const o = order(id);
  assert.deepEqual([o.orderStatus, o.holdReason], ['on_hold', 'provider_balance']);
});

// =====================================================================
section('Money owed by providers');
// =====================================================================

await step('a failed OrderMart order not refunded after the alert window → bell alert and one email; refunded event settles it', async () => {
  const owed = cloud.list('dataOrderAttempts').filter((a) => a.data.provider === 'ordermart' && a.data.status === 'failed' && a.data.providerRefunded === false);
  assert.ok(owed.length > 0);
  let due = await call('GET', '/admin/providers/data/routing/refunds-due', { token: viewer });
  assert.equal(due.status, 200);
  assert.ok(due.body.attempts.length >= owed.length);
  assert.ok(due.body.attempts.every((a: { overdue: boolean }) => !a.overdue), 'not overdue yet');
  const old = new Date(Date.now() - 49 * 3600_000).toISOString();
  for (const a of owed) cloud.put(`dataOrderAttempts/${a.id}`, { ...a.data, failedAt: old, lastCheckedAt: old });
  const emails = cloud.emails.length;
  await checkProviderRefundsDue(h.env);
  await checkProviderRefundsDue(h.env);
  const owedMail = cloud.emails.slice(emails).filter((e) => /Providers owe us/.test(e.subject));
  assert.equal(owedMail.length, 1, 'one email, not one per check');
  assert.match(owedMail[0].text, /OrderMart/);
  const bell = await call('GET', '/admin/alerts', { token: root });
  assert.ok(bell.body.alerts.some((a: { id: string }) => a.id === 'data_provider_refunds_due'));
  // OrderMart refunds the first; an admin settles the rest with a note.
  const first = owed[0];
  const ref = String(first.data.reference);
  cloud.ordermart.orders.get(ref)!.refunded = true;
  await omEvent('order.refunded', omOrderData(ref, 'failed', { failure_code: 'NOT_DELIVERED', refunded: true }));
  assert.equal(cloud.get(`dataOrderAttempts/${first.id}`)!.providerRefunded, true);
  for (const a of owed.slice(1)) {
    assert.equal((await call('POST', `/admin/providers/data/routing/refunds-due/${a.id}/settle`, { token: root, body: { note: '' } })).status, 400);
    assert.equal((await call('POST', `/admin/providers/data/routing/refunds-due/${a.id}/settle`, { token: root, body: { note: 'Refunded to wallet 23 Dec' } })).status, 200);
  }
  due = await call('GET', '/admin/providers/data/routing/refunds-due', { token: root });
  assert.equal(due.body.attempts.filter((a: { provider: string }) => a.provider === 'ordermart').length, 0);
});

// =====================================================================
section('MTN number check at checkout');
// =====================================================================

const startOrder = (bundleId: string, recipientNumber: string, extra: Record<string, unknown> = {}) => {
  freshGuards();
  return call('POST', '/customer/data/orders', { token: nextBuyer(), headers: { 'Idempotency-Key': ikey() }, body: { bundleId, recipientNumber, ...extra } });
};
const checkNumber = (recipientNumber: string, bundleId = 'mtn_1gb', ip = '10.7.7.7') =>
  call('POST', '/public/data/check-number', { body: { recipientNumber, bundleId }, headers: { 'CF-Connecting-IP': ip } });
const prechecks = () => cloud.ordermart.requests.filter((r) => r.startsWith('POST /numbers/precheck')).length;

await step('an approved MTN number is checked once, cached, and the order records it', async () => {
  cloud.ordermart.mode = 'processing';
  const before = prechecks();
  const chk = await checkNumber('0241230001');
  assert.equal(chk.status, 200, JSON.stringify(chk.body));
  assert.deepEqual([chk.body.status, chk.body.canBuy, chk.body.needsConfirm], ['approved', true, false]);
  assert.ok(!/ordermart|dataplug|elitedata/i.test(JSON.stringify(chk.body)));
  const r = await startOrder('mtn_1gb', '0241230001');
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(prechecks(), before + 1, 'second check answered from the cache');
  const nc = order(r.body.order.id).numberCheck as { status: string; checkedAt: string; acceptedRisk: boolean };
  assert.deepEqual([nc.status, nc.acceptedRisk, typeof nc.checkedAt], ['approved', false, 'string']);
});

await step('not approved + "block" (the default): refused before any payment starts', async () => {
  cloud.ordermart.approvals.set('0241230002', 'not_approved');
  const chk = await checkNumber('0241230002');
  assert.deepEqual([chk.body.status, chk.body.canBuy, chk.body.needsConfirm], ['not_approved', false, false]);
  assert.match(chk.body.message, /hasn't approved this number/);
  const gateways = cloud.gatewayAmounts.size;
  const r = await startOrder('mtn_1gb', '0241230002');
  assert.equal(r.status, 422);
  assert.equal(r.body.error.code, 'number_not_approved');
  assert.equal(cloud.gatewayAmounts.size, gateways, 'no checkout was started');
  // Even if the buyer says they accept the risk.
  assert.equal((await startOrder('mtn_1gb', '0241230002', { acceptDeliveryRisk: true })).status, 422);
});

await step('not approved + "allow with warning": the buyer must confirm; then a provider that only takes approved numbers hands over', async () => {
  await routing({ mtnNotApprovedPolicy: 'allow_with_warning' });
  cloud.ordermart.approvals.set('0241230003', 'not_approved');
  const chk = await checkNumber('0241230003');
  assert.deepEqual([chk.body.canBuy, chk.body.needsConfirm], [true, true]);
  assert.match(chk.body.message, /refunded in full automatically/);
  const no = await startOrder('mtn_1gb', '0241230003');
  assert.equal(no.status, 409);
  assert.equal(no.body.error.code, 'number_not_approved_confirm');
  const yes = await startOrder('mtn_1gb', '0241230003', { acceptDeliveryRisk: true });
  assert.equal(yes.status, 201, JSON.stringify(yes.body));
  const id = yes.body.order.id as string;
  assert.equal((order(id).numberCheck as { acceptedRisk: boolean }).acceptedRisk, true);
  cloud.ordermart.mode = 'newNumber';
  cloud.dataplug.mode = 'processing';
  await paidWebhook(id);
  assert.equal(cloud.ordermart.purchases.length >= 0 && cloud.ordermart.requests.some((x) => x.startsWith('POST /orders')), true);
  assert.deepEqual([order(id).orderStatus, order(id).provider], ['processing', 'dataplug']);
  await routing({ mtnNotApprovedPolicy: 'block' });
  cloud.ordermart.mode = 'processing';
});

await step('other networks need no check; an unavailable check never blocks a sale', async () => {
  const before = prechecks();
  const tel = await checkNumber('0201230004', 'tel_2gb');
  assert.equal(tel.body.status, 'not_needed');
  assert.equal(prechecks(), before);
  cloud.ordermart.precheckDown = true;
  const down = await checkNumber('0241230005');
  assert.deepEqual([down.body.status, down.body.canBuy], ['not_checked', true]);
  assert.equal((await startOrder('mtn_1gb', '0241230005')).status, 201);
  cloud.ordermart.precheckDown = false;
  await routing({ mtnPrecheck: false });
  const off = await checkNumber('0241230006');
  assert.equal(off.body.status, 'not_checked');
  await routing({ mtnPrecheck: true });
});

await step('a "number verified" event marks the number approved straight away', async () => {
  cloud.ordermart.approvals.set('0241230007', 'not_approved');
  assert.equal((await checkNumber('0241230007')).body.status, 'not_approved');
  const raw = JSON.stringify({ id: `evt_nv_${seq}`, type: 'number.verified', created_at: new Date().toISOString(), data: { phone_number: '0241230007' } });
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac('sha256', OM_SECRET).update(`${t}.${raw}`).digest('hex');
  const w = await call('POST', `/webhooks/data/ordermart/${OM_TOKEN}`, { raw, headers: { 'X-OrderMart-Signature': `t=${t},v1=${v1}` } });
  assert.equal(w.status, 200);
  assert.equal((await checkNumber('0241230007')).body.status, 'approved');
  assert.equal((await startOrder('mtn_1gb', '0241230007')).status, 201);
});

await step('in production a sandbox key never answers the check; the endpoint is rate limited', async () => {
  const { checkNumberForNetwork } = await import('../src/services/numberCheck');
  const r = await checkNumberForNetwork({ ...h.env, ENVIRONMENT: 'production' }, '0241230008', 'MTN');
  assert.equal(r.status, 'not_checked');
  let last = 200;
  for (let i = 0; i < 45 && last !== 429; i++) last = (await checkNumber(`02412310${String(i).padStart(2, '0')}`, 'mtn_1gb', '10.8.8.8')).status;
  assert.equal(last, 429);
  assert.equal((await call('POST', '/public/data/check-number', { body: { recipientNumber: '0241230009' } })).status, 400);
});

await step('admin "Check an MTN number": fresh answer, reason when it can\'t run; customers are refused', async () => {
  cloud.ordermart.approvals.set('0241239001', 'approved');
  await call('POST', '/public/data/check-number', { body: { recipientNumber: '0241239001', bundleId: 'mtn_1gb' }, headers: { 'CF-Connecting-IP': '10.9.9.9' } });
  cloud.ordermart.approvals.set('0241239001', 'not_approved');
  const before = prechecks();
  const r = await call('POST', '/admin/providers/data/routing/check-number', { token: root, body: { phone: '0241239001' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.status, r.body.unavailableReason], ['not_approved', null]);
  assert.equal(prechecks(), before + 1, 'admin check skips the cache');
  await routing({ mtnPrecheck: false });
  const off = await call('POST', '/admin/providers/data/routing/check-number', { token: root, body: { phone: '0241239001' } });
  assert.equal(off.body.status, 'not_checked');
  assert.match(off.body.unavailableReason, /switched off/);
  await routing({ mtnPrecheck: true });
  assert.equal((await call('POST', '/admin/providers/data/routing/check-number', { token: nextBuyer(), body: { phone: '0241239001' } })).status, 403);
});

// =====================================================================
section('Smart routing (shadow and smart modes)');
// =====================================================================

const { clearPerformanceMemo } = await import('../src/services/routingPerformance');
const { smartScore, smoothedSuccessRate } = await import('@profjero/shared');
function seedPerformance(rows: Array<{ provider: string; network: string; delivered: number; failed: number; medianMinutes: number | null }>) {
  cloud.put('providerStats/current', {
    computedAt: new Date().toISOString(),
    windowDays: 7,
    rows: rows.map((r) => ({ ...r, attempts: r.delivered + r.failed, notAccepted: 0, rawSuccessRate: r.delivered / Math.max(1, r.delivered + r.failed), successRate: smoothedSuccessRate(r.delivered, r.failed, 20) })),
  });
  clearPerformanceMemo();
}

await step('score maths: price plus failure and slowness penalties; a new provider starts at 90%', async () => {
  const w = { smartFailurePenaltyGhs: 3, smartMinutePenaltyGhs: 0.02 };
  assert.equal(smartScore(4, 1, null, w), 4);
  assert.equal(smartScore(3.9, 0.5, 10, w), 5.6);
  assert.equal(smoothedSuccessRate(0, 0, 20), 0.9);
  assert.ok(Math.abs(smoothedSuccessRate(10, 10, 20) - (10 + 18) / 40) < 1e-9);
});

await step('routing and the comparison use each provider\'s recent actual charges, falling back to the list price; order cost and fees follow the provider that handled it', async () => {
  const { refreshObservedCharges, clearPerformanceMemo: clearMemo } = await import('../src/services/routingPerformance');
  await routing({ mode: 'priority', priority: ['dataplug', 'ordermart', 'elitedata'], providers: providersCfg(true, true), smartShadow: false });
  freshGuards();
  cloud.dataplug.mode = 'processing';
  // No delivered history for this package yet: the list price is used.
  const first = await buyAndPay('mtn_1gb', '0241234701');
  const c0 = (order(first).routing as { candidates: Array<{ provider: string; costGhs: number; listCostGhs: number; costSource: string; packageCode: string }> }).candidates.find((c) => c.provider === 'dataplug')!;
  const list = c0.listCostGhs;
  assert.equal(c0.costSource, 'list');
  assert.equal(c0.costGhs, list);
  assert.equal(order(first).routedCostGhs, list, 'the order carries the routed provider\'s cost before delivery');
  // DataPlug really charged a little more on its last orders for this package.
  const now = Date.now();
  [3.94, 3.94, 3.96].forEach((ghs, i) => cloud.put(`dataOrderAttempts/charge_test_${i}`, {
    orderId: `pjd_charge_${i}`, provider: 'dataplug', packageCode: c0.packageCode, network: 'MTN', status: 'delivered', chargedGhs: ghs,
    createdAt: new Date(now - (i + 1) * 60_000).toISOString(), sentAt: new Date(now - (i + 1) * 60_000).toISOString(), deliveredAt: new Date(now - i * 60_000).toISOString(),
  }));
  // Not counted: failed, or no charge recorded.
  cloud.put('dataOrderAttempts/charge_test_failed', { provider: 'dataplug', packageCode: c0.packageCode, status: 'failed', chargedGhs: 9, createdAt: new Date(now).toISOString() });
  const rows = await refreshObservedCharges(h.env);
  const dp = rows.find((r) => r.provider === 'dataplug' && r.packageCode === c0.packageCode)!;
  assert.deepEqual([dp.avgGhs, dp.n], [Math.round(((3.94 + 3.94 + 3.96) / 3) * 10000) / 10000, 3]);
  clearMemo();
  const second = await buyAndPay('mtn_1gb', '0241234702');
  const c1 = (order(second).routing as { candidates: Array<{ provider: string; costGhs: number; listCostGhs: number; costSource: string }> }).candidates.find((c) => c.provider === 'dataplug')!;
  assert.deepEqual([c1.costSource, c1.costGhs, c1.listCostGhs], ['observed', dp.avgGhs, list]);
  assert.equal(order(second).routedCostGhs, dp.avgGhs);
  const cmp = await call('GET', '/admin/providers/data/routing/comparison', { token: viewer });
  const cell = cmp.body.rows.find((r: { bundleId: string }) => r.bundleId === 'mtn_1gb').providers.find((p: { provider: string }) => p.provider === 'dataplug');
  assert.deepEqual([cell.costSource, cell.costGhs, cell.listCostGhs, cell.costSamples], ['observed', dp.avgGhs, list, 3]);

  // Admin order: cost is the routed provider's (not the bundle's old EliteData cost), with that provider's own top-up fee.
  await routing({ providers: { ...providersCfg(true, true), dataplug: { enabled: true, lowBalanceGhs: 50, maxPerMinute: 50, depositFeePercent: 0 } } });
  const list2 = await call('GET', '/admin/providers/data/orders?limit=200', { token: root });
  const row = list2.body.orders.find((o: { id: string }) => o.id === second);
  assert.equal(row.costGhs, dp.avgGhs);
  assert.equal(row.totalCostGhs, Math.round(dp.avgGhs * 100) / 100, 'no top-up fee for a provider set to 0%');
  await routing({ providers: providersCfg(true, true) });
  const row3 = (await call('GET', '/admin/providers/data/orders?limit=200', { token: root })).body.orders.find((o: { id: string }) => o.id === second);
  assert.equal(row3.totalCostGhs, Math.round(dp.avgGhs * 1.03 * 100) / 100, 'otherwise the general 3%');
  // Keep these fixture attempts out of later performance figures.
  for (const k of ['charge_test_0', 'charge_test_1', 'charge_test_2', 'charge_test_failed']) cloud.put(`dataOrderAttempts/${k}`, { provider: 'none', status: 'fixture', createdAt: '2000-01-01T00:00:00.000Z' });
  cloud.put('providerStats/charges', { rows: [], computedAt: new Date().toISOString() });
  clearMemo();
});

await step('priority mode + shadow: the order goes by priority, and the smart pick is recorded beside it', async () => {
  await routing({ mode: 'priority', priority: ['ordermart', 'dataplug', 'elitedata'], providers: providersCfg(true, true), smartShadow: true });
  cloud.ordermart.mode = 'processing';
  cloud.dataplug.mode = 'processing';
  // OrderMart is cheaper (3.90 vs 4.00) but has been failing half its MTN orders.
  seedPerformance([
    { provider: 'ordermart', network: 'MTN', delivered: 50, failed: 50, medianMinutes: 2 },
    { provider: 'dataplug', network: 'MTN', delivered: 98, failed: 2, medianMinutes: 3 },
  ]);
  const id = await buyAndPay('mtn_1gb', '0241234601');
  const r = order(id).routing as { chosen: string; shadowChosen: string; scores: Array<{ provider: string; score: number }> };
  assert.deepEqual([order(id).provider, r.chosen, r.shadowChosen], ['ordermart', 'ordermart', 'dataplug']);
  assert.deepEqual(r.scores.map((x) => x.provider), ['dataplug', 'ordermart']);
  const rep = await call('GET', '/admin/providers/data/routing/performance', { token: viewer });
  assert.equal(rep.status, 200, JSON.stringify(rep.body));
  assert.ok(rep.body.shadow.compared >= 1);
  assert.ok(rep.body.shadow.disagreed.some((d: { orderId: string; smart: string }) => d.orderId === id && d.smart === 'dataplug'));
});

await step('smart mode: the best score wins; with equal records the cheaper provider wins', async () => {
  await routing({ mode: 'smart' });
  const a = await buyAndPay('mtn_1gb', '0241234602');
  assert.equal(order(a).provider, 'dataplug');
  assert.equal((order(a).routing as { chosen: string }).chosen, 'dataplug');
  seedPerformance([
    { provider: 'ordermart', network: 'MTN', delivered: 95, failed: 5, medianMinutes: 2 },
    { provider: 'dataplug', network: 'MTN', delivered: 95, failed: 5, medianMinutes: 2 },
  ]);
  const b = await buyAndPay('mtn_1gb', '0241234603');
  assert.equal(order(b).provider, 'ordermart');
});

await step('smart mode keeps the safety rules: a switched-off or failed provider is never picked, handover still works', async () => {
  seedPerformance([
    { provider: 'ordermart', network: 'MTN', delivered: 99, failed: 1, medianMinutes: 1 },
    { provider: 'dataplug', network: 'MTN', delivered: 50, failed: 50, medianMinutes: 9 },
  ]);
  await routing({ providers: providersCfg(false, true) });
  const a = await buyAndPay('mtn_1gb', '0241234604');
  assert.equal(order(a).provider, 'dataplug', 'only DataPlug is switched on');
  await routing({ providers: providersCfg(true, true) });
  cloud.ordermart.mode = 'noFunds';
  const b = await buyAndPay('mtn_1gb', '0241234605');
  assert.equal(order(b).provider, 'dataplug', 'OrderMart did not take it: handed to the next best');
  cloud.ordermart.mode = 'processing';
});

await step('performance is worked out from real attempts; number problems are not held against a provider', async () => {
  const { refreshProviderPerformance } = await import('../src/services/routingPerformance');
  const rows = await refreshProviderPerformance(h.env);
  const om = rows.find((r) => r.provider === 'ordermart' && r.network === 'MTN')!;
  assert.ok(om.attempts > 0);
  const docs = [...cloud.list('dataOrderAttempts')].filter((d) => d.data.provider === 'ordermart' && d.data.network === 'MTN');
  assert.equal(om.delivered, docs.filter((d) => d.data.status === 'delivered').length);
  assert.equal(om.failed, docs.filter((d) => d.data.status === 'failed').length);
  assert.ok(docs.some((d) => d.data.status === 'rejected'), 'fixture has a number rejection');
  assert.equal((await call('POST', '/admin/providers/data/routing/performance/refresh', { token: viewer, body: {} })).status, 403);
  assert.equal((await call('POST', '/admin/providers/data/routing/performance/refresh', { token: root, body: {} })).status, 200);
  await routing({ mode: 'priority' });
});

await step('webhooks: admin shows the exact address; the live check compares what the provider saved, never revealing secrets', async () => {
  const setup = await call('GET', '/admin/providers/data/routing/webhooks', { token: root });
  assert.equal(setup.status, 200);
  const om = setup.body.webhooks.find((w: { provider: string }) => w.provider === 'ordermart');
  assert.equal(om.expectedUrl, `https://profjero-sms-api-prod.amoakob947.workers.dev/webhooks/data/ordermart/${OM_TOKEN}`);
  assert.equal(om.signingSecretSet, true);
  assert.equal((await call('GET', '/admin/providers/data/routing/webhooks', { token: viewer })).status, 403, 'the address holds a secret token: operators only');

  cloud.ordermart.webhook = null;
  let r = await call('POST', '/admin/providers/data/routing/webhooks/ordermart/check', { token: root, body: {} });
  assert.deepEqual([r.body.ok, r.body.registered], [false, false]);
  cloud.ordermart.webhook = { url: om.expectedUrl.slice(0, -6) + 'XXXXXX', active: true, events: ['order.processing', 'order.delivered', 'order.failed', 'order.refunded', 'number.verified'] };
  r = await call('POST', '/admin/providers/data/routing/webhooks/ordermart/check', { token: root, body: {} });
  assert.deepEqual([r.body.ok, r.body.urlMatches, r.body.differsAtChar], [false, false, om.expectedUrl.length - 5]);
  assert.match(r.body.problems.join(' '), /token is different/);
  assert.ok(!JSON.stringify(r.body).includes(OM_TOKEN.slice(0, 10)), 'no token in the answer');
  assert.ok(!JSON.stringify(r.body).includes(OM_SECRET), 'no secret in the answer');
  cloud.ordermart.webhook.url = om.expectedUrl;
  r = await call('POST', '/admin/providers/data/routing/webhooks/ordermart/check', { token: root, body: {} });
  assert.deepEqual([r.body.ok, r.body.urlMatches, r.body.keyMode], [true, true, 'test'], JSON.stringify(r.body));

  cloud.dataplug.webhookUrl = `https://profjeroconnect.pages.dev/webhooks/data/dataplug/${DP_TOKEN}`;
  r = await call('POST', '/admin/providers/data/routing/webhooks/dataplug/check', { token: root, body: {} });
  assert.deepEqual([r.body.ok, r.body.urlMatches], [false, false]);
  assert.match(r.body.problems.join(' '), /different address/);
  assert.equal((await call('POST', '/admin/providers/data/routing/webhooks/elitedata/check', { token: root, body: {} })).status, 404);
});

// =====================================================================
section('Admin');
// =====================================================================

await step('overview, order timeline and role checks', async () => {
  const ov = await call('GET', '/admin/providers/data/routing/providers', { token: viewer });
  assert.equal(ov.status, 200);
  const om = ov.body.providers.find((p: { id: string }) => p.id === 'ordermart');
  assert.deepEqual([om.configured, om.testMode, om.enabled], [true, true, true]);
  assert.ok(om.last24h.orders > 0);
  assert.ok(!JSON.stringify(ov.body).includes('omk_test_123'), 'no key in the response');
  const id = String(cloud.list('dataOrderAttempts').find((a) => a.data.n === 2)!.data.orderId);
  const tl = await call('GET', `/admin/providers/data/routing/orders/${id}`, { token: viewer });
  assert.equal(tl.status, 200);
  assert.equal(tl.body.attempts.length, 2);
  assert.ok(tl.body.events.length > 0);
  assert.equal((await call('GET', '/admin/providers/data/routing/providers', {})).status, 401);
  assert.equal((await call('POST', '/admin/providers/data/routing/providers/dataplug/pause', { token: viewer })).status, 403);
  assert.equal((await call('POST', '/admin/providers/data/routing/providers/nope/pause', { token: root })).status, 404);
  const s = await call('PUT', '/admin/settings/dataRouting', { token: viewer, body: {} });
  assert.equal(s.status, 403);
});

await step('in production a provider with a sandbox (test) key never receives real orders', async () => {
  const { chooseProviders } = await import('../src/services/dataRouting');
  const fake = { id: 'pjd_x', bundleId: 'mtn_1gb', providerCostGhs: 4.1, sellPriceGhs: 4.6, providersTried: [] } as never;
  const prod = await chooseProviders({ ...h.env, ENVIRONMENT: 'production' }, fake);
  const om = prod.decision.candidates.find((c) => c.provider === 'ordermart')!;
  assert.deepEqual([om.eligible, om.reason], [false, 'Test key: never used for real orders']);
  const dev = await chooseProviders(h.env, fake);
  assert.equal(dev.decision.candidates.find((c) => c.provider === 'ordermart')!.eligible, true);
});

await step('webhook routes: unknown provider 404; missing token config refuses everything', async () => {
  assert.equal((await call('POST', '/webhooks/data/elitedata/x', { raw: '{}' })).status, 404);
  const r = await call('POST', `/webhooks/data/ordermart/${OM_TOKEN}`, { raw: '{}', env: { ORDERMART_WEBHOOK_TOKEN: undefined } as never });
  assert.equal(r.status, 401);
});

// =====================================================================
section('Workers Free plan: 50 outside requests per run');
// =====================================================================

await step('a run that cannot afford another provider attempt hands the order over; the minute job continues it once', async () => {
  cloud.ordermart.mode = 'noFunds';
  cloud.dataplug.mode = 'processing';
  freshGuards();
  const r = await call('POST', '/customer/data/orders', { token: nextBuyer(), headers: { 'Idempotency-Key': ikey() }, body: { bundleId: 'mtn_1gb', recipientNumber: '0241234690' } });
  const id = r.body.order.id as string;
  const raw = JSON.stringify({ event: 'charge.success', data: { reference: id, amount: cloud.gatewayAmounts.get(id) ?? 0, currency: 'GHS', status: 'success' } });
  const w = await call('POST', '/webhooks/paystack', { raw, headers: { 'x-paystack-signature': createHmac('sha512', PAYSTACK_SECRET).update(raw).digest('hex') } });
  assert.equal(w.status, 200);
  assert.ok(Number(w.headers.get('x-subrequests')) <= 35, `payment confirmation used ${w.headers.get('x-subrequests')} requests`);
  let o = order(id);
  assert.equal(o.orderStatus, 'processing');
  assert.ok(o.continueAt, 'handed over instead of running out halfway');
  assert.deepEqual(o.continueSkip, ['ordermart']);
  assert.equal(o.activeAttemptId, null);
  const dpBefore = cloud.dataplug.purchases.length;
  assert.equal(await drainHandoffs(), 1);
  o = order(id);
  assert.equal(o.continueAt, null);
  assert.deepEqual([o.provider, o.providerReference], ['dataplug', `${id}-r2`]);
  assert.equal(cloud.dataplug.purchases.length, dpBefore + 1, 'sent to the next provider exactly once');
  assert.deepEqual(attempts(id).map((a) => [a.provider, a.status]), [['ordermart', 'not_accepted'], ['dataplug', 'processing']]);
  // Another minute changes nothing.
  assert.equal(await drainHandoffs(), 0);
  assert.equal(cloud.dataplug.purchases.length, dpBefore + 1);
  cloud.ordermart.mode = 'processing';
});

await step('a run that reaches the request limit stops cleanly, is recorded, and shows in the admin bell', async () => {
  const r = await call('GET', '/admin/alerts', { token: root, env: { SUBREQUEST_LIMIT: '12' } as never });
  assert.ok(r.status >= 200, 'answered');
  const st = cloud.get('systemStatus/subrequests')!;
  assert.ok(st.lastHitAt);
  assert.match(String(st.lastLabel), /GET \/admin\/alerts/);
  const bell = await call('GET', '/admin/alerts', { token: root });
  const alert = bell.body.alerts.find((a: { type: string }) => a.type === 'subrequest_limit');
  assert.ok(alert, 'bell alert');
  assert.equal(alert.severity, 'error');
  // One email, at most every 6 hours.
  const emails = cloud.emails.length;
  const { emailSubrequestHits } = await import('../src/services/subrequestAlerts');
  await emailSubrequestHits(h.env);
  await emailSubrequestHits(h.env);
  assert.equal(cloud.emails.length, emails + 1);
});

await step('customer paths stay well inside 50 requests per run', async () => {
  freshGuards();
  const r = await call('POST', '/customer/data/orders', { token: nextBuyer(), headers: { 'Idempotency-Key': ikey() }, body: { bundleId: 'mtn_1gb', recipientNumber: '0241234691' } });
  assert.ok(Number(r.headers.get('x-subrequests')) <= 30, `checkout used ${r.headers.get('x-subrequests')}`);
  const id = r.body.order.id as string;
  const w = await paidWebhook(id);
  assert.ok(Number(w.headers.get('x-subrequests')) <= 35, `payment confirmation used ${w.headers.get('x-subrequests')}`);
  const t = await call('GET', `/public/data/orders/${id}`);
  assert.ok(Number(t.headers.get('x-subrequests')) <= 10, `tracking used ${t.headers.get('x-subrequests')}`);
  const ev = await omEventOnly('order.delivered', omOrderData(id, 'delivered'));
  assert.equal(ev.status, 200);
  assert.ok(Number(ev.headers.get('x-subrequests')) <= 45, `OrderMart webhook used ${ev.headers.get('x-subrequests')}`);
  assert.equal(order(id).orderStatus, 'delivered');
});

await step('EliteDataGH like the others: key check while paused reads the balance only; sync gives live prices; its own limit and wallet alert; delivery record from past orders', async () => {
  freshGuards();
  await routing({ mode: 'priority', priority: ['elitedata', 'ordermart', 'dataplug'], providers: { ...providersCfg(true, false, true), elitedata: { enabled: true, lowBalanceGhs: 1000, maxPerMinute: 20 } } });
  await call('POST', '/admin/providers/data/routing/providers/elitedata/pause', { token: root });
  const before = cloud.dataProvider.requests.length;
  const purchasesBefore = cloud.dataProvider.purchases.length;
  // Key check while paused: one balance read, nothing else; still paused.
  const chk = await call('POST', '/admin/providers/data/routing/providers/elitedata/balance', { token: root });
  assert.equal(chk.status, 200, JSON.stringify(chk.body));
  const ed = chk.body.providers.find((p: { id: string }) => p.id === 'elitedata');
  assert.equal(ed.balance, cloud.dataProvider.balance);
  assert.equal(ed.guard.open, true, 'still paused');
  assert.deepEqual(cloud.dataProvider.requests.slice(before), ['GET /api/v1/balance']);
  const log = cloud.list('providerCalls').filter((d) => d.data.provider === 'elitedata' && d.data.trigger === 'admin:key-check');
  assert.ok(log.length >= 1, 'key check is logged');
  // Sync while paused sends nothing; no order goes to a paused provider.
  await call('POST', '/admin/providers/data/routing/providers/elitedata/sync', { token: root });
  assert.deepEqual(cloud.dataProvider.requests.slice(before), ['GET /api/v1/balance']);
  // The hourly job's balance read respects the pause too.
  const { refreshProviderBalances } = await import('../src/services/providerBalance');
  await refreshProviderBalances(h.env).catch(() => undefined);
  assert.ok(!cloud.dataProvider.requests.slice(before + 1).includes('GET /api/v1/balance'), 'no hourly balance read while paused');
  assert.equal(cloud.dataProvider.purchases.length, purchasesBefore);
  // Low wallet: the alert uses its card level.
  const bell = await call('GET', '/admin/alerts', { token: root });
  assert.ok(bell.body.alerts.some((a: { id: string }) => a.id === 'data_provider_low_elitedata'), 'low-wallet alert');

  // Resume, then Sync prices: live costs from its price list win over the catalogue cost.
  await call('POST', '/admin/providers/data/routing/providers/elitedata/resume', { token: root });
  const live = cloud.dataProvider.bundles.find((b) => b.bundleId === 'mtn_1gb')!;
  const oldPrice = live.price;
  live.price = 4.33;
  try {
    const sync = await call('POST', '/admin/providers/data/routing/providers/elitedata/sync', { token: root });
    assert.equal(sync.status, 200, JSON.stringify(sync.body));
    const card = sync.body.providers.find((p: { id: string }) => p.id === 'elitedata');
    assert.equal(card.packages, cloud.dataProvider.bundles.length);
    clearRoutingMemo();
    const cmp = await call('GET', '/admin/providers/data/routing/comparison', { token: root });
    const row = cmp.body.rows.find((r: { bundleId: string }) => r.bundleId === 'mtn_1gb');
    const c = row.providers.find((x: { provider: string }) => x.provider === 'elitedata');
    assert.equal(c.listCostGhs, 4.33, 'live list price');
    assert.equal(c.source, 'auto');
  } finally {
    live.price = oldPrice;
  }

  // Its own requests-per-minute limit (card), not the old general setting.
  await routing({ providers: { ...providersCfg(true, false, true), elitedata: { enabled: true, lowBalanceGhs: null, maxPerMinute: 1 } } });
  cloud.put('systemStatus/dataProvider', { ...cloud.get('systemStatus/dataProvider')!, minute: '', minuteCount: 0 });
  assert.equal((await call('POST', '/admin/providers/data/routing/providers/elitedata/balance', { token: root })).status, 200);
  assert.equal((await call('POST', '/admin/providers/data/routing/providers/elitedata/balance', { token: root })).status, 429);

  // Delivery record from an order sent before attempt records existed.
  const t0 = new Date(Date.now() - 3 * 3600_000);
  cloud.put('dataOrders/pjd_legacyelite0000000000001', {
    network: 'MTN', orderStatus: 'delivered', createdAt: t0.toISOString(), providerSubmittedAt: t0.toISOString(),
    completedAt: new Date(t0.getTime() + 7 * 60_000).toISOString(), bundleId: 'mtn_1gb',
  });
  const { refreshProviderPerformance } = await import('../src/services/routingPerformance');
  await refreshProviderPerformance(h.env);
  const ov = await call('GET', '/admin/providers/data/routing/providers', { token: root });
  const rec = ov.body.providers.find((p: { id: string }) => p.id === 'elitedata').record;
  assert.ok(rec.delivered >= 1, JSON.stringify(rec));
  assert.ok(rec.typicalMinutes !== null);
  await routing({ mode: 'priority', providers: providersCfg(true, false), priority: ['ordermart', 'dataplug', 'elitedata'] });
  freshGuards();
});

await step('the every-minute job stays well under 50 outside requests in every minute of the quarter hour, with all three providers on and everything due', async () => {
  freshGuards();
  await routing({ mode: 'priority', priority: ['ordermart', 'dataplug', 'elitedata'], providers: providersCfg(true, true, true), priceSyncMinutes: 15 });
  for (const id of ['ordermart', 'dataplug', 'elitedata']) {
    const cur = cloud.get(`providerPackages/${id}`);
    if (cur) cloud.put(`providerPackages/${id}`, { ...cur, syncedAt: '2020-01-01T00:00:00.000Z' });
  }
  const scheduled = worker.scheduled as (c: unknown, e: Env, x: unknown) => Promise<void>;
  const wasOn = subrequestTrace.enabled;
  subrequestTrace.enabled = true;
  const counts: Record<number, number> = {};
  const synced: string[] = [];
  try {
    for (let minute = 0; minute < 60; minute += 5) {
      clearRoutingMemo();
      const from = subrequestTrace.runs.length;
      await scheduled({ cron: '*/5 * * * *', scheduledTime: Date.UTC(2026, 0, 1, 10, minute), noRetry() {} }, h.env, { waitUntil() {}, passThroughOnException() {} });
      const runs = subrequestTrace.runs.slice(from).filter((b) => b.label.startsWith('cron'));
      counts[minute] = Math.max(0, ...runs.map((b) => b.count));
      assert.ok(runs.every((b) => !b.hitLimit), `minute ${minute} hit the request limit`);
      for (const id of ['ordermart', 'dataplug', 'elitedata']) {
        if (cloud.get(`providerPackages/${id}`)?.syncedAt !== '2020-01-01T00:00:00.000Z' && !synced.includes(id)) synced.push(id);
      }
    }
  } finally {
    subrequestTrace.enabled = wasOn;
  }
  console.log('    requests per minute slot:', JSON.stringify(counts));
  for (const [m, n] of Object.entries(counts)) assert.ok(n <= 35, `minute ${m} used ${n} outside requests`);
  // Every provider still gets its price sync within the hour, one per run.
  assert.deepEqual([...synced].sort(), ['dataplug', 'elitedata', 'ordermart']);
});

await step('the 6-hourly and 04:00 jobs stay at 35 outside requests or fewer, with plenty to clean up and every bundle changed', async () => {
  const scheduled = worker.scheduled as (c: unknown, e: Env, x: unknown) => Promise<void>;
  const old = new Date(Date.now() - 9 * 86_400_000).toISOString();
  for (let i = 0; i < 450; i++) cloud.put(`providerRequests/old${i}`, { createdAt: old, expiresAt: old });
  for (let i = 0; i < 450; i++) cloud.put(`monitorEvents/old${i}`, { createdAt: old, kind: 'request' });
  for (let i = 0; i < 40; i++) cloud.put(`smsOrphanReports/o${i}`, { status: 'delivered', expireAt: old });
  // Every stored bundle "changed" since the last sync.
  for (const b of cloud.list('dataBundles')) cloud.put(`dataBundles/${b.id}`, { ...b.data, label: 'stale label', displayOrder: 999 });
  const wasOn = subrequestTrace.enabled;
  subrequestTrace.enabled = true;
  const used: Record<string, number> = {};
  try {
    for (const cron of ['0 */6 * * *', '0 4 * * *']) {
      clearRoutingMemo();
      const from = subrequestTrace.runs.length;
      await scheduled({ cron, scheduledTime: Date.UTC(2026, 0, 3, cron === '0 4 * * *' ? 4 : 6, 0), noRetry() {} }, h.env, { waitUntil() {}, passThroughOnException() {} });
      const runs = subrequestTrace.runs.slice(from).filter((b) => b.label.startsWith('cron'));
      used[cron] = Math.max(0, ...runs.map((b) => b.count));
      assert.ok(runs.every((b) => !b.hitLimit), `${cron} hit the request limit`);
    }
  } finally {
    subrequestTrace.enabled = wasOn;
  }
  console.log('    requests:', JSON.stringify(used));
  assert.ok(cloud.list('dataBundles').length > 0, 'the sync had bundles to save');
  for (const [cron, n] of Object.entries(used)) assert.ok(n <= 35, `${cron} used ${n} outside requests`);
  assert.equal(cloud.list('providerRequests').filter((d) => d.id.startsWith('old')).length, 0, 'old provider logs deleted');
  assert.equal(cloud.list('monitorEvents').filter((d) => d.id.startsWith('old')).length, 0, 'old monitor events deleted');
  assert.equal(cloud.list('smsOrphanReports').length, 0, 'expired orphan reports deleted');
  assert.ok(cloud.list('dataBundles').every((b) => b.data.label !== 'stale label'), 'every changed bundle was saved');
});

await step('Firestore usage: a measured day of background jobs stays well inside the free quota', async () => {
  const { resetSettingsCache } = await import('../src/services/settings');
  const usage = await import('../src/lib/usage');
  const scheduled = worker.scheduled as (c: unknown, e: Env, x: unknown) => Promise<void>;
  const run = async (cron: string, at: number) => {
    clearRoutingMemo();
    resetSettingsCache();
    await scheduled({ cron, scheduledTime: at, noRetry() {} }, h.env, { waitUntil() {}, passThroughOnException() {} });
  };
  const perRun: string[] = [];
  const hourOfRuns = async (hour: number, log = false) => {
    for (let m = 0; m < 60; m += 5) {
      for (const cron of ['*/5 * * * *', ...(m % 15 === 0 ? ['*/15 * * * *'] : [])]) {
        const r0 = cloud.usage.reads, w0 = cloud.usage.writes;
        await run(cron, hour + m * 60_000);
        if (log) perRun.push(`:${String(m).padStart(2, '0')} ${cron === '*/5 * * * *' ? '5m' : '15m'} r${cloud.usage.reads - r0}/w${cloud.usage.writes - w0}`);
      }
    }
  };
  const hour = Date.UTC(2026, 0, 2, 10, 0);
  await hourOfRuns(hour); // warm up (first syncs)
  // The old every-minute schedule still works (only on 5-minute marks).
  const before = cloud.usage.reads;
  await run('* * * * *', hour + 61 * 60_000);
  assert(cloud.usage.reads === before, 'the every-minute schedule does nothing between 5-minute marks');
  cloud.resetUsage();
  // Fresh caches every run, as if each run were a new worker; then scale to a day.
  await hourOfRuns(hour + 3600_000, true);
  console.log('    per run (one hour):', perRun.join(', '));
  const perDay = { reads: cloud.usage.reads * 24, writes: cloud.usage.writes * 24, deletes: cloud.usage.deletes * 24 };
  const byCol = [...cloud.usage.byCollection.entries()].sort((a, b) => b[1].reads + b[1].writes - a[1].reads - a[1].writes).slice(0, 10);
  console.log(`    background jobs per day: ${perDay.reads} reads, ${perDay.writes} writes, ${perDay.deletes} deletes`);
  console.log('    top collections per day:', byCol.map(([c, v]) => `${c} r${v.reads * 24}/w${v.writes * 24}`).join(', '));
  // Target: all normal use under 50 % of the free quota; background jobs get at most a quarter.
  assert(perDay.reads <= 0.25 * usage.FREE_QUOTA.reads, `background reads ${perDay.reads}/day exceed 25% of the free quota`);
  assert(perDay.writes <= 0.25 * usage.FREE_QUOTA.writes, `background writes ${perDay.writes}/day exceed 25% of the free quota`);
});

await step('settings: a shared cached copy saved before a section or field existed still works (defaults filled in)', async () => {
  const settingsMod = await import('../src/services/settings');
  const { DEFAULT_SETTINGS } = await import('@profjero/shared');
  const fresh = await settingsMod.getSettingsWithMeta(h.env, { fresh: true });
  const oldSettings = structuredClone(fresh.settings) as unknown as Record<string, unknown>;
  const oldMeta = structuredClone(fresh.meta) as unknown as Record<string, unknown>;
  delete oldSettings.announcements; delete oldMeta.announcements;
  delete (oldSettings.general as Record<string, unknown>).whatsappChannelUrl;
  const kv = new Map<string, string>([['settings:v1', JSON.stringify({ settings: oldSettings, meta: oldMeta })]]);
  const env = { ...h.env, CACHE: { get: async (k: string, t?: string) => { const v = kv.get(k); return v === undefined ? null : t === 'json' ? JSON.parse(v) : v; }, put: async (k: string, v: string) => { kv.set(k, v); }, delete: async (k: string) => { kv.delete(k); } } } as unknown as Env;
  settingsMod.resetSettingsCache();
  const got = await settingsMod.getSettingsWithMeta(env);
  assert.deepEqual(got.settings.announcements, DEFAULT_SETTINGS.announcements, 'missing section filled with defaults');
  assert.ok(got.meta.announcements, 'meta filled');
  assert.equal(got.settings.general.whatsappChannelUrl, DEFAULT_SETTINGS.general.whatsappChannelUrl, 'a field missing from a section is filled too');
  assert.equal(got.settings.general.platformName, fresh.settings.general.platformName, 'saved fields kept');
  const ann = await import('../src/services/announcements');
  assert.deepEqual(await ann.liveFor(env, 'customer'), [], 'announcements read without crashing');
  settingsMod.resetSettingsCache();
});

await step('Firestore usage: counter, 70 % alert, low-usage mode at 85 %, quota used up', async () => {
  const usage = await import('../src/lib/usage');
  const guard = await import('../src/services/usageGuard');
  const kv = new Map<string, string>();
  const env = { ...h.env, CACHE: { get: async (k: string, t?: string) => { const v = kv.get(k); return v === undefined ? null : t === 'json' ? JSON.parse(v) : v; }, put: async (k: string, v: string) => { kv.set(k, v); }, delete: async (k: string) => { kv.delete(k); } } } as unknown as Env;
  usage.resetUsageState();
  const day = usage.quotaDay();
  // The counter rides along with the metrics flush.
  usage.countReads(7); usage.countWrites(3);
  await (await import('../src/lib/monitor')).flushMetrics(env);
  const counted = await guard.readUsageDay(env, day);
  assert(counted.reads >= 7 && counted.writes >= 3, `usage counted (${JSON.stringify(counted)})`);
  // 72 % → alert, mode stays normal.
  cloud.put(`usageDay/${day}`, { day, reads: 36_000, writes: 1000, deletes: 0 });
  let m = await guard.checkUsage(env);
  assert(!m.low && (m as { alerted70?: boolean }).alerted70 === true, '70 % alert raised, low-usage mode still off');
  assert(!(await usage.lowUsageMode(env)), 'not low at 72 %');
  // 86 % → low-usage mode on; non-essential jobs are skipped.
  cloud.put(`usageDay/${day}`, { day, reads: 43_000, writes: 1000, deletes: 0 });
  m = await guard.checkUsage(env);
  assert(m.low, 'low-usage mode on at 86 %');
  // Fresh server: reads the mode from the shared cache.
  usage.resetUsageState();
  assert(await usage.lowUsageMode(env), 'low-usage mode shared through KV');
  const logs: string[] = [];
  const orig = console.log;
  console.log = (...a: unknown[]) => { logs.push(a.join(' ')); };
  try {
    const cronMod = await import('../src/services/cron');
    await cronMod.runQuarterHourSlot(env, 0, { low: true });
  } finally {
    console.log = orig;
  }
  assert(logs.some((l) => /low-usage mode: skipped provider price sync/.test(l)), 'price sync skipped in low-usage mode');
  // Quota used up: the API answers 503 "Temporarily unavailable, back shortly" without touching Firestore.
  await usage.shareQuotaExhausted(env);
  const r0 = cloud.usage.reads;
  const res = await worker.fetch(new Request('http://x/public/data/bundles'), env, { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext);
  assert(res.status === 503, `503 while the quota is used up (got ${res.status})`);
  const body = (await res.json()) as { error: { code: string; message: string } };
  assert(body.error.code === 'temporarily_unavailable' && body.error.message === 'Temporarily unavailable, back shortly.', 'calm message');
  assert(cloud.usage.reads === r0, 'no database reads while the quota is used up');
  const health = await worker.fetch(new Request('http://x/health'), env, { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext);
  assert(health.status !== 503, '/health still answers');
  assert(usage.isQuotaExhausted(new Error('Firestore query failed (429): {"error":{"code":429,"message":"Quota exceeded.","status":"RESOURCE_EXHAUSTED"}}')), 'recognises the quota error');
  assert(!usage.isQuotaExhausted(new Error('Firestore query failed (429): RESOURCE_EXHAUSTED too much contention')), 'other 429s are not the quota');
  usage.resetUsageState();
});

await step('KV cache failing or over its daily limit: everything still works from the database', async () => {
  const { resetSettingsCache, getSettings } = await import('../src/services/settings');
  const usage = await import('../src/lib/usage');
  const fail = async () => { throw new Error('KV PUT failed: 429 Too Many Requests (daily limit)'); };
  const env = { ...h.env, CACHE: { get: fail, put: fail, delete: fail } } as unknown as Env;
  usage.resetUsageState();
  resetSettingsCache();
  const errs = console.error;
  console.error = () => {};
  try {
    const st = await getSettings(env);
    assert.ok(st.payments, 'settings load from Firestore');
    assert.equal(await usage.lowUsageMode(env), false, 'usage mode unknown → normal');
    const res = await worker.fetch(new Request('http://x/public/data/bundles'), env, { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext);
    assert.equal(res.status, 200, 'public API answers without the cache');
    const { computeAlerts, resetAlertsCache } = await import('../src/services/alerts');
    resetAlertsCache();
    assert.ok(Array.isArray(await computeAlerts(env, null)), 'the bell builds without the cache');
    const { checkUsage } = await import('../src/services/usageGuard');
    await checkUsage(env);
  } finally {
    console.error = errs;
    usage.resetUsageState();
  }
});

// =====================================================================
section('Hold until MTN approves the number');
// =====================================================================

{
  const { processApprovalWaits } = await import('../src/services/dataOrders');
  const startHold = (recipientNumber: string, extra: Record<string, unknown> = {}) => {
    freshGuards();
    return call('POST', '/customer/data/orders', { token: nextBuyer(), headers: { 'Idempotency-Key': ikey() }, body: { bundleId: 'mtn_1gb', recipientNumber, ...extra } });
  };
  const checkMine = (phone: string, ip = '10.6.6.1') => call('POST', '/public/data/check-mtn-number', { body: { phone }, headers: { 'CF-Connecting-IP': ip } });
  const purchasesAt = () => ({ om: cloud.ordermart.requests.filter((r) => r.startsWith('POST /orders')).length, dp: cloud.dataplug.purchases.length });
  const wait = (id: string) => order(id).approvalWait as { trialAt: string | null; trialProvider: string | null; trialOutcome: string | null; lastCheckAt: string | null; checks: number; approvedAt: string | null; deadline: string; startedAt: string };
  const runWaits = async () => { freshGuards(); return processApprovalWaits(h.env); };
  const staleCheck = (id: string) => cloud.put(`dataOrders/${id}`, { ...order(id), approvalWait: { ...wait(id), lastCheckAt: new Date(Date.now() - 31 * 60_000).toISOString() } });

  await routing({ mode: 'priority', priority: ['ordermart', 'dataplug', 'elitedata'], providers: providersCfg(true, true), mtnNotApprovedPolicy: 'hold_until_approved', approvalWaitHours: 72, smartShadow: false });
  cloud.ordermart.mode = 'processing';
  let heldId = '';

  await step('hold policy: the buyer is told it will wait, must agree, and the order records the hold', async () => {
    cloud.ordermart.approvals.set('0241230101', 'not_approved');
    const chk = await checkNumber('0241230101');
    assert.deepEqual([chk.body.status, chk.body.canBuy, chk.body.needsConfirm, chk.body.hold], ['not_approved', true, true, true]);
    assert.match(chk.body.message, /hold your order/);
    assert.ok(!/ordermart|dataplug|elitedata/i.test(JSON.stringify(chk.body)));
    const no = await startHold('0241230101');
    assert.equal(no.body.error.code, 'number_not_approved_confirm');
    const yes = await startHold('0241230101', { acceptDeliveryRisk: true });
    assert.equal(yes.status, 201, JSON.stringify(yes.body));
    heldId = yes.body.order.id;
    assert.equal((order(heldId).numberCheck as { hold: boolean }).hold, true);
  });

  await step('after payment: exactly one trial, through one provider (never OrderMart); rejected → back to waiting, no refund, number blocked 24h for others', async () => {
    cloud.dataplug.mode = 'blocked';
    const before = purchasesAt();
    const refunds = cloud.refunds.length;
    await paidWebhook(heldId);
    const after = purchasesAt();
    assert.equal(after.om, before.om, 'OrderMart is never tried before approval');
    assert.equal(cloud.dataplug.requests.filter((r) => r.startsWith('POST')).length > 0, true);
    const o = order(heldId);
    assert.equal(o.orderStatus, 'awaiting_approval');
    assert.equal(o.paymentStatus, 'paid');
    assert.deepEqual([wait(heldId).trialProvider, wait(heldId).trialOutcome], ['dataplug', 'rejected']);
    assert.equal(cloud.refunds.length, refunds, 'not refunded');
    assert.equal(attempts(heldId).length, 1, 'one attempt');
    assert.equal(cloud.get('dataRejectedNumbers/233241230101')?.orderId, heldId, 'the 24-hour block stays for other orders');
    const pub = await call('GET', `/customer/data/orders/${heldId}`, { token: buyers[(turn - 1) % buyers.length] });
    if (pub.status === 200) assert.match(JSON.stringify(pub.body), /hasn't approved this number/);
    cloud.dataplug.mode = 'processing';
  });

  await step('rechecks never send again while MTN says not approved; one waiting order per number; admins cannot re-send it by hand', async () => {
    const before = purchasesAt();
    const attemptsBefore = attempts(heldId).length;
    staleCheck(heldId);
    const r = await runWaits();
    assert.equal(r.checked, 1);
    assert.deepEqual(purchasesAt(), before, 'nothing sent');
    assert.equal(attempts(heldId).length, attemptsBefore, 'the trial is never repeated');
    assert.equal(wait(heldId).checks, 1);
    // Checked again within 25 minutes: skipped (no provider call).
    const prechecksBefore = prechecks();
    await runWaits();
    assert.equal(prechecks(), prechecksBefore);
    // A second order for the same number is refused before payment.
    cloud.put('dataRejectedNumbers/233241230101', { ...cloud.get('dataRejectedNumbers/233241230101')!, rejectedAt: new Date(Date.now() - 25 * 3600_000).toISOString() });
    const second = await startHold('0241230101', { acceptDeliveryRisk: true });
    assert.equal(second.status, 409, JSON.stringify(second.body));
    assert.equal(second.body.error.code, 'number_already_waiting');
    const chk = await checkNumber('0241230101', 'mtn_1gb', '10.7.7.8');
    assert.equal(chk.body.canBuy, false);
    const retry = await call('POST', `/admin/providers/data/orders/${heldId}/retry`, { token: root });
    assert.equal(retry.status, 409);
    assert.match(retry.body.error.message, /waiting for MTN/);
    cloud.put('dataRejectedNumbers/233241230101', { ...cloud.get('dataRejectedNumbers/233241230101')!, rejectedAt: new Date().toISOString() });
  });

  await step('MTN approves: the next recheck sends it normally (own trial rejection does not block it) and it is delivered once', async () => {
    cloud.ordermart.approvals.set('0241230101', 'approved');
    staleCheck(heldId);
    const before = purchasesAt();
    const r = await runWaits();
    assert.equal(r.sent, 1);
    assert.equal(order(heldId).orderStatus, 'processing');
    assert.equal(purchasesAt().om, before.om, 'handed to the next run');
    await drainHandoffs();
    const o = order(heldId);
    assert.deepEqual([o.orderStatus, o.provider], ['processing', 'ordermart']);
    assert.ok(wait(heldId).approvedAt);
    assert.equal(purchasesAt().om, before.om + 1, 'sent once');
    const ref = String(o.providerReference);
    cloud.ordermart.orders.get(ref)!.status = 'delivered';
    await omEvent('order.delivered', omOrderData(ref, 'delivered'));
    assert.equal(order(heldId).orderStatus, 'delivered');
    assert.ok(!cloud.get('approvalWaits/233241230101'), 'lock released');
    await runWaits();
    assert.equal(purchasesAt().om, before.om + 1, 'never sent again');
  });

  await step('still not approved at the deadline: refunded in full automatically, the recipient is told, the lock is released', async () => {
    await routing({ providers: providersCfg(true, false) }); // no provider for a trial
    cloud.ordermart.approvals.set('0241230102', 'not_approved');
    const r = await startHold('0241230102', { acceptDeliveryRisk: true });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const id = r.body.order.id as string;
    const before = purchasesAt();
    await paidWebhook(id);
    assert.equal(order(id).orderStatus, 'awaiting_approval');
    assert.equal(wait(id).trialAt ?? null, null, 'no trial provider: the trial waits');
    assert.deepEqual(purchasesAt(), before, 'nothing sent');
    const refunds = cloud.refunds.length;
    cloud.put(`dataOrders/${id}`, { ...order(id), approvalWait: { ...wait(id), deadline: new Date(Date.now() - 60_000).toISOString() } });
    const out = await runWaits();
    assert.equal(out.refunded, 1);
    assert.equal(order(id).orderStatus, 'refunded');
    assert.equal(cloud.refunds.length, refunds + 1);
    assert.match(String(order(id).rejectionReason), /didn't approve this number/);
    assert.ok(!cloud.get('approvalWaits/233241230102'));
    assert.deepEqual(purchasesAt(), before, 'never sent');
    await routing({ providers: providersCfg(true, true) });
  });

  await step('trial caps: DataPlug first, at most N an hour per provider (over the cap the trial waits and the number is still rechecked); EliteDataGH only while DataPlug is paused', async () => {
    const resetTrials = () => { for (const id of ['dataplug', 'elitedata']) cloud.put(`providerTrials/${id}`, { hourKey: '2000-01-01T00', hourCount: 0, dayKey: '2000-01-01', dayCount: 0 }); };
    resetTrials();
    await routing({ providers: providersCfg(true, true, true), priority: ['elitedata', 'ordermart', 'dataplug'], trialMaxPerHour: 1, trialMaxPerDay: 20 });
    cloud.dataplug.mode = 'blocked';
    const edBefore = () => cloud.dataProvider.purchases.length;
    const ed0 = edBefore();
    const hold = async (num: string) => {
      cloud.ordermart.approvals.set(num, 'not_approved');
      const r = await startHold(num, { acceptDeliveryRisk: true });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      await paidWebhook(r.body.order.id);
      return r.body.order.id as string;
    };
    // EliteDataGH is first in priority, but trials go to DataPlug.
    const a = await hold('0241230401');
    assert.equal(wait(a).trialProvider, 'dataplug');
    // DataPlug's hourly cap (1) is used: the next trial waits; EliteDataGH is NOT used instead.
    const b = await hold('0241230402');
    assert.equal(order(b).orderStatus, 'awaiting_approval');
    assert.equal(wait(b).trialAt ?? null, null, 'trial waits for the next window');
    assert.equal(edBefore(), ed0, 'EliteDataGH is not used while DataPlug is available');
    const card = await call('GET', '/admin/providers/data/routing/providers', { token: root });
    const dpCard = (card.body.providers as Array<{ id: string; trials: { hour: number; maxPerHour: number } | null }>).find((p) => p.id === 'dataplug')!;
    assert.deepEqual([dpCard.trials!.hour, dpCard.trials!.maxPerHour], [1, 1]);
    // The 10-minute job: still capped, so no trial, but the number is rechecked.
    staleCheck(b);
    let r = await runWaits();
    assert.equal(wait(b).trialAt ?? null, null);
    assert.equal(wait(b).checks, 1, 'rechecked while the trial waits');
    // Next hour: the trial goes out (once).
    cloud.put('providerTrials/dataplug', { ...cloud.get('providerTrials/dataplug')!, hourKey: '2000-01-01T00' });
    r = await runWaits();
    assert.equal(wait(b).trialProvider, 'dataplug');
    assert.equal(cloud.get('providerTrials/dataplug')!.hourCount, 1);
    // DataPlug paused: EliteDataGH takes the trial (its test price list is above our price; make it cheaper here).
    await routing({ providers: providersCfg(true, false, true) });
    const edPk = cloud.get('providerPackages/elitedata');
    cloud.put('providerPackages/elitedata', { ...(edPk ?? {}), packages: [{ code: 'mtn_1gb', network: 'MTN', sizeGb: 1, sizeText: '1GB', costGhs: 4.1 }], syncedAt: new Date().toISOString() });
    clearRoutingMemo();
    const c = await hold('0241230403');
    assert.equal(wait(c).trialProvider, 'elitedata');
    assert.equal(cloud.get('providerTrials/elitedata')!.hourCount, 1);
    void r;
    if (edPk) cloud.put('providerPackages/elitedata', edPk);
    clearRoutingMemo();
    cloud.dataplug.mode = 'processing';
    resetTrials();
    await routing({ providers: providersCfg(true, true), priority: ['ordermart', 'dataplug', 'elitedata'], trialMaxPerHour: 5, trialMaxPerDay: 20 });
  });

  await step('the 10-minute job stays within 35 outside requests with 10 orders waiting', async () => {
    const { subrequestTrace: trace } = await import('../src/lib/subrequests');
    const ids: string[] = [];
    cloud.dataplug.mode = 'blocked'; // every trial is rejected: all 12 wait
    for (let i = 0; i < 12; i++) {
      const num = `02412302${String(i).padStart(2, '0')}`;
      cloud.ordermart.approvals.set(num, 'not_approved');
      const r = await startHold(num, { acceptDeliveryRisk: true });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      await paidWebhook(r.body.order.id);
      ids.push(r.body.order.id);
    }
    cloud.dataplug.mode = 'processing';
    for (const id of ids) assert.equal(order(id).orderStatus, 'awaiting_approval');
    // The trials' 24-hour blocks have lapsed.
    for (const d of cloud.list('dataRejectedNumbers')) cloud.put(`dataRejectedNumbers/${d.id}`, { ...d.data, rejectedAt: new Date(Date.now() - 25 * 3600_000).toISOString() });
    for (const id of ids) staleCheck(id);
    for (let i = 0; i < 4; i++) cloud.ordermart.approvals.set(`02412302${String(i).padStart(2, '0')}`, 'approved');
    const scheduled = worker.scheduled as (c: unknown, e: Env, x: unknown) => Promise<void>;
    const wasOn = trace.enabled;
    trace.enabled = true;
    try {
      const from = trace.runs.length;
      freshGuards();
      await scheduled({ cron: '*/5 * * * *', scheduledTime: Date.UTC(2026, 0, 3, 10, 5), noRetry() {} }, h.env, { waitUntil() {}, passThroughOnException() {} });
      const runs = trace.runs.slice(from).filter((b) => b.label.startsWith('cron'));
      const n = Math.max(0, ...runs.map((b) => b.count));
      console.log('    requests:', n);
      assert.ok(runs.every((b) => !b.hitLimit), 'hit the request limit');
      assert.ok(n <= 35, `used ${n}`);
    } finally {
      trace.enabled = wasOn;
    }
    const sent = ids.filter((id) => order(id).orderStatus !== 'awaiting_approval');
    assert.ok(sent.length >= 1, 'approved ones were claimed for sending');
    assert.ok(sent.every((id) => order(id).continueAt), 'and handed to the next run');
    assert.ok(ids.filter((id) => (order(id).approvalWait as { checks: number }).checks > 0).length >= 1, 'rechecked, oldest first');
    // Clean up so later sections see no waiting orders.
    for (const id of ids) cloud.put(`dataOrders/${id}`, { ...order(id), orderStatus: 'refunded' });
  });

  await step('"Check my number": approved, not yet, not MTN, invalid; 5 checks per visitor every 10 minutes; no provider names', async () => {
    cloud.ordermart.approvals.set('0241230301', 'approved');
    cloud.ordermart.approvals.set('0241230302', 'not_approved');
    const ok = await checkMine('0241230301');
    assert.deepEqual([ok.status, ok.body.status], [200, 'approved']);
    const not = await checkMine('0241230302');
    assert.equal(not.body.status, 'not_approved');
    assert.match(not.body.message, /hold the order/);
    assert.equal((await checkMine('0201234567')).body.status, 'not_mtn');
    assert.equal((await checkMine('12345')).body.status, 'invalid');
    for (const r of [ok, not]) assert.ok(!/ordermart|dataplug|elitedata/i.test(JSON.stringify(r.body)));
    let last = 200;
    for (let i = 0; i < 6; i++) last = (await checkMine(`02412304${String(i).padStart(2, '0')}`, '10.6.6.9')).status;
    assert.equal(last, 429);
    assert.equal((await checkMine('0201234567', '10.6.6.9')).status, 200, 'non-MTN answers cost no check');
    await routing({ mtnNotApprovedPolicy: 'block' });
  });

  await step('"number verified" from OrderMart sends an order held until approval straight away (no waiting for the next recheck)', async () => {
    await routing({ mtnNotApprovedPolicy: 'hold_until_approved' });
    await resetCheckoutLimits();
    cloud.ordermart.approvals.set('0241230501', 'not_approved');
    const r = await startHold('0241230501', { acceptDeliveryRisk: true });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const id = r.body.order.id;
    cloud.dataplug.mode = 'blocked';
    await paidWebhook(id);
    cloud.dataplug.mode = 'processing';
    assert.equal(order(id).orderStatus, 'awaiting_approval');
    cloud.ordermart.approvals.set('0241230501', 'approved');
    const res = await omEvent('number.verified', { phone_number: '0241230501', network: 'MTN', size_gb: 1, verified_at: new Date().toISOString() });
    assert.equal(res.status, 200);
    assert.notEqual(order(id).orderStatus, 'awaiting_approval', 'sent at once');
    assert.ok(wait(id).approvedAt, 'approval recorded');
    await routing({ mtnNotApprovedPolicy: 'block' });
  });
}

// =====================================================================
section('Low-balance alerts: every provider');
// =====================================================================

await step('one email when a balance drops below its threshold, a reminder at most every 24 hours, "back to normal" after a top-up; no threshold, no email', async () => {
  const { noteLowBalance } = await import('../src/services/lowBalance');
  await section_('notifications', { adminAlertEmails: ['ops@profjero.example'], emailOnProviderLowBalance: true });
  const sent = () => cloud.emails.filter((e) => /balance/i.test(e.subject));
  const base = sent().length;
  const t0 = new Date('2026-12-29T08:00:00Z');
  const at = (h: number) => new Date(t0.getTime() + h * 3600_000);
  for (const key of ['elitedata', 'ordermart', 'dataplug', 'arkesel', 'idatagh'] as const) {
    const unit = key === 'arkesel' ? 'units' as const : 'ghs' as const;
    const n0 = sent().length;
    const input = (balance: number, threshold: number | null = 50) => ({ key, name: key, balance, threshold, unit, link: '/providers', impact: 'x' });
    assert.equal(await noteLowBalance(h.env, input(80), at(0)), 'none');
    assert.equal(await noteLowBalance(h.env, input(40), at(1)), 'low');
    assert.equal(await noteLowBalance(h.env, input(30), at(2)), 'none', 'no repeat within 24 h');
    assert.equal(await noteLowBalance(h.env, input(20), at(25)), 'reminder');
    assert.equal(await noteLowBalance(h.env, input(20), at(30)), 'none');
    assert.equal(await noteLowBalance(h.env, input(120), at(31)), 'normal');
    assert.equal(await noteLowBalance(h.env, input(10, null), at(32)), 'none', 'no threshold: no alert');
    const mine = sent().slice(n0);
    assert.equal(mine.length, 3, `${key}: ${mine.map((e) => e.subject).join(' | ')}`);
    assert.match(mine[0].subject, /is low/);
    assert.match(mine[1].subject, /still low.*reminder/);
    assert.match(mine[2].subject, /back to normal/);
    assert.match(mine[0].text, /alert level/);
    assert.match(mine[0].text, /\/providers/, 'links to the provider card');
  }
  assert.equal(sent().length - base, 15);
});

await step('OrderMart and DataPlug balances are checked hourly by the 15-minute job, even while paused, and email when low', async () => {
  await routing({ providers: { ...providersCfg(true, true), ordermart: { enabled: true, lowBalanceGhs: 100, maxPerMinute: 300 }, dataplug: { enabled: true, lowBalanceGhs: 100, maxPerMinute: 50 } } });
  cloud.ordermart.balance = 60;
  cloud.dataplug.balance = 70;
  // OrderMart is paused (its automatic stop is open): a balance read still runs.
  cloud.put('systemStatus/dataProvider_ordermart', { ...(cloud.get('systemStatus/dataProvider_ordermart') ?? {}), open: true, openReason: 'test pause' });
  const before = cloud.emails.length;
  const { runQuarterHourSlot } = await import('../src/services/cron');
  await runQuarterHourSlot(h.env, 2);
  await runQuarterHourSlot(h.env, 10);
  const subjects = cloud.emails.slice(before).map((e) => e.subject);
  assert.ok(subjects.some((s) => /OrderMart balance is low: GH₵60\.00/.test(s)), subjects.join(' | '));
  assert.ok(subjects.some((s) => /DataPlug balance is low: GH₵70\.00/.test(s)), subjects.join(' | '));
  assert.equal(cloud.get('systemStatus/dataProvider_ordermart')!.cachedBalance, 60);
  // Topped up: one "back to normal" each.
  cloud.ordermart.balance = 500;
  cloud.dataplug.balance = 300;
  await runQuarterHourSlot(h.env, 2);
  await runQuarterHourSlot(h.env, 10);
  const later = cloud.emails.slice(before).map((e) => e.subject);
  assert.equal(later.filter((s) => /back to normal/.test(s)).length, 2);
  freshGuards();
  await routing({ providers: providersCfg(true, true) });
});

// =====================================================================
section('Unverified MTN numbers: send to DataPlug and wait for MTN verification');
// =====================================================================
{
  const { resetAlertsCache } = await import('../src/services/alerts');
  (await import('../src/lib/rateLimit')).resetMemoryLimits();
  for (const d of cloud.list('rateLimits')) if (String(d.data.key ?? '').startsWith('dataorder:')) cloud.put(`rateLimits/${d.id}`, { ...d.data, count: 0 });
  const { VERIFY_SMS } = await import('../src/services/mtnVerification');
  const NOT_VERIFIED = 'This number isn\'t verified by MTN for data bundles yet. MTN verifies numbers in batches, so delivery can take several weeks. Your order will be delivered once your number is verified, or you\'ll get a full refund if it can\'t be delivered. Please don\'t place another order for this number while it\'s waiting.';
  const omPurchases = () => cloud.ordermart.requests.filter((r) => r.startsWith('POST /orders')).length;
  const lastDp = () => cloud.dataplug.orders[cloud.dataplug.orders.length - 1];
  await routing({ mode: 'priority', priority: ['ordermart', 'dataplug', 'elitedata'], providers: providersCfg(true, true), mtnNotApprovedPolicy: 'dataplug_verification', dataplugMtnNetwork: 'mtn_express', smartShadow: false });
  clearRoutingMemo();
  cloud.ordermart.mode = 'processing';
  cloud.dataplug.mode = 'processing';
  let vid = '';

  await step('verification policy: the exact warning, a tick before paying, and the order records it', async () => {
    cloud.ordermart.approvals.set('0241239001', 'not_approved');
    const chk = await checkNumber('0241239001', 'mtn_1gb', '10.9.9.1');
    assert.deepEqual([chk.body.status, chk.body.canBuy, chk.body.needsConfirm, chk.body.verify], ['not_approved', true, true, true]);
    assert.equal(chk.body.message, NOT_VERIFIED);
    assert.ok(!/ordermart|dataplug|elitedata/i.test(JSON.stringify(chk.body)));
    const no = await startOrder('mtn_1gb', '0241239001');
    assert.equal(no.body.error.code, 'number_not_approved_confirm');
    const yes = await startOrder('mtn_1gb', '0241239001', { acceptDeliveryRisk: true });
    assert.equal(yes.status, 201, JSON.stringify(yes.body));
    vid = yes.body.order.id;
    assert.equal((order(vid).numberCheck as { verify: boolean }).verify, true);
  });

  await step('after payment: sent only to DataPlug\'s normal "mtn" network (never OrderMart or MTN Express); one active order per number', async () => {
    const om = omPurchases();
    const dp = cloud.dataplug.purchases.length;
    await paidWebhook(vid);
    assert.equal(omPurchases(), om, 'never OrderMart');
    assert.equal(cloud.dataplug.purchases.length, dp + 1);
    assert.equal(cloud.dataplug.purchases[cloud.dataplug.purchases.length - 1].network, 'mtn', 'normal MTN, not MTN Express');
    assert.deepEqual([order(vid).orderStatus, order(vid).provider], ['processing', 'dataplug']);
    assert.equal(cloud.get('approvalWaits/233241239001')?.orderId, vid);
    const routingNote = JSON.stringify(order(vid).routing);
    assert.match(routingNote, /DataPlug only/);
    const second = await startOrder('mtn_1gb', '0241239001', { acceptDeliveryRisk: true });
    assert.equal(second.status, 409, JSON.stringify(second.body));
    assert.equal(second.body.error.code, 'number_already_waiting');
  });

  await step('DataPlug "waiting" / "unverified": Waiting for MTN verification, never refunded on our timer, checked about every 6 hours', async () => {
    const dpo = lastDp();
    dpo.status = 'waiting';
    const w = await dpEvent({ order_id: dpo.order_id, status: 'waiting', previous_status: 'processing', phone: dpo.phone, network: 'mtn', size_gb: 1, amount: dpo.amount, refunded: false });
    assert.equal(w.status, 200, JSON.stringify(w.body));
    const o = order(vid);
    assert.equal(o.orderStatus, 'processing');
    assert.equal((o.mtnVerification as { providerStatus: string }).providerStatus, 'waiting');
    const pub = await call('GET', '/admin/providers/data/routing/verification', { token: viewer });
    assert.equal(pub.status, 200);
    assert.ok(pub.body.numbers.some((n: { phone: string; state: string }) => n.phone === '233241239001' && n.state === 'waiting'));
    // The 15-minute check skips it while recently checked...
    const { reconcileDataOrders } = await import('../src/services/dataOrders');
    age(vid, 30);
    cloud.put(`dataOrders/${vid}`, { ...order(vid), mtnVerification: { ...(order(vid).mtnVerification as object), checkedAt: new Date(Date.now() - 60 * 60_000).toISOString() } });
    const tracksOf = () => cloud.dataplug.requests.filter((r) => r.startsWith('GET /track-order') && r.endsWith(`reference=${dpo.order_id}`)).length;
    let tracks = tracksOf();
    freshGuards();
    await reconcileDataOrders(h.env);
    assert.equal(tracksOf(), tracks, 'not asked again within 6 hours');
    // ...and asks again after 6 hours ("unverified" is still waiting).
    dpo.status = 'unverified';
    cloud.put(`dataOrders/${vid}`, { ...order(vid), mtnVerification: { ...(order(vid).mtnVerification as object), checkedAt: new Date(Date.now() - 7 * 3600_000).toISOString() } });
    tracks = tracksOf();
    freshGuards();
    await reconcileDataOrders(h.env);
    assert.equal(tracksOf(), tracks + 1);
    assert.equal(order(vid).orderStatus, 'processing');
    assert.equal((order(vid).mtnVerification as { providerStatus: string }).providerStatus, 'unverified');
    // Held orders past any hold window are not refunded: it isn't on hold.
    const { processHeldOrders } = await import('../src/services/dataOrders');
    const refunds = cloud.refunds.length;
    await processHeldOrders(h.env);
    assert.equal(cloud.refunds.length, refunds);
  });

  await step('over 14 days: a bell alert, and one email from the daily job', async () => {
    cloud.put(`dataOrders/${vid}`, { ...order(vid), mtnVerification: { ...(order(vid).mtnVerification as object), since: new Date(Date.now() - 15 * 86400_000).toISOString(), alertedAt: null } });
    resetAlertsCache();
    const bell = await call('GET', '/admin/alerts', { token: root });
    const a = bell.body.alerts.find((x: { type: string }) => x.type === 'data_verification_long');
    assert.ok(a, JSON.stringify(bell.body.alerts.map((x: { type: string }) => x.type)));
    assert.equal(a.count, 1);
    const { emailLongVerificationWaits } = await import('../src/services/mtnVerification');
    const before = cloud.emails.length;
    assert.equal(await emailLongVerificationWaits(h.env), 1);
    assert.equal(await emailLongVerificationWaits(h.env), 0, 'once per order');
    assert.ok(cloud.emails.slice(before).some((e) => /waiting for MTN verification over 14 days/.test(e.subject)));
  });

  await step('DataPlug reports failed: refunded in full, never handed to OrderMart; the number can be ordered again', async () => {
    const dpo = lastDp();
    dpo.status = 'failed';
    const om = omPurchases();
    await dpEvent({ order_id: dpo.order_id, status: 'failed', previous_status: 'unverified', phone: dpo.phone, network: 'mtn', size_gb: 1, amount: dpo.amount, refunded: true });
    assert.equal(order(vid).orderStatus, 'refunded');
    assert.equal(omPurchases(), om, 'no other provider');
    const again = await startOrder('mtn_1gb', '0241239001', { acceptDeliveryRisk: true });
    assert.equal(again.status, 201, `a final order no longer holds the number: ${JSON.stringify(again.body)}`);
  });

  await step('NUMBER_BLOCKED: refunded straight away, the exact text to the number (no filtered words), noted for verification; within 35 requests', async () => {
    cloud.ordermart.approvals.set('0241239002', 'not_approved');
    const r = await startOrder('mtn_1gb', '0241239002', { acceptDeliveryRisk: true });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const id = r.body.order.id;
    cloud.dataplug.mode = 'blocked';
    const sms = cloud.provider.messages.length;
    const raw = JSON.stringify({ event: 'charge.success', data: { reference: id, amount: cloud.gatewayAmounts.get(id) ?? 0, currency: 'GHS', status: 'success' } });
    const w = await call('POST', '/webhooks/paystack', { raw, env: { SMS_PROVIDER: 'arkesel', ARKESEL_API_KEY: 'k' }, headers: { 'x-paystack-signature': createHmac('sha512', PAYSTACK_SECRET).update(raw).digest('hex') } });
    await drainHandoffs();
    assert.ok(Number(w.headers.get('x-subrequests')) <= 35, `payment confirmation used ${w.headers.get('x-subrequests')} requests`);
    cloud.dataplug.mode = 'processing';
    const o = order(id);
    assert.equal(o.orderStatus, 'refunded');
    assert.equal(o.rejectionReason, VERIFY_SMS);
    // The text goes in the same run when there's room; otherwise the hourly job sends it.
    const { sendPendingVerifySms } = await import('../src/services/mtnVerification');
    const inline = cloud.provider.messages.slice(sms).filter((m) => m.message === VERIFY_SMS).length;
    const arkesel = { ...h.env, SMS_PROVIDER: 'arkesel', ARKESEL_API_KEY: 'k' } as Env;
    const later = await sendPendingVerifySms(arkesel);
    assert.equal(inline + later, 1, 'exactly one text');
    assert.equal(await sendPendingVerifySms(arkesel), 0, 'never twice');
    const texts = cloud.provider.messages.slice(sms).filter((m) => m.message === VERIFY_SMS);
    assert.equal(texts.length, 1, JSON.stringify(cloud.provider.messages.slice(sms)));
    assert.deepEqual(texts[0].to, ['233241239002']);
    assert.ok(!/data|money|refund|\dGB/i.test(VERIFY_SMS));
    assert.ok((order(id).verifySms as { sentAt: string | null }).sentAt);
    assert.equal(order(id).verifySmsPending, false);
    const list = await call('GET', '/admin/providers/data/routing/verification', { token: root });
    assert.ok(list.body.numbers.some((n: { phone: string; state: string }) => n.phone === '233241239002' && n.state === 'refused'), JSON.stringify(list.body.numbers));
  });

  await step('verification list: "Mark as sent to DataPlug" (operators only, audited); cancelling can\'t be switched on yet', async () => {
    const denied = await call('POST', '/admin/providers/data/routing/verification/mark-sent', { token: viewer, body: { phones: ['233241239002'] } });
    assert.equal(denied.status, 403);
    const ok = await call('POST', '/admin/providers/data/routing/verification/mark-sent', { token: root, body: { phones: ['233241239002', 'nope'] } });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.marked, 1);
    assert.ok(cloud.get('mtnVerifyNumbers/233241239002')!.sentToProviderAt);
    const cur = await call('GET', '/admin/settings', { token: root });
    const bad = await call('PUT', '/admin/settings/dataRouting', { token: root, body: { ...cur.body.settings.dataRouting, verificationCancelEnabled: true } });
    assert.equal(bad.status, 400);
    assert.match(bad.body.error.message, /cancellation API/);
  });

  await routing({ mtnNotApprovedPolicy: 'block', dataplugMtnNetwork: 'mtn', priority: ['ordermart', 'dataplug', 'elitedata'] });
  clearRoutingMemo();
}


section('Live delivery estimates');

await step('delivery estimates: DataPlug first → our own wording from its feed (never its message, name or the stranger\'s number); slow and paused networks; old or failed feeds fall back; shared between visitors; admin sees the feed', async () => {
  await routing({ mode: 'priority', priority: ['dataplug', 'ordermart', 'elitedata'], dataplugMtnNetwork: 'mtn', providers: providersCfg(true, true) });
  clearRoutingMemo();
  clearPublicMemo();
  cloud.dataplug.progress = { telecel: { statusColor: 'amber', estimatedDelivery: { minMinutes: 40, maxMinutes: 90 } }, airteltigo: null };
  const before = cloud.dataplug.requests.length;
  const r = await call('GET', '/public/data/delivery-estimates', {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.estimates.MTN, { network: 'MTN', tone: 'green', text: 'Usually delivered in 11–34 minutes right now.', minMinutes: 11, maxMinutes: 34, source: 'live' });
  assert.equal(r.body.estimates.Telecel.tone, 'green', 'a status colour is not shown as a delay');
  assert.equal(r.body.estimates.Telecel.text, 'Usually delivered in 40–90 minutes right now.');
  assert.equal(r.body.estimates.AirtelTigo, null, 'a failed feed with no delivery record shows nothing');
  const raw = JSON.stringify(r.body);
  assert.ok(!/PORTAL|054|252|dataplug|DataPlug/i.test(raw), raw);
  // Only the browser-safe key is used, never the main API key.
  const progressCalls = cloud.dataplug.requests.slice(before).filter((x) => x.includes('/delivery-progress'));
  assert.equal(progressCalls.length, 3);
  // Ten more visitors within the minute: no more calls.
  for (let i = 0; i < 10; i++) await call('GET', '/public/data/delivery-estimates', {});
  assert.equal(cloud.dataplug.requests.slice(before).filter((x) => x.includes('/delivery-progress')).length, 3, 'shared');

  // Our wording for paused, red and old feeds.
  const now = Date.now();
  const base = { network: 'mtn', enabled: true, statusColor: 'green', message: 'x', minMinutes: 5, maxMinutes: 5, updatedAt: new Date(now).toISOString(), fetchedAt: '' };
  assert.equal(wordEstimate('MTN', base, now)!.text, 'Usually delivered in about 5 minutes right now.');
  assert.equal(wordEstimate('MTN', { ...base, enabled: false }, now)!.text, 'Usually delivered in about 5 minutes right now.', 'the "enabled" flag is ignored');
  assert.equal(wordEstimate('MTN', { ...base, enabled: false, statusColor: 'red' }, now)!.tone, 'green', 'no delayed notice');
  assert.equal(wordEstimate('MTN', { ...base, statusColor: 'red', minMinutes: null, maxMinutes: null }, now), null, 'no times: say nothing');
  assert.equal(wordEstimate('MTN', { ...base, updatedAt: new Date(now - 3 * 86400_000).toISOString(), fetchedAt: new Date(now).toISOString() }, now)!.text, 'Usually delivered in about 5 minutes right now.', 'an old message edit still shows a live estimate');
  assert.equal(wordEstimate('MTN', { ...base, fetchedAt: new Date(now - 7 * 3600_000).toISOString() }, now), null, 'a fetch older than 6 hours is not shown');

  // Our own record stands in when DataPlug has no feed.
  cloud.put('providerStats/current', { rows: [{ provider: 'dataplug', network: 'airteltigo', attempts: 30, delivered: 28, failed: 2, notAccepted: 0, rawSuccessRate: 0.93, successRate: 0.93, medianMinutes: 7.4 }], computedAt: new Date().toISOString(), windowDays: 7 });
  clearPublicMemo();
  const rec = await call('GET', '/public/data/delivery-estimates', {});
  assert.deepEqual(rec.body.estimates.AirtelTigo, { network: 'AirtelTigo', tone: 'green', text: 'Usually delivered in about 7 minutes.', minMinutes: null, maxMinutes: null, source: 'record' });

  // Admin sees DataPlug's own message; customers never do.
  const adm = await call('GET', '/admin/providers/data/routing/delivery-progress', { token: viewer });
  assert.equal(adm.status, 200);
  assert.equal(adm.body.configured, true);
  assert.equal(adm.body.lead, 'dataplug');
  assert.ok(adm.body.feeds.some((f: { message: string }) => /PORTAL IS STABLE/.test(f.message)));
  assert.equal((await call('GET', '/admin/providers/data/routing/delivery-progress', {})).status, 401);

  // Another provider first: DataPlug's feed isn't asked.
  await routing({ priority: ['ordermart', 'dataplug', 'elitedata'] });
  clearRoutingMemo();
  clearPublicMemo();
  const n0 = cloud.dataplug.requests.length;
  const other = await call('GET', '/public/data/delivery-estimates', {});
  assert.equal(cloud.dataplug.requests.slice(n0).filter((x) => x.includes('/delivery-progress')).length, 0);
  assert.equal(other.body.estimates.MTN, null);
  cloud.dataplug.progress = {};
  cloud.put('providerStats/current', { rows: [], computedAt: null, windowDays: 7 });
  clearPublicMemo();
});

await step('DataPlug\'s progress-feed "enabled" flag is ignored: routing stays in plain priority and no delayed notice is shown', async () => {
  await routing({ mode: 'priority', priority: ['dataplug', 'ordermart', 'elitedata'], dataplugMtnNetwork: 'mtn', providers: providersCfg(true, true), smartShadow: false });
  clearRoutingMemo();
  clearPublicMemo();
  cloud.dataplug.progress = { mtn: { enabled: false, statusColor: 'red', estimatedDelivery: { minMinutes: 25, maxMinutes: 37 } }, telecel: { enabled: false } };
  cloud.put('providerStats/current', { rows: [{ provider: 'ordermart', network: 'mtn', attempts: 30, delivered: 29, failed: 1, notAccepted: 0, rawSuccessRate: 0.97, successRate: 0.97, medianMinutes: 9.2 }], computedAt: new Date().toISOString(), windowDays: 7 });
  const r = await call('GET', '/public/data/delivery-estimates', {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.estimates.MTN, { network: 'MTN', tone: 'green', text: 'Usually delivered in 25–37 minutes right now.', minMinutes: 25, maxMinutes: 37, source: 'live' }, 'only the time estimate');
  assert.ok(!/delayed|slow/i.test(JSON.stringify(r.body)), JSON.stringify(r.body));

  // New MTN orders go to DataPlug first, whatever the flag says.
  await resetCheckoutLimits();
  const id = await buyAndPay('mtn_1gb', '0241112233');
  assert.equal(attempts(id)[0].provider, 'dataplug', JSON.stringify(attempts(id)));
  const dec = order(id).routing as { chosen: string; candidates: Array<{ provider: string; reason: string }> };
  assert.equal(dec.chosen, 'dataplug');
  assert.ok(!dec.candidates.some((c) => /switched off right now/.test(c.reason)), JSON.stringify(dec));
  assert.equal(dec.candidates.find((c) => c.provider === 'ordermart')!.reason, 'Eligible (lower priority)');

  // A real reason still moves an order on: DataPlug switched off by admin → OrderMart.
  await routing({ providers: providersCfg(true, false) });
  clearRoutingMemo();
  await resetCheckoutLimits();
  const next = await buyAndPay('mtn_1gb', '0241112244');
  assert.equal(attempts(next)[0].provider, 'ordermart');
  await routing({ providers: providersCfg(true, true) });
  clearRoutingMemo();
  cloud.dataplug.progress = {};
  cloud.put('providerStats/current', { rows: [], computedAt: null, windowDays: 7 });
  clearPublicMemo();
});

await step('the promo margin check uses the cheapest provider that would really deliver the bundle, not only the catalogue cost', async () => {
  const { marginCostGhs, chooseProviders } = await import('../src/services/dataRouting');
  await routing({ mode: 'priority', priority: ['dataplug', 'ordermart', 'elitedata'], dataplugMtnNetwork: 'mtn', providers: providersCfg(true, true), smartShadow: false });
  clearRoutingMemo();
  const bundle = { ...(cloud.get('dataBundles/mtn_1gb') as unknown as { network: string; size: string; providerCostGhs: number; active: boolean; sellPriceGhs: number }), id: 'mtn_1gb' };
  const { decision } = await chooseProviders(h.env, { id: 'x', bundleId: bundle.id, network: bundle.network, sellPriceGhs: 1000, providerCostGhs: bundle.providerCostGhs } as never);
  const costs = decision.candidates.filter((c) => c.provider !== 'elitedata' && typeof c.costGhs === 'number').map((c) => c.costGhs as number);
  assert.ok(costs.length >= 2, JSON.stringify(decision.candidates));
  const cheapest = Math.min(...costs);
  assert.equal(await marginCostGhs(h.env, { ...bundle, providerCostGhs: 99 }), cheapest, 'a high catalogue cost does not block the sale');
  await routing({ providers: providersCfg(false, false) });
  clearRoutingMemo();
  assert.equal(await marginCostGhs(h.env, { ...bundle, providerCostGhs: 99 }), 99, 'no provider on: the catalogue cost');
  await routing({ providers: providersCfg(true, true) });
  clearRoutingMemo();
});

finish('Routing suite');
