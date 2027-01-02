/**
 * ProfJero HQ summary suite (GET /hq/summary): off without a key, refused
 * without the right key, no personal data in the reply, exactly the listed
 * fields, totals that match the dashboard (and January looking back to
 * December), measured database reads and outside requests, saved copies and
 * low-usage mode.
 *
 *   npm run test:hq --workspace=@profjero/api
 */
import assert from 'node:assert/strict';
import { createHarness, finish, section, step, type Harness } from './harness';
import type { Env } from '../src/types/env';
import { subrequestTrace } from '../src/lib/subrequests';
import { setUsageMode, quotaDay } from '../src/lib/usage';
import { getAlertsSnapshot, resetAlertsCache } from '../src/services/alerts';
import { buildHqSales, hasPersonalData, hqAlertTitle, resetHqCache } from '../src/services/hqSummary';
import { resetHqFailures } from '../src/routers/hq';

const KEY = 'hq_' + 'k'.repeat(45); // 48 characters
const ON: Partial<Env> = { HQ_SUMMARY_KEY: KEY };
const auth = (k = KEY) => ({ Authorization: `Bearer ${k}` });

function memKv() {
  const kv = new Map<string, string>();
  return {
    kv,
    binding: {
      get: async (k: string, t?: string) => { const v = kv.get(k); return v === undefined ? null : t === 'json' ? JSON.parse(v) : v; },
      put: async (k: string, v: string) => { kv.set(k, v); },
      delete: async (k: string) => { kv.delete(k); },
    } as unknown as KVNamespace,
  };
}

/** Recognisable personal data that must never leave. */
const PERSONAL = {
  name: 'Abena Owusu-Darko', org: 'Owusu Darko Fashion Hub', email: 'abena.owusu@mailbox.example',
  phone: '0244987123', phone2: '0551234987', pin: '918273645501', serial: 'WAE2612998877', ref: 'PJD-2612-0042',
  orderId: 'pjd_aa11bb22cc33dd44ee55ff66', promo: 'Kwame Mensah 0209876543 special',
};

function seed(h: Harness, at: (dayOffset: number, hour?: number) => string, opts: { personal?: boolean } = {}) {
  const c = h.cloud;
  c.put('providers/sms_gw_01', { service: 'sms', label: 'Arkesel', status: 'active', driver: 'arkesel', credits: 1840, costPerUnitGhs: 0.025, balanceCheckedAt: at(0, 6) });
  c.put('wallets/proj_a', { projectId: 'proj_a', availableUnits: 900, reservedUnits: 60, updatedAt: at(0) });
  c.put('wallets/proj_b', { projectId: 'proj_b', availableUnits: 40, reservedUnits: 0, updatedAt: at(0) });
  const person = opts.personal
    ? { email: PERSONAL.email, recipientPhone: PERSONAL.phone, phone: PERSONAL.phone2, customerName: PERSONAL.name, ref: PERSONAL.ref }
    : {};
  const order = (id: string, day: number, status: string, price: number, cost: number, extra: Record<string, unknown> = {}) =>
    c.put(`dataOrders/${id}`, { paymentStatus: 'paid', orderStatus: status, amountPesewas: price, chargePesewas: Math.round(price * 1.02), actualCostGhs: cost, provider: 'dataplug', network: 'MTN', size: '1GB', projectId: 'proj_a', createdAt: at(day, 8), updatedAt: at(day, 9), ...person, ...extra });
  order(opts.personal ? PERSONAL.orderId : 'd1', 0, 'delivered', 450, 3.9);
  order('d2', -1, 'delivered', 900, 7.8);
  order('d4', -1, 'refunded', 450, 0);
  order('d6', 0, 'on_hold', 450, 0, { holdUntil: at(0, 12) });
  order('d7', 0, 'pending', 450, 0, { paymentStatus: 'pending' });
  order('d8', 0, 'failed', 900, 0, { refundError: `Insufficient balance for ${PERSONAL.phone}` });
  c.put('checkerOrders/c1', { paymentStatus: 'paid', orderStatus: 'delivered', amountPesewas: 1500, chargePesewas: 1530, costGhs: 12, exam: 'wassce', examName: 'WASSCE', quantity: 1, createdAt: at(0, 7), pinEnc: 'enc', ...(opts.personal ? { pin: PERSONAL.pin, serial: PERSONAL.serial, phone: PERSONAL.phone } : {}) });
  c.put('payments/p1', { status: 'success', amountPesewas: 5000, chargePesewas: 5100, units: 1300, projectId: 'proj_a', createdAt: at(0, 6), ...(opts.personal ? { email: PERSONAL.email } : {}) });
  c.put('payments/p3', { status: 'failed', amountPesewas: 2000, chargePesewas: 2040, units: 500, projectId: 'proj_b', createdAt: at(0, 6) });
  c.put('smsBatches/b1', { status: 'completed', totalUnitsCharged: 100, submittedCount: 100, failedCount: 0, projectId: 'proj_a', createdAt: at(0, 7) });
  if (opts.personal) {
    c.put('customers/u1', { uid: 'u1', email: PERSONAL.email, organisationName: PERSONAL.org, contactName: PERSONAL.name, phone: PERSONAL.phone, createdAt: at(0, 5) });
    // The customer list: HQ may only ever see how many, never who.
    c.put('buyers/m_p1', { kind: 'member', projectId: 'p1', name: PERSONAL.org, email: PERSONAL.email, phone: PERSONAL.phone, optedIn: true, lastPurchaseAt: at(0, 5), firstSeenMs: Date.now(), orders: 2, totalPaidPesewas: 4000 });
    c.put('buyers/p_233201112222', { kind: 'guest', phone: '233201112222', optedIn: false, optedOutAt: at(0, 6), lastPurchaseAt: at(0, 6), firstSeenMs: Date.now() - 90 * 86_400_000, orders: 1, totalPaidPesewas: 500 });
    c.put('projects/proj_a', { name: PERSONAL.org, contactEmail: PERSONAL.email, contactPhone: PERSONAL.phone, origin: 'customer', status: 'active', createdAt: at(-30), updatedAt: at(-30) });
    c.put('promotions/promo1', { name: PERSONAL.promo, active: true, createdAt: at(-2) });
  }
}

function lastRun(label: string) {
  return [...subrequestTrace.runs].reverse().find((r) => r.label.includes(label));
}

/** The reply's shape: every key and the type of each value. */
function shape(v: unknown): unknown {
  if (Array.isArray(v)) return v.length ? [shape(v[0])] : [];
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, shape(x)]));
  return v === null ? 'null' : typeof v;
}

// =====================================================================
section('The key');
// =====================================================================

const h = await createHarness();
await h.seedAdmin('root', 'super_admin');
const root = await h.token('root', 'root@ops.example');
const reset = () => { resetHqCache(); resetHqFailures(); resetAlertsCache(); };
/** The admin bell works the alerts out (as it does whenever an admin has the site open). */
const bellBuildsAlerts = () => getAlertsSnapshot(h.env);

await step('no key set on the Worker: the address is off (404), with or without a key', async () => {
  reset();
  assert.equal((await h.call('GET', '/hq/summary?part=sales')).status, 404);
  assert.equal((await h.call('GET', '/hq/summary?part=sales', { headers: auth() })).status, 404);
});

await step('a key under 32 characters also leaves it off', async () => {
  const short = 'x'.repeat(31);
  assert.equal((await h.call('GET', '/hq/summary?part=sales', { headers: auth(short), env: { HQ_SUMMARY_KEY: short } })).status, 404);
});

await step('missing, wrong or different-length key: 401, and nothing is read', async () => {
  reset();
  h.cloud.resetUsage();
  for (const headers of [{}, auth('hq_' + 'k'.repeat(44) + 'j'), auth(KEY + 'x'), auth(KEY.slice(0, 40)), { Authorization: KEY }, { Authorization: `Basic ${KEY}` }]) {
    const r = await h.call('GET', '/hq/summary?part=sales', { headers, env: ON });
    assert.equal(r.status, 401, JSON.stringify(headers).slice(0, 40));
    assert.equal(r.headers.get('cache-control'), 'no-store');
  }
  assert.equal(h.cloud.usage.reads, 0, 'refused before any database read');
});

await step('an admin sign-in or a customer API key is not the HQ key', async () => {
  reset();
  assert.equal((await h.call('GET', '/hq/summary?part=sales', { token: root, env: ON })).status, 401);
  assert.equal((await h.call('GET', '/hq/summary?part=status', { headers: auth('pjk_live_' + 'a'.repeat(40)), env: ON })).status, 401);
});

await step('more than 10 wrong tries a minute from one connection: 429, even with the right key', async () => {
  reset();
  const ip = { 'cf-connecting-ip': '203.0.113.9' };
  for (let i = 0; i < 10; i++) assert.equal((await h.call('GET', '/hq/summary?part=sales', { headers: { ...ip, ...auth('wrong'.repeat(8)) }, env: ON })).status, 401);
  assert.equal((await h.call('GET', '/hq/summary?part=sales', { headers: { ...ip, ...auth() }, env: ON })).status, 429);
  // Another connection is not affected.
  assert.equal((await h.call('GET', '/hq/summary?part=sales', { headers: { 'cf-connecting-ip': '198.51.100.4', ...auth() }, env: ON })).status, 200);
});

await step('only GET; unknown parts and paths are refused', async () => {
  reset();
  assert.equal((await h.call('POST', '/hq/summary?part=sales', { headers: auth(), env: ON, body: {} })).status, 405);
  assert.equal((await h.call('DELETE', '/hq/summary?part=sales', { headers: auth(), env: ON })).status, 405);
  assert.equal((await h.call('POST', '/hq/summary?part=sales', { env: ON, body: {} })).status, 401, 'no key: refused before the method');
  assert.equal((await h.call('GET', '/hq/summary', { headers: auth(), env: ON })).status, 400);
  assert.equal((await h.call('GET', '/hq/summary?part=orders', { headers: auth(), env: ON })).status, 400);
  assert.equal((await h.call('GET', '/hq/other', { headers: auth(), env: ON })).status, 404);
});

// =====================================================================
section('No personal data, exactly the listed fields');
// =====================================================================

const realDay = (off: number, hour = 9) => {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + off, Math.min(hour, d.getUTCHours()), 0, 0)).toISOString();
};
seed(h, realDay, { personal: true });

const SALES_SHAPE = (() => {
  const money = { orders: 'number', profit: 'number', sales: 'number' };
  const period = { checkers: money, data: money, paystackFees: 'number', sms: money, total: money };
  return { at: 'string', cached: 'boolean', currency: 'string', incomplete: 'boolean', lastMonth: period, stale: 'boolean', thisMonth: period, today: period, yesterday: period };
})();
const STATUS_SHAPE = {
  alerts: [{ level: 'string', title: 'string' }],
  alertsAt: 'string', alertsAvailable: 'boolean', at: 'string', cached: 'boolean',
  customers: { newThisMonth: 'number', optedIn: 'number', total: 'number' },
  heldOrders: { checkers: 'number', data: 'number' },
  openRefunds: { checkers: 'number', data: 'number', owedByProviders: 'number' },
  smsUnits: { heldByCustomers: 'number', withArkesel: 'number' },
  stale: 'boolean',
  wallets: [{ balance: 'number', checkedAt: 'string', low: 'boolean', name: 'string', unit: 'string' }],
};

let sales: any;
let status: any;
await step('both parts answer 200 with the key', async () => {
  reset();
  await bellBuildsAlerts();
  sales = await h.call('GET', '/hq/summary?part=sales', { headers: auth(), env: ON });
  status = await h.call('GET', '/hq/summary?part=status', { headers: auth(), env: ON });
  assert.equal(sales.status, 200, JSON.stringify(sales.body));
  assert.equal(status.status, 200, JSON.stringify(status.body));
  assert.equal(sales.headers.get('cache-control'), 'no-store');
});

await step('none of the names, emails, phone numbers, PINs, serials, references or order IDs appear', async () => {
  for (const r of [sales, status]) {
    const text = JSON.stringify(r.body);
    for (const [what, v] of Object.entries(PERSONAL)) {
      assert.ok(!text.includes(v), `${what} leaked`);
    }
    for (const bit of ['Abena', 'Owusu', 'Kwame', 'mailbox', 'proj_a', 'proj_b', 'pjd_', 'u1', 'Insufficient']) assert.ok(!text.includes(bit), `${bit} leaked`);
    assert.equal(hasPersonalData(r.body), false);
  }
});

await step('the sales part has exactly the listed fields', async () => {
  assert.deepEqual(shape(sales.body), SALES_SHAPE);
});

await step('the status part has exactly the listed fields', async () => {
  const body = status.body;
  assert.ok(body.alerts.length > 0, 'the held and failed-refund orders raise alerts');
  assert.ok(body.wallets.length > 0);
  // Saved balances may be missing for some wallets: compare the first full one.
  const one = { ...body, wallets: body.wallets.filter((w: any) => w.balance !== null && w.checkedAt !== null).slice(0, 1) };
  assert.deepEqual(shape(one), STATUS_SHAPE);
  for (const w of body.wallets) assert.deepEqual(Object.keys(w).sort(), ['balance', 'checkedAt', 'low', 'name', 'unit']);
  for (const a of body.alerts) assert.deepEqual(Object.keys(a).sort(), ['level', 'title']);
});

await step('status figures: SMS units, held orders, refunds needing action', async () => {
  const b = status.body;
  assert.equal(b.smsUnits.withArkesel, 1840);
  assert.equal(b.smsUnits.heldByCustomers, 1000, '900 + 60 reserved + 40');
  assert.deepEqual(b.heldOrders, { data: 1, checkers: 0 });
  assert.equal(b.openRefunds.data, 1);
  assert.ok(b.alerts.some((a: any) => a.title === '1 paid data order on hold'));
  assert.ok(b.alerts.some((a: any) => a.title === '1 data refund needs action' && a.level === 'error'));
});

await step('SMS units are added up one field per query (summing two fields in one query needs an index Firestore does not have)', async () => {
  // The fake Firestore refuses multi-field sums exactly as the real one did on 1 Jan 2027.
  reset();
  await bellBuildsAlerts();
  const r = await h.call('GET', '/hq/summary?part=status', { headers: auth(), env: ON });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.smsUnits.heldByCustomers, 1000);
});

await step('if the SMS units sum fails, they show as unknown and wallets, refunds and alerts still load', async () => {
  reset();
  await bellBuildsAlerts();
  h.cloud.aggregationDown.add('wallets');
  const realError = console.error;
  console.error = () => {};
  try {
    const r = await h.call('GET', '/hq/summary?part=status', { headers: auth(), env: ON });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.smsUnits.heldByCustomers, null, 'unknown, not 0');
    assert.equal(r.body.smsUnits.withArkesel, 1840);
    assert.ok(r.body.wallets.length > 0);
    assert.equal(r.body.openRefunds.data, 1);
    assert.deepEqual(r.body.heldOrders, { data: 1, checkers: 0 });
    assert.ok(r.body.alerts.some((a: any) => a.title === '1 data refund needs action'));
  } finally {
    console.error = realError;
    h.cloud.aggregationDown.delete('wallets');
    reset();
  }
});

await step('alert titles are fixed wording: a promotion name or a refund error never passes through', async () => {
  assert.equal(hqAlertTitle({ id: 'promo_loss', type: 'promo_loss', count: 1 }), '1 promotion selling below cost');
  assert.equal(hqAlertTitle({ id: 'data_provider_paused_dataplug', type: 'data_provider_paused', count: 1 }), 'DataPlug requests are stopped');
  assert.equal(hqAlertTitle({ id: 'data_provider_low_ordermart', type: 'data_provider_low', count: 1 }), 'OrderMart wallet is low');
  assert.equal(hqAlertTitle({ id: 'x', type: 'something_new', count: 3 }), 'Other alert');
  assert.equal(hqAlertTitle({ id: 'x', type: 'data_orders_held', count: 2 }), '2 paid data orders on hold');
});

await step('the last check spots emails and Ghana phone numbers in any form, but not dates or amounts', async () => {
  for (const bad of ['a@b.co', '0244987123', '024 498 7123', '+233244987123', '233-24-498-7123']) assert.equal(hasPersonalData({ x: bad }), true, bad);
  for (const ok of ['2027-01-15T07:00:00.000Z', '1840', 'GH₵ 230.00', '12345678901234']) assert.equal(hasPersonalData({ x: ok }), false, ok);
});

// =====================================================================
section('Totals match the dashboard');
// =====================================================================

await step("today's figures match the admin dashboard (sales, profit, orders per service)", async () => {
  const dash = (await h.call('GET', '/admin/dashboard/overview?range=today', { token: root })).body;
  const byId = Object.fromEntries(dash.services.map((s: any) => [s.id, s]));
  for (const id of ['data', 'checkers', 'sms'] as const) {
    assert.equal(sales.body.today[id].sales, byId[id].salesGhs, `${id} sales`);
    assert.equal(sales.body.today[id].orders, byId[id].orders, `${id} orders`);
    assert.equal(sales.body.today[id].profit, Math.round(byId[id].profitGhs * 100) / 100, `${id} profit`);
  }
  assert.equal(sales.body.today.total.sales, dash.totals.salesGhs);
  assert.equal(sales.body.today.total.profit, Math.round(dash.totals.profitGhs * 100) / 100);
});

await step('this month includes today and yesterday (when yesterday is in this month)', async () => {
  const b = sales.body;
  const sameMonth = new Date().getUTCDate() > 1;
  const expect = b.today.data.sales + (sameMonth ? b.yesterday.data.sales : 0);
  assert.equal(b.thisMonth.data.sales, Math.round(expect * 100) / 100);
});

// A fresh database for fixed dates: 1 January 2027 looking back to December.
const h2 = await createHarness();
await h2.seedAdmin('root', 'super_admin');
const JAN1 = new Date('2027-01-01T10:00:00.000Z');
const fixed = (off: number, hour = 9) => new Date(Date.UTC(2027, 0, 1 + off, hour)).toISOString();
seed(h2, fixed);
// Earlier in December, and November (must not count anywhere).
h2.cloud.put('dataOrders/d3', { paymentStatus: 'paid', orderStatus: 'delivered', amountPesewas: 2350, chargePesewas: 2397, actualCostGhs: 20, provider: 'dataplug', network: 'MTN', createdAt: '2026-12-10T12:00:00.000Z' });
h2.cloud.put('dataOrders/d5', { paymentStatus: 'paid', orderStatus: 'delivered', amountPesewas: 9900, chargePesewas: 10098, actualCostGhs: 80, provider: 'dataplug', network: 'MTN', createdAt: '2026-11-20T12:00:00.000Z' });
h2.cloud.put('checkerOrders/c2', { paymentStatus: 'paid', orderStatus: 'delivered', amountPesewas: 1000, chargePesewas: 1020, costGhs: 8, exam: 'bece', createdAt: '2026-12-15T12:00:00.000Z' });
h2.cloud.put('payments/p2', { status: 'success', amountPesewas: 2000, chargePesewas: 2040, units: 500, projectId: 'proj_b', createdAt: '2026-12-20T12:00:00.000Z' });

let jan: Awaited<ReturnType<typeof buildHqSales>>;
await step('1 January: today and this month are 1 January; yesterday is 31 December; last month is December', async () => {
  jan = await buildHqSales(h2.env, JAN1);
  assert.deepEqual(
    { today: jan.today.data, month: jan.thisMonth.data.sales, yesterday: [jan.yesterday.data.sales, jan.yesterday.data.orders], last: [jan.lastMonth.data.sales, jan.lastMonth.data.orders] },
    { today: { sales: 4.5, profit: jan.today.data.profit, orders: 3 }, month: 4.5, yesterday: [9, 2], last: [32.5, 3] },
  );
  // Today's data orders: delivered (4.50), on hold and failed (paid, counted as orders; no sales).
  assert.deepEqual([jan.today.checkers.sales, jan.today.checkers.orders, jan.lastMonth.checkers.sales, jan.lastMonth.checkers.orders], [15, 1, 10, 1]);
  assert.deepEqual([jan.today.sms.sales, jan.today.sms.orders, jan.lastMonth.sms.sales, jan.lastMonth.sms.orders, jan.yesterday.sms.orders], [50, 1, 20, 1, 0]);
  assert.equal(jan.today.total.sales, 69.5);
  assert.equal(jan.today.total.orders, 5);
});

await step('profit and Paystack fees per period', async () => {
  // SMS: 51.00 charged less 1.98 % = 49.99; 100 units sent at GH₵0.025 = 2.50.
  assert.equal(jan.today.sms.profit, 47.49);
  // Checkers: 15.30 charged less 1.98 % fee less 12.00 cost.
  assert.equal(jan.today.checkers.profit, 3);
  // Fees on what was charged for delivered orders and paid top-ups (refunded fees are in profit).
  assert.equal(jan.today.paystackFees, Math.round((4.59 + 15.3 + 51) * 0.0198 * 100) / 100);
  assert.equal(jan.yesterday.paystackFees, Math.round(9.18 * 0.0198 * 100) / 100);
  // Yesterday's refund keeps Paystack's fee: profit counts it as a loss.
  assert.ok(jan.yesterday.data.profit! < 9 - 7.8, 'refund fee taken off');
  assert.equal(jan.today.total.profit, Math.round((jan.today.data.profit! + jan.today.checkers.profit! + jan.today.sms.profit!) * 100) / 100);
});

await step('SMS profit is null when the SMS unit cost is not set (and so is the total)', async () => {
  h2.cloud.put('providers/sms_gw_01', { service: 'sms', label: 'Arkesel', status: 'active', driver: 'arkesel', credits: 1840, costPerUnitGhs: null });
  const r = await buildHqSales(h2.env, JAN1);
  assert.equal(r.today.sms.profit, null);
  assert.equal(r.today.total.profit, null);
  assert.equal(r.today.sms.sales, 50);
  h2.cloud.put('providers/sms_gw_01', { service: 'sms', label: 'Arkesel', status: 'active', driver: 'arkesel', credits: 1840, costPerUnitGhs: 0.025 });
});

// =====================================================================
section('Cost: database reads and outside requests');
// =====================================================================

// The second database took over the network hook: give it back to the first.
globalThis.fetch = h.cloud.fetch;

subrequestTrace.enabled = true;
const measured: Record<string, { reads: number; requests: number; writes: number }> = {};
// The request monitor (metrics*) and the usage counter write on every API call; the summary itself writes nothing.
const platform = (c: string) => c === 'usageDay' || c.startsWith('metrics');
const writesOutside = (byCol: Map<string, { writes: number }>) => [...byCol].filter(([c]) => !platform(c)).reduce((t, [, v]) => t + v.writes, 0);
const ownReads = (byCol: Map<string, { reads: number }>) => [...byCol].filter(([c]) => !platform(c)).reduce((t, [, v]) => t + v.reads, 0);

const CAP = { sales: 35, status: 33 } as const;
for (const part of ['sales', 'status'] as const) {
  await step(`a full ${part} call${part === 'status' ? ' with no saved alerts (the worst case)' : ''}: reads measured, at most ${CAP[part]} outside requests, nothing written`, async () => {
    reset();
    h.cloud.resetUsage();
    const r = await h.call('GET', `/hq/summary?part=${part}`, { headers: auth(), env: ON });
    assert.equal(r.status, 200);
    assert.equal(r.body.cached, false);
    const run = lastRun('/hq/summary')!;
    measured[part] = { reads: ownReads(h.cloud.usage.byCollection), requests: run.count, writes: writesOutside(h.cloud.usage.byCollection) };
    if (run.count > CAP[part]) console.log(run.urls?.join('\n'));
    assert.ok(run.count <= CAP[part], `${part}: ${run.count} outside requests`);
    if (part === 'status') {
      // The alerts were skipped rather than worked out here, and said so.
      assert.equal(r.body.alertsAvailable, false);
      assert.deepEqual(r.body.alerts, []);
      assert.equal(r.body.alertsAt, null);
      assert.equal(r.body.openRefunds.data, null, 'unknown, not 0');
      assert.equal(r.body.openRefunds.checkers, null);
      // Everything else still loads.
      assert.equal(r.body.smsUnits.heldByCustomers, 1000);
      assert.deepEqual(r.body.heldOrders, { data: 1, checkers: 0 });
      assert.ok(r.body.wallets.length > 0);
      assert.equal(typeof r.body.openRefunds.owedByProviders, 'number');
    }
    assert.equal(measured[part].writes, 0, `${part} wrote ${measured[part].writes}`);
  });
}

await step('status with the bell\'s alerts already worked out (the usual case): far fewer requests', async () => {
  resetHqCache();
  await bellBuildsAlerts();
  h.cloud.resetUsage();
  const r = await h.call('GET', '/hq/summary?part=status', { headers: auth(), env: ON });
  assert.equal(r.status, 200);
  const run = lastRun('/hq/summary')!;
  measured['status (alerts already worked out)'] = { reads: ownReads(h.cloud.usage.byCollection), requests: run.count, writes: writesOutside(h.cloud.usage.byCollection) };
  assert.ok(run.count <= 15, `${run.count} requests`);
  assert.equal(r.body.alertsAvailable, true);
  assert.ok(r.body.alerts.length > 0);
  assert.equal(r.body.openRefunds.data, 1);
});

await step('the bell\'s alerts saved by another server (KV) are used, and never worked out by the summary', async () => {
  const { binding, kv } = memKv();
  const env = { ...ON, CACHE: binding };
  reset();
  await new Promise((r) => setTimeout(r, 5)); // the bell builds after the reset, not in the same millisecond
  await getAlertsSnapshot({ ...h.env, CACHE: binding } as Env); // the bell on another server
  assert.ok(kv.has('alerts:v1'));
  const saved = kv.get('alerts:v1');
  resetHqCache();
  // This server's memory is empty: only the KV copy is there.
  const { resetAlertsMemoryForTests } = await import('../src/services/alerts');
  resetAlertsMemoryForTests();
  const r = await h.call('GET', '/hq/summary?part=status', { headers: auth(), env });
  assert.equal(r.status, 200);
  assert.equal(r.body.alertsAvailable, true);
  assert.ok(r.body.alerts.length > 0);
  assert.equal(kv.get('alerts:v1'), saved, 'the summary did not rebuild the alerts');
});

await step('a second call within the hour: 0 database reads (memory), and from another server (KV) also 0', async () => {
  const { binding, kv } = memKv();
  const env = { ...ON, CACHE: binding };
  reset();
  await h.call('GET', '/hq/summary?part=status', { headers: auth(), env });
  assert.ok(kv.has('hq:summary:status:v1'));
  h.cloud.resetUsage();
  const again = await h.call('GET', '/hq/summary?part=status', { headers: auth(), env });
  assert.equal(again.body.cached, true);
  assert.equal(h.cloud.usage.reads, 0);
  resetHqCache(); // another server: memory empty, KV has it
  h.cloud.resetUsage();
  const other = await h.call('GET', '/hq/summary?part=status', { headers: auth(), env });
  assert.equal(other.body.cached, true);
  assert.equal(h.cloud.usage.reads, 0);
});

await step('an hour later it is worked out again', async () => {
  const { binding, kv } = memKv();
  const env = { ...ON, CACHE: binding };
  reset();
  await h.call('GET', '/hq/summary?part=sales', { headers: auth(), env });
  const saved = JSON.parse(kv.get('hq:summary:sales:v1')!);
  kv.set('hq:summary:sales:v1', JSON.stringify({ ...saved, at: Date.now() - 61 * 60_000 }));
  resetHqCache();
  const r = await h.call('GET', '/hq/summary?part=sales', { headers: auth(), env });
  assert.equal(r.body.cached, false);
});

// =====================================================================
section('Low-usage mode');
// =====================================================================

const lowMode = (low: boolean) => setUsageMode(h.env, { low, exhaustedUntil: null, reads: 45_000, writes: 0, deletes: 0, day: quotaDay(), at: new Date().toISOString() });

await step('at 85 % it returns the last saved copy, however old, marked stale, with its time', async () => {
  const { binding, kv } = memKv();
  const env = { ...ON, CACHE: binding };
  reset();
  await h.call('GET', '/hq/summary?part=sales', { headers: auth(), env });
  const saved = JSON.parse(kv.get('hq:summary:sales:v1')!);
  kv.set('hq:summary:sales:v1', JSON.stringify({ ...saved, at: Date.now() - 5 * 3600_000 }));
  resetHqCache();
  await lowMode(true);
  h.cloud.resetUsage();
  const r = await h.call('GET', '/hq/summary?part=sales', { headers: auth(), env });
  assert.equal(r.status, 200);
  assert.equal(r.body.stale, true);
  assert.equal(r.body.at, saved.value.at);
  assert.equal(h.cloud.usage.reads, 0, 'no database reads in low-usage mode');
  await lowMode(false);
});

await step('with no saved copy it says "try later" (503), without reading the database', async () => {
  reset();
  await lowMode(true);
  h.cloud.resetUsage();
  const r = await h.call('GET', '/hq/summary?part=status', { headers: auth(), env: ON });
  assert.equal(r.status, 503);
  assert.equal(r.body.error, 'try_later');
  assert.equal(h.cloud.usage.reads, 0);
  await lowMode(false);
});

console.log('\n  Measured cost of one full call (fake database, this suite\'s data):');
for (const [part, m] of Object.entries(measured)) console.log(`    ${part}: ${m.reads} reads, ${m.requests} outside requests, ${m.writes} writes`);

finish('HQ summary');
