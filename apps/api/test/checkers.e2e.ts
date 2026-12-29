/**
 * Results checkers suite (iDataGH): catalogue and stock, checkout, PIN
 * delivery, the private link, resend limits, holds and refunds, the admin
 * reveal (audited), the webhook, recovery after a key change, and that a
 * PIN never appears in logs, notifications, audit entries, admin emails or
 * any database record other than the encrypted one.
 *
 *   npm run test:checkers --workspace=@profjero/api
 */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { PAYSTACK_SECRET, createHarness, finish, section, step } from './harness';
import { clearPublicMemo } from '../src/lib/publicMemo';
import { resetSupplierCaches } from '../src/services/vasSupplier';
import worker from '../src/index';
import type { Env } from '../src/types/env';

// Capture every log line: no PIN may ever appear in one.
const logged: string[] = [];
for (const k of ['log', 'warn', 'error', 'info'] as const) {
  const orig = console[k].bind(console);
  console[k] = (...args: unknown[]) => {
    const line = args.map((a) => (a instanceof Error ? `${a.message} ${a.stack}` : typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
    logged.push(line);
    // The test runner's own lines (sections, ✓/✗, the summary) always print.
    if (process.env.VERBOSE || /^(\n|  [✓✗]|Results checkers:|Failed:|  - )/.test(line) || /^[A-Z][\w ,'-]+$/.test(line)) orig(...args);
  };
}

const PIN_KEY = 'test-checker-pin-key-0123456789abcdef';
const WEBHOOK_TOKEN = 'igwh_test_token_0123456789';
const h = await createHarness({
  IDATAGH_API_KEY: 'idg_test_key',
  IDATAGH_WEBHOOK_TOKEN: WEBHOOK_TOKEN,
  CHECKER_PIN_KEY: PIN_KEY,
  SMS_PROVIDER: 'arkesel',
  ARKESEL_API_KEY: 'k',
});
const { cloud, call } = h;
await h.seedAdmin('root', 'super_admin');
await h.seedAdmin('fin', 'finance');
await h.seedAdmin('sup', 'support');
await h.seedAdmin('viewer', 'viewer');
const root = await h.token('root', 'root@ops.example');
const fin = await h.token('fin', 'fin@ops.example');
const sup = await h.token('sup', 'sup@ops.example');
const viewer = await h.token('viewer', 'viewer@ops.example');
await call('PUT', '/admin/settings/security', { token: root, body: { customerSignupsEnabled: true, customerSendsPerMinute: 600, customerRequestsPerMinute: 6000 } });
await call('PUT', '/admin/settings/notifications', { token: root, body: { adminAlertEmails: ['ops@example.com'], emailOnSenderIdRequest: true, emailOnNewCustomer: false, emailOnPaymentReceived: false, emailOnProviderLowBalance: true, emailOnIncidents: true, emailOnDataOrderHeld: true, adminAlertPhone: null, adminAlertSenderId: null, providerLowBalanceCredits: null } });
h.reset();

async function setCheckers(patch: Record<string, unknown>) {
  const cur = await call('GET', '/admin/settings', { token: root });
  const r = await call('PUT', '/admin/settings/checkers', { token: root, body: { ...cur.body.settings.checkers, ...patch } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  clearPublicMemo();
}
const onSale = { bece: { enabled: true, priceGhs: 12 }, wassce: { enabled: true, priceGhs: 18 } };

let seq = 0;
const ikey = () => `chk-${Date.now()}-${++seq}-xxxx`;
let ipSeq = 0;
const freshIp = () => ({ 'CF-Connecting-IP': `10.9.${Math.floor(ipSeq / 250)}.${(ipSeq++ % 250) + 1}` });
const paidWebhook = (reference: string, amount: number = cloud.gatewayAmounts.get(reference) ?? 0) => {
  const raw = JSON.stringify({ event: 'charge.success', data: { reference, amount, currency: 'GHS', status: 'success' } });
  return call('POST', '/webhooks/paystack', { raw, headers: { 'x-paystack-signature': createHmac('sha512', PAYSTACK_SECRET).update(raw).digest('hex') } });
};
function resetSupplier() {
  cloud.put('systemStatus/vasSupplier_idatagh', { paused: false, minute: '', minuteCount: 0 });
  resetSupplierCaches();
  clearPublicMemo();
}
async function guestBuy(exam: 'bece' | 'wassce' = 'bece', phone = '0241234567', email?: string) {
  h.reset();
  const r = await call('POST', '/public/checkers/orders', { headers: { 'Idempotency-Key': ikey(), ...freshIp() }, body: { exam, phone, ...(email ? { email } : {}) } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body as { order: { id: string; amountGhs: number }; checkoutUrl: string; accessKey: string };
}
const order = (id: string) => cloud.get(`checkerOrders/${id}`)!;
const minuteJob = async (minute: number) => {
  const scheduled = worker.scheduled as (c: unknown, e: Env, x: unknown) => Promise<void>;
  await scheduled({ cron: '*/5 * * * *', scheduledTime: Date.UTC(2026, 0, 1, 10, minute), noRetry() {} }, h.env, { waitUntil() {}, passThroughOnException() {} });
};
function due(id: string, holdEnded = false) {
  const past = new Date(Date.now() - 60_000).toISOString();
  cloud.put(`checkerOrders/${id}`, { ...order(id), nextRetryAt: past, leaseUntil: null, ...(holdEnded ? { holdUntil: past } : {}) });
}
const allPins = () => [...cloud.idatagh.orders.values()].map((o) => o.pin);

// =====================================================================
section('Catalogue and stock');

await step('nothing is on sale until an exam is switched on and priced', async () => {
  resetSupplier();
  const r = await call('GET', '/public/checkers');
  assert.equal(r.status, 200);
  assert.ok(r.body.items.every((i: { available: boolean }) => !i.available));
  const buy = await call('POST', '/public/checkers/orders', { headers: { 'Idempotency-Key': ikey(), ...freshIp() }, body: { exam: 'bece', phone: '0241234567' } });
  assert.equal(buy.status, 409);
  assert.equal(cloud.idatagh.requests.filter((x) => x.startsWith('GET /checker-info')).length, 0, 'not on sale: the supplier is not asked');
});

await step('on sale: price, stock and each exam\'s own results website; no supplier cost shown', async () => {
  await setCheckers({ products: onSale });
  const r = await call('GET', '/public/checkers');
  const bece = r.body.items.find((i: { exam: string }) => i.exam === 'bece');
  const wassce = r.body.items.find((i: { exam: string }) => i.exam === 'wassce');
  assert.equal(bece.available, true);
  assert.equal(bece.priceGhs, 12);
  assert.equal(bece.website, 'https://eresults.waecgh.org/');
  assert.equal(wassce.website, 'https://ghana.waecdirect.org/');
  assert.ok(!JSON.stringify(r.body).includes('"price":10'), 'supplier cost never public');
  assert.ok(!/idatagh/i.test(JSON.stringify(r.body)), 'supplier name never public');
});

await step('stock is cached (at most one checker-info per 2 minutes)', async () => {
  resetSupplier();
  const before = cloud.idatagh.requests.length;
  for (let i = 0; i < 5; i++) { clearPublicMemo('checkers:catalog'); await call('GET', '/public/checkers'); }
  assert.equal(cloud.idatagh.requests.length - before, 1);
});

await step('out of stock: "temporarily unavailable" and no payment is started', async () => {
  resetSupplier();
  cloud.idatagh.exams[0].in_stock = false;
  const initsBefore = cloud.gatewayAmounts.size;
  const r = await call('POST', '/public/checkers/orders', { headers: { 'Idempotency-Key': ikey(), ...freshIp() }, body: { exam: 'bece', phone: '0241234567' } });
  assert.equal(r.status, 409);
  assert.match(r.body.message ?? r.body.error?.message ?? JSON.stringify(r.body), /temporarily unavailable/i);
  assert.equal(cloud.gatewayAmounts.size, initsBefore, 'no Paystack checkout');
  cloud.idatagh.exams[0].in_stock = true;
  resetSupplier();
});

// =====================================================================
section('Buying one checker');

let guestOrder = '';
let guestKey = '';
await step('guest checkout: amount is price + service charge, phone not sent to the supplier', async () => {
  resetSupplier();
  const b = await guestBuy('bece', '0241234567', 'ama@example.com');
  guestOrder = b.order.id;
  guestKey = b.accessKey;
  assert.match(guestOrder, /^pjk_[a-f0-9]{24}$/);
  assert.equal(b.order.amountGhs, 12);
  assert.equal(cloud.gatewayAmounts.get(guestOrder), 1224, '12.00 + 2% service charge');
  assert.equal(cloud.idatagh.purchases.length, 0, 'nothing bought before payment');
});

await step('no PIN without payment: the link shows no PIN while unpaid', async () => {
  const r = await call('POST', `/public/checkers/orders/${guestOrder}/pins`, { headers: freshIp(), body: { key: guestKey } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.pins, []);
  assert.equal(cloud.list('checkerPins').length, 0);
});

await step('a payment of the wrong amount buys nothing and needs review', async () => {
  const b = await guestBuy('bece', '0241234500');
  const w = await paidWebhook(b.order.id, 1000);
  assert.equal(w.status, 200);
  assert.equal(order(b.order.id).orderStatus, 'needs_attention');
  assert.equal(cloud.idatagh.purchases.filter((p) => String(p.client_reference).startsWith(b.order.id)).length, 0);
});

await step('after Paystack confirms: bought once, PIN encrypted, texted from PJ-Connect (the default), emailed', async () => {
  const smsBefore = cloud.provider.messages.length;
  const w = await paidWebhook(guestOrder);
  assert.equal(w.status, 200, JSON.stringify(w.body));
  const o = order(guestOrder);
  assert.equal(o.orderStatus, 'delivered');
  const purchases = cloud.idatagh.purchases.filter((p) => String(p.client_reference).startsWith(guestOrder));
  assert.equal(purchases.length, 1);
  assert.equal(purchases[0].client_reference, `${guestOrder}-1`);
  assert.equal(purchases[0].phone, undefined, 'buyer phone not passed to iDataGH (setting off)');
  assert.equal(o.costGhs, 10, 'real cost recorded');
  const pinDoc = cloud.get(`checkerPins/${guestOrder}-1`)!;
  const pin = cloud.idatagh.orders.get(`${guestOrder}-1`)!.pin;
  assert.ok(pinDoc.sealed && !JSON.stringify(pinDoc).includes(pin), 'stored encrypted only');
  const sms = cloud.provider.messages.slice(smsBefore);
  assert.equal(sms.length, 1);
  assert.equal(sms[0].sender, 'PJ-Connect');
  assert.deepEqual(sms[0].to, ['233241234567']);
  assert.ok(sms[0].message.includes(pin) && sms[0].message.includes('eresults.waecgh.org'));
  assert.ok(!/\bPIN\b/.test(sms[0].message), 'avoids the word "PIN" (SMS filters)');
  const mail = cloud.emails.find((e) => e.to.includes('ama@example.com') && /BECE results checker/.test(e.subject));
  assert.ok(mail && mail.text.includes(pin), 'buyer emailed');
});

await step('a repeated payment webhook never buys again', async () => {
  await paidWebhook(guestOrder);
  await paidWebhook(guestOrder);
  assert.equal(cloud.idatagh.purchases.filter((p) => String(p.client_reference).startsWith(guestOrder)).length, 1);
  assert.equal(cloud.idatagh.orders.size, [...cloud.idatagh.orders.keys()].length);
});

await step('the private link shows the serial and PIN; the order ID alone does not', async () => {
  const pin = cloud.idatagh.orders.get(`${guestOrder}-1`)!;
  const withKey = await call('POST', `/public/checkers/orders/${guestOrder}/pins`, { headers: freshIp(), body: { key: guestKey } });
  assert.equal(withKey.status, 200);
  assert.equal(withKey.body.pins[0].pin, pin.pin);
  assert.equal(withKey.body.pins[0].serial, pin.serial);
  assert.equal(withKey.headers.get('cache-control'), 'no-store');
  const status = await call('GET', `/public/checkers/orders/${guestOrder}`);
  assert.equal(status.status, 200);
  assert.ok(!JSON.stringify(status.body).includes(pin.pin));
  const track = await call('GET', '/public/checkers/track?q=0241234567', { headers: freshIp() });
  assert.equal(track.body.orders.length >= 1, true);
  assert.ok(!JSON.stringify(track.body).includes(pin.pin), 'tracking never shows a PIN');
});

await step('wrong keys are refused, and 10 lock the order for an hour (even the right key)', async () => {
  const b = await guestBuy('bece', '0241234511');
  await paidWebhook(b.order.id);
  for (let i = 0; i < 10; i++) {
    const r = await call('POST', `/public/checkers/orders/${b.order.id}/pins`, { headers: freshIp(), body: { key: `wrong-key-${i}-xxxxxxxxxxxx` } });
    assert.equal(r.status, 403);
  }
  const locked = await call('POST', `/public/checkers/orders/${b.order.id}/pins`, { headers: freshIp(), body: { key: b.accessKey } });
  assert.equal(locked.status, 429);
});

await step('PIN lookups are rate-limited per IP', async () => {
  h.reset();
  let last = 0;
  for (let i = 0; i < 32; i++) {
    last = (await call('POST', `/public/checkers/orders/${guestOrder}/pins`, { headers: { 'CF-Connecting-IP': '10.77.0.1' }, body: { key: guestKey } })).status;
  }
  assert.equal(last, 429);
  h.reset();
});

await step('"Find my checker": order ID + phone opens the PIN and gives this device a key; a wrong number is refused and counts towards the lock; unpaid is not found; limited per visitor', async () => {
  const pin = cloud.idatagh.orders.get(`${guestOrder}-1`)!;
  const ok = await call('POST', '/public/checkers/find', { headers: freshIp(), body: { orderId: guestOrder.toUpperCase(), phone: '024 123 4567' } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.pins[0].pin, pin.pin);
  assert.equal(ok.body.key, guestKey, 'same private key as the link');
  assert.equal(ok.headers.get('cache-control'), 'no-store');
  const wrong = await call('POST', '/public/checkers/find', { headers: freshIp(), body: { orderId: guestOrder, phone: '0241234500' } });
  assert.equal(wrong.status, 403);
  assert.ok(!JSON.stringify(wrong.body).includes(pin.pin));
  assert.equal(order(guestOrder).accessFailures, 1);
  // The right number resets the count.
  assert.equal((await call('POST', '/public/checkers/find', { headers: freshIp(), body: { orderId: guestOrder, phone: '0241234567' } })).status, 200);
  assert.equal(order(guestOrder).accessFailures, 0);
  // Unpaid: not found, and no PIN.
  const unpaid = await guestBuy('bece', '0241234588');
  assert.equal((await call('POST', '/public/checkers/find', { headers: freshIp(), body: { orderId: unpaid.order.id, phone: '0241234588' } })).status, 404);
  // 10 wrong numbers lock the order (even the right number then).
  const b = await guestBuy('bece', '0241234512');
  await paidWebhook(b.order.id);
  for (let i = 0; i < 10; i++) assert.equal((await call('POST', '/public/checkers/find', { headers: freshIp(), body: { orderId: b.order.id, phone: `02412340${String(i).padStart(2, '0')}` } })).status, 403);
  assert.equal((await call('POST', '/public/checkers/find', { headers: freshIp(), body: { orderId: b.order.id, phone: '0241234512' } })).status, 429);
  // Per visitor: 10 lookups every 10 minutes.
  h.reset();
  let last = 0;
  for (let i = 0; i < 11; i++) last = (await call('POST', '/public/checkers/find', { headers: { 'CF-Connecting-IP': '10.78.0.1' }, body: { orderId: guestOrder, phone: '0241234567' } })).status;
  assert.equal(last, 429);
  h.reset();
});

await step('sign-up: paid guest checkers bought with that email join the new account; other emails and unpaid orders stay guest', async () => {
  resetSupplier();
  const mineA = await guestBuy('bece', '0241234521', 'efua@example.com');
  await paidWebhook(mineA.order.id);
  resetSupplier();
  const unpaid = await guestBuy('bece', '0241234522', 'efua@example.com');
  resetSupplier();
  const someoneElse = await guestBuy('bece', '0241234523', 'kwame@example.com');
  await paidWebhook(someoneElse.order.id);
  const token = await h.signUp('efua', 'efua@example.com', 'Efua Ventures');
  const list = await call('GET', '/customer/checkers/orders', { token });
  assert.deepEqual(list.body.orders.map((o: { id: string }) => o.id), [mineA.order.id]);
  const opened = await call('GET', `/customer/checkers/orders/${mineA.order.id}`, { token });
  assert.equal(opened.status, 200);
  assert.equal(opened.body.pins.length, 1);
  assert.equal(order(unpaid.order.id).projectId, 'guest');
  assert.equal(order(someoneElse.order.id).projectId, 'guest');
  assert.ok(order(mineA.order.id).linkedFromGuestAt);
  assert.equal(order(mineA.order.id).paymentStatus, 'paid', 'payment record unchanged');
});

await step('resend: to the original number only, once per 10 minutes', async () => {
  const smsBefore = cloud.provider.messages.length;
  const r1 = await call('POST', `/public/checkers/orders/${guestOrder}/resend`, { headers: freshIp() });
  assert.equal(r1.status, 200, JSON.stringify(r1.body));
  assert.equal(r1.body.sent, true);
  const r2 = await call('POST', `/public/checkers/orders/${guestOrder}/resend`, { headers: freshIp() });
  assert.equal(r2.status, 429);
  const sms = cloud.provider.messages.slice(smsBefore);
  assert.equal(sms.length, 1);
  assert.deepEqual(sms[0].to, ['233241234567']);
});

await step('the text fails: the order still completes, serial and PIN on the page and link, admin alerted (no PIN in the alert or email)', async () => {
  resetSupplier();
  const b = await guestBuy('bece', '0241234599');
  const emailsBefore = cloud.emails.length;
  cloud.provider.mode = 'http400';
  try {
    const w = await paidWebhook(b.order.id);
    assert.equal(w.status, 200, JSON.stringify(w.body));
  } finally {
    cloud.provider.mode = 'ok';
  }
  const o = order(b.order.id);
  assert.equal(o.orderStatus, 'delivered');
  assert.equal(o.smsFailed, true);
  assert.ok(o.smsError);
  const pin = cloud.idatagh.orders.get(`${b.order.id}-1`)!.pin;
  const viaLink = await call('POST', `/public/checkers/orders/${b.order.id}/pins`, { headers: freshIp(), body: { key: b.accessKey } });
  assert.equal(viaLink.body.pins[0].pin, pin, 'PIN still on the order page and link');
  const alerts = await call('GET', '/admin/alerts', { token: root });
  const a = alerts.body.alerts.find((x: { type: string }) => x.type === 'checker_sms_failed');
  assert.ok(a, 'bell alert');
  assert.ok(!JSON.stringify(a).includes(pin));
  const mail = cloud.emails.slice(emailsBefore).find((e) => /Checker text not sent/.test(e.subject));
  assert.ok(mail, 'admin emailed');
  assert.ok(!JSON.stringify(mail).includes(pin), 'no PIN in the admin email');
  const list = await call('GET', '/admin/checkers/orders?status=sms', { token: root });
  assert.ok(list.body.orders.some((x: { id: string }) => x.id === b.order.id));
  // Admin fixes the sender ID and resends: the flag and the alert clear.
  const r = await call('POST', `/admin/checkers/orders/${b.order.id}/resend`, { token: root });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(order(b.order.id).smsFailed, false);
  const after = await call('GET', '/admin/alerts', { token: root });
  assert.ok(!after.body.alerts.some((x: { type: string }) => x.type === 'checker_sms_failed'));
});

await step('automatic text refused by the content filter: order still completes, bell names which text, no PIN in the alert', async () => {
  resetSupplier();
  const b = await guestBuy('bece', '0241234598');
  cloud.provider.mode = 'prohibited';
  try {
    assert.equal((await paidWebhook(b.order.id)).status, 200);
  } finally {
    cloud.provider.mode = 'ok';
  }
  const o = order(b.order.id);
  assert.equal(o.orderStatus, 'delivered');
  assert.match(String(o.smsError), /prohibited content/);
  const pin = cloud.idatagh.orders.get(`${b.order.id}-1`)!.pin;
  const alerts = await call('GET', '/admin/alerts', { token: root });
  const a = alerts.body.alerts.find((x: { type: string }) => x.type === 'sms_content_refused');
  assert.ok(a, 'content-refusal bell alert');
  assert.match(a.body, /Results checker PIN/);
  assert.ok(!JSON.stringify(a).includes(pin), 'no PIN in the alert');
  assert.equal(cloud.get('systemStatus/smsContent')?.lastTemplate, 'checker_pin');
});

await step('every automatic text avoids the words the content filter has refused (data, money, refund, bundle, sizes), and costs one plain-text part where it can', async () => {
  const sms = await import('../src/services/autoSms');
  const { VERIFY_SMS } = await import('../src/services/mtnVerification');
  const texts = [
    VERIFY_SMS,
    sms.checkerPinSms({ examName: 'WASSCE', serial: 'WAS123', pin: '1234567890', site: 'ghana.waecdirect.org', orderId: 'pjc_abc' }),
    sms.checkerReturnedSms({ examName: 'BECE', orderId: 'pjc_abc', amount: 'GH₵20.40' }),
    sms.mtnApprovedSms('pjd_abc'),
    sms.mtnNotApprovedSms('pjd_abc'),
  ];
  for (const t of texts) assert.deepEqual(sms.smsWordingRisks(t), [], t);
  assert.ok(!texts[2].includes('₵'), 'amount in GHS, not the Unicode cedi sign');
  // Admin alert texts carry provider details we don't control: they are cleaned before sending.
  const raw = 'ProfJero: order pjd_1 on hold, MTN 1GB data. Data provider refused the order: refund pending, money held. Network could not deliver the bundle.';
  assert.deepEqual(sms.smsWordingRisks(sms.smsSafe(raw)), [], sms.smsSafe(raw));
  assert.ok(sms.smsWordingRisks(raw).length >= 3, 'the check itself spots them');
});

let custToken = '';
let custOrder = '';
await step('signed-in customer: order history shows the PIN for their own order only', async () => {
  custToken = await h.signUp('kofi', 'kofi@example.com', 'Kofi School');
  const other = await h.signUp('yaa', 'yaa@example.com', 'Yaa Shop');
  resetSupplier();
  const r = await call('POST', '/customer/checkers/orders', { token: custToken, headers: { 'Idempotency-Key': ikey() }, body: { exam: 'wassce', phone: '0201234567' } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  custOrder = r.body.order.id;
  await paidWebhook(custOrder);
  const mine = await call('GET', `/customer/checkers/orders/${custOrder}`, { token: custToken });
  assert.equal(mine.status, 200);
  assert.equal(mine.body.pins.length, 1);
  assert.equal(mine.body.pins[0].website, 'https://ghana.waecdirect.org/');
  const theirs = await call('GET', `/customer/checkers/orders/${custOrder}`, { token: other });
  assert.equal(theirs.status, 404);
  const list = await call('GET', '/customer/checkers/orders', { token: custToken });
  assert.equal(list.body.orders.length, 1);
  assert.ok(!JSON.stringify(list.body).includes(mine.body.pins[0].pin), 'lists never include PINs');
  const notes = cloud.list('notifications').filter((n) => String(n.data.title ?? '').includes('WASSCE'));
  assert.ok(notes.length >= 1, 'in-app note');
});

// =====================================================================
section('Unclear replies and holds');

await step('lost reply: retried with the same reference, which returns the same PIN (no double charge)', async () => {
  resetSupplier();
  cloud.idatagh.mode = 'lostReply';
  const b = await guestBuy('bece', '0241234522');
  const balanceBefore = cloud.idatagh.balance;
  await paidWebhook(b.order.id);
  assert.notEqual(order(b.order.id).orderStatus, 'delivered');
  assert.equal(order(b.order.id).lastOutcome, 'unknown');
  cloud.idatagh.mode = 'ok';
  due(b.order.id);
  await minuteJob(0);
  const o = order(b.order.id);
  assert.equal(o.orderStatus, 'delivered');
  const refs = cloud.idatagh.purchases.filter((p) => String(p.client_reference).startsWith(b.order.id)).map((p) => p.client_reference);
  assert.deepEqual(refs, [`${b.order.id}-1`, `${b.order.id}-1`], 'same reference both times');
  assert.equal(balanceBefore - cloud.idatagh.balance, 10, 'charged once');
});

await step('"request_in_progress": stays processing, retried shortly with the same reference', async () => {
  resetSupplier();
  cloud.idatagh.mode = 'busy';
  const b = await guestBuy('bece', '0241234533');
  await paidWebhook(b.order.id);
  const o = order(b.order.id);
  assert.equal(o.orderStatus, 'processing');
  assert.ok(Date.parse(String(o.nextRetryAt)) - Date.now() <= 61_000);
  cloud.idatagh.mode = 'ok';
  due(b.order.id);
  await minuteJob(5);
  assert.equal(order(b.order.id).orderStatus, 'delivered');
});

let heldOrder = '';
await step('out of stock after payment: on hold, admin alerted at once, buyer told (no PIN), retried every 5 minutes', async () => {
  resetSupplier();
  cloud.idatagh.mode = 'outOfStock';
  const emailsBefore = cloud.emails.length;
  const b = await guestBuy('bece', '0241234544', 'esi@example.com');
  heldOrder = b.order.id;
  await paidWebhook(heldOrder);
  const o = order(heldOrder);
  assert.equal(o.orderStatus, 'on_hold');
  assert.match(String(o.holdReason), /out of stock/i);
  const hours = (Date.parse(String(o.holdUntil)) - Date.parse(String(o.paymentConfirmedAt))) / 3600_000;
  assert.ok(Math.abs(hours - 2) < 0.01, 'hold window: 2 hours by default');
  const retryIn = Date.parse(String(o.nextRetryAt)) - Date.now();
  assert.ok(retryIn > 4 * 60_000 && retryIn <= 5 * 60_000 + 1000, 'retry in 5 minutes');
  assert.ok(cloud.emails.slice(emailsBefore).some((e) => e.to.includes('ops@example.com') && /on hold/i.test(e.subject)));
  const alerts = await call('GET', '/admin/alerts', { token: root });
  assert.ok(alerts.body.alerts.some((a: { type: string }) => a.type === 'checker_orders_held'));
  // Retry still out of stock: nothing changes, one more attempt.
  due(heldOrder);
  await minuteJob(10);
  assert.equal(order(heldOrder).orderStatus, 'on_hold');
  assert.equal(cloud.idatagh.purchases.filter((p) => String(p.client_reference).startsWith(heldOrder)).length, 2);
});

await step('held order bought on a later retry once stock is back', async () => {
  cloud.idatagh.mode = 'ok';
  due(heldOrder);
  await minuteJob(0);
  assert.equal(order(heldOrder).orderStatus, 'delivered');
  const alerts = await call('GET', '/admin/alerts', { token: root });
  assert.ok(!alerts.body.alerts.some((a: { type: string }) => a.type === 'checker_orders_held'));
});

await step('hold window ends while still unavailable: refunded in full automatically, buyer told without the word "refund" in the SMS', async () => {
  resetSupplier();
  cloud.idatagh.mode = 'lowBalance';
  const b = await guestBuy('bece', '0241234555');
  await paidWebhook(b.order.id);
  assert.equal(order(b.order.id).orderStatus, 'on_hold');
  assert.match(String(order(b.order.id).holdReason), /balance/i);
  const smsBefore = cloud.provider.messages.length;
  due(b.order.id, true);
  await minuteJob(5);
  const o = order(b.order.id);
  assert.equal(o.orderStatus, 'refunded');
  assert.ok(cloud.refunds.includes(b.order.id));
  assert.equal(cloud.list('checkerPins').filter((p) => p.id.startsWith(b.order.id)).length, 0);
  const sms = cloud.provider.messages.slice(smsBefore);
  assert.equal(sms.length, 1, 'the text was accepted (no blocked words)');
  cloud.idatagh.mode = 'ok';
});

await step('hold window ends with the outcome still unknown: needs attention, NOT refunded', async () => {
  resetSupplier();
  cloud.idatagh.mode = 'network';
  const b = await guestBuy('bece', '0241234566');
  await paidWebhook(b.order.id);
  due(b.order.id, true);
  await minuteJob(10);
  const o = order(b.order.id);
  assert.equal(o.orderStatus, 'needs_attention');
  assert.ok(!cloud.refunds.includes(b.order.id));
  // The admin retries: iDataGH answers, it's delivered.
  cloud.idatagh.mode = 'ok';
  resetSupplier();
  const r = await call('POST', `/admin/checkers/orders/${b.order.id}/retry`, { token: root });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.order.orderStatus, 'delivered');
});

await step('our API key refused: iDataGH requests stop, alert, order held; Resume restarts', async () => {
  resetSupplier();
  cloud.idatagh.mode = 'invalidKey';
  const b = await guestBuy('wassce', '0241234577').catch(() => null);
  // checker-info fails with the bad key, so no checkout is offered.
  assert.equal(b, null, 'no sale while our key is refused');
  // A paid order already in flight when the key breaks:
  cloud.idatagh.mode = 'ok';
  resetSupplier();
  const b2 = await guestBuy('wassce', '0241234578');
  cloud.idatagh.mode = 'invalidKey';
  await paidWebhook(b2.order.id);
  assert.equal(order(b2.order.id).orderStatus, 'on_hold');
  assert.equal(cloud.get('systemStatus/vasSupplier_idatagh')!.paused, true);
  const reqs = cloud.idatagh.requests.length;
  due(b2.order.id);
  await minuteJob(0);
  assert.equal(cloud.idatagh.requests.length, reqs, 'nothing sent while stopped');
  cloud.idatagh.mode = 'ok';
  const resume = await call('POST', '/admin/checkers/supplier/resume', { token: root });
  assert.equal(resume.status, 200);
  due(b2.order.id);
  await minuteJob(5);
  assert.equal(order(b2.order.id).orderStatus, 'delivered');
});

await step('a refused request (invalid phone) is refunded at once', async () => {
  resetSupplier();
  await setCheckers({ sendPhoneToSupplier: true });
  cloud.idatagh.mode = 'badPhone';
  const b = await guestBuy('bece', '0241234588');
  await paidWebhook(b.order.id);
  assert.equal(order(b.order.id).orderStatus, 'refunded');
  assert.equal(cloud.idatagh.purchases.at(-1)!.phone, '0241234588', 'phone passed when the setting is on');
  cloud.idatagh.mode = 'ok';
  await setCheckers({ sendPhoneToSupplier: false });
});

await step('a failed gateway refund: kept, flagged, never bought later; admin can mark refunded', async () => {
  resetSupplier();
  cloud.idatagh.mode = 'paused';
  cloud.refundMode = 'error';
  const b = await guestBuy('bece', '0241234599');
  await paidWebhook(b.order.id);
  due(b.order.id, true);
  await minuteJob(10);
  let o = order(b.order.id);
  assert.notEqual(o.orderStatus, 'refunded');
  assert.ok(o.refundError);
  const alerts = await call('GET', '/admin/alerts', { token: root });
  assert.ok(alerts.body.alerts.some((a: { type: string }) => a.type === 'checker_refunds_failed'));
  cloud.idatagh.mode = 'ok';
  due(b.order.id);
  await minuteJob(0);
  assert.equal(cloud.idatagh.purchases.filter((p) => String(p.client_reference).startsWith(b.order.id) && cloud.idatagh.orders.has(String(p.client_reference))).length, 0, 'not bought after a refund attempt');
  cloud.refundMode = 'ok';
  const bad = await call('POST', `/admin/checkers/orders/${b.order.id}/mark-refunded`, { token: root, body: {} });
  assert.equal(bad.status, 400, 'a note is required');
  const m = await call('POST', `/admin/checkers/orders/${b.order.id}/mark-refunded`, { token: fin, body: { note: 'Sent back by MoMo on 23 Dec' } });
  assert.equal(m.status, 200, JSON.stringify(m.body));
  o = order(b.order.id);
  assert.equal(o.orderStatus, 'refunded');
  assert.equal(o.refundStatus, 'manual');
});

await step('a delivered order can never be refunded', async () => {
  const r = await call('POST', `/admin/checkers/orders/${guestOrder}/refund`, { token: root });
  assert.equal(r.status, 409);
  assert.ok(!cloud.refunds.includes(guestOrder));
});

await step('purchase and refund race: only one wins', async () => {
  resetSupplier();
  cloud.idatagh.mode = 'outOfStock';
  const b = await guestBuy('bece', '0241234600');
  await paidWebhook(b.order.id);
  cloud.idatagh.mode = 'ok';
  due(b.order.id);
  const [a, r] = await Promise.all([
    call('POST', `/admin/checkers/orders/${b.order.id}/retry`, { token: root }),
    call('POST', `/admin/checkers/orders/${b.order.id}/refund`, { token: root }),
  ]);
  const o = order(b.order.id);
  const bought = cloud.idatagh.orders.has(`${b.order.id}-1`);
  const refunded = cloud.refunds.includes(b.order.id);
  assert.ok(!(bought && refunded), `never both (retry ${a.status}, refund ${r.status})`);
  assert.ok(bought || refunded || o.orderStatus === 'on_hold');
});

// =====================================================================
section('Admin');

await step('products: price, supplier cost, profit after the gateway fee, below-cost warning', async () => {
  resetSupplier();
  await setCheckers({ products: { bece: { enabled: true, priceGhs: 12 }, wassce: { enabled: true, priceGhs: 15 } } });
  const r = await call('GET', '/admin/checkers', { token: fin });
  assert.equal(r.status, 200);
  const bece = r.body.products.find((p: { exam: string }) => p.exam === 'bece');
  const wassce = r.body.products.find((p: { exam: string }) => p.exam === 'wassce');
  assert.equal(bece.costGhs, 10);
  // 12 + 2% = 12.24; fee 1.98% of 12.24 = 0.24; profit = 12.24 − 0.24 − 10 = 2.00
  assert.equal(bece.profitGhs, 2);
  assert.equal(bece.belowCost, false);
  // 15 + 2% = 15.30; fee 0.303; profit −0.003: a (tiny) loss, so it's flagged.
  assert.equal(wassce.belowCost, true);
  await setCheckers({ products: onSale });
});

await step('orders list has no PINs; only super admin/admin can reveal, and each reveal is audited (without the PIN)', async () => {
  const list = await call('GET', '/admin/checkers/orders', { token: viewer });
  assert.equal(list.status, 200);
  for (const p of allPins()) assert.ok(!JSON.stringify(list.body).includes(p));
  for (const t of [fin, sup, viewer]) {
    const r = await call('POST', `/admin/checkers/orders/${guestOrder}/reveal`, { token: t });
    assert.equal(r.status, 403);
  }
  const auditBefore = cloud.list('auditLogs').length;
  const r = await call('POST', `/admin/checkers/orders/${guestOrder}/reveal`, { token: root });
  assert.equal(r.status, 200);
  assert.equal(r.body.pins[0].pin, cloud.idatagh.orders.get(`${guestOrder}-1`)!.pin);
  const audit = cloud.list('auditLogs').slice(auditBefore);
  const entry = audit.find((a) => a.data.action === 'Revealed results checker PIN');
  assert.ok(entry, 'audited');
  assert.equal(entry!.data.targetId, guestOrder);
  assert.equal(entry!.data.actorEmail, 'root@ops.example');
});

await step('admin "Resend to customer" sends without showing the PIN, within the same limit', async () => {
  const r = await call('POST', `/admin/checkers/orders/${custOrder}/resend`, { token: sup });
  assert.equal(r.status, 200);
  assert.ok(!allPins().some((p) => JSON.stringify(r.body).includes(p)));
  const again = await call('POST', `/admin/checkers/orders/${custOrder}/resend`, { token: sup });
  assert.equal(again.status, 429);
});

// =====================================================================
section('Webhook');

await step('register: iDataGH gets our address; the secret is stored encrypted and never returned', async () => {
  const r = await call('POST', '/admin/checkers/webhook/register', { token: root });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(cloud.idatagh.webhookUrl, `https://profjero-sms-api-prod.amoakob947.workers.dev/webhooks/vas/idatagh/${WEBHOOK_TOKEN}`);
  assert.equal(r.body.ok, true);
  assert.equal(r.body.secretSource, 'database');
  assert.ok(!JSON.stringify(r.body).includes(cloud.idatagh.webhookSecret));
  assert.ok(!JSON.stringify(cloud.get('providerSecrets/idatagh')).includes(cloud.idatagh.webhookSecret), 'stored encrypted');
});

const signed = (body: unknown, secret = cloud.idatagh.webhookSecret) => {
  const raw = JSON.stringify(body);
  return { raw, headers: { 'X-Tera-Signature': createHmac('sha256', secret).update(raw).digest('hex') } };
};
const pinOrderId = () => String(cloud.idatagh.orders.get(`${guestOrder}-1`)!.order_id);

await step('a signed event is accepted and noted; nothing is bought or refunded from it', async () => {
  resetSupplierCaches();
  const purchases = cloud.idatagh.purchases.length;
  const refunds = cloud.refunds.length;
  const r = await call('POST', `/webhooks/vas/idatagh/${WEBHOOK_TOKEN}`, signed({ event: 'order.completed', order_id: Number(pinOrderId()), status: 'completed', status_label: 'Completed', amount: 10, network: 'BECE', beneficiary: '' }));
  assert.equal(r.status, 200);
  assert.equal(cloud.get(`checkerPins/${guestOrder}-1`)!.supplierStatus, 'completed');
  assert.equal(cloud.idatagh.purchases.length, purchases);
  assert.equal(cloud.refunds.length, refunds);
});

await step('a replayed event is de-duplicated', async () => {
  const body = { event: 'order.completed', order_id: Number(pinOrderId()), status: 'completed' };
  await call('POST', `/webhooks/vas/idatagh/${WEBHOOK_TOKEN}`, signed(body));
  const before = cloud.list('vasWebhookEvents').length;
  const r = await call('POST', `/webhooks/vas/idatagh/${WEBHOOK_TOKEN}`, signed(body));
  assert.equal(r.status, 200);
  assert.equal(cloud.list('vasWebhookEvents').length, before);
  assert.ok(logged.some((l) => l.includes('repeat, ignored')));
});

await step('wrong signature, missing signature or wrong path token: refused with 401', async () => {
  const body = { event: 'order.completed', order_id: 1, status: 'completed' };
  const bad = await call('POST', `/webhooks/vas/idatagh/${WEBHOOK_TOKEN}`, signed(body, 'not-the-secret'));
  assert.equal(bad.status, 401);
  const none = await call('POST', `/webhooks/vas/idatagh/${WEBHOOK_TOKEN}`, { raw: JSON.stringify(body) });
  assert.equal(none.status, 401);
  const path = await call('POST', '/webhooks/vas/idatagh/wrong-token', signed(body));
  assert.equal(path.status, 401);
});

await step('a lost webhook changes nothing: the purchase reply already delivered the PIN', async () => {
  resetSupplier();
  const b = await guestBuy('wassce', '0241234611');
  await paidWebhook(b.order.id);
  assert.equal(order(b.order.id).orderStatus, 'delivered');
});

// =====================================================================
section('PIN key recovery');

await step('with a new CHECKER_PIN_KEY old PINs can\'t be read; recovery fetches them again and re-encrypts', async () => {
  const newKey = 'a-brand-new-checker-pin-key-987654321';
  const delivered = cloud.list('checkerPins').length;
  const before = await call('GET', `/customer/checkers/orders/${custOrder}`, { token: custToken, env: { CHECKER_PIN_KEY: newKey } });
  assert.notEqual(before.status, 200, 'unreadable with another key');
  resetSupplier();
  let cursor: string | null = null as string | null;
  let recovered = 0;
  for (let i = 0; i < 10; i++) {
    const r: { status: number; body: any } = await call('POST', '/admin/checkers/recovery/pins', { token: root, body: { cursor }, env: { CHECKER_PIN_KEY: newKey } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    recovered += r.body.recovered;
    assert.ok(!allPins().some((p) => JSON.stringify(r.body).includes(p)), 'recovery never returns PINs');
    cursor = r.body.nextCursor;
    if (!cursor) break;
  }
  assert.equal(recovered, delivered);
  const after = await call('GET', `/customer/checkers/orders/${custOrder}`, { token: custToken, env: { CHECKER_PIN_KEY: newKey } });
  assert.equal(after.status, 200);
  assert.equal(after.body.pins[0].pin, cloud.idatagh.orders.get(`${custOrder}-1`)!.pin);
});

// =====================================================================
section('PINs never leak');

await step('no PIN in any log line', async () => {
  const pins = allPins();
  assert.ok(pins.length >= 5);
  for (const p of pins) assert.ok(!logged.some((l) => l.includes(p)), `PIN ${p.slice(0, 4)}… appeared in a log`);
});

await step('no PIN in any stored record except the encrypted one (orders, notifications, audit, calls, alerts)', async () => {
  const pins = allPins();
  for (const [path, d] of cloud.docs) {
    if (path.startsWith('checkerPins/')) continue;
    const s = JSON.stringify(d.fields);
    for (const p of pins) assert.ok(!s.includes(p), `PIN found in ${path.split('/')[0]}`);
  }
});

await step('no PIN in any admin email', async () => {
  const pins = allPins();
  for (const e of cloud.emails.filter((x) => x.to.includes('ops@example.com'))) {
    for (const p of pins) assert.ok(!e.text.includes(p), `PIN in admin email "${e.subject}"`);
  }
});


await step('short references: PJC-YYMM-NNNN on every new checker; it opens the PIN only with the phone and the same attempt limits, never on its own; admin finds it', async () => {
  const month = new Date().toISOString().slice(2, 7).replace('-', '');
  const a = await guestBuy('bece', '0241239001');
  const b = await guestBuy('bece', '0241239002');
  const refA = String((a.order as { ref?: string }).ref);
  const refB = String((b.order as { ref?: string }).ref);
  assert.match(refA, new RegExp(`^PJC-${month}-\\d{4}$`));
  assert.notEqual(refA, refB);
  assert.equal(order(a.order.id).ref, refA);
  await paidWebhook(a.order.id);
  await minuteJob(5);
  // The text carries the short reference, never the long ID.
  const text = cloud.provider.messages.filter((m) => /results checker/i.test(m.message)).at(-1)?.message ?? '';
  assert.ok(text.includes(refA) && !text.includes(a.order.id), text);

  // Status tracking refuses a bare reference: it is easy to guess.
  assert.equal((await call('GET', `/public/checkers/track?q=${refA}`, { headers: freshIp() })).status, 400);
  const tracked = await call('GET', '/public/checkers/track?q=0241239001', { headers: freshIp() });
  assert.ok(tracked.body.orders.length >= 1 && tracked.body.orders.every((o: { phone: string }) => o.phone === '024****001'), JSON.stringify(tracked.body));
  // A wrong phone with the reference counts towards the lock, like with the long ID.
  const wrong = await call('POST', '/public/checkers/find', { headers: freshIp(), body: { orderId: refA, phone: '0241239009' } });
  assert.equal(wrong.status, 403);
  assert.equal(order(a.order.id).accessFailures, 1);
  const ok = await call('POST', '/public/checkers/find', { headers: freshIp(), body: { orderId: refA.toLowerCase(), phone: '024 123 9001' } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.pins.length, 1);
  // A data reference is not a checker.
  assert.equal((await call('POST', '/public/checkers/find', { headers: freshIp(), body: { orderId: 'PJD-2612-0001', phone: '0241239001' } })).status, 400);

  for (const q of [refA, a.order.id]) {
    const r = await call('GET', `/admin/checkers/orders?q=${encodeURIComponent(q)}`, { token: root });
    assert.equal(r.body.orders.length, 1, q);
    assert.equal(r.body.orders[0].id, a.order.id);
  }
});

finish('Results checkers');
