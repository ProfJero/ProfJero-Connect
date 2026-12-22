/**
 * Public home page, built into home.html at build time and served at `/`
 * by the Pages worker (pages-worker/_worker.js). Readable without
 * JavaScript; the "Prices from" cards are filled on the server from the
 * live prices, with the same browser fallback as /pricing.
 *
 * Signed-in visitors are sent on to /dashboard by a tiny script that reads
 * a flag the app sets on sign-in (`pj_signed_in`), so no account data is
 * ever needed here.
 */
import { renderPublicPage, ORGANIZATION_LD } from './legalPages.ts';
import { BUSINESS_DEFAULTS as B } from '../../../packages/shared/src/lib/business.ts';
import { PRICING_CSS, fallbackScript } from './pricingPage.ts';

const HOME_CSS = `
.hero{padding:8px 0 4px}
.hero h1{font-size:clamp(30px,5vw,46px);line-height:1.1;max-width:20ch}
.hero p.sub{font-size:18px;color:var(--muted);max-width:60ch;margin:12px 0 0}
.services{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px;margin:0;padding:0;list-style:none}
.services li{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:20px;margin:0}
.services h3{margin:0 0 6px;font-size:17px}
.services p{margin:0 0 10px;color:var(--muted)}
.services a{font-weight:700;text-decoration:none}
.steps{counter-reset:s;list-style:none;padding:0;margin:0;display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px}
.steps li{counter-increment:s;border:1px solid var(--line);border-radius:12px;padding:14px 14px 14px 52px;position:relative;margin:0}
.steps li::before{content:counter(s);position:absolute;left:14px;top:14px;width:26px;height:26px;border-radius:999px;background:var(--soft);color:var(--brand-ink);font-weight:800;display:flex;align-items:center;justify-content:center;font-size:14px}
.steps strong{display:block}
`;

const SERVICES = [
  { h: 'Bulk SMS', p: 'Send one message to thousands of customers from your own Sender ID, at once or on a schedule.', href: '/signup', cta: 'Start sending' },
  { h: 'Personalised SMS', p: 'Upload contacts and greet each person by name, with their own details, in one campaign.', href: '/signup', cta: 'Create an account' },
  { h: 'Data bundles', p: 'MTN, Telecel and AirtelTigo bundles for any number. No account needed; track every order.', href: '/data', cta: 'Buy data' },
  { h: 'SMS API', p: 'Send SMS, check balances and top up from your own website or system with a simple REST API.', href: '/developers', cta: 'Read the docs' },
];

const TRUST = [
  { h: 'Failed messages refunded', p: 'Units for messages the network refuses go straight back to your wallet.' },
  { h: 'Data delivered or refunded', p: 'If a bundle is not delivered within 24 hours of payment, you get your money back automatically.' },
  { h: 'Secure payments', p: 'Mobile Money or card through Paystack. We never see or store your card details or MoMo PIN.' },
  { h: 'Units never expire', p: 'No monthly fees or contracts. Pay only for what you use.' },
];

export function renderHomePage(opts: { apiUrl: string; siteUrl: string }): string {
  const main = `
    <section class="hero" aria-labelledby="home-h">
      <h1 id="home-h">Bulk SMS, data bundles and an SMS API for Ghana</h1>
      <p class="sub">Reach your customers by SMS, buy data for any network in minutes, and connect your own systems. One account, prepaid, paid with Mobile Money or card.</p>
      <div class="ctas">
        <a class="btn primary" href="/signup">Create a free account</a>
        <a class="btn ghost" href="/data">Buy data, no account needed</a>
        <a class="btn ghost" href="/login">Sign in</a>
      </div>
    </section>

    <section class="block" aria-labelledby="svc-h">
      <h2 id="svc-h">What you can do</h2>
      <p class="lead">Everything a Ghanaian business needs to keep in touch with its customers.</p>
      <ul class="services">
        ${SERVICES.map((s) => `<li><h3>${s.h}</h3><p>${s.p}</p><a href="${s.href}">${s.cta} →</a></li>`).join('\n        ')}
      </ul>
    </section>

    <section class="block" aria-labelledby="price-h">
      <h2 id="price-h">Prices from</h2>
      <p class="lead">Current prices. Bigger SMS top-ups get a lower rate per unit.</p>
      <div data-live="summary" data-pending><p class="loading">Loading current prices…</p><noscript><p class="note">See current prices on the <a href="/pricing">pricing page</a>.</p></noscript></div>
      <div class="ctas"><a class="btn ghost" href="/pricing">See all prices</a></div>
    </section>

    <section class="block" aria-labelledby="how-h">
      <h2 id="how-h">How it works</h2>
      <ol class="steps">
        <li><strong>Create an account</strong>Free, in about a minute.</li>
        <li><strong>Top up</strong>Buy SMS units with Mobile Money or card.</li>
        <li><strong>Send</strong>Type your message, pick contacts and send now or later.</li>
        <li><strong>Track</strong>See delivery for every message in your history.</li>
      </ol>
    </section>

    <section class="block" aria-labelledby="trust-h">
      <h2 id="trust-h">Why businesses choose us</h2>
      <ul class="facts">
        ${TRUST.map((t) => `<li><strong>${t.h}</strong>${t.p}</li>`).join('\n        ')}
      </ul>
    </section>

    <section class="block" aria-labelledby="contact-h">
      <h2 id="contact-h">Talk to us</h2>
      <p class="lead">We are based in <span data-biz="address">${B.address}</span>. Questions about sending, Sender IDs or an order? Get in touch.</p>
      <div class="ctas">
        <a class="btn ghost" data-biz-mail href="mailto:${B.email}">Email <span data-biz="email">${B.email}</span></a>
        <a class="btn ghost" data-biz-tel href="tel:${B.phone.replace(/\s+/g, '')}">Call <span data-biz="phone">${B.phone}</span></a>
      </div>
    </section>`;

  // Sends signed-in visitors on to the app. The flag holds no account data.
  const redirect = `try{if(localStorage.getItem('pj_signed_in')==='1'&&!/[?&]home\\b/.test(location.search))location.replace('/dashboard')}catch(e){}`;

  return renderPublicPage({
    path: '/',
    title: 'Home',
    fullTitle: 'ProfJero Connect: Bulk SMS, Data Bundles and SMS API in Ghana',
    description: 'Send bulk and personalised SMS from your own Sender ID, buy MTN, Telecel and AirtelTigo data bundles, and connect your systems with an SMS API. Pay with Mobile Money or card.',
    siteUrl: opts.siteUrl,
    apiUrl: opts.apiUrl,
    jsonLd: [
      {
        '@context': 'https://schema.org',
        ...ORGANIZATION_LD,
        '@type': 'LocalBusiness',
        '@id': `${opts.siteUrl}/#business`,
        url: `${opts.siteUrl}/`,
        logo: `${opts.siteUrl}/icon-512.png`,
        image: `${opts.siteUrl}/og-image.jpg`,
        description: 'Bulk SMS, data bundles for MTN, Telecel and AirtelTigo, and an SMS API for businesses in Ghana.',
        areaServed: { '@type': 'Country', name: 'Ghana' },
        priceRange: 'GH₵',
        contactPoint: { '@type': 'ContactPoint', contactType: 'customer support', email: B.email, telephone: B.phone, areaServed: 'GH', availableLanguage: 'English' },
      },
      { '@context': 'https://schema.org', '@type': 'WebSite', name: 'ProfJero Connect', url: `${opts.siteUrl}/`, publisher: { '@id': `${opts.siteUrl}/#business` } },
    ],
    main,
    extraCss: PRICING_CSS + HOME_CSS,
    extraScript: redirect + '\n' + fallbackScript(opts.apiUrl),
  });
}
