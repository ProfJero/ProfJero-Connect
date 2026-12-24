/**
 * /about: who runs ProfJero Connect. A plain HTML page built at build time
 * (readable without JavaScript and by search engines), like Terms and
 * Privacy. Business details are refreshed in the browser from Settings → General.
 */
import { BUSINESS_DEFAULTS, intlPhone, waDigits } from '../../../packages/shared/src/lib/business.ts';
import { ORGANIZATION_LD, renderPublicPage } from './legalPages.ts';

const B = BUSINESS_DEFAULTS;

/** Real profiles only: the studio's site, the founder's site, and the shared social pages. */
export const LINKS = {
  hub: 'https://profjerohub.pages.dev/',
  founder: 'https://profjero.pages.dev/',
  facebook: 'https://www.facebook.com/profile.php?id=61585853362550',
  tiktok: 'https://www.tiktok.com/@profjero',
  whatsapp: `https://wa.me/${waDigits(BUSINESS_DEFAULTS.phone)}`,
} as const;

export const FOUNDER = { name: 'Benjamin Amoako', alternateName: 'ProfJero' } as const;

/** Organization structured data, shared by the home page and the About page. */
export function organizationLd(siteUrl: string) {
  return {
    '@context': 'https://schema.org',
    ...ORGANIZATION_LD,
    '@type': 'Organization',
    '@id': `${siteUrl}/#organization`,
    name: B.tradingName,
    legalName: B.legalName,
    url: `${siteUrl}/`,
    logo: `${siteUrl}/icon-512.png`,
    image: `${siteUrl}/og-image.jpg`,
    description: 'Bulk SMS, data bundles for MTN, Telecel and AirtelTigo, results checkers and an SMS API for Ghana.',
    areaServed: { '@type': 'Country', name: 'Ghana' },
    founder: { '@type': 'Person', name: FOUNDER.name, alternateName: FOUNDER.alternateName, url: LINKS.founder, sameAs: [LINKS.founder] },
    parentOrganization: { '@type': 'Organization', name: 'ProfJero Hub', url: LINKS.hub },
    sameAs: [LINKS.hub, LINKS.facebook, LINKS.tiktok],
    contactPoint: { '@type': 'ContactPoint', contactType: 'customer support', email: B.email, telephone: intlPhone(B.phone), areaServed: 'GH', availableLanguage: 'English' },
  };
}

const ABOUT_CSS = `
.facts{display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));margin:20px 0}
.facts div{background:var(--soft);border-radius:12px;padding:14px 16px}
.facts dt{font-size:13px;color:var(--muted);margin:0}
.facts dd{margin:4px 0 0;font-weight:600}
.links{display:flex;flex-wrap:wrap;gap:10px;padding:0;list-style:none}
.links a{display:inline-block;border:1px solid var(--line);border-radius:999px;padding:8px 14px;text-decoration:none}
.links a:hover{border-color:var(--brand)}
`;

const biz = (key: 'legalName' | 'tradingName' | 'address' | 'phone' | 'email', fallback: string) => `<span data-biz="${key}">${fallback}</span>`;

export function renderAboutPage(opts: { apiUrl: string; siteUrl: string }): string {
  const main = `<article>
  <h1>About ProfJero Connect</h1>
  <p class="intro">ProfJero Connect is run by ${biz('legalName', B.legalName)}, a digital studio in ${biz('address', B.address)}. We help schools, churches, businesses, organisations and individuals across Ghana reach people and stay connected.</p>

  <section id="what" aria-labelledby="what-h"><h2 class="sec" id="what-h">What we do</h2>
  <ul>
    <li><strong>Bulk SMS</strong> from your own approved Sender ID, with personalised messages, scheduling and delivery reports.</li>
    <li><strong>Data bundles</strong> for MTN, Telecel and AirtelTigo, with or without an account, and order tracking by phone number or order ID.</li>
    <li><strong>Results checkers</strong> for BECE and WASSCE, delivered on screen and by text.</li>
    <li><strong>An SMS API</strong> so developers can send messages from their own systems.</li>
  </ul>
  <p>Payments are made with Mobile Money or card through Paystack. Failed SMS are returned to your wallet, and data that can't be delivered is refunded.</p></section>

  <section id="who" aria-labelledby="who-h"><h2 class="sec" id="who-h">Who we are</h2>
  <p>${biz('legalName', B.legalName)} is one of the studios of <a href="${LINKS.hub}" rel="noopener">ProfJero Hub</a>. It was founded by ${FOUNDER.name} (${FOUNDER.alternateName}), a full-stack developer and IT trainer. You can find more of his work at <a href="${LINKS.founder}" rel="noopener">profjero.pages.dev</a>.</p>
  <dl class="facts">
    <div><dt>Business</dt><dd>${biz('legalName', B.legalName)}</dd></div>
    <div><dt>Trading as</dt><dd>${biz('tradingName', B.tradingName)}</dd></div>
    <div><dt>Founder</dt><dd>${FOUNDER.name} (${FOUNDER.alternateName})</dd></div>
    <div><dt>Location</dt><dd>${biz('address', B.address)}</dd></div>
  </dl></section>

  <section id="contact" aria-labelledby="contact-h"><h2 class="sec" id="contact-h">Contact us</h2>
  <address>
    Phone: <a data-biz-tel href="tel:${B.phone}">${biz('phone', B.phone)}</a><br />
    WhatsApp: <a data-wa href="${LINKS.whatsapp}" rel="noopener">Chat on WhatsApp</a><br />
    Email: <a data-biz-mail href="mailto:${B.email}">${biz('email', B.email)}</a><span data-biz-reg="line"></span>
  </address>
  <h3>Find us online</h3>
  <ul class="links">
    <li><a href="${LINKS.hub}" rel="noopener">ProfJero Hub</a></li>
    <li><a href="${LINKS.founder}" rel="noopener">Benjamin Amoako (ProfJero)</a></li>
    <li><a href="${LINKS.facebook}" rel="noopener">Facebook</a></li>
    <li><a href="${LINKS.tiktok}" rel="noopener">TikTok</a></li>
  </ul></section>
</article>`;
  return renderPublicPage({
    path: '/about',
    title: 'About us',
    description: `ProfJero Connect is run by ${B.legalName}, a digital studio in Cape Coast, Ghana, founded by ${FOUNDER.name} (${FOUNDER.alternateName}). Bulk SMS, data bundles, results checkers and an SMS API.`,
    siteUrl: opts.siteUrl,
    apiUrl: opts.apiUrl,
    jsonLd: [
      { '@context': 'https://schema.org', '@type': 'AboutPage', name: 'About ProfJero Connect', url: `${opts.siteUrl}/about`, about: { '@id': `${opts.siteUrl}/#organization` } },
      organizationLd(opts.siteUrl),
    ],
    toc: [{ id: 'what', label: 'What we do' }, { id: 'who', label: 'Who we are' }, { id: 'contact', label: 'Contact us' }],
    main,
    extraCss: ABOUT_CSS,
  });
}
