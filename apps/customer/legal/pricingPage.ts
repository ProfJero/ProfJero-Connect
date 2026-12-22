/**
 * Public /pricing page, built into pricing.html at build time.
 *
 * The price tables are live: the Pages worker (pages-worker/_worker.js)
 * fills the `data-live` slots on the server from GET /v1/pricing and
 * GET /public/data/bundles, using pages-worker/pricingRender.js. If the
 * server could not reach the API, a small script in the page does the same
 * in the browser with the same functions. Prices are never written here.
 */
import { renderPublicPage, ORGANIZATION_LD } from './legalPages.ts';
import { PRICING_RENDER_FUNCTIONS } from '../pages-worker/pricingRender.js';

const FAQ: Array<{ q: string; a: string }> = [
  { q: 'What is an SMS unit?', a: 'One unit sends one SMS page to one recipient. A page holds up to 160 standard characters, or 70 if the message has special characters such as emoji. Longer messages use more pages (153 or 67 characters each), and the app shows the count before you send.' },
  { q: 'Do units expire?', a: 'No. Units stay in your wallet until you use them.' },
  { q: 'What happens if a message fails?', a: 'Units for messages the network or our provider refuses are returned to your wallet automatically. You only pay for messages that are accepted for delivery.' },
  { q: 'Is there a monthly fee or contract?', a: 'No. You pay only for the units and bundles you buy.' },
  { q: 'Do I need an account to buy data?', a: 'No. Enter the phone number, choose a bundle and pay. You can track any order with its order ID or the phone number. An account adds order history and bulk SMS.' },
  { q: 'What if my data bundle is delayed?', a: 'Most bundles arrive within minutes. If delivery is delayed, the order is put on hold and we keep trying. If it still has not arrived 24 hours after payment, you are refunded in full automatically.' },
  { q: 'How can I pay?', a: 'By Mobile Money (MTN MoMo, Telecel Cash, AirtelTigo Money) or card, through our payment partner Paystack. Units are added, or the bundle is sent, as soon as the payment is confirmed.' },
  { q: 'Can I send from my own name?', a: 'Yes. Request a Sender ID (up to 11 characters, such as your business name) in the app. It is reviewed and approved by the networks before first use.' },
  { q: 'Is there an API?', a: 'Yes. Send SMS, check balances and top up from your own system with the same units and prices. See the <a href="/developers">developer documentation</a>.' },
];

export const PRICING_CSS = `
.hero{margin:0 0 8px}
.hero p{color:var(--muted);margin:6px 0 0;max-width:62ch}
.ctas{display:flex;gap:10px;flex-wrap:wrap;margin:16px 0 4px}
.btn{display:inline-block;padding:10px 16px;border-radius:10px;font-weight:700;text-decoration:none;border:1px solid var(--brand)}
.btn.primary{background:var(--brand);color:#fff}
@media (prefers-color-scheme:dark){.btn.primary{color:#020617}}
.btn.ghost{color:var(--brand);background:transparent}
.block{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:24px clamp(16px,3.5vw,32px);margin:20px 0}
.block h2{font-size:22px;margin:0 0 4px;letter-spacing:-.01em}
.block > p.lead{color:var(--muted);margin:0 0 16px}
h3.sub{font-size:17px;margin:24px 0 4px}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:12px}
.card{position:relative;border:1px solid var(--line);border-radius:14px;padding:16px}
.card.best{border-color:var(--brand);box-shadow:0 0 0 1px var(--brand) inset}
.card h3{font-size:15px;margin:0 0 6px}
.card .price{font-size:24px;font-weight:800;margin:0;letter-spacing:-.02em}
.card .units{margin:4px 0 0}
.card .rate,.card .desc{margin:2px 0 0;color:var(--muted);font-size:14px}
.tag{position:absolute;top:-10px;right:12px;background:var(--brand);color:#fff;font-size:11px;font-weight:700;padding:2px 8px;border-radius:999px}
@media (prefers-color-scheme:dark){.tag{color:#020617}}
.tablewrap{overflow-x:auto}
table{width:100%;border-collapse:collapse;font-size:15px}
th,td{text-align:left;padding:8px 10px;border-bottom:1px solid var(--line)}
th{font-size:12px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
td:nth-child(2){font-variant-numeric:tabular-nums;font-weight:600}
.nets{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:16px}
.net h3{margin:0 0 4px;font-size:16px}
.note{background:var(--soft);color:var(--brand-ink);border-radius:12px;padding:12px 14px}
.small{color:var(--muted);font-size:14px}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
.facts{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin:0;padding:0;list-style:none}
.facts li{border:1px solid var(--line);border-radius:12px;padding:12px 14px;margin:0}
.facts strong{display:block}
details{border-bottom:1px solid var(--line);padding:12px 0}
details:last-child{border-bottom:0}
summary{cursor:pointer;font-weight:700}
summary:focus-visible{outline:2px solid var(--brand);outline-offset:2px;border-radius:4px}
details p{margin:8px 0 0;color:var(--muted)}
.loading{color:var(--muted)}
`;

/** Browser fallback: only runs if the server could not fill a slot. */
export function fallbackScript(apiUrl: string): string {
  if (!apiUrl) return '';
  const base = apiUrl.replace(/\/+$/, '');
  const fns = PRICING_RENDER_FUNCTIONS.map((f) => f.toString().replace(/^export\s+/, '')).join('\n');
  return `(function(){
${fns}
var get=function(u){return fetch(u).then(function(r){return r.ok?r.json():Promise.reject(r.status)})};
var slots={sms:[['${base}/v1/pricing'],pjRenderSms],data:[['${base}/public/data/bundles'],pjRenderData],summary:[['${base}/v1/pricing','${base}/public/data/bundles'],pjRenderSummary]};
Object.keys(slots).forEach(function(k){
  var el=document.querySelector('[data-live="'+k+'"][data-pending]'); if(!el) return;
  Promise.all(slots[k][0].map(get)).then(function(d){el.innerHTML=slots[k][1].apply(null,d);el.removeAttribute('data-pending');})
  .catch(function(){el.innerHTML='<p class="note">Live prices could not be loaded just now. Please refresh, or see the <a href="/pricing">pricing page</a>.</p>';});
});
})();`;
}

export function renderPricingPage(opts: { apiUrl: string; siteUrl: string }): string {
  const pending = (what: string) => `<p class="loading">Loading current ${what}…</p><noscript><p class="note">Live prices are unavailable right now. Please try again shortly.</p></noscript>`;
  const main = `
    <section class="hero" aria-labelledby="pricing-h">
      <h1 id="pricing-h">Pricing</h1>
      <p>Simple prepaid prices for bulk SMS and data bundles in Ghana. No monthly fees, no contracts, and SMS units that never expire.</p>
      <div class="ctas">
        <a class="btn primary" href="/signup">Create a free account</a>
        <a class="btn ghost" href="/data">Buy data — no account needed</a>
      </div>
    </section>

    <section class="block" id="sms" aria-labelledby="sms-h">
      <h2 id="sms-h">Bulk SMS</h2>
      <p class="lead">Buy a package or top up any amount. Bigger top-ups get a lower rate per unit.</p>
      <div data-live="sms" data-pending>${pending('SMS prices')}</div>
    </section>

    <section class="block" id="units" aria-labelledby="units-h">
      <h2 id="units-h">How SMS units work</h2>
      <ul class="facts">
        <li><strong>1 unit = 1 SMS page to 1 recipient</strong>Sending one page to 100 people uses 100 units.</li>
        <li><strong>160 characters per page</strong>Or 70 if the message has emoji or other special characters. Longer messages use 153 or 67 per page.</li>
        <li><strong>Failed messages are refunded</strong>Units for messages the network refuses go back to your wallet automatically.</li>
        <li><strong>Units never expire</strong>Use them whenever you need them.</li>
      </ul>
    </section>

    <section class="block" id="data" aria-labelledby="data-h">
      <h2 id="data-h">Data bundles</h2>
      <p class="lead">MTN, Telecel and AirtelTigo bundles, delivered in minutes. No account needed.</p>
      <div data-live="data" data-pending>${pending('data bundle prices')}</div>
      <div class="ctas"><a class="btn primary" href="/data">Buy data</a><a class="btn ghost" href="/data/track">Track an order</a></div>
    </section>

    <section class="block" id="faq" aria-labelledby="faq-h">
      <h2 id="faq-h">Questions</h2>
      ${FAQ.map((f) => `<details><summary>${f.q}</summary><p>${f.a}</p></details>`).join('\n      ')}
    </section>

    <section class="block" aria-labelledby="start-h">
      <h2 id="start-h">Ready to start?</h2>
      <p class="lead">Create an account in a minute to send bulk SMS, or buy a data bundle straight away.</p>
      <div class="ctas"><a class="btn primary" href="/signup">Create a free account</a><a class="btn ghost" href="/data">Buy data</a><a class="btn ghost" href="/developers">API docs</a></div>
    </section>`;

  const strip = (h: string) => h.replace(/<[^>]+>/g, '');
  return renderPublicPage({
    path: '/pricing',
    title: 'Pricing',
    description: 'Bulk SMS and data bundle prices in Ghana: SMS packages, rates for any amount, and MTN, Telecel and AirtelTigo data bundles. No monthly fees.',
    siteUrl: opts.siteUrl,
    apiUrl: opts.apiUrl,
    jsonLd: [
      { '@context': 'https://schema.org', '@type': 'WebPage', name: 'Pricing · ProfJero Connect', url: `${opts.siteUrl}/pricing`, publisher: ORGANIZATION_LD },
      { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: FAQ.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: strip(f.a) } })) },
    ],
    main,
    extraCss: PRICING_CSS,
    extraScript: fallbackScript(opts.apiUrl),
  });
}
