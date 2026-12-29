/**
 * Data bundle suite: catalogue, checkout, payment confirmation (webhook and
 * return page), delivery, status polling, refunds, operator actions,
 * tenant isolation and no provider leaks.
 *
 *   npm run test:data --workspace=@profjero/api
 */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { detectGhanaNetwork, canonicalNetwork } from '@profjero/shared';
import { reconcileDataOrders, mapProviderStatus } from '../src/services/dataOrders';
import { dataProfit, gatewayAmountPesewas } from '@profjero/shared';
import { PAYSTACK_SECRET, createHarness, drainBackground, finish, section, step } from './harness';
import { processStrandedPaystackEvents } from '../src/services/paystackEvents';
import { clearPublicMemo } from '../src/lib/publicMemo';

const WEBHOOK_SECRET = 'whsec_test_123';
const h = await createHarness({ ELITEDATA_WEBHOOK_SECRET: WEBHOOK_SECRET });
const { cloud, call } = h;
await h.seedAdmin('root', 'super_admin');
await h.seedAdmin('viewer', 'viewer');
const root = await h.token('root', 'root@ops.example');
const viewer = await h.token('viewer', 'viewer@ops.example');
await call('PUT', '/admin/settings/security', {
  token: root,
  body: { customerSignupsEnabled: true, customerSendsPerMinute: 600, customerRequestsPerMinute: 6000 },
});
h.reset();

/** Merge into Settings → Payments (the PUT replaces the whole section). */
async function setPayments(patch: Record<string, unknown>) {
  const cur = await call('GET', '/admin/settings', { token: root });
  const r = await call('PUT', '/admin/settings/payments', { token: root, body: { ...cur.body.settings.payments, ...patch } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
}
/** EliteDataGH's requests per minute: its card in Data providers (dataRouting.providers.elitedata). */
async function setEliteRpm(n: number) {
  const cur = await call('GET', '/admin/settings', { token: root });
  const dr = cur.body.settings.dataRouting;
  const r = await call('PUT', '/admin/settings/dataRouting', { token: root, body: { ...dr, providers: { ...dr.providers, elitedata: { ...dr.providers.elitedata, maxPerMinute: n } } } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
}
/** Fresh provider guard: circuit closed, no failures, a full request budget. */
function resetGuard() {
  cloud.put('systemStatus/dataProvider', { open: false, consecutiveFailures: 0, minute: '', minuteCount: 0 });
}
/** Pretend the order's last provider request was `minutes` ago (and its backoff is over). */
function age(orderId: string, minutes = 16) {
  const past = new Date(Date.now() - minutes * 60_000).toISOString();
  cloud.put(`dataOrders/${orderId}`, { ...cloud.get(`dataOrders/${orderId}`)!, lastAttemptAt: past, nextRetryAt: past, providerCheckedAt: past, updatedAt: past });
}
// The older suites below run many orders in one minute: give them room.
// The protections themselves are tested in "Protecting the provider account".
await setPayments({ dataProviderMaxPerMinute: 120, dataCircuitThreshold: 20 });
await setEliteRpm(120);

let seq = 0;
const ikey = () => `data-${Date.now()}-${++seq}-xxxx`;
/** Gateway webhook; by default for exactly what the checkout was initialised with. */
const paidWebhook = (reference: string, amount: number = cloud.gatewayAmounts.get(reference) ?? 0, event = 'charge.success') => {
  const raw = JSON.stringify({ event, data: { reference, amount, currency: 'GHS', status: event === 'charge.success' ? 'success' : 'failed' } });
  return call('POST', '/webhooks/paystack', { raw, headers: { 'x-paystack-signature': createHmac('sha512', PAYSTACK_SECRET).update(raw).digest('hex') } });
};

const esi = await h.signUp('esi', 'esi@example.com', 'Esi Ventures');
const kojo = await h.signUp('kojo', 'kojo@example.com', 'Kojo Stores');

async function buy(token: string, bundleId = 'mtn_1gb', recipientNumber = '0241234567') {
  cloud.put('systemStatus/dataProvider', { ...(cloud.get('systemStatus/dataProvider') ?? {}), minute: '', minuteCount: 0 });
  const r = await call('POST', '/customer/data/orders', { token, headers: { 'Idempotency-Key': ikey() }, body: { bundleId, recipientNumber } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body as { order: { id: string; amountGhs: number }; checkoutUrl: string };
}

// =====================================================================
section('Network detection');
// =====================================================================

await step('Ghana numbers map to their network in any format; ported/unknown → null', async () => {
  assert.equal(detectGhanaNetwork('0241234567'), 'MTN');
  assert.equal(detectGhanaNetwork('+233 55 123 4567'), 'MTN');
  assert.equal(detectGhanaNetwork('233201234567'), 'Telecel');
  assert.equal(detectGhanaNetwork('0501234567'), 'Telecel');
  assert.equal(detectGhanaNetwork('0271234567'), 'AirtelTigo');
  assert.equal(detectGhanaNetwork('0571234567'), 'AirtelTigo');
  assert.equal(detectGhanaNetwork('0311234567'), null);
  assert.equal(detectGhanaNetwork('12345'), null);
  assert.equal(canonicalNetwork('Vodafone'), 'Telecel');
  assert.equal(canonicalNetwork('AT iShare'), 'AirtelTigo');
  assert.equal(mapProviderStatus('Completed'), 'delivered');
  assert.equal(mapProviderStatus('FAILED'), 'failed');
  assert.equal(mapProviderStatus('pending'), 'processing');
});

// =====================================================================
section('Catalogue');
// =====================================================================

await step('admin sync imports bundles hidden; customers see only what the operator puts on sale', async () => {
  const sync = await call('POST', '/admin/providers/data/sync', { token: root, body: {} });
  assert.equal(sync.status, 200, JSON.stringify(sync.body));
  let cat = await call('GET', '/customer/data/bundles', { token: esi });
  assert.equal(cat.body.bundles.length, 0, 'new bundles start hidden');
  for (const id of ['mtn_1gb', 'mtn_5gb', 'tel_2gb']) {
    await call('PUT', `/admin/providers/data/bundles/${id}/availability`, { token: root, body: { available: true } });
  }
  cat = await call('GET', '/customer/data/bundles', { token: esi });
  assert.equal(cat.status, 200);
  assert.deepEqual(cat.body.bundles.map((b: { id: string }) => b.id).sort(), ['mtn_1gb', 'mtn_5gb', 'tel_2gb']);
  assert.deepEqual(cat.body.networks.sort(), ['MTN', 'Telecel']);
  const raw = JSON.stringify(cat.body);
  assert.ok(!/providerCost|markup|elitedata/i.test(raw), 'no cost or provider name leaks');
  // The bundle list reports the provider's retail price (4.70); we pay
  // the published API price (4.10) and add the 10% default markup
  // (4.51, rounded up to the next 10 pesewas).
  assert.equal(cat.body.bundles.find((b: { id: string }) => b.id === 'mtn_1gb').sellPriceGhs, 4.6);
  const stored = cloud.get('dataBundles/mtn_1gb')!;
  assert.equal(stored.providerCostGhs, 4.1);
  assert.equal(stored.providerListedPriceGhs, 4.7);
  assert.equal(stored.guestPriceGhs, 4.7);
  assert.equal(cloud.get('dataBundles/tel_2gb')!.providerCostGhs, 8, 'unlisted bundles use the API price');
});

await step('a sync keeps the admin\'s prices and markup; a cost change re-prices with the bundle\'s own markup', async () => {
  await call('PATCH', '/admin/providers/data/bundles/tel_2gb', { token: root, body: { sellPriceGhs: 8.5 } });
  await call('POST', '/admin/providers/data/sync', { token: root, body: {} });
  assert.equal(cloud.get('dataBundles/tel_2gb')!.sellPriceGhs, 8.5, 'edited price kept');
  // Global markup applies to everything and is remembered for new bundles.
  const m = await call('PUT', '/admin/providers/data/markup', { token: root, body: { markupPercent: 15 } });
  assert.equal(m.status, 200, JSON.stringify(m.body));
  assert.equal(cloud.get('dataBundles/mtn_1gb')!.sellPriceGhs, 4.8);
  const list = await call('GET', '/admin/providers/data/bundles', { token: root });
  assert.equal(list.body.markupPercent, 15);
  cloud.dataProvider.bundles.push({ bundleId: 'mtn_10gb', network: 'MTN', size: '10GB', price: 47, label: 'MTN 10GB Data' });
  await call('POST', '/admin/providers/data/sync', { token: root, body: {} });
  assert.equal(cloud.get('dataBundles/mtn_10gb')!.providerCostGhs, 41);
  assert.equal(cloud.get('dataBundles/mtn_10gb')!.sellPriceGhs, 47.2, 'new bundle uses the saved markup');
  // Back to the 10% the rest of this suite expects.
  await call('PUT', '/admin/providers/data/markup', { token: root, body: { markupPercent: 10 } });
  await call('PATCH', '/admin/providers/data/bundles/tel_2gb', { token: root, body: { sellPriceGhs: 8.8 } });
  cloud.dataProvider.bundles.pop();
  assert.equal(cloud.get('dataBundles/mtn_1gb')!.sellPriceGhs, 4.6);
});

await step('the data provider appears on the Providers page with its wallet balance', async () => {
  const list = await call('GET', '/admin/providers', { token: root });
  const dp = list.body.providers.find((p: { id: string }) => p.id === 'data_gw_01');
  assert.ok(dp, JSON.stringify(list.body));
  assert.equal(dp.service, 'data');
  assert.ok(!('driver' in dp), 'driver stays server-side');
  const r = await call('POST', '/admin/providers/data_gw_01/refresh-balance', { token: root, body: {} });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.provider.mainBalanceGhs, 500);
});

// =====================================================================
section('Checkout');
// =====================================================================

await step('the customer sees the bundle price; only the gateway charge includes the service charge; a retry reuses it', async () => {
  const key = ikey();
  const body = { bundleId: 'mtn_1gb', recipientNumber: '024 123 4567' };
  const a = await call('POST', '/customer/data/orders', { token: esi, headers: { 'Idempotency-Key': key }, body });
  assert.equal(a.status, 201, JSON.stringify(a.body));
  assert.match(a.body.order.id, /^pjd_[a-f0-9]{24}$/);
  assert.equal(a.body.order.amountGhs, 4.6);
  assert.equal(cloud.gatewayAmounts.get(a.body.order.id), 469, 'GH₵4.60 + 2% = GH₵4.69 at the gateway');
  // The charge is never shown in our app: no field about it, and no amount
  // equal to the charged total. (Checking the raw text was flaky: the random
  // order ID and timestamps sometimes contain "469".)
  const shown = a.body.order as Record<string, unknown>;
  assert.ok(!Object.keys(shown).some((k) => /service|charge|gateway/i.test(k)), 'no service-charge field');
  assert.ok(!Object.values(shown).some((v) => v === 4.69 || v === 469 || v === '4.69' || v === '469'), 'no charged amount');
  assert.ok(a.body.accessCode, 'access code for the in-page payment window');
  assert.equal(a.body.order.recipientNumber, '233241234567');
  assert.equal(a.body.order.orderStatus, 'pending_payment');
  assert.ok(a.body.checkoutUrl.endsWith(a.body.order.id));
  const b = await call('POST', '/customer/data/orders', { token: esi, headers: { 'Idempotency-Key': key }, body });
  assert.equal(b.body.order.id, a.body.order.id);
  assert.equal(b.body.checkoutUrl, a.body.checkoutUrl);
  const c = await call('POST', '/customer/data/orders', { token: esi, headers: { 'Idempotency-Key': key }, body: { ...body, bundleId: 'mtn_5gb' } });
  assert.equal(c.status, 409, 'same key, different purchase');
});

await step('hidden bundles, bad numbers and missing keys are refused', async () => {
  const hidden = await call('POST', '/customer/data/orders', { token: esi, headers: { 'Idempotency-Key': ikey() }, body: { bundleId: 'at_3gb', recipientNumber: '0271234567' } });
  assert.equal(hidden.status, 409);
  const bad = await call('POST', '/customer/data/orders', { token: esi, headers: { 'Idempotency-Key': ikey() }, body: { bundleId: 'mtn_1gb', recipientNumber: '+44 20 7946 0958' } });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error.message, /Ghana mobile number/);
  const nokey = await call('POST', '/customer/data/orders', { token: esi, body: { bundleId: 'mtn_1gb', recipientNumber: '0241234567' } });
  assert.equal(nokey.status, 400);
});

await step('nothing is bought before payment; refresh on an unpaid order leaves it pending', async () => {
  const { order } = await buy(esi);
  const r = await call('POST', `/customer/data/orders/${order.id}/refresh`, { token: esi });
  assert.equal(r.body.order.orderStatus, 'pending_payment');
  assert.equal(cloud.dataProvider.purchases.length, 0);
});

// =====================================================================
section('Payment → delivery');
// =====================================================================

await step('payment webhook delivers the bundle once, even when the webhook repeats', async () => {
  cloud.dataProvider.mode = 'delivered';
  const { order } = await buy(esi, 'mtn_1gb', '0551234567');
  const before = cloud.dataProvider.purchases.length;
  const w1 = await paidWebhook(order.id);
  assert.equal(w1.status, 200);
  assert.equal(cloud.get(`dataOrders/${order.id}`)!.orderStatus, 'delivered');
  await paidWebhook(order.id);
  await call('POST', `/customer/data/orders/${order.id}/refresh`, { token: esi });
  assert.equal(cloud.dataProvider.purchases.length, before + 1, 'bought exactly once');
  const p = cloud.dataProvider.purchases.at(-1)!;
  assert.equal(p.recipientNumber, '0551234567');
  assert.equal(p.clientReference, order.id);
  const got = await call('GET', `/customer/data/orders/${order.id}`, { token: esi });
  assert.equal(got.body.order.orderStatus, 'delivered');
  assert.ok(got.body.order.paidAt && got.body.order.completedAt);
  const notes = cloud.list('notifications').filter((n) => n.id.endsWith(`data_delivered__${order.id}`));
  assert.equal(notes.length, 1);
});

await step('the return page confirms payment itself when the webhook is late', async () => {
  cloud.dataProvider.mode = 'processing';
  const { order } = await buy(esi);
  cloud.gatewayStatus.set(order.id, 'success');
  const r = await call('POST', `/customer/data/orders/${order.id}/refresh`, { token: esi });
  assert.equal(r.body.order.orderStatus, 'processing');
  assert.equal(r.body.order.paymentStatus, 'paid');
  // Provider finishes later; the 15-minute job picks it up.
  const prov = [...cloud.dataProvider.orders.entries()].find(([, o]) => o.clientReference === order.id)!;
  prov[1].status = 'Completed';
  cloud.put(`dataOrders/${order.id}`, { ...cloud.get(`dataOrders/${order.id}`)!, updatedAt: new Date(Date.now() - 10 * 60_000).toISOString() });
  const rec = await reconcileDataOrders(h.env);
  assert.ok(rec.delivered >= 1, JSON.stringify(rec));
  assert.equal(cloud.get(`dataOrders/${order.id}`)!.orderStatus, 'delivered');
});

await step('a wrong amount is never delivered — it is held for review', async () => {
  const { order } = await buy(esi);
  const before = cloud.dataProvider.purchases.length;
  await paidWebhook(order.id, 100);
  const o = cloud.get(`dataOrders/${order.id}`)!;
  assert.equal(o.needsReview, true);
  assert.notEqual(o.orderStatus, 'delivered');
  assert.equal(cloud.dataProvider.purchases.length, before);
});

await step('a failed charge marks the order unpaid with a clear message', async () => {
  const { order } = await buy(esi);
  await paidWebhook(order.id, undefined, 'charge.failed');
  const got = await call('GET', `/customer/data/orders/${order.id}`, { token: esi });
  assert.equal(got.body.order.paymentStatus, 'failed');
  assert.match(got.body.order.message, /Nothing was charged/);
});

// =====================================================================
section('Failures and refunds');
// =====================================================================

await step('provider wallet too low ("insufficient balance") → ON HOLD, not refunded; operator alerted; buyer told it is delayed', async () => {
  // Admin alert emails go to this address.
  const n = await call('GET', '/admin/settings', { token: root });
  await call('PUT', '/admin/settings/notifications', { token: root, body: { ...n.body.settings.notifications, adminAlertEmails: ['ops@profjero.example'] } });
  cloud.dataProvider.mode = 'reject';
  const { order } = await buy(esi);
  const refundsBefore = cloud.refunds.length;
  const emailsBefore = cloud.emails.length;
  await paidWebhook(order.id);
  const got = await call('GET', `/customer/data/orders/${order.id}`, { token: esi });
  assert.equal(got.body.order.orderStatus, 'on_hold');
  assert.match(got.body.order.message, /Delivery delayed. We'll deliver your bundle or refund you automatically by /);
  assert.ok(got.body.order.holdUntil);
  assert.ok(!/insufficient|wallet balance|elitedata/i.test(JSON.stringify(got.body)), 'provider wording stays internal');
  assert.equal(cloud.refunds.length, refundsBefore, 'no instant refund');
  const stored = cloud.get(`dataOrders/${order.id}`)!;
  assert.equal(stored.holdReason, 'provider_balance');
  const paidAt = new Date(String(stored.paymentConfirmedAt)).getTime();
  assert.equal(new Date(String(stored.holdUntil)).getTime(), paidAt + 24 * 3600_000, 'refund deadline = payment + 24 h');
  // Operator emailed with the details; the bell shows it; the buyer is told.
  const alert = cloud.emails.slice(emailsBefore).find((e) => /Data order on hold/.test(e.subject));
  assert.ok(alert, 'admin alert email');
  assert.match(alert!.text, new RegExp(order.id));
  assert.match(alert!.text, /MTN 1GB/);
  const bell = await call('GET', '/admin/alerts', { token: root });
  assert.ok(bell.body.alerts.some((a: { type: string }) => a.type === 'data_orders_held'));
  assert.ok(cloud.list('notifications').some((x) => x.id.endsWith(`data_held__${order.id}`)));
  // Logged.
  assert.ok(cloud.list('dataOrderEvents').some((e) => e.data.orderId === order.id && e.data.event === 'on_hold'));
  // Reports: neither profit nor refunded.
  const { resetProfitReportCache } = await import('../src/services/profitReport');
  resetProfitReportCache();
  const rep = await call('GET', '/admin/reports/profit?days=30', { token: root });
  assert.ok(rep.body.data.held >= 1);
});

await step('retry after the provider is fixed: delivered on a new attempt, bought exactly once more', async () => {
  const held = cloud.list('dataOrders').find((d) => d.data.orderStatus === 'on_hold' && d.data.holdReason === 'provider_balance')!;
  cloud.dataProvider.mode = 'delivered';
  // Never twice within 15 minutes of the last request.
  const tooSoon = await call('POST', `/admin/providers/data/orders/${held.id}/retry`, { token: root, body: {} });
  assert.equal(tooSoon.status, 409);
  assert.match(tooSoon.body.error.message, /less than 15 minutes/);
  age(held.id);
  const before = cloud.dataProvider.purchases.length;
  const r = await call('POST', `/admin/providers/data/orders/${held.id}/retry`, { token: root, body: {} });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.order.orderStatus, 'delivered');
  assert.equal(cloud.dataProvider.purchases.length, before + 1);
  assert.equal(cloud.dataProvider.purchases.at(-1)!.clientReference, `${held.id}-r2`, 'each attempt has its own reference');
  assert.equal(cloud.get(`dataOrders/${held.id}`)!.attempts, 2);
  // Delivered is final: it can't be refunded or retried again.
  assert.equal((await call('POST', `/admin/providers/data/orders/${held.id}/refund`, { token: root, body: {} })).status, 409);
  assert.equal((await call('POST', `/admin/providers/data/orders/${held.id}/retry`, { token: root, body: {} })).status, 409);
});

// New buyers: each account may start 10 checkouts a minute.// New buyers: each account may start 10 checkouts a minute.
const ama = await h.signUp('ama', 'ama@example.com', 'Ama Foods');
const yaw = await h.signUp('yaw', 'yaw@example.com', 'Yaw Electricals');

await step('provider answer lost (503 / network) → held for review, never refunded or re-bought blindly', async () => {
  for (const mode of ['http503', 'network'] as const) {
    cloud.dataProvider.mode = mode;
    const { order } = await buy(ama);
    const refundsBefore = cloud.refunds.length;
    await paidWebhook(order.id);
    const o = cloud.get(`dataOrders/${order.id}`)!;
    assert.equal(o.orderStatus, 'processing', mode);
    assert.equal(o.needsReview, true, mode);
    assert.equal(cloud.refunds.length, refundsBefore, `${mode}: no refund`);
    // A second webhook / refresh must not re-submit.
    cloud.dataProvider.mode = 'delivered';
    const purchases = cloud.dataProvider.purchases.length;
    await paidWebhook(order.id);
    await call('POST', `/customer/data/orders/${order.id}/refresh`, { token: ama });
    assert.equal(cloud.dataProvider.purchases.length, purchases, `${mode}: not re-bought`);
  }
});

await step('admins see orders needing review in the bell and can retry, mark delivered or refund', async () => {
  const alerts = await call('GET', '/admin/alerts', { token: root });
  const a = alerts.body.alerts.find((x: { type: string }) => x.type === 'data_orders_review');
  assert.ok(a, JSON.stringify(alerts.body.alerts.map((x: { type: string }) => x.type)));
  const list = await call('GET', '/admin/providers/data/orders?review=1', { token: root });
  assert.equal(list.status, 200, JSON.stringify(list.body));
  assert.ok(list.body.orders.length >= 2);
  const [first, second, third] = list.body.orders as Array<{ id: string; projectName: string; marginGhs: number; providerError: string }>;
  assert.ok(['Esi Ventures', 'Ama Foods'].includes(first.projectName), first.projectName);
  assert.ok(first.providerError);

  cloud.dataProvider.mode = 'delivered';
  age(first.id);
  const retried = await call('POST', `/admin/providers/data/orders/${first.id}/retry`, { token: root, body: {} });
  assert.equal(retried.body.order.orderStatus, 'delivered', JSON.stringify(retried.body));
  // "Mark delivered (customer confirmed)" is gone: delivery comes from the provider only.
  assert.equal((await call('POST', `/admin/providers/data/orders/${second.id}/mark-delivered`, { token: root, body: { note: 'Customer confirmed by phone' } })).status, 404);
  if (third) {
    const refunded = await call('POST', `/admin/providers/data/orders/${third.id}/refund`, { token: root, body: {} });
    assert.equal(refunded.body.order.orderStatus, 'refunded');
  }
  const again = await call('POST', `/admin/providers/data/orders/${first.id}/refund`, { token: root, body: {} });
  assert.equal(again.status, 409, 'a delivered order is not refunded from here');
});

await step('a refund the gateway refuses stays visible for review', async () => {
  cloud.dataProvider.mode = 'reject';
  const { order } = await buy(yaw);
  await paidWebhook(order.id);
  assert.equal(cloud.get(`dataOrders/${order.id}`)!.orderStatus, 'on_hold');
  cloud.refundMode = 'error';
  await call('POST', `/admin/providers/data/orders/${order.id}/refund`, { token: root, body: {} });
  const o = cloud.get(`dataOrders/${order.id}`)!;
  assert.equal(o.orderStatus, 'failed');
  assert.equal(o.needsReview, true);
  const got = await call('GET', `/customer/data/orders/${order.id}`, { token: yaw });
  assert.match(got.body.order.message, /refund is being processed/);
  cloud.refundMode = 'ok';
  const r = await call('POST', `/admin/providers/data/orders/${order.id}/refund`, { token: root, body: {} });
  assert.equal(r.body.order.orderStatus, 'refunded');
});

await step('an admin can record a refund made outside the platform, with a note and an audit entry', async () => {
  cloud.dataProvider.mode = 'reject';
  const { order } = await buy(yaw, 'mtn_1gb', '0241230001');
  await paidWebhook(order.id);
  cloud.refundMode = 'error';
  await call('POST', `/admin/providers/data/orders/${order.id}/refund`, { token: root, body: {} });
  cloud.refundMode = 'ok';
  assert.equal(cloud.get(`dataOrders/${order.id}`)!.orderStatus, 'failed');
  // A failed refund: one email to admins with order, phone and amount; a red alert; on the action list.
  const mail = cloud.emails.filter((e) => /Refund failed/.test(e.subject) && e.text.includes(order.id));
  assert.equal(mail.length, 1, 'one alert email');
  assert.match(mail[0].text, /024 123 0001|0241230001/);
  assert.match(mail[0].text, /GH₵\d+\.\d\d/);
  assert.match(mail[0].text, /Gateway reply:/);
  const alerts = await call('GET', '/admin/alerts', { token: root });
  const refundAlert = alerts.body.alerts.find((a: { type: string }) => a.type === 'data_refunds_failed');
  assert.ok(refundAlert, 'red alert shown');
  assert.equal(refundAlert.severity, 'error');
  const owed = await call('GET', '/admin/providers/data/orders?refunds=1', { token: root });
  assert.ok(owed.body.orders.some((o: { id: string }) => o.id === order.id));
  // Trying again while the gateway still refuses doesn't send a second email.
  cloud.refundMode = 'error';
  await call('POST', `/admin/providers/data/orders/${order.id}/refund`, { token: root, body: {} });
  cloud.refundMode = 'ok';
  assert.equal(cloud.emails.filter((e) => /Refund failed/.test(e.subject) && e.text.includes(order.id)).length, 1);
  const refundsBefore = cloud.refunds.length;
  // A note is required; viewers and support can't.
  assert.equal((await call('POST', `/admin/providers/data/orders/${order.id}/mark-refunded`, { token: root, body: {} })).status, 400);
  assert.equal((await call('POST', `/admin/providers/data/orders/${order.id}/mark-refunded`, { token: viewer, body: { note: 'x refunded' } })).status, 403);
  const r = await call('POST', `/admin/providers/data/orders/${order.id}/mark-refunded`, { token: root, body: { note: 'Refunded via Paystack dashboard, 22 Dec' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.order.orderStatus, 'refunded');
  assert.equal(r.body.order.refundMethod, 'manual');
  assert.equal(r.body.order.refundNote, 'Refunded via Paystack dashboard, 22 Dec');
  assert.equal(r.body.order.refundError, null);
  assert.equal(cloud.refunds.length, refundsBefore, 'nothing sent to the gateway');
  assert.ok(cloud.list('dataOrderEvents').some((e) => e.data.orderId === order.id && e.data.event === 'refunded_manually'));
  const audit = cloud.list('auditLogs').find((d) => d.data.action === 'Marked data order refunded manually' && d.data.targetId === order.id);
  assert.ok(audit, 'audited');
  assert.equal((audit!.data.details as { note: string }).note, 'Refunded via Paystack dashboard, 22 Dec');
  const got = await call('GET', `/customer/data/orders/${order.id}`, { token: yaw });
  assert.equal(got.body.order.orderStatus, 'refunded');
  const after = await call('GET', '/admin/providers/data/orders?refunds=1', { token: root });
  assert.ok(!after.body.orders.some((o: { id: string }) => o.id === order.id), 'off the action list');
  const alertsAfter = await call('GET', '/admin/alerts', { token: root });
  assert.ok(!alertsAfter.body.alerts.some((a: { type: string }) => a.type === 'data_refunds_failed'), 'alert cleared');
  // Not twice; never for an order the provider may still deliver.
  assert.equal((await call('POST', `/admin/providers/data/orders/${order.id}/mark-refunded`, { token: root, body: { note: 'again' } })).status, 409);
  cloud.dataProvider.mode = 'live';
  const { order: live } = await buy(yaw, 'mtn_1gb', '0241230002');
  await paidWebhook(live.id);
  const blocked = await call('POST', `/admin/providers/data/orders/${live.id}/mark-refunded`, { token: root, body: { note: 'refunded by MoMo' } });
  assert.equal(blocked.status, 409);
  assert.match(blocked.body.error.message, /may still deliver/);
  cloud.dataProvider.mode = 'processing';
});

await step('"Resolved: replaced manually": no money counted as refunded, shown as delivered; also corrects an order wrongly marked refunded; never for a gateway refund', async () => {
  const { resetProfitReportCache } = await import('../src/services/profitReport');
  const failedRefund = async (number: string) => {
    resetGuard();
    clearCheckoutLimits();
    cloud.dataProvider.mode = 'reject';
    const { order } = await buy(yaw, 'mtn_1gb', number);
    await paidWebhook(order.id);
    cloud.refundMode = 'error';
    await call('POST', `/admin/providers/data/orders/${order.id}/refund`, { token: root, body: {} });
    cloud.refundMode = 'ok';
    assert.equal(cloud.get(`dataOrders/${order.id}`)!.orderStatus, 'failed');
    return order;
  };
  resetProfitReportCache();
  const before = (await call('GET', '/admin/reports/profit?days=30', { token: root })).body.data;
  const refundsBefore = cloud.refunds.length;

  // 1. Straight from "Refunds needing action".
  const a = await failedRefund('0241230011');
  assert.equal((await call('POST', `/admin/providers/data/orders/${a.id}/mark-replaced`, { token: root, body: {} })).status, 400);
  assert.equal((await call('POST', `/admin/providers/data/orders/${a.id}/mark-replaced`, { token: viewer, body: { note: 'sent from our line' } })).status, 403);
  const r = await call('POST', `/admin/providers/data/orders/${a.id}/mark-replaced`, { token: root, body: { note: 'Sent 1GB from our own line, 22 Dec', costGhs: 4.2 } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.order.orderStatus, 'delivered');
  assert.equal(r.body.order.resolution, 'replaced_manually');
  assert.equal(r.body.order.refundError, null);
  assert.equal(r.body.order.costGhs, 4.2);
  const owed = await call('GET', '/admin/providers/data/orders?refunds=1', { token: root });
  assert.ok(!owed.body.orders.some((o: { id: string }) => o.id === a.id), 'off the action list');
  assert.ok(cloud.list('auditLogs').some((d) => d.data.action === 'Resolved data order: replaced manually (no refund)' && d.data.targetId === a.id), 'audited');
  assert.ok(cloud.list('dataOrderEvents').some((e) => e.data.orderId === a.id && e.data.event === 'replaced_manually'));
  assert.equal((await call('GET', `/customer/data/orders/${a.id}`, { token: yaw })).body.order.orderStatus, 'delivered');

  // 2. Correct an order already marked "refunded manually" (as for the two real orders).
  const b = await failedRefund('0241230012');
  await call('POST', `/admin/providers/data/orders/${b.id}/mark-refunded`, { token: root, body: { note: 'Refunded' } });
  assert.equal(cloud.get(`dataOrders/${b.id}`)!.orderStatus, 'refunded');
  const fix = await call('POST', `/admin/providers/data/orders/${b.id}/mark-replaced`, { token: root, body: { note: 'Actually replaced the data, not refunded' } });
  assert.equal(fix.status, 200, JSON.stringify(fix.body));
  assert.equal(fix.body.order.orderStatus, 'delivered');
  assert.equal(fix.body.order.refundedAt, null);
  assert.equal(fix.body.order.refundMethod, null);
  assert.match(String(cloud.list('dataOrderEvents').find((e) => e.data.orderId === b.id && e.data.event === 'replaced_manually')!.data.detail), /Corrected from/);
  // Repeating changes nothing.
  assert.equal((await call('POST', `/admin/providers/data/orders/${b.id}/mark-replaced`, { token: root, body: { note: 'again' } })).status, 200);
  assert.equal(cloud.refunds.length, refundsBefore, 'nothing sent to the gateway');

  // Reports: both count as delivered, none as refunded.
  resetProfitReportCache();
  const after = (await call('GET', '/admin/reports/profit?days=30', { token: root })).body.data;
  assert.equal(after.delivered - before.delivered, 2);
  assert.equal(after.refunded - before.refunded, 0);

  // 3. Never for an order refunded through the gateway, or one a provider may still deliver.
  const c = await failedRefund('0241230013');
  await call('POST', `/admin/providers/data/orders/${c.id}/refund`, { token: root, body: {} });
  assert.equal(cloud.get(`dataOrders/${c.id}`)!.refundMethod ?? 'gateway', 'gateway');
  const gw = await call('POST', `/admin/providers/data/orders/${c.id}/mark-replaced`, { token: root, body: { note: 'replaced' } });
  assert.equal(gw.status, 409);
  assert.match(gw.body.error.message, /payment gateway/);
  clearCheckoutLimits();
  cloud.dataProvider.mode = 'live';
  const { order: live } = await buy(yaw, 'mtn_1gb', '0241230014');
  await paidWebhook(live.id);
  assert.equal((await call('POST', `/admin/providers/data/orders/${live.id}/mark-replaced`, { token: root, body: { note: 'replaced' } })).status, 409);
  cloud.dataProvider.mode = 'processing';
});

// =====================================================================
section('Live provider replies and automatic status');
// =====================================================================

const efua = await h.signUp('efua', 'efua@example.com', 'Efua Fashion');
const providerWebhook = (body: unknown, token: string | null = WEBHOOK_SECRET) =>
  call('POST', `/webhooks/elitedata${token === null ? '' : `?token=${encodeURIComponent(token)}`}`, { raw: JSON.stringify(body) });

await step('the live reply (numeric id, missing fields) is accepted: the order is pending, not "outcome unknown"', async () => {
  cloud.dataProvider.mode = 'live';
  const { order } = await buy(efua, 'mtn_1gb', '0241112222');
  await paidWebhook(order.id);
  const o = cloud.get(`dataOrders/${order.id}`)!;
  assert.equal(o.orderStatus, 'processing');
  assert.equal(o.needsReview, false, String(o.providerError));
  assert.equal(o.providerError, null);
  assert.match(String(o.providerOrderId), /^\d+$/, 'numeric id stored as text');
  const got = await call('GET', `/customer/data/orders/${order.id}`, { token: efua });
  assert.equal(got.body.order.paymentStatus, 'paid');
  assert.equal(got.body.order.message, null, 'no alarming message while pending');
});

await step('provider webhook: a delivered event is confirmed with the provider and applied', async () => {
  const { order } = await buy(efua, 'mtn_1gb', '0241113333');
  await paidWebhook(order.id);
  const pid = String(cloud.get(`dataOrders/${order.id}`)!.providerOrderId);
  cloud.dataProvider.orders.get(pid)!.status = 'DELIVERED';
  const w = await providerWebhook({ orderId: Number(pid), apiReference: 'API-XYZ', phone: '0241113333', network: 'MTN', size: '1GB', status: 'DELIVERED', price: 4.1, date: new Date().toISOString() });
  assert.equal(w.status, 200, JSON.stringify(w.body));
  assert.equal(w.body.orderStatus, 'delivered');
  assert.equal(cloud.get(`dataOrders/${order.id}`)!.orderStatus, 'delivered');
});

await step('provider webhook: forged or unconfirmed failures never trigger a refund', async () => {
  const { order } = await buy(efua, 'mtn_1gb', '0241114444');
  await paidWebhook(order.id);
  const pid = String(cloud.get(`dataOrders/${order.id}`)!.providerOrderId);
  const refundsBefore = cloud.refunds.length;
  assert.equal((await providerWebhook({ orderId: Number(pid), status: 'REJECTED' }, null)).status, 401, 'no token');
  assert.equal((await providerWebhook({ orderId: Number(pid), status: 'REJECTED' }, 'wrong')).status, 401, 'wrong token');
  // Valid token, but the provider's own API still says PROCESSING.
  const w = await providerWebhook({ orderId: Number(pid), status: 'REJECTED' });
  assert.equal(w.status, 200);
  assert.equal(cloud.refunds.length, refundsBefore, 'not refunded on the webhook alone');
  assert.equal(cloud.get(`dataOrders/${order.id}`)!.orderStatus, 'processing');
  // When the provider's API confirms the rejection, it is final: refunded at once.
  cloud.dataProvider.orders.get(pid)!.status = 'REJECTED';
  age(order.id);
  await providerWebhook({ orderId: Number(pid), status: 'REJECTED' });
  assert.equal(cloud.get(`dataOrders/${order.id}`)!.orderStatus, 'refunded');
  assert.deepEqual(cloud.refunds.slice(refundsBefore), [order.id]);
  const unknown = await providerWebhook({ orderId: 1, status: 'DELIVERED' });
  assert.equal(unknown.status, 200);
  assert.equal(unknown.body.matched, false);
  assert.equal((await call('POST', '/webhooks/elitedata?token=' + WEBHOOK_SECRET, { raw: 'not json' })).status, 400);
});

await step('a lost reply is found on the provider by our reference and cleared automatically (no double purchase)', async () => {
  cloud.dataProvider.mode = 'lostReply';
  const { order } = await buy(efua, 'mtn_1gb', '0241115555');
  await paidWebhook(order.id);
  let o = cloud.get(`dataOrders/${order.id}`)!;
  assert.equal(o.needsReview, true);
  assert.equal(o.providerOrderId, null);
  const purchases = cloud.dataProvider.purchases.length;
  // Retry from admin must not buy again: the provider already has it.
  cloud.dataProvider.mode = 'live';
  age(order.id);
  const retry = await call('POST', `/admin/providers/data/orders/${order.id}/retry`, { token: root, body: {} });
  assert.equal(retry.status, 409, JSON.stringify(retry.body));
  assert.equal(cloud.dataProvider.purchases.length, purchases, 'not bought twice');
  o = cloud.get(`dataOrders/${order.id}`)!;
  assert.equal(o.needsReview, false, 'cleared once the provider confirmed it has the order');
  assert.ok(o.providerOrderId);
  // The 15-minute job then follows it to delivery.
  cloud.dataProvider.orders.get(String(o.providerOrderId))!.status = 'Delivered';
  cloud.put(`dataOrders/${order.id}`, { ...o, updatedAt: new Date(Date.now() - 10 * 60_000).toISOString() });
  await reconcileDataOrders(h.env);
  assert.equal(cloud.get(`dataOrders/${order.id}`)!.orderStatus, 'delivered');
});

await step('provider wallet empty (402) → on hold; auto-retried once the balance covers it', async () => {
  cloud.dataProvider.mode = 'noFunds';
  const { order } = await buy(efua, 'mtn_1gb', '0241116666');
  await paidWebhook(order.id);
  assert.equal(cloud.get(`dataOrders/${order.id}`)!.orderStatus, 'on_hold');
  assert.equal(cloud.get(`dataOrders/${order.id}`)!.holdReason, 'provider_balance');
  const list = await call('GET', '/admin/providers/data/orders?status=on_hold', { token: root });
  const row = list.body.orders.find((x: { id: string }) => x.id === order.id);
  assert.match(row.issue, /Provider wallet too low\. Next try \d\d:\d\d\. Auto-refund in \d+h \d+m/);
  // Provider topped up (the fake balance is GH₵500): the job retries it.
  cloud.dataProvider.mode = 'live';
  const { processHeldOrders } = await import('../src/services/dataOrders');
  // Backoff: not before 15 minutes.
  assert.equal((await processHeldOrders(h.env)).retried, 0);
  assert.equal(cloud.get(`dataOrders/${order.id}`)!.orderStatus, 'on_hold');
  age(order.id);
  const r = await processHeldOrders(h.env);
  assert.ok(r.retried >= 1, JSON.stringify(r));
  assert.equal(cloud.get(`dataOrders/${order.id}`)!.orderStatus, 'processing', 'with the provider again');
  cloud.dataProvider.mode = 'processing';
});

await step('a rejection confirmed by the provider is final: refunded, never sent again, the number blocked for 24 h', async () => {
  cloud.dataProvider.mode = 'live';
  const { order } = await buy(efua, 'mtn_1gb', '0241117777');
  await paidWebhook(order.id);
  const pid = String(cloud.get(`dataOrders/${order.id}`)!.providerOrderId);
  cloud.dataProvider.orders.get(pid)!.status = 'REJECTED';
  age(order.id);
  await reconcileDataOrders(h.env);
  const o = cloud.get(`dataOrders/${order.id}`)!;
  assert.equal(o.orderStatus, 'refunded');
  assert.ok(o.rejectedAt);
  const before = cloud.dataProvider.purchases.length;
  age(order.id, 120);
  const r = await call('POST', `/admin/providers/data/orders/${order.id}/retry`, { token: root, body: {} });
  assert.equal(r.status, 409);
  assert.equal(cloud.dataProvider.purchases.length, before, 'never re-sent');
  const again = await call('POST', '/customer/data/orders', { token: yaw, headers: { 'Idempotency-Key': ikey() }, body: { bundleId: 'mtn_1gb', recipientNumber: '0241117777' } });
  assert.equal(again.status, 409, 'no new checkout to a number rejected in the last 24 h');
  assert.match(again.body.error.message, /rejected this number in the last 24 hours/);
  cloud.dataProvider.mode = 'processing';
});

await step('held orders are refunded automatically when the hold time runs out (and the buyer is told)', async () => {
  cloud.dataProvider.mode = 'reject';
  const { order } = await buy(efua, 'mtn_1gb', '0241118888');
  await paidWebhook(order.id);
  assert.equal(cloud.get(`dataOrders/${order.id}`)!.orderStatus, 'on_hold');
  const { processHeldOrders } = await import('../src/services/dataOrders');
  // Not yet due: nothing happens (the retry backoff hasn't passed).
  const refundsBefore = cloud.refunds.length;
  await processHeldOrders(h.env);
  assert.equal(cloud.get(`dataOrders/${order.id}`)!.orderStatus, 'on_hold');
  // 24 h later.
  cloud.put(`dataOrders/${order.id}`, { ...cloud.get(`dataOrders/${order.id}`)!, holdUntil: new Date(Date.now() - 60_000).toISOString() });
  const r = await processHeldOrders(h.env);
  assert.ok(r.refunded >= 1, JSON.stringify(r));
  assert.equal(cloud.get(`dataOrders/${order.id}`)!.orderStatus, 'refunded');
  assert.deepEqual(cloud.refunds.slice(refundsBefore), [order.id]);
  const got = await call('GET', `/customer/data/orders/${order.id}`, { token: efua });
  assert.match(got.body.order.message, /refunded in full/);
  // The hold window is a setting.
  const st = await call('GET', '/admin/settings', { token: root });
  assert.equal(st.body.settings.payments.dataHoldHours, 24);
  cloud.dataProvider.mode = 'processing';
});

await step('bulk retry / refund on the held queue; a refund and a retry racing never both win', async () => {
  cloud.dataProvider.mode = 'reject';
  const a = await buy(efua, 'mtn_1gb', '0241119901');
  const b = await buy(efua, 'mtn_1gb', '0241119902');
  const c2 = await buy(efua, 'mtn_1gb', '0241119903');
  for (const x of [a, b, c2]) await paidWebhook(x.order.id);
  for (const x of [a, b, c2]) age(x.order.id);
  cloud.dataProvider.mode = 'delivered';
  const bulkRetry = await call('POST', '/admin/providers/data/orders/bulk', { token: root, body: { action: 'retry', ids: [a.order.id] } });
  assert.equal(bulkRetry.body.done, 1, JSON.stringify(bulkRetry.body));
  assert.equal(cloud.get(`dataOrders/${a.order.id}`)!.orderStatus, 'delivered');
  const bulkRefund = await call('POST', '/admin/providers/data/orders/bulk', { token: root, body: { action: 'refund', ids: [b.order.id, a.order.id] } });
  assert.equal(bulkRefund.body.done, 1, 'the delivered one is refused');
  assert.equal(cloud.get(`dataOrders/${b.order.id}`)!.orderStatus, 'refunded');
  assert.equal(cloud.get(`dataOrders/${a.order.id}`)!.orderStatus, 'delivered');
  // Race on the third: retry and refund at the same moment.
  const refundsBefore = cloud.refunds.length;
  const purchasesBefore = cloud.dataProvider.purchases.length;
  await Promise.all([
    call('POST', `/admin/providers/data/orders/${c2.order.id}/retry`, { token: root, body: {} }),
    call('POST', `/admin/providers/data/orders/${c2.order.id}/refund`, { token: root, body: {} }),
  ]);
  const fin = cloud.get(`dataOrders/${c2.order.id}`)!;
  const refunded = cloud.refunds.length - refundsBefore;
  const bought = cloud.dataProvider.purchases.length - purchasesBefore;
  assert.ok(!(fin.orderStatus === 'delivered' && refunded > 0), 'never both delivered and refunded');
  assert.ok(refunded + bought <= 1 || (fin.needsReview === true), `refunded=${refunded} bought=${bought} status=${fin.orderStatus}`);
  // Viewers/support can't act; bad input refused.
  assert.equal((await call('POST', '/admin/providers/data/orders/bulk', { token: viewer, body: { action: 'refund', ids: [c2.order.id] } })).status, 403);
  assert.equal((await call('POST', '/admin/providers/data/orders/bulk', { token: root, body: { action: 'nuke', ids: [c2.order.id] } })).status, 400);
  cloud.dataProvider.mode = 'processing';
});

// =====================================================================
section('Real profit');
// =====================================================================

await step('profit = price + 2% − 1.98% gateway fee − (API price + 3% top-up fee)', async () => {
  assert.equal(gatewayAmountPesewas(460, 2), 469);
  const p = dataProfit({ priceGhs: 4.6, providerCostGhs: 4.1 });
  assert.equal(p.chargedGhs, 4.69);
  assert.equal(p.gatewayFeeGhs, 0.09);
  assert.equal(p.totalCostGhs, 4.22);
  assert.equal(p.profitGhs, 0.37);
  const list = await call('GET', '/admin/providers/data/bundles', { token: root });
  const b = list.body.bundles.find((x: { id: string }) => x.id === 'mtn_1gb');
  assert.equal(b.profitGhs, 0.37);
  assert.equal(list.body.fees.gatewayFeePercent, 1.98);
  const orders = await call('GET', '/admin/providers/data/orders?status=delivered', { token: root });
  const d = orders.body.orders.find((x: { amountGhs: number; chargedGhs: number }) => x.chargedGhs === 4.69);
  assert.ok(d, 'delivered order with the service charge');
  assert.equal(d.profitGhs, 0.37);
  const cat = await call('GET', '/public/data/bundles', {});
  assert.ok(!/profit|fee|charge|cost/i.test(JSON.stringify(cat.body.bundles)), 'customers never see fees or costs');
});

// =====================================================================
section('Buying without an account');
// =====================================================================

const guestBuy = (body: Record<string, unknown>, key = ikey(), ip = '10.9.0.1') =>
  call('POST', '/public/data/orders', { headers: { 'Idempotency-Key': key, 'CF-Connecting-IP': ip }, body });

await step('a guest can see bundles and buy without signing in; email is optional', async () => {
  cloud.dataProvider.mode = 'live';
  const cat = await call('GET', '/public/data/bundles', {});
  assert.equal(cat.status, 200);
  assert.ok(cat.body.bundles.length >= 3);
  const a = await guestBuy({ bundleId: 'mtn_1gb', recipientNumber: '0249990001' });
  assert.equal(a.status, 201, JSON.stringify(a.body));
  assert.equal(a.body.order.amountGhs, 4.6);
  assert.equal(cloud.gatewayAmounts.get(a.body.order.id), 469);
  const stored = cloud.get(`dataOrders/${a.body.order.id}`)!;
  assert.equal(stored.guest, true);
  assert.equal(stored.projectId, 'guest');
  assert.equal(stored.customerEmail, null);
  await paidWebhook(a.body.order.id);
  const got = await call('GET', `/public/data/orders/${a.body.order.id}`, {});
  assert.equal(got.status, 200);
  assert.equal(got.body.order.orderStatus, 'processing');
  // With an email, the delivery email goes to it.
  const b = await guestBuy({ bundleId: 'mtn_1gb', recipientNumber: '0249990002', email: 'Kwame@Example.com' });
  assert.equal(b.status, 201, JSON.stringify(b.body));
  assert.equal(cloud.get(`dataOrders/${b.body.order.id}`)!.customerEmail, 'kwame@example.com');
  await paidWebhook(b.body.order.id);
  const pid = String(cloud.get(`dataOrders/${b.body.order.id}`)!.providerOrderId);
  cloud.dataProvider.orders.get(pid)!.status = 'DELIVERED';
  // An open order page polls often: the provider is asked at most every 2 minutes per order.
  const asked = cloud.dataProvider.requests.length;
  for (let i = 0; i < 4; i++) await call('POST', `/public/data/orders/${b.body.order.id}/refresh`, {});
  assert.equal(cloud.dataProvider.requests.length, asked, 'no provider request within 2 minutes of the last check');
  age(b.body.order.id, 3);
  const r = await call('POST', `/public/data/orders/${b.body.order.id}/refresh`, {});
  assert.equal(r.body.order.orderStatus, 'delivered');
  assert.ok(cloud.emails.some((e) => (Array.isArray(e.to) ? e.to : [e.to]).includes('kwame@example.com') && /delivered/i.test(e.subject)));
  const bad = await guestBuy({ bundleId: 'mtn_1gb', recipientNumber: '0249990003', email: 'not-an-email' });
  assert.equal(bad.status, 400);
});

await step('sign-up: paid guest data orders bought with that email join the new account; other emails and unpaid orders stay guest', async () => {
  cloud.dataProvider.mode = 'live';
  const paid = await guestBuy({ bundleId: 'mtn_1gb', recipientNumber: '0249990011', email: 'abena@example.com' }, ikey(), '10.9.0.11');
  assert.equal(paid.status, 201, JSON.stringify(paid.body));
  await paidWebhook(paid.body.order.id);
  const unpaid = await guestBuy({ bundleId: 'mtn_1gb', recipientNumber: '0249990012', email: 'abena@example.com' }, ikey(), '10.9.0.12');
  const other = await guestBuy({ bundleId: 'mtn_1gb', recipientNumber: '0249990013', email: 'yaw@example.com' }, ikey(), '10.9.0.13');
  await paidWebhook(other.body.order.id);
  const token = await h.signUp('abena', 'abena@example.com', 'Abena Shop');
  const mine = await call('GET', '/customer/data/orders', { token });
  assert.deepEqual(mine.body.orders.map((o: { id: string }) => o.id), [paid.body.order.id]);
  const linked = cloud.get(`dataOrders/${paid.body.order.id}`)!;
  assert.ok(linked.linkedFromGuestAt);
  assert.equal(linked.paymentStatus, 'paid', 'payment record unchanged');
  assert.equal(cloud.get(`dataOrders/${unpaid.body.order.id}`)!.projectId, 'guest');
  assert.equal(cloud.get(`dataOrders/${other.body.order.id}`)!.projectId, 'guest');
});

await step('guests track orders by order ID or phone number — paid orders only, nothing private', async () => {
  const byPhone = await call('GET', '/public/data/track?q=024%20999%200002', { headers: { 'CF-Connecting-IP': '10.9.0.2' } });
  assert.equal(byPhone.status, 200, JSON.stringify(byPhone.body));
  assert.equal(byPhone.body.orders.length, 1);
  assert.equal(byPhone.body.orders[0].orderStatus, 'delivered');
  const raw = JSON.stringify(byPhone.body);
  assert.ok(!/email|kwame|provider|cost|charge|checkout|accessCode/i.test(raw), raw);
  const id = byPhone.body.orders[0].id;
  const byId = await call('GET', `/public/data/track?q=${id.toUpperCase()}`, { headers: { 'CF-Connecting-IP': '10.9.0.2' } });
  assert.equal(byId.body.orders[0].id, id);
  // An unpaid checkout to a number isn't listed.
  await guestBuy({ bundleId: 'mtn_1gb', recipientNumber: '0249990004' });
  assert.equal((await call('GET', '/public/data/track?q=0249990004', {})).body.orders.length, 0);
  assert.equal((await call('GET', '/public/data/track?q=hello', {})).status, 400);
  assert.equal((await call('GET', '/public/data/orders/pjd_nothere', {})).status, 404);
  assert.equal((await call('GET', '/public/data/orders/..%2Fcustomers%2Fx', {})).status, 404);
});

await step('guest orders stay out of signed-in accounts; admins see them as Guest', async () => {
  const mine = await call('GET', '/customer/data/orders', { token: efua });
  assert.ok(mine.body.orders.every((o: { recipientNumber: string }) => !o.recipientNumber.startsWith('23324999')));
  const all = await call('GET', '/admin/providers/data/orders', { token: root });
  const g = all.body.orders.find((o: { recipientNumber: string }) => o.recipientNumber === '233249990002');
  assert.equal(g.projectName, 'Guest');
  assert.equal(g.accessCode, undefined, 'checkout secrets are not sent to the admin UI');
});

await step('guest checkouts are rate-limited per device and need an Idempotency-Key', async () => {
  assert.equal((await call('POST', '/public/data/orders', { body: { bundleId: 'mtn_1gb', recipientNumber: '0241234567' } })).status, 400);
  const statuses: number[] = [];
  for (let i = 0; i < 10; i++) statuses.push((await guestBuy({ bundleId: 'mtn_1gb', recipientNumber: `02470000${10 + i}` }, ikey(), '10.9.9.9')).status);
  assert.ok(statuses.includes(429), statuses.join(','));
  // The same key is a replay, not a new checkout.
  const key = ikey();
  const a = await guestBuy({ bundleId: 'mtn_1gb', recipientNumber: '0247000099' }, key, '10.9.9.10');
  const b = await guestBuy({ bundleId: 'mtn_1gb', recipientNumber: '0247000099' }, key, '10.9.9.10');
  assert.equal(a.body.order.id, b.body.order.id);
  cloud.dataProvider.mode = 'processing';
});

// =====================================================================
section('Access control');
// =====================================================================

await step('customers only see their own orders; viewers cannot act', async () => {
  const mine = await call('GET', '/customer/data/orders', { token: esi });
  assert.ok(mine.body.orders.length > 5);
  const id = mine.body.orders[0].id;
  assert.equal((await call('GET', `/customer/data/orders/${id}`, { token: kojo })).status, 404);
  assert.equal((await call('POST', `/customer/data/orders/${id}/refresh`, { token: kojo })).status, 404);
  assert.equal((await call('GET', '/customer/data/orders', { token: kojo })).body.orders.length, 0);
  assert.equal((await call('GET', '/customer/data/orders/..%2Fwallets%2Fx', { token: esi })).status, 404);
  assert.equal((await call('GET', '/admin/providers/data/orders', { token: viewer })).status, 200);
  assert.equal((await call('POST', `/admin/providers/data/orders/${id}/refund`, { token: viewer, body: {} })).status, 403);
  assert.equal((await call('GET', '/customer/data/orders', {})).status, 401);
});

await step('paused checkout blocks new orders with the operator message', async () => {
  await call('PUT', '/admin/settings/payments', { token: root, body: { customerTopupsEnabled: false, topupsDisabledMessage: 'Back at 6pm.' } });
  const r = await call('POST', '/customer/data/orders', { token: kojo, headers: { 'Idempotency-Key': ikey() }, body: { bundleId: 'mtn_1gb', recipientNumber: '0241234567' } });
  assert.equal(r.status, 503);
  assert.match(r.body.error.message, /Back at 6pm/);
  const cat = await call('GET', '/customer/data/bundles', { token: esi });
  assert.equal(cat.body.checkoutEnabled, false);
  await call('PUT', '/admin/settings/payments', { token: root, body: { customerTopupsEnabled: true, topupsDisabledMessage: null } });
});

await step('the dashboard overview covers every service in one request', async () => {
  const o = await call('GET', '/customer/overview?days=30', { token: esi });
  assert.equal(o.status, 200, JSON.stringify(o.body));
  assert.equal(o.body.series.length, 30);
  assert.ok(o.body.services.data.delivered >= 2);
  assert.ok(o.body.services.data.spentGhs > 0);
  assert.equal(o.body.services.data.spentGhs, o.body.totals.spentGhs, 'no SMS top-ups for this customer');
  assert.ok(o.body.activity.some((a: { service: string }) => a.service === 'data'));
  assert.ok(o.body.series.reduce((s: number, d: { dataGhs: number }) => s + d.dataGhs, 0) > 0);
  assert.ok(!/providerCost|elitedata/i.test(JSON.stringify(o.body)));
  const empty = await call('GET', '/customer/overview?days=7', { token: kojo });
  assert.equal(empty.body.totals.spentGhs, 0);
  assert.equal(empty.body.series.length, 7);
  assert.ok(empty.body.attention.some((a: { id: string }) => a.id === 'no_sender'));
});

await step('the data bundle report counts every delivered order with its real profit, and refunds cost the gateway fee', async () => {
  const { resetProfitReportCache } = await import('../src/services/profitReport');
  resetProfitReportCache();
  const r = await call('GET', '/admin/reports/profit?days=30', { token: root });
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200));
  const all = cloud.list('dataOrders').map((d) => d.data);
  const delivered = all.filter((o) => o.orderStatus === 'delivered' && o.paymentStatus === 'paid');
  assert.equal(r.body.data.delivered, delivered.length);
  const fees = r.body.fees;
  let expected = 0;
  for (const o of delivered) {
    const price = Number(o.amountPesewas) / 100;
    expected += dataProfit({ priceGhs: price, providerCostGhs: Number(o.actualCostGhs ?? o.routedCostGhs ?? o.providerCostGhs), chargedPesewas: Number(o.chargePesewas ?? o.amountPesewas), fees }).profitGhs;
  }
  const lost = all.filter((o) => o.paymentStatus === 'paid' && (o.orderStatus === 'refunded' || o.orderStatus === 'failed'))
    .reduce((s, o) => s + (Number(o.chargePesewas ?? o.amountPesewas) / 100) * fees.gatewayFeePercent / 100, 0);
  assert.ok(Math.abs(r.body.data.profitGhs - (expected - lost)) <= 0.02, `${r.body.data.profitGhs} vs ${expected - lost}`);
  assert.ok(r.body.data.refundLossGhs > 0);
  assert.ok(r.body.data.byNetwork.some((n: { network: string }) => n.network === 'MTN'));
});

// =====================================================================
section('Protecting the provider account');
// =====================================================================

const { processHeldOrders: runHeld } = await import('../src/services/dataOrders');
const kofi = await h.signUp('kofi', 'kofi@example.com', 'Kofi Traders');
const abena = await h.signUp('abena', 'abena@example.com', 'Abena Shop');
const buyers = [kofi, abena, esi, kojo, ama, yaw];
let buyerTurn = 0;
/** Each account may start 10 checkouts a minute: this section runs many in one minute. */
function clearCheckoutLimits() {
  for (const d of cloud.list('rateLimits')) if (String(d.data.key).startsWith('dataorder:')) cloud.put(`rateLimits/${d.id}`, { ...d.data, count: 0 });
}
/** Buy + pay; spreads orders over accounts. */
async function paidOrder(number: string) {
  clearCheckoutLimits();
  const { order } = await buy(buyers[buyerTurn++ % buyers.length], 'mtn_1gb', number);
  await paidWebhook(order.id);
  return order.id;
}
const purchasesTo = (number: string) => cloud.dataProvider.purchases.filter((p) => p.recipientNumber === number).length;
await setEliteRpm(20);
await setPayments({ dataProviderMaxPerMinute: 20, dataCircuitThreshold: 3, dataMaxRetries: 3, dataAutoRetryOnBalance: true });

await step('a rejected number is final: refunded at once with the reason, sent exactly once, never retried', async () => {
  resetGuard();
  cloud.dataProvider.mode = 'rejectNumber';
  const refundsBefore = cloud.refunds.length;
  const id = await paidOrder('0551000001');
  const o = cloud.get(`dataOrders/${id}`)!;
  assert.equal(o.orderStatus, 'refunded');
  assert.deepEqual(cloud.refunds.slice(refundsBefore), [id]);
  assert.equal(purchasesTo('0551000001'), 0, 'refused requests are not recorded as purchases by the fake');
  const sent = cloud.list('providerCalls').filter((c) => c.data.orderId === id && c.data.kind === 'purchase');
  assert.equal(sent.length, 1, 'one purchase request');
  assert.equal(sent[0].data.outcome, 'rejected');
  // Customer sees a plain reason; admin sees the provider's words.
  const got = await call('GET', `/customer/data/orders/${id}`, { token: kofi });
  assert.match(got.body.order.message, /not valid/);
  assert.match(got.body.order.message, /refunded in full/);
  const admin = await call('GET', '/admin/providers/data/orders?status=refunded', { token: root });
  assert.match(admin.body.orders.find((x: { id: string }) => x.id === id).providerError, /Invalid recipient number/);
  // Never again: not manually, not by the cron.
  age(id, 120);
  cloud.dataProvider.mode = 'delivered';
  assert.equal((await call('POST', `/admin/providers/data/orders/${id}/retry`, { token: root, body: {} })).status, 409);
  await runHeld(h.env);
  assert.equal(cloud.list('providerCalls').filter((c) => c.data.orderId === id && c.data.kind === 'purchase').length, 1);
  // "Not eligible" gets its own wording.
  cloud.dataProvider.mode = 'notEligible';
  const id2 = await paidOrder('0551000002');
  const got2 = await call('GET', `/public/data/orders/${id2}`, {});
  assert.equal(got2.body.order.orderStatus, 'refunded');
  assert.match(got2.body.order.message, /not eligible/);
});

await step('a number rejected in the last 24 h gets no new order (customer, guest) and no request', async () => {
  resetGuard();
  const r = await call('POST', '/customer/data/orders', { token: abena, headers: { 'Idempotency-Key': ikey() }, body: { bundleId: 'mtn_1gb', recipientNumber: '0551000001' } });
  assert.equal(r.status, 409);
  const g = await guestBuy({ bundleId: 'mtn_1gb', recipientNumber: '055 100 0001' }, ikey(), '10.9.7.1');
  assert.equal(g.status, 409);
  // An order paid before the rejection is refunded without asking the provider.
  cloud.dataProvider.mode = 'noFunds';
  const held = await paidOrder('0551000003');
  assert.equal(cloud.get(`dataOrders/${held}`)!.orderStatus, 'on_hold');
  cloud.put('dataRejectedNumbers/233551000003', { number: '233551000003', reason: 'Invalid recipient number', rejectedAt: new Date().toISOString(), orderId: 'x' });
  age(held);
  cloud.dataProvider.mode = 'delivered';
  const before = cloud.dataProvider.requests.filter((x) => x.startsWith('POST')).length;
  await runHeld(h.env);
  assert.equal(cloud.dataProvider.requests.filter((x) => x.startsWith('POST')).length, before, 'not retried to a rejected number');
  const manual = await call('POST', `/admin/providers/data/orders/${held}/retry`, { token: root, body: {} });
  assert.equal(manual.status, 409);
  assert.match(manual.body.error.message, /rejected .* in the last 24 hours/);
  // After 24 h the block lifts.
  cloud.put('dataRejectedNumbers/233551000003', { ...cloud.get('dataRejectedNumbers/233551000003')!, rejectedAt: new Date(Date.now() - 25 * 3600_000).toISOString() });
  await runHeld(h.env);
  assert.equal(cloud.get(`dataOrders/${held}`)!.orderStatus, 'delivered');
});

await step('older holds that were rejections (delivery_failed / provider_refused) are refunded, never retried', async () => {
  resetGuard();
  cloud.dataProvider.mode = 'noFunds';
  const a = await paidOrder('0551000004');
  const b = await paidOrder('0551000005');
  const c3 = await paidOrder('0551000006');
  cloud.put(`dataOrders/${a}`, { ...cloud.get(`dataOrders/${a}`)!, holdReason: 'provider_refused', holdDetail: 'Provider refused: Invalid number' });
  cloud.put(`dataOrders/${b}`, { ...cloud.get(`dataOrders/${b}`)!, holdReason: 'provider_refused', holdDetail: 'Provider account problem (API key or suspended account).' });
  cloud.put(`dataOrders/${c3}`, { ...cloud.get(`dataOrders/${c3}`)!, holdReason: 'provider_balance' });
  for (const x of [a, b, c3]) age(x);
  cloud.dataProvider.mode = 'delivered';
  const asked = cloud.dataProvider.requests.length;
  // Auto-retry off: the old rejection is still refunded; nothing is sent.
  await setPayments({ dataAutoRetryOnBalance: false });
  await runHeld(h.env);
  assert.equal(cloud.get(`dataOrders/${a}`)!.orderStatus, 'refunded');
  assert.equal(cloud.get(`dataOrders/${b}`)!.orderStatus, 'on_hold', 'account problems are temporary');
  assert.equal(cloud.get(`dataOrders/${c3}`)!.orderStatus, 'on_hold');
  assert.equal(cloud.dataProvider.requests.length, asked, 'no request at all with auto-retry off');
  await setPayments({ dataAutoRetryOnBalance: true });
  await runHeld(h.env);
  assert.equal(cloud.get(`dataOrders/${b}`)!.orderStatus, 'delivered');
  assert.equal(cloud.get(`dataOrders/${c3}`)!.orderStatus, 'delivered');
});

await step('temporary failures: at most 3 retries, 15 min → 1 h → 3 h apart, never twice in 15 min; then refunded', async () => {
  resetGuard();
  cloud.dataProvider.mode = 'noFunds';
  const id = await paidOrder('0551000007');
  const gapMin = () => Math.round((new Date(String(cloud.get(`dataOrders/${id}`)!.nextRetryAt)).getTime() - Date.now()) / 60_000);
  assert.equal(gapMin(), 15);
  const sent = () => cloud.list('providerCalls').filter((c) => c.data.orderId === id && c.data.kind === 'purchase').length;
  // Due only after the backoff.
  await runHeld(h.env);
  assert.equal(sent(), 1);
  for (const [n, expectGap] of [[2, 60], [3, 180], [4, 180]] as const) {
    // Manual retry inside 15 minutes is refused too.
    assert.equal((await call('POST', `/admin/providers/data/orders/${id}/retry`, { token: root, body: {} })).status, 409);
    age(id);
    await runHeld(h.env);
    assert.equal(sent(), n, `attempt ${n}`);
    if (n < 4) assert.equal(gapMin(), expectGap, `gap before retry ${n}`);
  }
  // 1 + 3 retries sent: no more requests; refunded.
  age(id);
  const refundsBefore = cloud.refunds.length;
  await runHeld(h.env);
  assert.equal(sent(), 4);
  assert.equal(cloud.get(`dataOrders/${id}`)!.orderStatus, 'refunded');
  assert.deepEqual(cloud.refunds.slice(refundsBefore), [id]);
  assert.match(String(cloud.get(`dataOrders/${id}`)!.providerError), /after 3 retries/);
});

await step('global limit: no more than N provider requests a minute; the rest wait quietly and go out next minute', async () => {
  resetGuard();
  await setEliteRpm(2);
  cloud.dataProvider.mode = 'processing';
  const emailsBefore = cloud.emails.length;
  // buy() refills the budget, so pay three orders after creating them.
  const ids: string[] = [];
  clearCheckoutLimits();
  for (const n of ['0551000011', '0551000012', '0551000013']) {
    const { order } = await buy(buyers[buyerTurn++ % buyers.length], 'mtn_1gb', n);
    ids.push(order.id);
  }
  resetGuard();
  for (const id of ids) await paidWebhook(id);
  const statuses = ids.map((id) => cloud.get(`dataOrders/${id}`)!.orderStatus);
  assert.deepEqual(statuses, ['processing', 'processing', 'on_hold']);
  assert.equal(cloud.get(`dataOrders/${ids[2]}`)!.holdReason, 'provider_busy');
  assert.equal(cloud.list('providerCalls').filter((c) => ids.includes(String(c.data.orderId)) && c.data.kind === 'purchase').length, 2);
  assert.ok(!cloud.emails.slice(emailsBefore).some((e) => /on hold|delayed/i.test(e.subject)), 'a minute\'s wait alerts nobody');
  assert.ok(!cloud.list('notifications').some((x) => x.id.endsWith(`data_held__${ids[2]}`)));
  // Next minute.
  resetGuard();
  cloud.put(`dataOrders/${ids[2]}`, { ...cloud.get(`dataOrders/${ids[2]}`)!, nextRetryAt: new Date(Date.now() - 1000).toISOString() });
  await runHeld(h.env);
  assert.equal(cloud.get(`dataOrders/${ids[2]}`)!.orderStatus, 'processing');
  await setEliteRpm(20);
});

await step('circuit breaker: 3 rejections in a row stop every request, pause sales, alert the admin; resume restarts', async () => {
  resetGuard();
  clearCheckoutLimits();
  // Checkout started before the trouble; paid while requests are stopped (below).
  const { order } = await buy(abena, 'mtn_1gb', '0551000025');
  cloud.dataProvider.mode = 'rejectNumber';
  const emailsBefore = cloud.emails.length;
  for (const n of ['0551000021', '0551000022', '0551000023']) await paidOrder(n);
  const st = await call('GET', '/admin/providers/data/provider/status', { token: root });
  assert.equal(st.body.guard.open, true, JSON.stringify(st.body));
  assert.match(st.body.guard.openReason, /3 orders in a row/);
  assert.ok(cloud.emails.slice(emailsBefore).some((e) => /Data provider requests stopped/.test(e.subject)), 'admin emailed');
  const bell = await call('GET', '/admin/alerts', { token: root });
  assert.ok(bell.body.alerts.some((a: { type: string; severity: string }) => a.type === 'data_provider_paused' && a.severity === 'error'));
  // Sales paused for everyone.
  const cat = await call('GET', '/public/data/bundles', {});
  assert.equal(cat.body.checkoutEnabled, false);
  assert.equal(cat.body.checkoutMessage, 'Data purchases are temporarily paused. Please try again later.');
  const blocked = await guestBuy({ bundleId: 'mtn_1gb', recipientNumber: '0551000024' }, ikey(), '10.9.7.2');
  assert.equal(blocked.status, 503);
  assert.match(blocked.body.error.message, /Data purchases are temporarily paused/);
  // An order paid just before waits on hold; nothing is sent while stopped.
  cloud.dataProvider.mode = 'delivered';
  const asked = cloud.dataProvider.requests.length;
  await paidWebhook(order.id);
  assert.equal(cloud.get(`dataOrders/${order.id}`)!.orderStatus, 'on_hold');
  assert.equal(cloud.get(`dataOrders/${order.id}`)!.holdReason, 'provider_paused');
  age(order.id);
  await reconcileDataOrders(h.env);
  await runHeld(h.env);
  const manual = await call('POST', `/admin/providers/data/orders/${order.id}/retry`, { token: root, body: {} });
  assert.equal(manual.status, 503);
  assert.equal(cloud.dataProvider.requests.length, asked, 'no provider request at all while stopped');
  // Only admins resume.
  assert.equal((await call('POST', '/admin/providers/data/provider/resume', { token: viewer, body: {} })).status, 403);
  const resumed = await call('POST', '/admin/providers/data/provider/resume', { token: root, body: {} });
  assert.equal(resumed.body.guard.open, false);
  assert.equal(resumed.body.guard.consecutiveFailures, 0);
  assert.equal((await call('GET', '/public/data/bundles', {})).body.checkoutEnabled, true);
  await runHeld(h.env);
  assert.equal(cloud.get(`dataOrders/${order.id}`)!.orderStatus, 'delivered');
});

await step('an account problem (403) or a rate-limit reply (429) stops requests at once', async () => {
  for (const mode of ['locked', 'throttled'] as const) {
    resetGuard();
    cloud.dataProvider.mode = mode;
    const id = await paidOrder(mode === 'locked' ? '0551000031' : '0551000032');
    const o = cloud.get(`dataOrders/${id}`)!;
    assert.equal(o.orderStatus, 'on_hold', mode);
    assert.equal(o.holdReason, 'provider_paused', mode);
    assert.equal(cloud.get('systemStatus/dataProvider')!.open, true, `${mode}: stopped after one reply`);
    assert.ok(!cloud.get('dataRejectedNumbers/' + o.recipientNumber), `${mode}: the number is not blamed`);
  }
  // A locked account stops requests even when only status checks are running.
  resetGuard();
  cloud.dataProvider.mode = 'live';
  const pending = await paidOrder('0551000033');
  cloud.dataProvider.mode = 'locked';
  age(pending);
  await reconcileDataOrders(h.env);
  assert.equal(cloud.get('systemStatus/dataProvider')!.open, true, 'a 403 on a status check stops requests');
  const asked = cloud.dataProvider.requests.length;
  age(pending);
  await reconcileDataOrders(h.env);
  assert.equal(cloud.dataProvider.requests.length, asked, 'nothing more is sent');
  cloud.dataProvider.mode = 'processing';
  // An admin can also stop requests by hand.
  resetGuard();
  const paused = await call('POST', '/admin/providers/data/provider/pause', { token: root, body: {} });
  assert.equal(paused.body.guard.open, true);
  await call('POST', '/admin/providers/data/provider/resume', { token: root, body: {} });
});

await step('admin switch pauses data sales: customers see "Data purchases are temporarily paused"', async () => {
  resetGuard();
  assert.equal((await call('PUT', '/admin/providers/data/sales', { token: viewer, body: { paused: true } })).status, 403);
  const on = await call('PUT', '/admin/providers/data/sales', { token: root, body: { paused: true } });
  assert.equal(on.status, 200, JSON.stringify(on.body));
  assert.equal(on.body.sales.paused, true);
  for (const path of ['/public/data/bundles']) {
    const cat = await call('GET', path, {});
    assert.equal(cat.body.checkoutEnabled, false);
    assert.match(cat.body.checkoutMessage, /Data purchases are temporarily paused/);
  }
  const cust = await call('GET', '/customer/data/bundles', { token: abena });
  assert.equal(cust.body.checkoutEnabled, false);
  const r = await call('POST', '/customer/data/orders', { token: abena, headers: { 'Idempotency-Key': ikey() }, body: { bundleId: 'mtn_1gb', recipientNumber: '0241234567' } });
  assert.equal(r.status, 503);
  assert.match(r.body.error.message, /Data purchases are temporarily paused/);
  const g = await guestBuy({ bundleId: 'mtn_1gb', recipientNumber: '0551000041' }, ikey(), '10.9.7.3');
  assert.equal(g.status, 503);
  // A custom message, then back on.
  await call('PUT', '/admin/providers/data/sales', { token: root, body: { paused: true, message: 'Data is paused until 6pm.' } });
  assert.equal((await call('GET', '/public/data/bundles', {})).body.checkoutMessage, 'Data is paused until 6pm.');
  const off = await call('PUT', '/admin/providers/data/sales', { token: root, body: { paused: false } });
  assert.equal(off.body.sales.paused, false);
  assert.equal((await call('GET', '/public/data/bundles', {})).body.checkoutEnabled, true);
  // SMS top-ups are unaffected by the data switch.
  assert.equal((await call('GET', '/admin/settings', { token: root })).body.settings.payments.customerTopupsEnabled, true);
});

await step('every provider request is logged; admins see who, what, the reply and why', async () => {
  const act = await call('GET', '/admin/providers/data/provider/activity?hours=24', { token: root });
  assert.equal(act.status, 200, JSON.stringify(act.body));
  assert.ok(act.body.logged.total > 0);
  assert.ok(act.body.logged.byKind.purchase > 0);
  const row = act.body.logged.calls.find((c: { kind: string; outcome: string }) => c.kind === 'purchase' && c.outcome === 'rejected');
  assert.ok(row.orderId && row.recipient && row.trigger, JSON.stringify(row));
  assert.ok(act.body.reconstructed.orders.some((o: { autoRetries: number }) => o.autoRetries > 0));
  assert.equal((await call('GET', '/admin/providers/data/provider/activity', { token: kofi })).status, 403);
  assert.equal((await call('GET', '/admin/providers/data/provider/activity', {})).status, 401);
  // The diagnostic copy only answers while its one-off secret exists.
  assert.equal((await call('GET', '/webhooks/diag/data-activity', {})).status, 404);
});

await step('night-time notice: window and wording come from Settings → Payments; the browser shows it only inside the hours', async () => {
  const { isInNightWindow } = await import('@profjero/shared');
  const at = (hhmm: string) => new Date(`2026-12-23T${hhmm}:00Z`);
  assert.equal(isInNightWindow('22:00', '06:00', at('23:30')), true);
  assert.equal(isInNightWindow('22:00', '06:00', at('03:00')), true);
  assert.equal(isInNightWindow('22:00', '06:00', at('06:00')), false, 'ends at 06:00');
  assert.equal(isInNightWindow('22:00', '06:00', at('12:00')), false);
  assert.equal(isInNightWindow('01:00', '05:00', at('04:59')), true, 'a window inside one day');
  assert.equal(isInNightWindow('22:00', '22:00', at('22:30')), false, 'empty window');

  clearPublicMemo();
  let pub = await call('GET', '/public/data/bundles');
  assert.deepEqual(pub.body.nightNotice, { message: 'Orders placed late at night may be delivered in the morning.', start: '22:00', end: '06:00' });
  const signedIn = await call('GET', '/customer/data/bundles', { token: ama });
  assert.deepEqual(signedIn.body.nightNotice, pub.body.nightNotice);

  await setPayments({ dataNightNoticeStart: '21:30', dataNightNoticeEnd: '07:00', dataNightNoticeMessage: 'Late orders arrive after 7am.' });
  clearPublicMemo();
  pub = await call('GET', '/public/data/bundles');
  assert.deepEqual(pub.body.nightNotice, { message: 'Late orders arrive after 7am.', start: '21:30', end: '07:00' });

  const cur = await call('GET', '/admin/settings', { token: root });
  const bad = await call('PUT', '/admin/settings/payments', { token: root, body: { ...cur.body.settings.payments, dataNightNoticeStart: '25:00' } });
  assert.equal(bad.status, 400, 'invalid time refused');
  const viewerTry = await call('PUT', '/admin/settings/payments', { token: viewer, body: { ...cur.body.settings.payments, dataNightNoticeMessage: 'x' } });
  assert.equal(viewerTry.status, 403);

  await setPayments({ dataNightNoticeEnabled: false });
  clearPublicMemo();
  pub = await call('GET', '/public/data/bundles');
  assert.equal(pub.body.nightNotice, null, 'switched off');
  await setPayments({ dataNightNoticeEnabled: true, dataNightNoticeStart: '22:00', dataNightNoticeEnd: '06:00', dataNightNoticeMessage: 'Orders placed late at night may be delivered in the morning.' });
  clearPublicMemo();
});

await step('payment confirmation stays at or under 35 requests in the worst cases (account refused → on hold; number rejected → refunded); admin alerts go out from the next minute job', async () => {
  const { resetSettingsCache } = await import('../src/services/settings');
  const n = await call('GET', '/admin/settings', { token: root });
  await call('PUT', '/admin/settings/notifications', { token: root, body: { ...n.body.settings.notifications, adminAlertEmails: ['ops@profjero.example', 'owner@profjero.example'], emailOnIncidents: true, emailOnDataOrderHeld: true } });
  for (const [mode, number, want] of [['locked', '0551000091', 'on_hold'], ['rejectNumber', '0551000092', 'refunded']] as const) {
    resetGuard();
    cloud.dataProvider.mode = 'live';
    clearCheckoutLimits();
    const { order } = await buy(buyers[buyerTurn++ % buyers.length], 'mtn_1gb', number);
    cloud.dataProvider.mode = mode;
    resetSettingsCache(); // a cold isolate reads settings too
    const emails = cloud.emails.length;
    const raw = JSON.stringify({ event: 'charge.success', data: { reference: order.id, amount: cloud.gatewayAmounts.get(order.id) ?? 0, currency: 'GHS', status: 'success' } });
    const w = await call('POST', '/webhooks/paystack', { raw, headers: { 'x-paystack-signature': createHmac('sha512', PAYSTACK_SECRET).update(raw).digest('hex') } });
    const used = Number(w.headers.get('x-subrequests'));
    assert.ok(used > 0 && used <= 35, `${mode}: payment confirmation used ${used} requests`);
    assert.equal(cloud.get(`dataOrders/${order.id}`)!.orderStatus, want, mode);
    const events = cloud.list('dataOrderEvents').filter((e) => e.data.orderId === order.id).map((e) => String(e.data.event));
    assert.ok(events.includes(want === 'on_hold' ? 'on_hold' : 'rejected'), `${mode}: ${events.join(',')}`);
    if (mode === 'locked') assert.ok(cloud.emails.slice(emails).filter((e) => /^Admin alert/.test(e.subject)).length >= 2, 'one alert per admin address');
    assert.equal(cloud.list('adminOutbox').length, 0);
  }
  cloud.dataProvider.mode = 'live';
  resetGuard();
  await call('PUT', '/admin/settings/notifications', { token: root, body: { ...n.body.settings.notifications } });
});

await step('admin dashboard overview: every service with sales, orders and success rate; profit only for finance roles; today/7/30/90; wallets and recent activity; well inside the request budget', async () => {
  const { resetProfitReportCache } = await import('../src/services/profitReport');
  resetProfitReportCache();
  const r = await call('GET', '/admin/dashboard/overview?range=30', { token: root });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const used = Number(r.headers.get('x-subrequests'));
  assert.ok(used > 0 && used <= 30, `overview used ${used} requests`);
  const ov = r.body;
  assert.equal(ov.range, '30');
  assert.equal(ov.profitVisible, true);
  assert.deepEqual(ov.services.map((s: { id: string }) => s.id), ['sms', 'data', 'checkers']);
  const data = ov.services.find((s: { id: string }) => s.id === 'data');
  assert.ok(data.orders > 0 && data.succeeded > 0, JSON.stringify(data));
  assert.ok(data.salesGhs > 0 && typeof data.profitGhs === 'number');
  assert.ok(data.successRate > 0 && data.successRate <= 1);
  assert.equal(ov.totals.salesGhs, Math.round(ov.services.reduce((n: number, s: { salesGhs: number }) => n + s.salesGhs, 0) * 100) / 100);
  assert.ok(ov.series.length >= 30 && 'dataGhs' in ov.series[0]);
  // Wallets: SMS, the three data providers and the checker supplier, from saved balances.
  for (const id of ['ordermart', 'dataplug', 'elitedata', 'idatagh']) assert.ok(ov.wallets.some((w: { id: string }) => w.id === id), id);
  // Recent activity mixes services, newest first, with no phone numbers.
  assert.ok(ov.recent.some((i: { kind: string }) => i.kind === 'data'));
  const times = ov.recent.map((i: { at: string }) => i.at);
  assert.deepEqual(times, [...times].sort().reverse());
  // Whole phone numbers only: a random order ID can contain a run of digits.
  assert.doesNotMatch(JSON.stringify(ov.recent), /(?<![0-9a-zA-Z])0\d{9}(?![0-9a-zA-Z])/);
  // Viewers see everything but profit.
  const v = await call('GET', '/admin/dashboard/overview?range=7', { token: viewer });
  assert.equal(v.status, 200);
  assert.equal(v.body.profitVisible, false);
  assert.ok(v.body.services.every((s: { profitGhs: unknown }) => s.profitGhs === null));
  assert.equal(v.body.totals.profitGhs, null);
  // Today starts at midnight; an unknown range falls back to 7 days.
  const today = await call('GET', '/admin/dashboard/overview?range=today', { token: root });
  assert.equal(today.body.from.slice(11), '00:00:00.000Z');
  // Unknown ranges fall back to this year (the default).
  assert.equal((await call('GET', '/admin/dashboard/overview?range=9999', { token: root })).body.range, 'year');
  assert.equal((await call('GET', '/admin/dashboard/overview')).status, 401);
});

await step('EliteDataGH card shows the stored key only as its length and last 4 characters', async () => {
  const ov = await call('GET', '/admin/providers/data/routing/providers', { token: root });
  const ed = ov.body.providers.find((p: { id: string }) => p.id === 'elitedata');
  assert.equal(ed.keyInfo.length, 'ed_test'.length);
  assert.equal(ed.keyInfo.last4, '', 'short keys show no characters');
  assert.equal(ed.keyInfo.bearerPrefix, false);
  assert.equal(ed.keyInfo.baseHost, 'elitedatagh.com');
  assert.ok(!JSON.stringify(ov.body).includes('ed_test'), 'the key itself is never returned');
  const { keyFingerprint } = await import('../src/routers/adminDataProviders');
  const fake = 'Bearer ' + 'x'.repeat(60) + 'wxyz\n';
  const k = keyFingerprint(fake)!;
  assert.equal(k.last4, 'wxyz');
  assert.equal(k.bearerPrefix, true);
  assert.equal(k.lineBreak, true);
  assert.equal(keyFingerprint('abcdefghijkl1234')!.last4, '1234');
  assert.equal(keyFingerprint('abcdefghijkl1234')!.spaces, false);
});

await step('orders marked delivered by hand before the action was removed: the action is gone, their history stays, the provider is still asked, a later failure only raises an alert', async () => {
  resetGuard();
  cloud.dataProvider.mode = 'live';
  clearCheckoutLimits();
  const { order } = await buy(buyers[buyerTurn++ % buyers.length], 'mtn_1gb', '0551000081');
  await paidWebhook(order.id);
  assert.equal(cloud.get(`dataOrders/${order.id}`)!.orderStatus, 'processing');
  assert.equal((await call('POST', `/admin/providers/data/orders/${order.id}/mark-delivered`, { token: root, body: { note: 'Customer confirmed on WhatsApp' } })).status, 404);
  // An order marked by hand earlier (as stored by the old action).
  const markManual = (id: string) => cloud.put(`dataOrders/${id}`, {
    ...cloud.get(`dataOrders/${id}`)!, orderStatus: 'delivered', deliveredAt: new Date().toISOString(),
    providerConfirmPending: true, manualDelivery: { note: 'Customer confirmed on WhatsApp at 15:31', by: 'admin:root', at: new Date().toISOString() },
  });
  markManual(order.id);
  const o = cloud.get(`dataOrders/${order.id}`)!;

  // Later the provider reports a failure: the order stays delivered, an operator is alerted.
  const emails = cloud.emails.length;
  const pid = String(o.providerOrderId);
  cloud.dataProvider.orders.get(pid)!.status = 'REJECTED';
  const w = await call('POST', `/webhooks/elitedata?token=${encodeURIComponent(WEBHOOK_SECRET)}`, { raw: JSON.stringify({ orderId: Number(pid), apiReference: order.id, status: 'REJECTED' }) });
  assert.equal(w.status, 200, JSON.stringify(w.body));
  const after = cloud.get(`dataOrders/${order.id}`)!;
  assert.equal(after.orderStatus, 'delivered', 'never changed by the late report');
  assert.equal(after.deliveryDisputeOpen, true);
  assert.match(String((after.manualDelivery as { note: string }).note), /WhatsApp/, 'history kept');
  const bell = await call('GET', '/admin/alerts', { token: root });
  assert.ok(bell.body.alerts.some((a: { type: string }) => a.type === 'data_delivery_disputed'));
  assert.ok(cloud.emails.slice(emails).some((e) => /provider reports/.test(e.subject)), 'admin emailed');
  assert.equal((await call('POST', `/admin/providers/data/orders/${order.id}/resolve-dispute`, { token: root, body: { note: 'Customer confirmed data works; no refund needed' } })).status, 200);
  assert.equal(cloud.get(`dataOrders/${order.id}`)!.deliveryDisputeOpen, false);

  // Another one: the watch list picks up the provider's confirmation.
  clearCheckoutLimits();
  const { order: two } = await buy(buyers[buyerTurn++ % buyers.length], 'mtn_1gb', '0551000082');
  await paidWebhook(two.id);
  markManual(two.id);
  cloud.dataProvider.orders.get(String(cloud.get(`dataOrders/${two.id}`)!.providerOrderId))!.status = 'DELIVERED';
  const { checkManualDeliveries } = await import('../src/services/dataOrders');
  await checkManualDeliveries(h.env);
  const t = cloud.get(`dataOrders/${two.id}`)!;
  assert.equal(t.providerConfirmPending, false);
  assert.ok(t.providerConfirmedAt);
});

await step("the customer's own check confirms a payment straight from the gateway: only their own order, reports 'payment started', delivered once even racing the webhook", async () => {
  resetGuard();
  clearCheckoutLimits();
  const { order } = await buy(kofi, 'mtn_1gb', '0241112299');
  // Paying has started on the phone but isn't confirmed yet.
  cloud.gatewayStatus.set(order.id, 'ongoing');
  const pending = await call('POST', `/customer/data/orders/${order.id}/refresh`, { token: kofi });
  assert.equal(pending.status, 200, JSON.stringify(pending.body));
  assert.equal(pending.body.order.orderStatus, 'pending_payment');
  assert.equal(pending.body.gatewayStatus, 'ongoing');
  // Someone else's order: not found, nothing verified for them.
  assert.equal((await call('POST', `/customer/data/orders/${order.id}/refresh`, { token: abena })).status, 404);
  // Confirmed: the customer's check and the gateway's webhook arrive together.
  cloud.gatewayStatus.set(order.id, 'success');
  const before = purchasesTo('0241112299');
  const [a, b] = await Promise.all([call('POST', `/customer/data/orders/${order.id}/refresh`, { token: kofi }), paidWebhook(order.id)]);
  assert.equal(a.status, 200, JSON.stringify(a.body));
  assert.equal(b.status, 200, JSON.stringify(b.body));
  assert.equal(a.body.gatewayStatus, null);
  assert.notEqual(cloud.get(`dataOrders/${order.id}`)!.orderStatus, 'pending_payment');
  assert.equal(cloud.get(`dataOrders/${order.id}`)!.paymentStatus, 'paid');
  assert.equal(purchasesTo('0241112299') - before, 1, 'bought from the provider exactly once');
  // Checking again changes nothing and buys nothing.
  await call('POST', `/customer/data/orders/${order.id}/refresh`, { token: kofi });
  assert.equal(purchasesTo('0241112299') - before, 1);
});

section('Paystack webhook answers at once');

const signedPaid = (reference: string) => {
  const raw = JSON.stringify({ event: 'charge.success', data: { reference, amount: cloud.gatewayAmounts.get(reference) ?? 0, currency: 'GHS', status: 'success' } });
  return { raw, headers: { 'x-paystack-signature': createHmac('sha512', PAYSTACK_SECRET).update(raw).digest('hex') } };
};

await step('the webhook replies 200 before doing the work, then delivers in the background; the stored body is dropped once done', async () => {
  resetGuard();
  clearCheckoutLimits();
  cloud.dataProvider.mode = 'delivered';
  const { order } = await buy(kojo, 'mtn_1gb', '0241117711');
  const before = purchasesTo('0241117711');
  const logged: string[] = [];
  const realLog = console.log;
  console.log = (...args: unknown[]) => { logged.push(args.map(String).join(' ')); realLog(...args); };
  const r = await call('POST', '/webhooks/paystack', { ...signedPaid(order.id), noWait: true });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true, reference: order.id, queued: true });
  // Replied: the event is recorded; the order is still being handled.
  const ev = cloud.get(`paystackEvents/charge.success__${order.id}`)!;
  assert.ok(ev.raw && ev.receivedAt);
  await drainBackground();
  console.log = realLog;
  assert.equal(cloud.get(`dataOrders/${order.id}`)!.orderStatus, 'delivered');
  assert.equal(purchasesTo('0241117711') - before, 1);
  // One summary line: reply time, total time, requests used by the whole run.
  const line = logged.find((l) => l.startsWith(`[paystack webhook] done reference=${order.id}`));
  assert.ok(line, 'summary line logged');
  const m = /replied_ms=(\d+) total_ms=(\d+) requests=(\d+)\/50 outcome=ok$/.exec(line!);
  assert.ok(m, line);
  assert.ok(Number(m![1]) <= Number(m![2]));
  assert.ok(Number(m![3]) > 0 && Number(m![3]) <= 35, line);
  const done = cloud.get(`paystackEvents/charge.success__${order.id}`)!;
  assert.equal(done.pending, false);
  assert.equal(done.raw, null);
  // A rejected signature is still refused before anything is recorded.
  const bad = signedPaid(order.id);
  const forged = await call('POST', '/webhooks/paystack', { raw: bad.raw.replace('"GHS"', '"USD"'), headers: bad.headers });
  assert.equal(forged.status, 401);
});

await step('work that never finished after the reply is picked up by the every-minute job, once, and Paystack repeats change nothing', async () => {
  resetGuard();
  clearCheckoutLimits();
  const { order } = await buy(ama, 'mtn_1gb', '0241117722');
  const before = purchasesTo('0241117722');
  // As if the run stopped right after replying: recorded, never processed.
  const { raw } = signedPaid(order.id);
  cloud.put(`paystackEvents/charge.success__${order.id}`, { event: 'charge.success', reference: order.id, raw, pending: true, receivedAt: new Date(Date.now() - 5 * 60_000).toISOString() });
  assert.equal(await processStrandedPaystackEvents(h.env), 1);
  assert.equal(cloud.get(`dataOrders/${order.id}`)!.orderStatus, 'delivered');
  assert.equal(cloud.get(`paystackEvents/charge.success__${order.id}`)!.pending, false);
  // Nothing left: the next run does nothing.
  assert.equal(await processStrandedPaystackEvents(h.env), 0);
  // Paystack sends it twice more at once: still one purchase.
  await Promise.all([call('POST', '/webhooks/paystack', signedPaid(order.id)), call('POST', '/webhooks/paystack', signedPaid(order.id))]);
  assert.equal(purchasesTo('0241117722') - before, 1, 'bought exactly once');
});

await step('a recent recorded event is left alone (its background work may still be running)', async () => {
  clearCheckoutLimits();
  const { order } = await buy(yaw, 'mtn_1gb', '0241117733');
  cloud.put(`paystackEvents/charge.success__${order.id}`, { event: 'charge.success', reference: order.id, raw: signedPaid(order.id).raw, pending: true, receivedAt: new Date().toISOString() });
  assert.equal(await processStrandedPaystackEvents(h.env), 0);
  assert.equal(cloud.get(`dataOrders/${order.id}`)!.orderStatus, 'pending_payment');
  cloud.put(`paystackEvents/charge.success__${order.id}`, { ...cloud.get(`paystackEvents/charge.success__${order.id}`)!, pending: false });
});

section('A fresh start each year');

await step('this year by month: same totals as the live report, 12 months, the dashboard and customers default to it', async () => {
  const { resetProfitReportCache } = await import('../src/services/profitReport');
  resetProfitReportCache();
  const y = new Date().getUTCFullYear();
  const year = await call('GET', `/admin/reports/profit?year=${y}`, { token: root });
  assert.equal(year.status, 200, JSON.stringify(year.body).slice(0, 200));
  assert.equal(year.body.granularity, 'month');
  assert.equal(year.body.series.length, 12);
  assert.equal(year.body.from, `${y}-01-01T00:00:00.000Z`);
  // Everything in these tests happened this year, so it matches the last 365 days.
  const live = (await call('GET', '/admin/reports/profit?days=365', { token: root })).body;
  assert.equal(year.body.data.delivered, live.data.delivered);
  assert.equal(year.body.data.salesGhs, live.data.salesGhs);
  assert.equal(year.body.data.replaced, live.data.replaced);
  assert.ok(year.body.data.replaced >= 1, 'replaced-manually orders are counted');
  const month = year.body.series[new Date().getUTCMonth()];
  assert.ok(month.dataDelivered > 0 && month.dataRevenueGhs > 0);
  // Admin dashboard and customer dashboard open on this year.
  const ov = await call('GET', '/admin/dashboard/overview', { token: root });
  assert.equal(ov.body.range, 'year');
  assert.equal(ov.body.year, y);
  assert.equal(ov.body.granularity, 'month');
  assert.equal(ov.body.series.length, 12);
  const cust = await call('GET', '/customer/overview', { token: esi });
  assert.equal(cust.body.range, 'year');
  assert.equal(cust.body.series.length, 12);
  assert.ok(cust.body.since.startsWith(`${y}-01-01`));
  assert.equal((await call('GET', '/customer/overview?range=30', { token: esi })).body.series.length, 30);
  // Order history is untouched: every order is still listed.
  const mine = await call('GET', '/customer/data/orders', { token: esi });
  assert.ok(mine.body.orders.length >= 2);
});

await step('a past year: worked out once and stored by month, served from the store, refreshed on request, counts replacements and refunds, best month and top customers', async () => {
  const { resetProfitReportCache } = await import('../src/services/profitReport');
  resetProfitReportCache();
  const pid = String(cloud.list('dataOrders').find((d) => d.data.projectId && d.data.projectId !== 'guest')!.data.projectId);
  const order = (id: string, at: string, extra: Record<string, unknown>) => cloud.put(`dataOrders/${id}`, {
    projectId: pid, bundleId: 'mtn_1gb', bundleLabel: 'MTN 1GB', network: 'MTN', size: '1GB', recipientNumber: '0241000000',
    amountPesewas: 480, chargePesewas: 490, sellPriceGhs: 4.8, providerCostGhs: 4.0, paymentStatus: 'paid', orderStatus: 'delivered',
    createdAt: at, completedAt: at, updatedAt: at, ...extra,
  });
  order('pjd_0dd0000000000000000000a1', '2025-03-10T10:00:00.000Z', {});
  order('pjd_0dd0000000000000000000a2', '2025-03-11T10:00:00.000Z', {});
  order('pjd_0dd0000000000000000000a3', '2025-03-12T10:00:00.000Z', { resolution: 'replaced_manually', actualCostGhs: 4.2 });
  order('pjd_0dd0000000000000000000b1', '2025-06-02T10:00:00.000Z', { orderStatus: 'refunded', refundedAt: '2025-06-02T12:00:00.000Z' });
  cloud.put('payments/pjc_old_1', { projectId: pid, status: 'success', amountPesewas: 2000, chargePesewas: 2040, units: 500, createdAt: '2025-03-05T09:00:00.000Z', paidAt: '2025-03-05T09:01:00.000Z' });

  const first = await call('GET', '/admin/reports/annual?year=2025', { token: root });
  assert.equal(first.status, 200, JSON.stringify(first.body).slice(0, 300));
  assert.ok(Number(first.headers.get('x-subrequests')) <= 35, `first build used ${first.headers.get('x-subrequests')} requests`);
  const r = first.body;
  assert.equal(r.year, 2025);
  assert.equal(r.current, false);
  assert.ok(r.years.includes(2025) && r.years.includes(new Date().getUTCFullYear()));
  assert.equal(r.months.length, 12);
  const mar = r.months[2];
  assert.equal(mar.month, '2025-03');
  assert.equal(mar.data.delivered, 3);
  assert.equal(mar.data.replaced, 1);
  assert.equal(mar.data.refunded, 0);
  assert.equal(mar.sms.payments, 1);
  assert.equal(r.months[5].data.refunded, 1, 'June refund');
  assert.equal(r.report.data.delivered, 3);
  assert.equal(r.report.data.refunded, 1);
  assert.equal(r.bestMonth.month, '2025-03');
  assert.ok(r.report.topCustomers.length >= 1 && r.report.topCustomers[0].totalGhs > 0);
  assert.equal(r.report.topCustomers[0].projectId, pid);
  // Stored: every closed, settled month.
  assert.equal(r.storedMonths, 12);
  assert.ok(cloud.get('reportMonths/2025-03')!.json);

  // Served from the store: a late document doesn't change it, and nothing is read again.
  order('pjd_0dd0000000000000000000a4', '2025-03-20T10:00:00.000Z', {});
  resetProfitReportCache();
  const again = await call('GET', '/admin/reports/annual?year=2025', { token: root });
  assert.equal(again.body.months[2].data.delivered, 3);
  assert.ok(Number(again.headers.get('x-subrequests')) < Number(first.headers.get('x-subrequests')), 'fewer requests once stored');
  // Refresh (admins) works it out again.
  const fresh = await call('GET', '/admin/reports/annual?year=2025&refresh=1', { token: root });
  assert.equal(fresh.body.months[2].data.delivered, 4);
  // The year view of Reports and the dashboard read the same figures.
  resetProfitReportCache();
  assert.equal((await call('GET', '/admin/reports/profit?year=2025', { token: root })).body.data.delivered, 4);
  const ov = await call('GET', '/admin/dashboard/overview?range=year&year=2025', { token: root });
  assert.equal(ov.body.year, 2025);
  assert.equal(ov.body.services.find((x: { id: string }) => x.id === 'data').succeeded, 4);
  // Money reports stay with super admins, admins and finance.
  assert.equal((await call('GET', '/admin/reports/annual?year=2025', { token: viewer })).status, 403);
  // A year that hasn't started falls back to this year.
  assert.equal((await call('GET', '/admin/reports/annual?year=2999', { token: root })).body.year, new Date().getUTCFullYear());
});

await step('a month with an order still pending is not stored (worked out again next time); a later correction re-opens a stored month', async () => {
  const { resetProfitReportCache } = await import('../src/services/profitReport');
  resetProfitReportCache();
  const pid = String(cloud.get('dataOrders/pjd_0dd0000000000000000000a1')!.projectId);
  cloud.put('dataOrders/pjd_0dd0000000000000000000c1', { ...cloud.get('dataOrders/pjd_0dd0000000000000000000a1')!, createdAt: '2025-08-03T10:00:00.000Z', completedAt: null, orderStatus: 'processing', projectId: pid });
  await call('GET', '/admin/reports/annual?year=2025&refresh=1', { token: root });
  assert.ok(!cloud.get('reportMonths/2025-08')?.json, 'August is not stored while an order is pending');
  assert.ok(cloud.get('reportMonths/2025-07')?.json, 'July is');
  // A failed order from March is resolved as replaced manually: March is worked out again.
  cloud.put('dataOrders/pjd_0dd0000000000000000000a5', { ...cloud.get('dataOrders/pjd_0dd0000000000000000000a1')!, createdAt: '2025-03-25T10:00:00.000Z', orderStatus: 'failed', refundClaimedAt: '2025-03-25T11:00:00.000Z', refundError: 'Insufficient balance' });
  assert.ok(cloud.get('reportMonths/2025-03')?.json);
  const fix = await call('POST', '/admin/providers/data/orders/pjd_0dd0000000000000000000a5/mark-replaced', { token: root, body: { note: 'Sent the data from our own line' } });
  assert.equal(fix.status, 200, JSON.stringify(fix.body));
  assert.ok(!cloud.get('reportMonths/2025-03')?.json, 'March re-opened');
  resetProfitReportCache();
  const after = await call('GET', '/admin/reports/annual?year=2025', { token: root });
  assert.equal(after.body.months[2].data.delivered, 5);
  assert.equal(after.body.months[2].data.replaced, 2);
  // The months add up to the year.
  const sum = (k: 'delivered' | 'refunded' | 'replaced') => after.body.months.reduce((n: number, m: { data: Record<string, number> }) => n + m.data[k], 0);
  assert.equal(sum('delivered'), after.body.report.data.delivered);
  assert.equal(sum('refunded'), after.body.report.data.refunded);
  assert.equal(sum('replaced'), after.body.report.data.replaced);
  const sales = after.body.months.reduce((n: number, m: { salesGhs: number }) => n + m.salesGhs, 0);
  assert.ok(Math.abs(sales - after.body.report.overall.revenueGhs) < 0.05, `${sales} vs ${after.body.report.overall.revenueGhs}`);
});

await step('this month: settled days come from a stored running total, only the last few days are read again', async () => {
  const { resetProfitReportCache } = await import('../src/services/profitReport');
  const now = new Date();
  const y = now.getUTCFullYear(), m = now.getUTCMonth();
  const monthFrom = Date.UTC(y, m, 1);
  const settledDay = Date.UTC(y, m, now.getUTCDate()) - 4 * 86400_000;
  if (settledDay < monthFrom + 86400_000) {
    console.log('    (early in the month: no settled days yet, skipped)');
    return;
  }
  const k = `${y}-${String(m + 1).padStart(2, '0')}`;
  const base = cloud.get('dataOrders/pjd_0dd0000000000000000000a1')!;
  const put = (id: string, at: number, extra: Record<string, unknown> = {}) => {
    const iso = new Date(at).toISOString();
    cloud.put(`dataOrders/${id}`, { ...base, createdAt: iso, completedAt: iso, updatedAt: iso, orderStatus: 'delivered', resolution: null, ...extra });
  };
  put('pjd_0ee0000000000000000000a1', monthFrom + 3600_000);
  put('pjd_0ee0000000000000000000a2', settledDay - 3600_000);
  put('pjd_0ee0000000000000000000a3', now.getTime() - 60_000); // today: always live
  resetProfitReportCache();
  // Recalculate (admins): this month's settled days are worked out from scratch and stored.
  const first = await call('GET', `/admin/reports/annual?year=${y}&refresh=1`, { token: root });
  assert.equal(first.status, 200);
  const sofar = cloud.get(`reportMonths/${k}-sofar`);
  assert.ok(sofar?.json, 'the settled days of this month are stored');
  const delivered0 = first.body.report.data.delivered;

  // A late document in the stored days is not reread (proves they come from the store)...
  put('pjd_0ee0000000000000000000a4', monthFrom + 7200_000);
  resetProfitReportCache();
  const r0 = cloud.usage.reads;
  const again = await call('GET', `/admin/reports/annual?year=${y}`, { token: root });
  const readsAgain = cloud.usage.reads - r0;
  assert.equal(again.body.report.data.delivered, delivered0, 'stored days are not reread');
  // ...while a new order today shows at once.
  put('pjd_0ee0000000000000000000a5', now.getTime() - 30_000);
  resetProfitReportCache();
  const live = await call('GET', `/admin/reports/annual?year=${y}`, { token: root });
  assert.equal(live.body.report.data.delivered, delivered0 + 1, "today's order counts straight away");
  console.log(`    second build read ${readsAgain} documents`);

  // A correction to an order this month drops the stored days, so they are read again.
  put('pjd_0ee0000000000000000000a6', monthFrom + 9000_000, { orderStatus: 'failed', completedAt: null, refundClaimedAt: new Date(monthFrom + 9600_000).toISOString(), refundError: 'Insufficient balance' });
  const fix = await call('POST', '/admin/providers/data/orders/pjd_0ee0000000000000000000a6/mark-replaced', { token: root, body: { note: 'Sent from our own line' } });
  assert.equal(fix.status, 200, JSON.stringify(fix.body));
  assert.ok(!cloud.get(`reportMonths/${k}-sofar`)?.json, 'stored days dropped after the correction');
  resetProfitReportCache();
  const after = await call('GET', `/admin/reports/annual?year=${y}`, { token: root });
  assert.equal(after.body.report.data.delivered, live.body.report.data.delivered + 2, 'the late order and the replaced one now count');
  assert.ok(cloud.get(`reportMonths/${k}-sofar`)?.json, 'and stored again');
});


await step('short order references: PJD-YYMM-NNNN, never repeated (even at the same moment), tracked only with the phone, found by admin search', async () => {
  cloud.dataProvider.mode = 'live';
  const month = new Date().toISOString().slice(2, 7).replace('-', '');
  // Six checkouts at the same moment: six different numbers, no gaps from clashes.
  const nums = ['0249970001', '0249970002', '0249970003', '0249970004', '0249970005', '0249970006'];
  const made = await Promise.all(nums.map((n, i) => guestBuy({ bundleId: 'mtn_1gb', recipientNumber: n }, ikey(), `10.9.7.${i + 1}`)));
  for (const r of made) assert.equal(r.status, 201, JSON.stringify(r.body));
  const refs = made.map((r) => String(r.body.order.ref));
  for (const ref of refs) assert.match(ref, new RegExp(`^PJD-${month}-\\d{4}$`));
  assert.equal(new Set(refs).size, refs.length, 'every order has its own number');
  const ns = refs.map((r) => Number(r.slice(-4))).sort((a, b) => a - b);
  assert.equal(ns[ns.length - 1] - ns[0], ns.length - 1, 'consecutive numbers');
  // The long ID is still the key everywhere; the reference is stored beside it.
  const first = made[0].body.order;
  assert.ok(first.id.startsWith('pjd_'));
  assert.equal(cloud.get(`dataOrders/${first.id}`)!.ref, first.ref);

  // A next-month counter starts again at 0001.
  const { allocateOrderRef } = await import('../src/services/orderRefs');
  const next = await allocateOrderRef(h.env, 'data', new Date(Date.UTC(2031, 0, 15)));
  assert.equal(next, 'PJD-3101-0001');

  // Public tracking: a reference alone (easy to guess) shows nothing; it needs the right phone.
  await paidWebhook(first.id);
  const noPhone = await call('GET', `/public/data/track?q=${first.ref}`, {});
  assert.equal(noPhone.status, 400);
  const wrong = await call('GET', `/public/data/track?q=${first.ref}&phone=0249970002`, {});
  assert.equal(wrong.status, 200);
  assert.deepEqual(wrong.body.orders, [], 'wrong phone looks the same as no order');
  const right = await call('GET', `/public/data/track?q=${first.ref.toLowerCase().replace(/-/g, ' ')}&phone=0249970001`, {});
  assert.equal(right.body.orders.length, 1);
  assert.equal(right.body.orders[0].id, first.id);
  assert.equal(right.body.orders[0].ref, first.ref);
  assert.equal(right.body.orders[0].recipientNumber, '024****001', 'public tracking hides the middle of the number');
  const byPhone = await call('GET', '/public/data/track?q=0249970001', {});
  assert.ok(byPhone.body.orders.every((o: { recipientNumber: string }) => o.recipientNumber === '024****001'));

  // Admin search finds it by either ID, even when it isn't on the loaded page.
  for (const q of [first.ref, first.id]) {
    const a = await call('GET', `/admin/providers/data/orders?q=${encodeURIComponent(q)}`, { token: root });
    assert.equal(a.status, 200);
    assert.equal(a.body.orders.length, 1, q);
    assert.equal(a.body.orders[0].ref, first.ref);
  }
  assert.equal((await call('GET', '/admin/providers/data/orders?q=PJD-0001-9999', { token: root })).body.orders.length, 0);
});

finish('Data bundles suite');
