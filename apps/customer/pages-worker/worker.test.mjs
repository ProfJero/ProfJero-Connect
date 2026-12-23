/**
 * Unit checks for the Pages worker (no Cloudflare needed):
 *   node apps/customer/pages-worker/worker.test.mjs
 * The legal-page fill uses HTMLRewriter, which only exists on Cloudflare;
 * it was checked with `wrangler pages dev` (see docs/state.md).
 */
import assert from 'node:assert/strict';
import worker, { cachedApi } from './_worker.js';
import { pjRenderSms, pjRenderData, pjEsc, pjRenderSummary } from './pricingRender.js';
import { pjHomeData, pjHomeQbOptions, pjHomeSms, pjHomeTestimonials, pjHomeStats, pjHomeHeroCard, pjHomeBadge, dataState, pjJson } from './homeRender.js';

const seen = [];
const API = {
  async fetch(req) {
    seen.push({ url: req.url, method: req.method, auth: req.headers.get('authorization'), ip: req.headers.get('cf-connecting-ip'), fwdHost: req.headers.get('x-forwarded-host'), body: req.body ? await req.text() : null });
    return new Response(JSON.stringify({ ok: true }), { status: 201, headers: { 'Content-Type': 'application/json', 'X-Request-Id': 'abc' } });
  },
};
const ASSETS = { async fetch(req) { return new Response(`asset ${new URL(req.url).pathname}`, { headers: { 'Content-Type': 'text/plain' } }); } };
const run = (path, init = {}, env = { API, ASSETS }) => worker.fetch(new Request('https://profjeroconnect.pages.dev' + path, init), env, {});

let passed = 0;
const step = async (name, fn) => { await fn(); passed++; console.log('  ✓', name); };

await step('/api/v1/* goes to the API with /api removed; method, headers, body, query and caller IP pass through', async () => {
  const r = await run('/api/v1/sms/send?x=1', { method: 'POST', headers: { Authorization: 'Bearer pk_live_x', 'CF-Connecting-IP': '1.2.3.4', 'Content-Type': 'application/json' }, body: '{"a":1}' });
  assert.equal(r.status, 201);
  assert.equal(r.headers.get('x-request-id'), 'abc');
  assert.equal(r.headers.get('x-robots-tag'), 'noindex');
  const s = seen.at(-1);
  assert.equal(new URL(s.url).pathname, '/v1/sms/send');
  assert.equal(new URL(s.url).search, '?x=1');
  assert.equal(s.method, 'POST');
  assert.equal(s.auth, 'Bearer pk_live_x');
  assert.equal(s.ip, '1.2.3.4');
  assert.equal(s.fwdHost, 'profjeroconnect.pages.dev');
  assert.equal(s.body, '{"a":1}');
});

await step('the customer app\'s own API areas pass through: /api/customer, /api/public, /api/monitor', async () => {
  for (const [p, want] of [['/api/customer/me', '/customer/me'], ['/api/public/data/bundles', '/public/data/bundles'], ['/api/monitor/client-error', '/monitor/client-error']]) {
    await run(p, { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } });
    assert.equal(new URL(seen.at(-1).url).pathname, want);
  }
});

await step('/api (the API-keys page), admin and webhook routes stay off the proxy', async () => {
  const before = seen.length;
  for (const p of ['/api', '/api/', '/api/keys', '/apiv1', '/dashboard', '/v1/balance', '/api/admin/settings', '/api/webhooks/paystack', '/api/customers', '/api/v1x', '/api/publicity']) {
    const r = await run(p);
    assert.equal(await r.text(), `asset ${p}`, p);
  }
  assert.equal(seen.length, before, 'nothing reached the API');
});

await step('no path tricks reach other API routes', async () => {
  for (const p of ['/api/v1/../admin/settings', '/api/v1/%2e%2e/admin/settings', '/api/v1x/admin', '/api/customer/../admin/settings', '/api/public/%2e%2e/webhooks/paystack']) {
    const before = seen.length;
    await run(p);
    const s = seen.length > before ? new URL(seen.at(-1).url).pathname : null;
    assert.ok(s === null || /^\/(v1|customer|public|monitor)(\/|$)/.test(s), `${p} → ${s}`);
  }
});

await step('without the binding the proxy refuses (503) instead of fetching publicly', async () => {
  const r = await run('/api/v1/balance', {}, { ASSETS });
  assert.equal(r.status, 503);
  assert.equal((await r.json()).error.code, 'service_unavailable');
});

await step('site pages carry the security headers', async () => {
  const r = await run('/dashboard');
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  assert.equal(r.headers.get('content-security-policy'), "frame-ancestors 'none'");
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
});

await step('pricing tables: packages, custom bands with the server\'s exact unit maths, data per network, escaping', async () => {
  const pricing = { services: [{ service: 'sms', active: true, minCustomAmountGhs: 1, maxCustomAmountGhs: 50000,
    packages: [{ id: 'p1', name: 'Starter', units: 500, priceGhs: 20, active: true, displayOrder: 1 }, { id: 'p2', name: 'Big <b>', units: 165000, priceGhs: 5000, active: true, displayOrder: 2 }, { id: 'p3', name: 'Hidden', units: 1, priceGhs: 1, active: false }],
    effectiveTiers: [{ label: 'Small', minAmountGhs: 0, rateGhs: 0.06, packageId: null }, { label: 'Starter rate', minAmountGhs: 20, rateGhs: 0.04, packageId: 'p1' }, { label: 'Big rate', minAmountGhs: 5000, rateGhs: 0.0303, packageId: 'p2' }] }] };
  const h = pjRenderSms(pricing);
  assert.ok(h.includes('Starter') && !h.includes('Hidden'), 'inactive packages are left out');
  assert.ok(h.includes('Big &lt;b&gt;') && !h.includes('Big <b>'), 'names are escaped');
  assert.ok(h.includes('GH₵5,000.00 → 165,000 units'), 'package bands use the exact package ratio, as the server does (not 165,016)');
  assert.ok(h.includes('GH₵1.00 → 16 units'));
  assert.ok(h.includes('GH₵1.00 – GH₵19.99'), 'band starts at the minimum custom amount');
  assert.match(pjRenderSms({ services: [] }), /not available/);
  const d = pjRenderData({ networks: ['AirtelTigo', 'MTN'], checkoutEnabled: false, checkoutMessage: 'Back <soon>', bundles: [{ networkKey: 'MTN', size: '1GB', sellPriceGhs: 4.6, displayOrder: 1 }, { networkKey: 'AirtelTigo', size: '2GB', sellPriceGhs: 9 }] });
  assert.ok(d.indexOf('MTN') < d.indexOf('AirtelTigo'), 'MTN first');
  assert.ok(d.includes('GH₵4.60') && d.includes('Back &lt;soon&gt;'));
  assert.match(pjRenderData({ bundles: [] }), /No data bundles/);
  assert.equal(pjEsc('"x"&'), '&quot;x&quot;&amp;');
});

await step('/ serves the public home page; /home redirects to /; the Google verification file is served exactly, without a redirect', async () => {
  const home = await run('/');
  assert.equal(home.status, 200);
  assert.equal(await home.text(), 'asset /home');
  const r = await run('/home?x=1');
  assert.equal(r.status, 301);
  assert.equal(r.headers.get('location'), 'https://profjeroconnect.pages.dev/?x=1');
  const g = await run('/google86d60813283da0a7.html');
  assert.equal(g.status, 200);
  assert.match(g.headers.get('content-type'), /text\/html/);
  assert.equal(await g.text(), 'google-site-verification: google86d60813283da0a7.html');
  assert.equal((await run('/dashboard')).status, 200);
  assert.equal(await (await run('/dashboard')).text(), 'asset /dashboard');
});

await step('home price cards: lowest SMS rate and the cheapest bundle per network', async () => {
  const html = pjRenderSummary(
    { services: [{ service: 'sms', active: true, packages: [{ name: 'Starter', priceGhs: 20, units: 500, active: true }, { name: 'Pro', priceGhs: 100, units: 3000, active: true }], effectiveTiers: [{ minAmountGhs: 1, rateGhs: 0.06 }] }] },
    { bundles: [{ network: 'MTN', size: '1GB', sellPriceGhs: 4.8 }, { network: 'MTN', size: '2GB', sellPriceGhs: 9.5 }, { network: 'Telecel', size: '10GB', sellPriceGhs: 47 }] },
  );
  assert.match(html, /Bulk SMS<\/h3><p class="price">GH₵0\.0333/);
  assert.match(html, /Packages from GH₵20\.00 \(500 units\)/);
  assert.match(html, /MTN data<\/h3><p class="price">GH₵4\.80<\/p><p class="rate">from, for 1GB/);
  assert.match(html, /Telecel data/);
  assert.doesNotMatch(pjRenderSummary(null, { bundles: [] }), /<div class="cards">/);
});

await step('home data prices: tabs per network, 6 shown on phones then "See all", paused keeps prices, nothing on sale shows "back soon"', async () => {
  const sizes = ['1GB', '2GB', '3GB', '4GB', '5GB', '6GB', '8GB', '10GB'];
  const bundles = [
    ...sizes.map((size, i) => ({ id: 'm' + i, network: 'MTN', networkKey: 'MTN', size, sellPriceGhs: 4.8 * (i + 1) })),
    { id: 't1', network: 'Telecel', networkKey: 'Telecel', size: '10GB', sellPriceGhs: 47.5 },
  ];
  const open = pjHomeData({ bundles, checkoutEnabled: true });
  assert.equal((open.match(/role="tab"/g) || []).length, 2);
  assert.match(open, /aria-selected="true"[^>]*><i class="dot mtn"/);
  assert.equal((open.match(/class="bundle more"/g) || []).length, 2, 'beyond 6 per network are "more"');
  assert.match(open, /See all 8 MTN bundles/);
  assert.match(open, /href="\/data\?network=MTN&amp;bundle=m0" aria-label="Buy MTN 1GB, GH₵4\.80"/);
  assert.match(open, /GH₵4\.80 per GB/);
  const paused = pjHomeData({ bundles, checkoutEnabled: false, checkoutMessage: 'Back <soon>' });
  assert.match(paused, /Temporarily paused\.<\/strong> Back &lt;soon&gt;/);
  assert.match(paused, /GH₵4\.80/);
  assert.doesNotMatch(paused, /class="b-buy" href/);
  assert.equal(dataState({ bundles, checkoutEnabled: false }), 'paused');
  const none = pjHomeData({ bundles: [], checkoutEnabled: true });
  assert.match(none, /Data sales are back soon/);
  assert.equal(dataState({ bundles: [] }), 'soon');
  assert.match(pjHomeQbOptions({ bundles }), /<optgroup label="Telecel"><option value="t1" data-net="Telecel" data-price="47.5">10GB · GH₵47\.50/);
  assert.match(pjHomeHeroCard({ bundles }), /MTN<\/span><span class="dc-amt">GH₵24\.00/, 'the hero card shows a real 5GB price');
  assert.doesNotMatch(pjHomeHeroCard({ bundles: [] }), /GH₵/, 'no made-up price when nothing is on sale');
  assert.match(pjHomeHeroCard({ bundles: [] }), /Back soon/);
  assert.doesNotMatch(pjHomeHeroCard({ bundles: [] }), /Delivered/, 'no delivered badge when nothing is on sale');
});

await step('home SMS packages, testimonials and stats: Growth recommended, nothing shown unless set, text escaped', async () => {
  const pricing = { services: [{ service: 'sms', active: true, packages: [
    { id: 'a', name: 'Starter', priceGhs: 20, units: 500 }, { id: 'b', name: 'Growth', priceGhs: 100, units: 2750 }, { id: 'c', name: 'Enterprise Plus', priceGhs: 5000, units: 165000 },
  ] }] };
  const html = pjHomeSms(pricing);
  assert.match(html, /class="pkg rec"><span class="tag rec">Recommended<\/span><h3 class="pkg-name">Growth/);
  assert.match(html, /Best value<\/span><h3 class="pkg-name">Enterprise Plus/);
  assert.doesNotMatch(html, /Most popular/);
  assert.match(html, /href="\/wallet\/add-funds\?package=b"/);
  assert.equal(pjHomeTestimonials({ testimonials: [] }), '');
  assert.equal(pjHomeStats({ stats: null }), '');
  assert.match(pjHomeTestimonials({ testimonials: [{ quote: '<b>Great</b>', name: 'Ama', role: null }] }), /“&lt;b&gt;Great&lt;\/b&gt;”/);
  assert.match(pjHomeStats({ stats: { smsDelivered: 12500, bundlesDelivered: 340 } }), /12,500<\/strong><span>SMS delivered/);
  assert.equal(pjJson({ a: '</script>' }), '{"a":"\\u003c/script>"}');
});

await step('service badges: shown only when set in admin, trimmed and length-capped', async () => {
  const home = { badges: { sms: null, data: '', checkers: 'New', airtime: 'Soon', extra: 'x'.repeat(40) } };
  assert.equal(pjHomeBadge(home, 'checkers'), 'New');
  assert.equal(pjHomeBadge(home, 'airtime'), 'Soon');
  assert.equal(pjHomeBadge(home, 'sms'), null);
  assert.equal(pjHomeBadge(home, 'data'), null);
  assert.equal(pjHomeBadge(null, 'checkers'), null);
  assert.equal(pjHomeBadge(home, 'extra').length, 14);
});

await step('page fills never wait on a cold API: 1.5 s budget, then the fetch finishes in the background; stale copies serve instantly', async () => {
  let calls = 0, delay = 3000, value = 1;
  const slowApi = { fetch: async () => { calls++; await new Promise((r) => setTimeout(r, delay)); return new Response(JSON.stringify({ v: value }), { headers: { 'Content-Type': 'application/json' } }); } };
  const pending = [];
  const ctx = { waitUntil: (p) => pending.push(p) };
  let t = Date.now();
  assert.equal(await cachedApi({ API: slowApi }, ctx, '/t/slow'), null, 'gives up and lets the browser fill it');
  assert.ok(Date.now() - t < 2000, `waited ${Date.now() - t} ms`);
  await Promise.all(pending);
  t = Date.now();
  assert.deepEqual(await cachedApi({ API: slowApi }, ctx, '/t/slow'), { v: 1 }, 'the background fetch is used next time');
  assert.ok(Date.now() - t < 50);
  // Stale: served at once, refreshed behind the scenes.
  value = 2; delay = 10;
  t = Date.now();
  assert.deepEqual(await cachedApi({ API: slowApi }, ctx, '/t/slow', 0), { v: 1 });
  assert.ok(Date.now() - t < 50);
  await Promise.all(pending);
  assert.deepEqual(await cachedApi({ API: slowApi }, ctx, '/t/slow'), { v: 2 });
  // A shared deadline: a second slow answer doesn't add another 1.5 s.
  delay = 3000;
  const fc = { waitUntil: (p) => pending.push(p), deadline: Date.now() + 1500 };
  t = Date.now();
  await cachedApi({ API: slowApi }, fc, '/t/a');
  await cachedApi({ API: slowApi }, fc, '/t/b');
  assert.ok(Date.now() - t < 1800, `two slow answers took ${Date.now() - t} ms`);
  await Promise.all(pending);
  delay = 10;
  // Concurrent cold requests share one API call.
  const before = calls;
  await Promise.all([cachedApi({ API: slowApi }, ctx, '/t/once'), cachedApi({ API: slowApi }, ctx, '/t/once')]);
  assert.equal(calls - before, 1);
});

console.log(`\nPages worker: ${passed} passed, 0 failed.`);
