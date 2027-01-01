/**
 * Promotions suite: sale prices and promo codes on data bundles, results
 * checkers and SMS top-ups. The server always works out the price; codes
 * respect dates, scope, API use, minimums, total and per-customer limits,
 * new customers and the margin; a use is counted once, in the commit that
 * marks the order paid.
 *
 *   npm run test:promotions --workspace=@profjero/api
 */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { gatewayAmountPesewas } from '@profjero/shared';
import { PAYSTACK_SECRET, createHarness, finish, section, seedPricing, step } from './harness';
import { clearPublicMemo } from '../src/lib/publicMemo';
import { resetSettingsCache } from '../src/services/settings';

const h = await createHarness({ ELITEDATA_WEBHOOK_SECRET: 'whsec_test_promo' });
const { cloud, call } = h;
seedPricing(cloud);
await h.seedAdmin('root', 'super_admin');
await h.seedAdmin('fin', 'finance');
await h.seedAdmin('sup', 'support');
const root = await h.token('root', 'root@ops.example');
const fin = await h.token('fin', 'fin@ops.example');
const sup = await h.token('sup', 'sup@ops.example');
await call('PUT', '/admin/settings/security', { token: root, body: { customerSignupsEnabled: true, customerSendsPerMinute: 600, customerRequestsPerMinute: 6000 } });
const pay = await call('GET', '/admin/settings', { token: root });
await call('PUT', '/admin/settings/payments', { token: root, body: { ...pay.body.settings.payments, dataProviderMaxPerMinute: 120, dataCircuitThreshold: 20 } });
h.reset();

// Bundles: MTN 5GB at GH₵26.00 (costs us GH₵20.50) and Telecel 2GB at GH₵10.00 (costs GH₵8).
assert.equal((await call('POST', '/admin/providers/data/sync', { token: root, body: {} })).status, 200);
for (const id of ['mtn_5gb', 'tel_2gb']) await call('PUT', `/admin/providers/data/bundles/${id}/availability`, { token: root, body: { available: true } });
await call('PATCH', '/admin/providers/data/bundles/mtn_5gb', { token: root, body: { sellPriceGhs: 26 } });
await call('PATCH', '/admin/providers/data/bundles/tel_2gb', { token: root, body: { sellPriceGhs: 10 } });
assert.equal(cloud.get('dataBundles/mtn_5gb')!.providerCostGhs, 20.5);

let seq = 0;
const ikey = () => `promo-${Date.now()}-${++seq}-xxxx`;
let ipSeq = 0;
const freshIp = () => ({ 'CF-Connecting-IP': `10.7.${Math.floor(ipSeq / 250)}.${(ipSeq++ % 250) + 1}` });
const paidWebhook = (reference: string) => {
  const raw = JSON.stringify({ event: 'charge.success', data: { reference, amount: cloud.gatewayAmounts.get(reference) ?? 0, currency: 'GHS', status: 'success' } });
  return call('POST', '/webhooks/paystack', { raw, headers: { 'x-paystack-signature': createHmac('sha512', PAYSTACK_SECRET).update(raw).digest('hex') } });
};
const fresh = () => {
  resetSettingsCache();
  clearPublicMemo();
  cloud.put('systemStatus/dataProvider', { open: false, consecutiveFailures: 0, minute: '', minuteCount: 0 });
};
const now = Date.now();
const live = { startsAt: new Date(now - 60_000).toISOString(), endsAt: new Date(now + 86400_000).toISOString() };

const esi = await h.signUp('esi', 'esi@example.com', 'Esi Ventures');
const kojo = await h.signUp('kojo', 'kojo@example.com', 'Kojo Stores');
const abena = await h.signUp('abena', 'abena@example.com', 'Abena Ltd');

async function buyData(token: string, bundleId: string, recipientNumber: string, extra: Record<string, unknown> = {}) {
  fresh();
  return call('POST', '/customer/data/orders', { token, headers: { 'Idempotency-Key': ikey() }, body: { bundleId, recipientNumber, ...extra } });
}
async function create(body: Record<string, unknown>, token = root) {
  const r = await call('POST', '/admin/promotions', { token, body: { ...live, ...body } });
  fresh();
  return r;
}

// =====================================================================
section('Admin: who can do what, defaults and the margin check');
// =====================================================================

let sale10: string;
await step('only super admins and admins create; finance can see; support cannot; new promos default to 5 uses per customer, not for API orders', async () => {
  const body = { name: 'MTN weekend', kind: 'sale', badge: 'Weekend offer', discountType: 'percent', value: 10, service: 'data', networks: ['MTN'] };
  assert.equal((await create(body, fin)).status, 403);
  assert.equal((await create(body, sup)).status, 403);
  assert.equal((await call('GET', '/admin/promotions', { token: sup })).status, 403);
  const r = await create(body);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  sale10 = r.body.promotion.id;
  assert.equal(r.body.promotion.perCustomer, 5, 'default per-customer limit');
  assert.equal(r.body.promotion.applyToApi, false, 'off by default');
  const list = await call('GET', '/admin/promotions', { token: fin });
  assert.equal(list.status, 200);
  assert.equal(list.body.promotions.find((p: { id: string }) => p.id === sale10).status, 'live');
  assert.ok(cloud.list('auditLogs').some((d) => d.data.action === 'Created a promotion'));
});

await step('a promo that sells below cost is refused unless "Allow loss-leader" is ticked; the margin table shows each item', async () => {
  const m = await call('POST', '/admin/promotions/margins', { token: root, body: { discountType: 'percent', value: 20, service: 'data', networks: ['MTN'] } });
  assert.equal(m.status, 200);
  const row = m.body.rows.find((x: { item: string }) => /5GB/.test(x.item));
  assert.equal(row.promoPriceGhs, 20.8);
  assert.ok(row.profitGhs < 0, JSON.stringify(row));
  const refused = await create({ name: 'Too deep', kind: 'sale', discountType: 'percent', value: 20, service: 'data', networks: ['MTN'] });
  assert.equal(refused.status, 422);
  assert.match(JSON.stringify(refused.body), /below cost/);
  const allowed = await create({ name: 'Loss leader', kind: 'code', code: 'deep20', discountType: 'percent', value: 20, service: 'data', allowLoss: true, active: false });
  assert.equal(allowed.status, 201, JSON.stringify(allowed.body));
  assert.equal(allowed.body.promotion.code, 'DEEP20', 'codes are stored in capitals');
  assert.equal((await create({ name: 'Clash', kind: 'code', code: 'deep20', discountType: 'fixed', value: 1, service: 'data' })).status, 201, 'the first one is off, so the code is free');
});

// =====================================================================
section('Sale prices and checkout');
// =====================================================================

await step('the catalogue shows the sale price, crossed-out old price and badge, with no database read per view', async () => {
  fresh();
  await call('GET', '/public/promotions');
  const reads0 = cloud.firestoreCalls;
  const p = await call('GET', '/public/promotions');
  assert.equal(p.status, 200);
  assert.equal(cloud.firestoreCalls, reads0, 'served from the settings cache');
  assert.ok(p.body.sales.some((s: { id: string }) => s.id === sale10));
  assert.ok(!JSON.stringify(p.body).includes('DEEP20'), 'codes are never listed');
  const cat = await call('GET', '/customer/data/bundles', { token: esi });
  const mtn = cat.body.bundles.find((b: { id: string }) => b.id === 'mtn_5gb');
  assert.deepEqual([mtn.sellPriceGhs, mtn.sale.priceGhs, mtn.sale.wasGhs, mtn.sale.badge], [26, 23.4, 26, 'Weekend offer']);
  const tel = cat.body.bundles.find((b: { id: string }) => b.id === 'tel_2gb');
  assert.equal(tel.sale, null, 'MTN only');
});

await step('the server always works out the price: a price sent by the browser is ignored; the 2% charge is added on top of the sale price', async () => {
  const r = await buyData(esi, 'mtn_5gb', '0241100001', { amountGhs: 0.5, sellPriceGhs: 1, priceGhs: 1 });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.order.amountGhs, 23.4);
  assert.equal(r.body.order.promo.discountGhs, 2.6);
  assert.equal(r.body.order.promo.fullPriceGhs, 26);
  assert.equal(cloud.gatewayAmounts.get(r.body.order.id), gatewayAmountPesewas(2340, 2));
});

await step('the amount sent to Paystack is the sale price shown, plus 2%, for members and guests (what the page shows is what is charged)', async () => {
  const shown = 2340; // GH₵23.40 on the Buy data page
  const m = await buyData(kojo, 'mtn_5gb', '0241100002', { expectedPricePesewas: shown });
  assert.equal(m.status, 201, JSON.stringify(m.body));
  assert.equal(m.body.order.amountGhs, 23.4);
  assert.equal(cloud.gatewayAmounts.get(m.body.order.id), gatewayAmountPesewas(shown, 2));
  fresh();
  const g = await call('POST', '/public/data/orders', { headers: { 'Idempotency-Key': ikey(), ...freshIp() }, body: { bundleId: 'mtn_5gb', recipientNumber: '0241100003', expectedPricePesewas: shown } });
  assert.equal(g.status, 201, JSON.stringify(g.body));
  assert.equal(g.body.order.amountGhs, 23.4);
  assert.equal(g.body.order.promo.discountGhs, 2.6);
  assert.equal(cloud.gatewayAmounts.get(g.body.order.id), gatewayAmountPesewas(shown, 2), 'guest: GH₵23.87, not GH₵26.52');
});

await step('if the price shown differs from the price the server would charge, nothing is charged: 409 price_changed with the real price', async () => {
  const before = cloud.gatewayAmounts.size;
  const r = await buyData(kojo, 'mtn_5gb', '0241100004', { expectedPricePesewas: 2600 });
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(r.body.error?.code ?? r.body.code, 'price_changed', JSON.stringify(r.body));
  assert.match(JSON.stringify(r.body), /GH₵23\.40/);
  assert.equal(cloud.gatewayAmounts.size, before, 'Paystack was never asked');
});

await step('a code replaces the sale only if it is cheaper; a smaller code still checks out at the sale price; an unknown code stops the checkout', async () => {
  assert.equal((await create({ name: 'Big code', kind: 'code', code: 'SAVE4', discountType: 'fixed', value: 3, service: 'data', networks: ['MTN'] })).status, 201);
  assert.equal((await create({ name: 'Small code', kind: 'code', code: 'SAVE1', discountType: 'fixed', value: 1, service: 'data' })).status, 201);
  const big = await buyData(esi, 'mtn_5gb', '0241100002', { promoCode: 'save4' });
  assert.equal(big.status, 201, JSON.stringify(big.body));
  assert.deepEqual([big.body.order.amountGhs, big.body.order.promo.code], [23, 'SAVE4']);
  const small = await buyData(esi, 'mtn_5gb', '0241100003', { promoCode: 'SAVE1' });
  assert.equal(small.status, 201, JSON.stringify(small.body));
  assert.deepEqual([small.body.order.amountGhs, small.body.order.promo.code], [23.4, null], 'the sale is better');
  const bad = await buyData(esi, 'mtn_5gb', '0241100004', { promoCode: 'NOPE' });
  assert.equal(bad.status, 400);
  assert.match(JSON.stringify(bad.body), /isn't valid/);
  // A code on Telecel (no sale there).
  const tel = await buyData(esi, 'tel_2gb', '0201100005', { promoCode: 'SAVE1' });
  assert.deepEqual([tel.status, tel.body.order?.amountGhs], [201, 9]);
});

await step('checking a code before paying is limited per visitor, so codes cannot be guessed', async () => {
  fresh();
  const ip = freshIp();
  const ok = await call('POST', '/public/promotions/check', { headers: ip, body: { code: 'SAVE4', service: 'data', bundleId: 'mtn_5gb' } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.deepEqual([ok.body.valid, ok.body.priceGhs, ok.body.discountGhs], [true, 23, 3]);
  const no = await call('POST', '/public/promotions/check', { headers: ip, body: { code: 'WRONG', service: 'data', bundleId: 'mtn_5gb' } });
  assert.deepEqual([no.body.valid, no.body.message], [false, "That code isn't valid."]);
  let last = 200;
  for (let i = 0; i < 20; i++) last = (await call('POST', '/public/promotions/check', { headers: ip, body: { code: `GUESS${i}`, service: 'data', bundleId: 'mtn_5gb' } })).status;
  assert.equal(last, 429);
});

// =====================================================================
section('Use limits, counted once at payment');
// =====================================================================

await step('payment confirmation with a promo stays at or under 35 requests and counts the use exactly once', async () => {
  fresh();
  const r = await buyData(kojo, 'mtn_5gb', '0241100010', { promoCode: 'SAVE4' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const id = r.body.order.id;
  resetSettingsCache(); // a cold isolate reads settings too
  const w = await paidWebhook(id);
  assert.equal(w.status, 200);
  const used = Number(w.headers.get('x-subrequests'));
  assert.ok(used > 0 && used <= 35, `payment confirmation with a promo used ${used} requests`);
  const promoId = cloud.get(`dataOrders/${id}`)!.promoId as string;
  const uses = () => Number(cloud.get(`promoUses/${promoId}`)?.count ?? 0);
  assert.equal(uses(), 1);
  assert.equal(Number(cloud.get(`promoUses/${promoId}__u_kojo`)?.count ?? 0), 1);
  // Paystack repeats, and the page's own check, count nothing more.
  await paidWebhook(id);
  await call('POST', `/customer/data/orders/${id}/refresh`, { token: kojo });
  assert.equal(uses(), 1);
  assert.equal(Number(cloud.get(`promoUses/${promoId}`)?.discountPesewas), 300);
});

await step('per-customer and total limits: a customer over the limit, or a code that is used up, is told why; others are not affected', async () => {
  const r = await create({ name: 'Once each', kind: 'code', code: 'ONCE', discountType: 'fixed', value: 1, service: 'data', perCustomer: 1, maxUses: 2 });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const id = r.body.promotion.id;
  const a = await buyData(abena, 'tel_2gb', '0201100020', { promoCode: 'ONCE' });
  assert.equal(a.status, 201, JSON.stringify(a.body));
  await paidWebhook(a.body.order.id);
  const again = await buyData(abena, 'tel_2gb', '0201100021', { promoCode: 'ONCE' });
  assert.equal(again.status, 400);
  assert.match(JSON.stringify(again.body), /maximum number of times/);
  const b = await buyData(esi, 'tel_2gb', '0201100022', { promoCode: 'ONCE' });
  assert.equal(b.status, 201, 'another customer can still use it');
  await paidWebhook(b.body.order.id);
  assert.equal(Number(cloud.get(`promoUses/${id}`)?.count), 2);
  const c = await buyData(kojo, 'tel_2gb', '0201100023', { promoCode: 'ONCE' });
  assert.equal(c.status, 400);
  assert.match(JSON.stringify(c.body), /used up/);
});

await step('two customers paying for the last use at the same moment both keep the discount they paid for', async () => {
  const r = await create({ name: 'Last one', kind: 'code', code: 'LAST1', discountType: 'fixed', value: 1, service: 'data', maxUses: 1 });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const id = r.body.promotion.id;
  const x = await buyData(esi, 'tel_2gb', '0201100030', { promoCode: 'LAST1' });
  const y = await buyData(kojo, 'tel_2gb', '0201100031', { promoCode: 'LAST1' });
  assert.deepEqual([x.status, y.status], [201, 201], 'both checked out before either paid');
  await Promise.all([paidWebhook(x.body.order.id), paidWebhook(y.body.order.id)]);
  for (const o of [x, y]) {
    const doc = cloud.get(`dataOrders/${o.body.order.id}`)!;
    assert.equal(doc.paymentStatus, 'paid');
    assert.equal(doc.needsReview, false, 'not flagged: the amount matched what they paid');
  }
  assert.equal(Number(cloud.get(`promoUses/${id}`)?.count), 2, 'both counted');
});

await step('new customers only: someone who has paid before is refused; a first-time buyer gets it', async () => {
  await create({ name: 'Welcome', kind: 'code', code: 'WELCOME', discountType: 'percent', value: 5, service: 'data', newCustomersOnly: true });
  const old = await buyData(kojo, 'mtn_5gb', '0241100040', { promoCode: 'WELCOME' });
  assert.equal(old.status, 400);
  assert.match(JSON.stringify(old.body), /new customers only/);
  const newbie = await h.signUp('yaw', 'yaw@example.com', 'Yaw Shop');
  const ok = await buyData(newbie, 'mtn_5gb', '0241100041', { promoCode: 'WELCOME' });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal(ok.body.order.amountGhs, 23.4, '5% code loses to the 10% sale');
});

await step('offer labels: a "new customers only" sale is flagged; a returning customer is told they can\'t have it (and is charged the normal price they are shown); a customer over the limit sees "limit reached"', async () => {
  const { resetPromoStanding } = await import('../src/services/promotions');
  const r = await create({ name: 'First timers', kind: 'sale', badge: 'Welcome', discountType: 'percent', value: 10, service: 'data', networks: ['TELECEL'], newCustomersOnly: true, perCustomer: 1 });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const id = r.body.promotion.id as string;
  const pub = await call('GET', '/public/promotions');
  assert.equal(pub.body.sales.find((x: { id: string }) => x.id === id).newCustomersOnly, true);
  const cat = await call('GET', '/public/data/bundles');
  assert.equal(cat.body.bundles.find((b: { id: string }) => b.id === 'tel_2gb').sale.newCustomersOnly, true, 'guests see the offer with its label');

  // Kojo has bought before: not for him.
  resetPromoStanding();
  const old = await call('GET', '/customer/promotions/standing', { token: kojo });
  assert.equal(old.status, 200, JSON.stringify(old.body));
  assert.equal(old.body.standing[id], 'new_customers_only');
  const full = await buyData(kojo, 'tel_2gb', '0201100060', { expectedPricePesewas: 1000 });
  assert.equal(full.status, 201, JSON.stringify(full.body));
  assert.equal(full.body.order.amountGhs, 10, 'the normal price he was shown');
  assert.equal(cloud.gatewayAmounts.get(full.body.order.id), gatewayAmountPesewas(1000, 2));

  // A first-time buyer qualifies, uses it once, then has reached the limit.
  const ama = await h.signUp('ama', 'ama@example.com', 'Ama Foods');
  resetPromoStanding();
  assert.equal((await call('GET', '/customer/promotions/standing', { token: ama })).body.standing[id], undefined);
  const first = await buyData(ama, 'tel_2gb', '0201100061', { expectedPricePesewas: 900 });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  await paidWebhook(first.body.order.id);
  resetPromoStanding();
  assert.equal((await call('GET', '/customer/promotions/standing', { token: ama })).body.standing[id], 'limit_reached');
  assert.equal((await call('GET', '/customer/promotions/standing', {})).status, 401);
  assert.equal((await call('POST', `/admin/promotions/${id}/end`, { token: root })).status, 200);
  fresh();
});

await step('SMS top-ups and checkers also refuse to charge a price other than the one shown', async () => {
  const before = cloud.gatewayAmounts.size;
  const sms = await call('POST', '/customer/payments', { token: esi, headers: { 'Idempotency-Key': ikey() }, body: { packageId: 'starter', expectedPricePesewas: 1 } });
  assert.equal(sms.status, 409, JSON.stringify(sms.body));
  assert.match(JSON.stringify(sms.body), /price_changed/);
  assert.equal(cloud.gatewayAmounts.size, before);
  const ok = await call('POST', '/customer/payments', { token: esi, headers: { 'Idempotency-Key': ikey() }, body: { packageId: 'starter', expectedPricePesewas: 2000 } });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
});

// =====================================================================
section('SMS top-ups, bonus units and the API');
// =====================================================================

await step('bonus SMS units are credited with the top-up, once', async () => {
  await create({ name: 'Bonus 100', kind: 'code', code: 'BONUS100', discountType: 'bonus_units', value: 100, service: 'sms' });
  const pid = String(cloud.get('customers/esi')!.projectId);
  const before = Number(cloud.get(`wallets/${pid}`)?.availableUnits ?? 0);
  const r = await call('POST', '/customer/payments', { token: esi, headers: { 'Idempotency-Key': ikey() }, body: { packageId: 'starter', promoCode: 'bonus100' } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.payment.units, 600, '500 + 100 bonus');
  assert.equal(r.body.payment.amountGhs, 20, 'price unchanged');
  assert.equal(r.body.payment.promo.bonusUnits, 100);
  await paidWebhook(r.body.payment.reference);
  await paidWebhook(r.body.payment.reference);
  assert.equal(Number(cloud.get(`wallets/${pid}`)!.availableUnits), before + 600);
  const promoId = cloud.get(`payments/${r.body.payment.reference}`)!.promoId as string;
  assert.equal(Number(cloud.get(`promoUses/${promoId}`)?.count), 1);
});

await step('API orders get no promo unless "Also apply to API orders" is on', async () => {
  const key = (await call('POST', '/customer/api-keys', { token: kojo, body: { name: 'server' } })).body.apiKey.plaintext as string;
  await create({ name: 'SMS sale', kind: 'sale', discountType: 'percent', value: 5, service: 'sms' });
  const app = await call('POST', '/customer/payments', { token: kojo, headers: { 'Idempotency-Key': ikey() }, body: { packageId: 'starter' } });
  assert.equal(app.body.payment.amountGhs, 19, 'the app gets the sale');
  const api = await call('POST', '/v1/payments', { token: key, headers: { 'Idempotency-Key': ikey() }, body: { packageId: 'starter', email: 'billing@kojo.example' } });
  assert.equal(api.status, 201, JSON.stringify(api.body));
  assert.equal(api.body.payment.amountGhs, 20, 'API orders pay full price');
  const code = await call('POST', '/v1/payments', { token: key, headers: { 'Idempotency-Key': ikey() }, body: { packageId: 'starter', email: 'billing@kojo.example', promoCode: 'BONUS100' } });
  assert.equal(code.status, 400);
  assert.match(JSON.stringify(code.body), /through the API/);
  await create({ name: 'Reseller code', kind: 'code', code: 'RESELL', discountType: 'percent', value: 3, service: 'sms', applyToApi: true });
  const ok = await call('POST', '/v1/payments', { token: key, headers: { 'Idempotency-Key': ikey() }, body: { packageId: 'starter', email: 'billing@kojo.example', promoCode: 'RESELL' } });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal(ok.body.payment.amountGhs, 19.4);
});

// =====================================================================
section('When costs change, and reports');
// =====================================================================

await step('if a saved promo now loses money (cost went up), checkout charges the normal price and the bell shows why', async () => {
  cloud.put('dataBundles/mtn_5gb', { ...cloud.get('dataBundles/mtn_5gb')!, providerCostGhs: 23 });
  const r = await buyData(abena, 'mtn_5gb', '0241100050');
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.order.amountGhs, 26, 'no loss-making sale applied');
  assert.equal(r.body.order.promo, null);
  assert.ok(cloud.get('systemStatus/promoLoss')?.lastAt, 'recorded for the bell');
  // Our own pages send the price they showed: the buyer is stopped before paying, never charged more.
  const before = cloud.gatewayAmounts.size;
  const shown = await buyData(abena, 'mtn_5gb', '0241100051', { expectedPricePesewas: 2340 });
  assert.equal(shown.status, 409, JSON.stringify(shown.body));
  assert.match(JSON.stringify(shown.body), /now GH₵26\.00 \(you were shown GH₵23\.40\)/);
  assert.equal(cloud.gatewayAmounts.size, before);
  const { resetAlertsCache } = await import('../src/services/alerts');
  resetAlertsCache?.();
  const bell = await call('GET', '/admin/alerts', { token: root });
  assert.ok(JSON.stringify(bell.body).includes('promo_loss'), JSON.stringify(bell.body).slice(0, 400));
  cloud.put('dataBundles/mtn_5gb', { ...cloud.get('dataBundles/mtn_5gb')!, providerCostGhs: 20.5 });
});

await step('incident report: finds paid orders a sale covered but charged in full (overpaid = paid − sale price + 2%), and orders sent past DataPlug by its feed flag', async () => {
  const { overchargedOrders, nightRoutedOrders } = await import('../src/services/incidentReport');
  const at = new Date(now).toISOString();
  const promo = { id: 'promo_x', name: 'NY', kind: 'sale', code: null, badge: null, discountType: 'percent', value: 6, service: 'data', networks: ['MTN'], bundleIds: [], minPurchaseGhs: 0, startsAt: new Date(now - 3600_000).toISOString(), endsAt: null, maxUses: null, perCustomer: 5, newCustomersOnly: false, applyToApi: false, allowLoss: false, active: true, createdAt: '', createdBy: '', updatedAt: '' } as never;
  const rows = overchargedOrders([
    { id: 'a', ref: 'PJD-2701-0001', paymentStatus: 'paid', amountPesewas: 1910, chargePesewas: 1948, network: 'MTN', bundleId: 'b4', createdAt: at, guest: false },
    { id: 'b', ref: 'PJD-2701-0002', paymentStatus: 'paid', amountPesewas: 1795, chargePesewas: 1831, network: 'MTN', createdAt: at, promo: { promotionId: 'promo_x' } },
    { id: 'c', ref: 'PJD-2701-0003', paymentStatus: 'pending', amountPesewas: 1910, network: 'MTN', createdAt: at },
    { id: 'd', ref: 'PJD-2701-0004', paymentStatus: 'paid', amountPesewas: 1910, chargePesewas: 1948, network: 'TELECEL', createdAt: at },
  ], 'data', [promo], 2);
  assert.equal(rows.length, 1, JSON.stringify(rows));
  assert.deepEqual([rows[0].ref, rows[0].promoItemPesewas, rows[0].shouldPayPesewas, rows[0].overpaidPesewas], ['PJD-2701-0001', 1795, 1831, 117], 'GH₵19.48 paid, GH₵18.31 due: GH₵1.17 over');
  const night = nightRoutedOrders([
    { id: 'n1', ref: 'PJD-2701-0001', provider: 'elitedata', routing: { chosen: 'elitedata', candidates: [{ provider: 'dataplug', reason: 'DataPlug has this network switched off right now (last resort)', costGhs: 15.5 }, { provider: 'elitedata', reason: 'First eligible while DataPlug is off for this network', costGhs: 16.4 }] } },
    { id: 'n2', ref: 'PJD-2701-0005', provider: 'dataplug', routing: { chosen: 'dataplug', candidates: [{ provider: 'dataplug', reason: 'First eligible in priority order', costGhs: 3.9 }] } },
  ]);
  assert.deepEqual(night, [{ ref: 'PJD-2701-0001', chosen: 'elitedata', chosenCostGhs: 16.4, dataplugCostGhs: 15.5, extraGhs: 0.9 }]);
});

await step('ending a promo stops it at once; the report shows uses, discount given, sales and profit (money roles only)', async () => {
  const end = await call('POST', `/admin/promotions/${sale10}/end`, { token: root });
  assert.equal(end.status, 200);
  fresh();
  const cat = await call('GET', '/customer/data/bundles', { token: esi });
  assert.equal(cat.body.bundles.find((b: { id: string }) => b.id === 'mtn_5gb').sale, null);
  const big = cloud.list('dataOrders').find((d) => (d.data.promo as { code?: string } | undefined)?.code === 'SAVE4' && d.data.paymentStatus === 'paid')!;
  const rep = await call('GET', `/admin/promotions/${big.data.promoId}/report`, { token: fin });
  assert.equal(rep.status, 200, JSON.stringify(rep.body));
  assert.equal(rep.body.report.uses, 1);
  assert.equal(rep.body.report.salesGhs, 23);
  assert.equal(rep.body.report.discountGivenGhs, 3);
  assert.equal(typeof rep.body.report.profitGhs, 'number');
  assert.equal((await call('GET', `/admin/promotions/${big.data.promoId}/report`, { token: sup })).status, 403);
});

finish('Promotions');
