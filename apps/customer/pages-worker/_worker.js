/**
 * Cloudflare Pages worker for the customer site (advanced mode).
 *
 *  - /api/v1/*  → the API Worker, through the `API` service binding
 *                 (https://profjeroconnect.pages.dev/api/v1/sms/send is the
 *                 same as …workers.dev/v1/sms/send). The workers.dev address
 *                 keeps working; this is only a second front door.
 *  - /api/customer/*, /api/public/*, /api/monitor/* → the same, so the
 *                 customer app talks to its own origin (VITE_API_URL=/api)
 *                 and no cross-site requests are needed. Admin and webhook
 *                 routes are deliberately not reachable here.
 *  - /terms, /privacy → static page with the live business details
 *                 (Settings → General) written in on the server, so readers
 *                 without JavaScript also see the registration number.
 *  - /pricing  → static page with the live SMS and data bundle prices
 *                 written in on the server (pages-worker/pricingRender.js).
 *  - /         → the public home page (home.html), with live prices and
 *                 business details written in on the server.
 *  - /data     → data.html (the app's page with a pre-rendered summary);
 *                 its bundle table is filled on the server.
 *  - /google…html → the Search Console verification file, exactly.
 *  - everything else → the static site, unchanged.
 *
 * `/api` itself (no /v1) is the customer app's API-keys page, so it is left
 * to the site.
 *
 * Bindings (Pages project settings): `API` = service profjero-sms-api-prod.
 * `API_ORIGIN` (a plain URL) is only for local testing without a binding;
 * production never falls back to a public fetch, because the API's rate
 * limits key on the caller's IP, which only the binding preserves.
 */

/** API areas reachable through the site. Anything else under /api stays with the site. */
import { pjRenderSms, pjRenderData, pjRenderSummary } from './pricingRender.js';
import { pjHomeData, pjHomeQbOptions, pjHomeHeroCard, pjHomeMinRate, pjHomeSms, pjHomeStats, pjHomeTestimonials, pjHomeBadge, pjJson, dataState } from './homeRender.js';

/** Google Search Console ownership file, served byte-for-byte (Pages would otherwise redirect *.html to the bare path). */
const GOOGLE_VERIFICATION = { path: '/google86d60813283da0a7.html', body: 'google-site-verification: google86d60813283da0a7.html' };

const API_AREAS = ['v1', 'customer', 'public', 'monitor'];

function isApiPath(path) {
  for (const area of API_AREAS) {
    const prefix = '/api/' + area;
    if (path === prefix || path.startsWith(prefix + '/')) return true;
  }
  return false;
}

const SECURITY_HEADERS = {
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "frame-ancestors 'none'",
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), interest-cohort=()',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (isApiPath(url.pathname)) {
      return proxyToApi(request, url, env);
    }
    if (url.pathname === GOOGLE_VERIFICATION.path) {
      return withSecurityHeaders(new Response(GOOGLE_VERIFICATION.body, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=3600' } }));
    }
    // One address for the home page.
    if (url.pathname === '/home' || url.pathname === '/home.html') {
      return Response.redirect(url.origin + '/' + url.search, 301);
    }

    const res = url.pathname === '/'
      ? await env.ASSETS.fetch(new Request(url.origin + '/home', request))
      : await env.ASSETS.fetch(request);
    const page = publicPageKind(url.pathname);
    if (page && res.ok && (res.headers.get('content-type') || '').includes('text/html')) {
      // One shared time limit for every API answer this page needs, all
      // fetched at the same time.
      const fc = { waitUntil: (p) => ctx?.waitUntil?.(p), deadline: Date.now() + FILL_BUDGET_MS };
      const paths = page === 'home' ? ['/v1/pricing', '/public/data/bundles', '/public/home'] : page === 'pricing' || page === 'data' ? ['/v1/pricing', '/public/data/bundles'] : [];
      for (const path of paths) cachedApi(env, fc, path, path === '/public/home' ? 5 * 60_000 : 60_000).catch(() => {});
      if (page === 'checkers') return withSecurityHeaders(await fillCheckers(res, env, fc));
      let out = page === 'data' ? res : await fillBusiness(res, env, fc);
      if (page === 'home') out = await fillHome(out, env, fc);
      else if (page === 'pricing' || page === 'data') out = await fillPricing(out, env, fc);
      return withSecurityHeaders(out);
    }
    return withSecurityHeaders(res);
  },
};

function publicPageKind(path) {
  if (path === '/') return 'home';
  const p = path.replace(/\/+$/, '').replace(/\.html$/, '');
  return p === '/terms' || p === '/privacy' || p === '/about' || p === '/check-number' || p === '/pricing' || p === '/data' || p === '/checkers' ? p.slice(1) : null;
}

/** Forward to the API with the /api prefix removed. Method, headers and body pass through. */
async function proxyToApi(request, url, env) {
  const target = new URL(url.pathname.slice('/api'.length) + url.search, env.API ? url.origin : env.API_ORIGIN || url.origin);
  const init = new Request(target.toString(), request);
  const headers = new Headers(init.headers);
  headers.set('X-Forwarded-Host', url.host);
  headers.set('X-Forwarded-Prefix', '/api');
  const forwarded = new Request(init, { headers, redirect: 'manual' });

  let res;
  try {
    if (env.API) res = await env.API.fetch(forwarded);
    else if (env.API_ORIGIN) res = await fetch(forwarded);
    else return apiUnavailable();
  } catch (err) {
    console.error('[api proxy] failed:', err && err.message);
    return apiUnavailable();
  }
  const out = new Response(res.body, res);
  out.headers.set('X-Robots-Tag', 'noindex');
  return out;
}

function apiUnavailable() {
  return new Response(
    JSON.stringify({ error: { code: 'service_unavailable', message: 'The API is temporarily unavailable. Please try again shortly.' } }),
    { status: 503, headers: { 'Content-Type': 'application/json', 'Retry-After': '30', 'X-Robots-Tag': 'noindex' } },
  );
}

/* ---------- business details on the legal pages ---------- */

async function businessDetails(env, ctx) {
  const v = await cachedApi(env, ctx, '/public/business', 5 * 60_000);
  return v ? v.business || null : null;
}

const clean = (v) => String(v ?? '').trim().replace(/[.\s]+$/, '');
const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Rewrites every "telephone" in a JSON-LD block (text can arrive in chunks). */
function ldPhone(phone) {
  const d = String(phone || '').replace(/\D/g, '');
  const intl = d ? '+' + (d.startsWith('0') ? '233' + d.slice(1) : d) : '';
  let buf = '';
  return {
    text(t) {
      if (!intl) return;
      buf += t.text;
      if (!t.lastInTextNode) { t.remove(); return; }
      const out = buf.replace(/"telephone":"[^"]*"/g, '"telephone":' + JSON.stringify(intl));
      buf = '';
      t.replace(out, { html: true });
    },
  };
}

async function fillBusiness(res, env, ctx) {
  const b = await businessDetails(env, ctx);
  if (!b) return res;
  const reg = clean(b.registrationNumber);
  const out = new HTMLRewriter()
    .on('[data-biz]', {
      element(el) {
        const key = el.getAttribute('data-biz');
        let v = clean(b[key]);
        if (key === 'address') v = v.replace(/\s*,\s*/g, ', ');
        if (v) el.setInnerContent(v);
      },
    })
    .on('a[data-biz-mail]', { element(el) { const v = clean(b.email); if (v) el.setAttribute('href', 'mailto:' + v); } })
    .on('a[data-biz-tel]', { element(el) { const v = clean(b.phone); if (v) el.setAttribute('href', 'tel:' + v.replace(/\s+/g, '')); } })
    .on('a[data-wa]', { element(el) { const v = clean(b.whatsapp); if (v) el.setAttribute('href', 'https://wa.me/' + v.replace(/\D/g, '')); } })
    // Structured data: the phone from Settings → General, so search engines see the current number.
    .on('script[type="application/ld+json"]', ldPhone(clean(b.phone)))
    .on('[data-biz-reg]', {
      element(el) {
        if (!reg) return;
        const kind = el.getAttribute('data-biz-reg');
        if (kind === 'line') el.setInnerContent('<br />Business registration number: ' + esc(reg), { html: true });
        else if (kind === 'short') el.setInnerContent(' · Reg. no. ' + reg);
        else el.setInnerContent(' Business registration number: ' + reg + '.');
      },
    })
    .transform(res);
  const final = new Response(out.body, out);
  // Details can change in admin; don't let browsers keep a stale copy for long.
  final.headers.set('Cache-Control', 'public, max-age=300');
  return final;
}

/* ---------- live prices on /pricing ---------- */

/*
 * API answers used to fill pages, kept fresh without ever making a visitor
 * wait on a cold API:
 *  - fresh copy in memory or Cloudflare's cache → used as is;
 *  - stale copy → served at once, refreshed in the background;
 *  - no copy → wait at most FILL_BUDGET_MS, then send the page without it
 *    (the page's own script fills it in the browser) and finish the
 *    fetch in the background so the next visitor gets it.
 */
const memo = new Map(); // path → { value, at }
const inflight = new Map(); // path → Promise
const FILL_BUDGET_MS = 1500;
const cacheKey = (path) => new Request('https://pj-page-cache.internal' + path);
const edgeCache = () => (typeof caches !== 'undefined' && caches.default ? caches.default : null);

function refresh(env, path) {
  if (inflight.has(path)) return inflight.get(path);
  const p = (async () => {
    try {
      const req = new Request('https://api.internal' + path);
      const res = env.API ? await env.API.fetch(req) : env.API_ORIGIN ? await fetch(new URL(path, env.API_ORIGIN)) : null;
      if (!res || !res.ok) return null;
      const value = await res.json();
      const entry = { value, at: Date.now() };
      memo.set(path, entry);
      try {
        await edgeCache()?.put(cacheKey(path), new Response(JSON.stringify(entry), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=86400' } }));
      } catch { /* cache is best-effort */ }
      return value;
    } catch {
      return null;
    } finally {
      inflight.delete(path);
    }
  })();
  inflight.set(path, p);
  return p;
}

export async function cachedApi(env, ctx, path, ttl = 60_000) {
  let entry = memo.get(path);
  if (!entry) {
    try {
      const hit = await edgeCache()?.match(cacheKey(path));
      if (hit) { entry = await hit.json(); memo.set(path, entry); }
    } catch { /* ignore */ }
  }
  if (entry && Date.now() - entry.at < ttl) return entry.value;
  const job = refresh(env, path);
  ctx?.waitUntil?.(job);
  if (entry) return entry.value; // stale but instant
  let timer;
  const budget = ctx?.deadline ? Math.max(0, ctx.deadline - Date.now()) : FILL_BUDGET_MS;
  const late = new Promise((r) => { timer = setTimeout(() => r(null), budget); });
  const value = await Promise.race([job, late]);
  clearTimeout(timer);
  return value;
}

async function fillPricing(res, env, ctx) {
  const [sms, data] = await Promise.all([cachedApi(env, ctx, '/v1/pricing'), cachedApi(env, ctx, '/public/data/bundles')]);
  const fill = (render, value) => ({
    element(el) {
      if (!value) return; // the page's own script tries again in the browser
      el.setInnerContent(render(value), { html: true });
      el.removeAttribute('data-pending');
    },
  });
  const out = new HTMLRewriter()
    .on('[data-live="sms"]', fill(pjRenderSms, sms))
    .on('[data-live="data"]', fill(pjRenderData, data))
    .on('[data-live="summary"]', {
      element(el) {
        if (!sms && !data) return;
        el.setInnerContent(pjRenderSummary(sms, data), { html: true });
        el.removeAttribute('data-pending');
      },
    })
    .transform(res);
  const final = new Response(out.body, out);
  final.headers.set('Cache-Control', 'public, max-age=60');
  return final;
}

/* ---------- results checkers ---------- */

const escHtml = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Prices table for /checkers, from GET /public/checkers. Never names the supplier. */
export function pjRenderCheckers(cat) {
  const items = Array.isArray(cat?.items) ? cat.items : [];
  if (!items.some((i) => i.available)) return '<p>Results checkers are temporarily unavailable. Please check back soon.</p>';
  const rows = items.map((i) => `<tr><td>${escHtml(i.name)}</td><td>${i.available && typeof i.priceGhs === 'number' ? `GH₵${i.priceGhs.toFixed(2)}` : 'Temporarily unavailable'}</td></tr>`).join('');
  return `<table><thead><tr><th scope="col">Exam</th><th scope="col">Price</th></tr></thead><tbody>${rows}</tbody></table><p><a href="/checkers">Buy a checker</a></p>`;
}

async function fillCheckers(res, env, ctx) {
  const cat = await cachedApi(env, ctx, '/public/checkers', 60_000);
  const out = new HTMLRewriter()
    .on('[data-live="checkers"]', {
      element(el) {
        if (!cat) return;
        el.setInnerContent(pjRenderCheckers(cat), { html: true });
        el.removeAttribute('data-pending');
      },
    })
    .transform(res);
  const final = new Response(out.body, out);
  final.headers.set('Cache-Control', 'public, max-age=60');
  return final;
}

/* ---------- the home page ---------- */

async function fillHome(res, env, ctx) {
  const [sms, data, home] = await Promise.all([cachedApi(env, ctx, '/v1/pricing'), cachedApi(env, ctx, '/public/data/bundles'), cachedApi(env, ctx, '/public/home', 5 * 60_000)]);
  // Fills a slot and marks it done; with no value the page's script fetches it instead.
  const slot = (value, render) => ({
    element(el) {
      if (!value) return;
      el.setInnerContent(render(value), { html: true });
      el.removeAttribute('data-pending');
    },
  });
  const reveal = (render) => ({
    element(el) {
      const html = home ? render(home) : '';
      if (!html) return;
      el.setInnerContent(html, { html: true });
      el.removeAttribute('hidden');
    },
  });
  const out = new HTMLRewriter()
    .on('[data-live="home-data"]', slot(data, pjHomeData))
    .on('[data-live="qb-options"]', slot(data, pjHomeQbOptions))
    .on('[data-live="qb"]', { element(el) { if (data) el.setAttribute('data-state', dataState(data)); } })
    .on('[data-live="hero-card"]', slot(data, pjHomeHeroCard))
    .on('[data-live="min-rate"]', slot(sms, (v) => pjHomeMinRate(v) || '—'))
    .on('[data-live="home-sms"]', slot(sms, pjHomeSms))
    .on('[data-live="json-pricing"]', slot(sms, pjJson))
    .on('[data-live="json-catalog"]', slot(data, pjJson))
    .on('[data-live="home-stats"]', reveal(pjHomeStats))
    .on('[data-live="home-quotes"]', reveal(pjHomeTestimonials))
    .on('[data-check]', { element(el) { if (home) el.removeAttribute('data-check'); } })
    .on('a[data-wa]', { element(el) { if (home && home.whatsapp) el.setAttribute('href', 'https://wa.me/' + home.whatsapp); } })
    .on('[data-badge]', { element(el) { const t = pjHomeBadge(home, el.getAttribute('data-badge')); if (t) { el.setInnerContent(t); el.removeAttribute('hidden'); } } })
    .transform(res);
  const final = new Response(out.body, out);
  final.headers.set('Cache-Control', 'public, max-age=60');
  return final;
}

function withSecurityHeaders(res) {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!out.headers.has(k)) out.headers.set(k, v);
  return out;
}
