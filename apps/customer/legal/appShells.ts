/**
 * Public routes that belong to the React app (/data, /developers, /login,
 * /signup) still need real HTML for search engines and readers without
 * JavaScript. At build time each gets its own copy of the app's
 * index.html (data.html, developers.html, …) with:
 *  - its own <title>, description, canonical URL and share tags;
 *  - "index, follow" instead of the app shell's noindex;
 *  - a readable summary inside #root, which React replaces when it starts.
 * Cloudflare Pages serves data.html at /data, so the app works as before.
 *
 * /data's bundle table is a live slot (`data-live="data"`) that the Pages
 * worker fills on the server, like /pricing.
 */
import { breadcrumbLd } from './legalPages.ts';

export interface ShellPage {
  file: string;
  path: string;
  title: string;
  description: string;
  body: string;
}

const STYLE = `<style>
.pj-pre{max-width:960px;margin:0 auto;padding:24px 16px 48px;font:16px/1.6 Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#0f172a}
.pj-pre h1{font-size:30px;line-height:1.2;margin:8px 0}
.pj-pre h2{font-size:20px;margin:28px 0 8px}
.pj-pre a{color:#1764e0}
.pj-pre table{border-collapse:collapse;width:100%;max-width:520px}
.pj-pre th,.pj-pre td{text-align:left;padding:6px 10px;border-bottom:1px solid #e2e8f0}
.pj-pre .nets{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:16px}
.pj-pre code,.pj-pre pre{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:14px}
.pj-pre pre{background:#0f172a;color:#e2e8f0;padding:12px;border-radius:8px;overflow-x:auto}
.pj-pre nav a{margin-right:14px;font-weight:600}
@media (prefers-color-scheme:dark){.pj-pre{color:#e2e8f0}.pj-pre a{color:#60a5fa}.pj-pre th,.pj-pre td{border-color:#1e293b}}
</style>`;

const NAV = `<nav aria-label="Main"><a href="/">ProfJero Connect</a><a href="/pricing">Pricing</a><a href="/data">Buy data</a><a href="/checkers">Results checkers</a><a href="/developers">Developers</a><a href="/login">Sign in</a><a href="/signup">Create account</a></nav>`;
const FOOT = `<p><a href="/terms">Terms</a> · <a href="/privacy">Privacy</a> · <a href="/pricing">Pricing</a></p>`;

const ENDPOINTS: Array<[string, string]> = [
  ['POST /v1/sms/send', 'Send an SMS to one or many numbers'],
  ['POST /v1/sms/estimate', 'Work out pages and units before sending'],
  ['GET /v1/sms/batches', 'List sent messages'],
  ['GET /v1/sms/batches/:id', 'Delivery status of one send'],
  ['GET /v1/balance', 'Wallet balance in units'],
  ['GET /v1/wallet', 'Wallet details'],
  ['GET /v1/wallet/transactions', 'Wallet history'],
  ['POST /v1/payments', 'Start a top-up (price worked out on the server)'],
  ['GET /v1/payments', 'List top-ups'],
  ['GET /v1/payments/:reference', 'Status of one top-up'],
  ['GET /v1/campaigns', 'List scheduled campaigns'],
  ['POST /v1/campaigns/:id/cancel', 'Cancel a scheduled campaign'],
];

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function shellPages(publicApiUrl: string): ShellPage[] {
  const base = publicApiUrl.replace(/\/+$/, '');
  return [
    {
      file: 'data.html',
      path: '/data',
      title: 'Buy MTN, Telecel and AirtelTigo data bundles',
      description: 'Buy MTN, Telecel and AirtelTigo data bundles online in Ghana. No account needed: enter the number, pay with Mobile Money or card, and track your order.',
      body: `${NAV}
<h1>Buy data bundles</h1>
<p>MTN, Telecel and AirtelTigo bundles for any Ghanaian number, delivered in minutes. No account needed: enter the number, choose a bundle and pay with Mobile Money or card. If a bundle is not delivered within 24 hours of payment, you are refunded automatically.</p>
<h2>Current prices</h2>
<div data-live="data" data-pending><p>Prices load when the page opens. See the <a href="/pricing#data">pricing page</a>.</p></div>
<h2>Already ordered?</h2>
<p><a href="/data/track">Track an order</a> with its order ID or the phone number.</p>
${FOOT}`,
    },
    {
      file: 'checkers.html',
      path: '/checkers',
      title: 'BECE and WASSCE results checkers',
      description: 'Buy a BECE or WASSCE results checker online in Ghana. Pay with Mobile Money or card and get the serial and PIN on screen right away, and by SMS. No account needed.',
      body: `${NAV}
<h1>BECE and WASSCE results checkers</h1>
<p>Buy a results checker without an account. Pay with Mobile Money or card, and the serial number and PIN appear on screen straight away. We also text them to the number you give. If we can't get your checker, you're refunded in full automatically.</p>
<h2>Current prices</h2>
<div data-live="checkers" data-pending><p>Prices load when the page opens.</p></div>
<h2>Where to check your results</h2>
<ul><li>BECE: <a href="https://eresults.waecgh.org/" rel="noopener">eresults.waecgh.org</a></li><li>WASSCE: <a href="https://ghana.waecdirect.org/" rel="noopener">ghana.waecdirect.org</a></li></ul>
<h2>Lost your checker?</h2>
<p><a href="/checkers/track">Find it again</a> with your order ID or the phone number you used.</p>
${FOOT}`,
    },
    {
      file: 'developers.html',
      path: '/developers',
      title: 'SMS API documentation',
      description: 'ProfJero Connect SMS API: send SMS, check delivery and balances, and top up from your own system. REST over HTTPS with an API key. Base URL, endpoints and examples.',
      body: `${NAV}
<h1>ProfJero Connect SMS API</h1>
<p>Send SMS, check delivery and balances, and top up from your own website or system. It uses the same units and prices as the app.</p>
<h2>Base URL</h2>
<p><code>${esc(base)}</code></p>
<h2>Authentication</h2>
<p>Create an API key in the app (API keys page) and send it with every request: <code>Authorization: Bearer YOUR_API_KEY</code>. Keep secret keys on your server.</p>
<h2>Send an SMS</h2>
<pre>curl -X POST ${esc(base)}/v1/sms/send \\
  -H "Authorization: Bearer YOUR_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"senderId":"YOURNAME","recipients":["0240000000"],"message":"Hello from ProfJero Connect"}'</pre>
<h2>Endpoints</h2>
<table><thead><tr><th scope="col">Endpoint</th><th scope="col">What it does</th></tr></thead><tbody>
${ENDPOINTS.map(([e, d]) => `<tr><td><code>${esc(e)}</code></td><td>${esc(d)}</td></tr>`).join('\n')}
</tbody></table>
<p>The full documentation, with request and response examples, opens when JavaScript is on. <a href="/signup">Create an account</a> to get an API key.</p>
${FOOT}`,
    },
    {
      file: 'login.html',
      path: '/login',
      title: 'Sign in',
      description: 'Sign in to ProfJero Connect to send bulk SMS, manage contacts and Sender IDs, buy data and top up your wallet.',
      body: `${NAV}<h1>Sign in to ProfJero Connect</h1><p>Signing in needs JavaScript. Please turn it on, or <a href="/data">buy data without an account</a>.</p>${FOOT}`,
    },
    {
      file: 'signup.html',
      path: '/signup',
      title: 'Create a free account',
      description: 'Create a free ProfJero Connect account to send bulk and personalised SMS from your own Sender ID, buy data bundles and use the SMS API. No monthly fees.',
      body: `${NAV}<h1>Create a free ProfJero Connect account</h1><p>Send bulk and personalised SMS from your own Sender ID, buy data bundles and use the SMS API. No monthly fees; SMS units never expire. Creating an account needs JavaScript.</p>${FOOT}`,
    },
  ];
}

const attr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

function setMeta(html: string, re: RegExp, value: string): string {
  if (!re.test(html)) throw new Error(`app shell: tag not found ${re}`);
  return html.replace(re, (_m, pre: string, post: string) => `${pre}${attr(value)}${post}`);
}

/** The app's built index.html, turned into one public route's page. */
export function makeShell(indexHtml: string, page: ShellPage, siteUrl: string): string {
  const url = `${siteUrl}${page.path}`;
  const full = `${page.title} · ProfJero Connect`;
  let h = indexHtml;
  h = h.replace(/<title>[^<]*<\/title>/, `<title>${esc(full)}</title>`);
  h = setMeta(h, /(<meta\s+name="description"\s+content=")[^"]*(")/, page.description);
  h = setMeta(h, /(<link rel="canonical" href=")[^"]*(")/, url);
  h = setMeta(h, /(<meta property="og:url" content=")[^"]*(")/, url);
  h = setMeta(h, /(<meta property="og:title" content=")[^"]*(")/, full);
  h = setMeta(h, /(<meta property="og:description" content=")[^"]*(")/, page.description);
  h = setMeta(h, /(<meta name="twitter:title" content=")[^"]*(")/, full);
  h = setMeta(h, /(<meta name="twitter:description" content=")[^"]*(")/, page.description);
  h = setMeta(h, /(<meta name="robots" content=")[^"]*(")/, 'index, follow');
  const ld = `<script type="application/ld+json">${JSON.stringify(breadcrumbLd(siteUrl, page.path, page.title)).replace(/</g, '\\u003c')}</script>`;
  h = h.replace('</head>', `${STYLE}\n${ld}\n</head>`);
  if (!h.includes('<div id="root"></div>')) throw new Error('app shell: #root not found');
  h = h.replace('<div id="root"></div>', `<div id="root"><div class="pj-pre">${page.body}</div></div>`);
  h = h.replace(/<noscript>[\s\S]*?<\/noscript>/, '');
  return h;
}
