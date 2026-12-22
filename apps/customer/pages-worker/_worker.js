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

    const res = await env.ASSETS.fetch(request);
    const legal = legalKind(url.pathname);
    if (legal && res.ok && (res.headers.get('content-type') || '').includes('text/html')) {
      return withSecurityHeaders(await fillBusiness(res, env, ctx));
    }
    return withSecurityHeaders(res);
  },
};

function legalKind(path) {
  const p = path.replace(/\/+$/, '').replace(/\.html$/, '');
  return p === '/terms' || p === '/privacy' ? p.slice(1) : null;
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

let bizCache = null; // { value, expires }

async function businessDetails(env) {
  if (bizCache && bizCache.expires > Date.now()) return bizCache.value;
  try {
    const req = new Request('https://api.internal/public/business');
    const res = env.API ? await env.API.fetch(req) : env.API_ORIGIN ? await fetch(new URL('/public/business', env.API_ORIGIN)) : null;
    if (!res || !res.ok) return bizCache ? bizCache.value : null;
    const value = (await res.json()).business || null;
    bizCache = { value, expires: Date.now() + 5 * 60_000 };
    return value;
  } catch {
    return bizCache ? bizCache.value : null;
  }
}

const clean = (v) => String(v ?? '').trim().replace(/[.\s]+$/, '');
const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

async function fillBusiness(res, env) {
  const b = await businessDetails(env);
  if (!b) return res;
  const reg = clean(b.registrationNumber);
  const out = new HTMLRewriter()
    .on('[data-biz]', {
      element(el) {
        const v = clean(b[el.getAttribute('data-biz')]);
        if (v) el.setInnerContent(v);
      },
    })
    .on('a[data-biz-mail]', { element(el) { const v = clean(b.email); if (v) el.setAttribute('href', 'mailto:' + v); } })
    .on('a[data-biz-tel]', { element(el) { const v = clean(b.phone); if (v) el.setAttribute('href', 'tel:' + v.replace(/\s+/g, '')); } })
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

function withSecurityHeaders(res) {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!out.headers.has(k)) out.headers.set(k, v);
  return out;
}
