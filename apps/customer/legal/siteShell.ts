/**
 * Shared look for every static public page (/, /pricing, /terms, /privacy):
 * design tokens (light + dark), the sticky header with its mobile menu and
 * theme switch, and the footer. The app's own public screens (/data,
 * /developers, /login, /signup) use the same colours through Tailwind.
 *
 * Theme: follows the device (prefers-color-scheme) until the visitor picks
 * one; the choice is stored under the same key the app uses, so it carries
 * across the whole site.
 */
import { BUSINESS_DEFAULTS as B } from '../../../packages/shared/src/lib/business.ts';

export const THEME_KEY = 'profjeroconnect.theme';

const DARK_TOKENS = `--bg:#0a1020;--bg-soft:#0d1528;--card:#111a2e;--card-2:#152038;--text:#e7edf8;--muted:#a6b3cb;--line:#24324d;--line-strong:#33446a;--brand:#7cb0ff;--brand-ink:#cfe0ff;--soft:#14223f;--soft-2:#1a2b4f;--ok:#4ade80;--ok-bg:#0f2a1c;--warn:#fbbf24;--warn-bg:#2a2108;--shadow:0 18px 40px -22px rgba(0,0,0,.7);--hero-a:#06153a;--hero-b:#0b2a70;--hero-c:#1450b8;color-scheme:dark`;

export const SITE_CSS = `
@font-face{font-family:Inter;src:url(/fonts/inter-var-latin.woff2) format('woff2');font-weight:100 900;font-style:normal;font-display:swap}
:root{--bg:#ffffff;--bg-soft:#f5f8fd;--card:#ffffff;--card-2:#f8fafd;--text:#0b1730;--muted:#4a5875;--line:#e3e9f3;--line-strong:#cbd6e8;--brand:#1764e0;--brand-ink:#0b3d91;--soft:#eef4fe;--soft-2:#e1ecfd;--ok:#0b7a43;--ok-bg:#e7f8ef;--warn:#8a5a00;--warn-bg:#fff6e0;--shadow:0 18px 40px -24px rgba(11,23,48,.35);--btn:#1764e0;--btn-hover:#0f52c0;--gold:#ffb703;--gold-ink:#1b1400;--hero-a:#0a2a6b;--hero-b:#103c9c;--hero-c:#1764e0;color-scheme:light}
@media (prefers-color-scheme:dark){:root:not([data-theme=light]){${DARK_TOKENS}}}
:root[data-theme=dark]{${DARK_TOKENS}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;scroll-padding-top:80px}
body{margin:0;background:var(--bg);color:var(--text);font:16px/1.6 Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility}
a{color:var(--brand);text-underline-offset:3px}
:focus-visible{outline:3px solid #ffb703;outline-offset:2px;border-radius:6px}
img,svg{max-width:100%}
button,input,select,textarea{font:inherit;color:inherit}
.container{max-width:1200px;margin:0 auto;padding:0 24px}
@media (max-width:640px){.container{padding:0 16px}}
.sr{position:absolute!important;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.skip{position:absolute;left:-9999px;z-index:100}.skip:focus{left:16px;top:12px;background:var(--card);color:var(--text);padding:10px 14px;border-radius:10px}

/* Buttons: one primary (blue), one gold reserved for the main call to action on blue. */
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:48px;padding:12px 20px;border-radius:12px;border:1px solid transparent;font-weight:700;font-size:16px;line-height:1.2;text-decoration:none;cursor:pointer;white-space:nowrap;transition:background-color .15s,border-color .15s,transform .15s,box-shadow .15s}
.btn svg{flex:none}
.btn.primary{background:var(--btn);color:#fff;box-shadow:0 8px 20px -10px rgba(23,100,224,.7)}
.btn.primary:hover{background:var(--btn-hover)}
.btn.gold{background:var(--gold);color:var(--gold-ink);box-shadow:0 10px 24px -12px rgba(255,183,3,.8)}
.btn.gold:hover{background:#ffc533}
.btn.light{background:rgba(255,255,255,.08);color:#fff;border-color:rgba(255,255,255,.5)}
.btn.light:hover{background:rgba(255,255,255,.16)}
.btn.soft{background:var(--soft);color:var(--brand-ink);border-color:var(--soft-2)}
.btn.soft:hover{background:var(--soft-2)}
.btn.wach{background:#15803d;color:#fff;border-color:#15803d}
.btn.wach:hover{background:#166534}
footer.site a.wach{font-weight:600}
.btn.outline{background:var(--card);color:var(--text);border-color:var(--line-strong)}
.btn.outline:hover{border-color:var(--brand)}
.btn.sm{min-height:40px;padding:8px 14px;font-size:15px;border-radius:10px}
.btn.wide{width:100%}
.btn:active{transform:translateY(1px)}

/* Header */
header.site{position:sticky;top:0;z-index:50;background:var(--hero-a);color:#fff;border-bottom:1px solid rgba(255,255,255,.08)}
header.site .in{display:flex;align-items:center;gap:20px;height:68px}
.brand{display:flex;align-items:center;gap:10px;color:#fff;text-decoration:none;font-weight:800;font-size:17px;letter-spacing:-.02em;white-space:nowrap}
.brand img{width:34px;height:34px;border-radius:9px;background:#fff}
nav.main{display:flex;gap:4px;margin-left:12px}
nav.main a,.signin{color:#dbe6ff;text-decoration:none;font-weight:600;font-size:15px;padding:8px 12px;border-radius:8px}
nav.main a:hover,.signin:hover,nav.main a[aria-current=page]{color:#fff;background:rgba(255,255,255,.1)}
.hdr-end{margin-left:auto;display:flex;align-items:center;gap:8px}
.install-btn{display:inline-flex;align-items:center;gap:7px;min-height:40px;padding:0 14px;border-radius:10px;border:1px solid rgba(255,255,255,.28);background:rgba(255,255,255,.08);color:#fff;font:inherit;font-size:14px;font-weight:700;cursor:pointer}.install-btn:hover{background:rgba(255,255,255,.16)}.install-btn[hidden],[data-install][hidden],.install-bar[hidden]{display:none}
@media (max-width:900px){.install-btn{display:none}}
.install-bar{position:fixed;left:12px;right:12px;bottom:12px;z-index:60;display:flex;align-items:center;gap:12px;padding:12px 12px 12px 14px;background:var(--card);color:var(--text);border:1px solid var(--line);border-radius:18px;box-shadow:0 20px 50px -20px rgba(10,30,80,.45);max-width:560px;margin:0 auto}
.install-bar img{width:42px;height:42px;border-radius:11px;flex:none}
.install-bar p{margin:0;font-size:14px;line-height:1.35;flex:1;min-width:0}.install-bar p strong{display:block;font-size:15px}
.install-bar .x{flex:none;width:36px;height:36px;border:0;border-radius:10px;background:transparent;color:var(--muted);font-size:22px;line-height:1;cursor:pointer}
@media (min-width:901px){.install-bar{display:none!important}}
@media (max-width:900px){body.has-install-bar{padding-bottom:104px}}
dialog.ios-install{border:0;border-radius:22px;padding:24px;max-width:360px;width:calc(100% - 32px);background:var(--card);color:var(--text);box-shadow:0 30px 80px -20px rgba(0,0,0,.5)}
dialog.ios-install .muted{color:var(--muted);margin:0}dialog.ios-install::backdrop{background:rgba(5,15,40,.55)}
dialog.ios-install h2{font-size:20px;margin:0 0 6px}dialog.ios-install ol{padding:0;margin:16px 0 20px;list-style:none;display:grid;gap:12px;counter-reset:s}
dialog.ios-install li{display:flex;gap:12px;align-items:center;font-size:15px;counter-increment:s}
dialog.ios-install li::before{content:counter(s);flex:none;width:28px;height:28px;border-radius:50%;display:grid;place-items:center;background:var(--soft);color:var(--brand-ink);font-weight:800;font-size:14px}
dialog.ios-install li svg{flex:none;color:var(--brand)}
.icon-btn{display:inline-flex;align-items:center;justify-content:center;width:44px;height:44px;border-radius:10px;border:1px solid rgba(255,255,255,.18);background:transparent;color:#fff;cursor:pointer}
.icon-btn:hover{background:rgba(255,255,255,.1)}
.theme-btn .moon{display:none}
:root[data-theme=dark] .theme-btn .sun{display:none}:root[data-theme=dark] .theme-btn .moon{display:block}
@media (prefers-color-scheme:dark){:root:not([data-theme=light]) .theme-btn .sun{display:none}:root:not([data-theme=light]) .theme-btn .moon{display:block}}
details.menu{display:none}
details.menu summary{list-style:none}details.menu summary::-webkit-details-marker{display:none}
.menu-panel{position:fixed;inset:68px 0 auto 0;background:var(--card);color:var(--text);border-bottom:1px solid var(--line);box-shadow:var(--shadow);padding:12px 16px 20px;display:grid;gap:4px;animation:drop .18s ease-out}
.menu-panel a:not(.btn){display:block;padding:14px 12px;border-radius:10px;color:var(--text);text-decoration:none;font-weight:650;font-size:17px}
.menu-panel a:not(.btn):hover{background:var(--soft)}
.menu-panel .btn{margin-top:8px}
@keyframes drop{from{opacity:0;transform:translateY(-6px)}to{opacity:1;transform:none}}
@media (max-width:900px){nav.main,.hdr-end .signin,.hdr-end .btn{display:none}details.menu{display:block}}

/* Footer */
footer.site{background:var(--bg-soft);border-top:1px solid var(--line);color:var(--muted);font-size:15px}
footer.site .cols{display:grid;grid-template-columns:1.4fr 1fr 1fr 1.2fr;gap:32px;padding:48px 0 32px}
@media (max-width:860px){footer.site .cols{grid-template-columns:1fr 1fr;gap:28px}}
@media (max-width:480px){footer.site .cols{grid-template-columns:1fr}}
footer.site h2{font-size:13px;text-transform:uppercase;letter-spacing:.08em;color:var(--text);margin:0 0 12px}
footer.site ul{list-style:none;margin:0;padding:0;display:grid;gap:8px}
footer.site a{color:var(--muted);text-decoration:none}
footer.site a:hover{color:var(--brand);text-decoration:underline}
footer.site .fbrand{display:flex;align-items:center;gap:10px;color:var(--text);font-weight:800;margin-bottom:10px}
footer.site .fbrand img{width:30px;height:30px;border-radius:8px}
footer.site .legal{border-top:1px solid var(--line);padding:18px 0 28px;font-size:14px}

/* Motion: small fades as sections come into view; none when reduced motion is asked for. */
.js .reveal{opacity:0;transform:translateY(14px);transition:opacity .5s ease,transform .5s ease}
.js .reveal.in{opacity:1;transform:none}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important}.js .reveal{opacity:1;transform:none}}
@media print{header.site,footer.site{display:none}}
.pj-ann{position:fixed;z-index:57;left:12px;right:12px;bottom:12px;display:flex;flex-direction:column;gap:8px;pointer-events:none;padding-bottom:env(safe-area-inset-bottom)}
@media (min-width:640px){.pj-ann{left:auto;right:20px;bottom:auto;top:84px;width:380px}}
.pj-ann-bar{pointer-events:auto;display:flex;align-items:flex-start;gap:.75rem;padding:.85rem .9rem;border-radius:1rem;border:1px solid var(--line);border-left:4px solid var(--brand);background:var(--card);color:var(--text);box-shadow:0 18px 40px -18px rgba(11,23,48,.45);font-size:.9rem;line-height:1.4}
.pj-ann-bar p{margin:0;flex:1;min-width:0}.pj-ann-bar strong{display:block;font-weight:700}.pj-ann-bar span{color:var(--muted)}
.pj-ann-warning{border-left-color:#d97706}.pj-ann-urgent{border-left-color:#dc2626}
.pj-ann-link{font-weight:600;color:var(--brand);text-decoration:underline;white-space:nowrap;align-self:center}
.pj-ann-x{flex:none;background:none;border:0;color:var(--muted);font-size:1.25rem;line-height:1;padding:.2rem .45rem;cursor:pointer;border-radius:.5rem}.pj-ann-x:hover{background:rgba(127,127,127,.15);color:var(--text)}
.pj-ann-pop{border:0;border-radius:1rem;padding:1.5rem;max-width:min(26rem,calc(100% - 2rem));max-height:calc(100dvh - 10rem);overflow-y:auto;background:var(--card);color:var(--text);box-shadow:var(--shadow)}
.pj-ann-pop::backdrop{background:rgba(2,6,23,.55);backdrop-filter:blur(2px)}.pj-ann-pop h2{margin:.5rem 0 .25rem;font-size:1.15rem}.pj-ann-pop p{margin:0;color:var(--muted)}
.pj-ann-pill{display:inline-block;font-size:.75rem;font-weight:700;padding:.1rem .55rem;border-radius:99px;background:var(--soft-2);color:var(--brand-ink)}
.pj-ann-pop{position:fixed}.pj-ann-popx{position:absolute;top:.6rem;right:.6rem}.pj-ann-close{background:none;border:0;font:inherit;cursor:pointer;color:var(--text)}
.pj-ann-row{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:.5rem;margin-top:1.25rem}
.pj-ann-btn{display:inline-flex;align-items:center;padding:.55rem 1rem;border-radius:.6rem;border:1px solid var(--line-strong);background:var(--card);color:var(--text);font:inherit;font-weight:600;font-size:.9rem;text-decoration:none;cursor:pointer}
.pj-ann-pri{background:var(--btn,#1764e0);border-color:var(--btn,#1764e0);color:#fff}
`;

const ICONS = {
  download: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/></svg>',
  share: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v13"/><path d="m7 8 5-5 5 5"/><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7"/></svg>',
  plusSquare: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="4"/><path d="M12 8v8M8 12h8"/></svg>',
  menu: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg>',
  sun: '<svg class="sun" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
  moon: '<svg class="moon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>',
};

/** Runs in <head> before paint: applies a saved theme and marks JavaScript as available. */
export const HEAD_SCRIPT = `(function(){var d=document.documentElement;d.classList.add('js');window.addEventListener('beforeinstallprompt',function(e){e.preventDefault();window.__pjInstall=e;window.dispatchEvent(new Event('pj-install'));});try{var t=localStorage.getItem('${THEME_KEY}');if(t==='light'||t==='dark')d.setAttribute('data-theme',t);}catch(e){}})();`;

/**
 * "Install app": one tap on Android and desktop Chrome/Edge (the browser's
 * own install prompt), step-by-step help on iPhone/iPad (Safari has no
 * prompt). Hidden once the app is installed or opened as an app.
 */
const INSTALL_SCRIPT = `
var nav=navigator,ua=nav.userAgent||'';
var standalone=matchMedia('(display-mode: standalone)').matches||nav.standalone===true;
var iOS=/iphone|ipad|ipod/i.test(ua)||(nav.platform==='MacIntel'&&nav.maxTouchPoints>1);
if('serviceWorker' in nav&&!/^(localhost|127\\.0\\.0\\.1)$/.test(location.hostname)){addEventListener('load',function(){nav.serviceWorker.register('/sw.js').catch(function(){});});}
var btns=[].slice.call(document.querySelectorAll('[data-install]'));
var bar=document.querySelector('.install-bar'),dlg=document.querySelector('dialog.ios-install');
var KEY='pj_install_dismissed';
function dismissed(){try{var t=+localStorage.getItem(KEY);return t&&Date.now()-t<14*864e5;}catch(e){return false;}}
function hideAll(){btns.forEach(function(b){b.hidden=true;});if(bar)bar.hidden=true;document.body.classList.remove('has-install-bar');}
function show(){if(standalone)return;btns.forEach(function(b){b.hidden=false;});if(bar&&!dismissed()){bar.hidden=false;document.body.classList.add('has-install-bar');}}
function install(){
  var ev=window.__pjInstall;
  if(ev){ev.prompt();ev.userChoice.then(function(r){window.__pjInstall=null;if(r&&r.outcome==='accepted')hideAll();});return;}
  if(dlg){if(dlg.showModal)dlg.showModal();else dlg.setAttribute('open','');}
}
btns.forEach(function(b){b.addEventListener('click',install);});
if(bar){bar.querySelector('[data-install-close]').addEventListener('click',function(){bar.hidden=true;document.body.classList.remove('has-install-bar');try{localStorage.setItem(KEY,String(Date.now()));}catch(e){}});}
if(dlg){dlg.querySelector('[data-close]').addEventListener('click',function(){dlg.close?dlg.close():dlg.removeAttribute('open');});}
if(window.__pjInstall||iOS)show();
addEventListener('pj-install',show);
addEventListener('appinstalled',function(){hideAll();window.__pjInstall=null;});
`;

/** Theme switch, menu closing and the reveal-on-scroll fades. */
export const SITE_SCRIPT = `(function(){
var d=document.documentElement;
var btn=document.querySelector('.theme-btn');
if(btn){btn.hidden=false;btn.addEventListener('click',function(){
  var cur=d.getAttribute('data-theme')||(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light');
  var next=cur==='dark'?'light':'dark';d.setAttribute('data-theme',next);
  btn.setAttribute('aria-label',next==='dark'?'Switch to light mode':'Switch to dark mode');
  try{localStorage.setItem('${THEME_KEY}',next);}catch(e){}
});}
var menu=document.querySelector('details.menu');
if(menu){document.addEventListener('keydown',function(e){if(e.key==='Escape'&&menu.open){menu.open=false;menu.querySelector('summary').focus();}});
  menu.addEventListener('toggle',function(){menu.querySelector('summary').setAttribute('aria-expanded',menu.open?'true':'false');});}
var els=document.querySelectorAll('.reveal');
if('IntersectionObserver' in window&&!matchMedia('(prefers-reduced-motion: reduce)').matches){
  var io=new IntersectionObserver(function(es){es.forEach(function(e){if(e.isIntersecting){e.target.classList.add('in');io.unobserve(e.target);}});},{rootMargin:'0px 0px -8% 0px'});
  els.forEach(function(el){io.observe(el);});
}else els.forEach(function(el){el.classList.add('in');});
${INSTALL_SCRIPT}
})();`;

const NAV: Array<[string, string]> = [
  ['/pricing', 'Pricing'],
  ['/data', 'Buy data'],
  ['/developers', 'Developers'],
];

export function siteHeader(path: string): string {
  const cur = (href: string) => (href === path ? ' aria-current="page"' : '');
  return `<header class="site">
  <div class="container in">
    <a class="brand" href="/"><img src="/logo-tile.webp" alt="" width="34" height="34" />ProfJero Connect</a>
    <nav class="main" aria-label="Main">${NAV.map(([h, l]) => `<a href="${h}"${cur(h)}>${l}</a>`).join('')}</nav>
    <div class="hdr-end">
      <button class="install-btn" type="button" data-install hidden>${ICONS.download}<span>Install app</span></button>
      <button class="icon-btn theme-btn" type="button" aria-label="Switch colour theme" hidden>${ICONS.sun}${ICONS.moon}</button>
      <a class="signin" href="/login">Sign in</a>
      <a class="btn gold sm" href="/signup">Create account</a>
      <details class="menu">
        <summary class="icon-btn" aria-label="Menu" aria-expanded="false">${ICONS.menu}</summary>
        <nav class="menu-panel" aria-label="Menu">
          ${NAV.map(([h, l]) => `<a href="${h}"${cur(h)}>${l}</a>`).join('')}
          <a href="/data/track">Track an order</a>
          <a href="/login">Sign in</a>
          <button class="btn soft wide menu-install" type="button" data-install hidden>${ICONS.download} Install the app</button>
          <a class="btn primary wide" href="/signup">Create free account</a>
        </nav>
      </details>
    </div>
  </div>
</header>`;
}

const biz = (key: string, fallback: string) => `<span data-biz="${key}">${fallback}</span>`;

export function siteFooter(): string {
  const year = new Date().getFullYear();
  return `<div class="install-bar" role="region" aria-label="Install the app" hidden>
  <img src="/icon-192.png" alt="" width="42" height="42" />
  <p><strong>Get the ProfJero Connect app</strong>Opens in one tap from your home screen.</p>
  <button class="btn primary sm" type="button" data-install hidden>Install</button>
  <button class="x" type="button" data-install-close aria-label="Not now">×</button>
</div>
<dialog class="ios-install" aria-labelledby="ios-install-h">
  <h2 id="ios-install-h">Install on iPhone or iPad</h2>
  <p class="muted">Add ProfJero Connect to your home screen in three taps:</p>
  <ol>
    <li>Tap the Share button ${ICONS.share} at the bottom (or top) of Safari.</li>
    <li>Scroll down and tap <strong>Add to Home Screen</strong> ${ICONS.plusSquare}</li>
    <li>Tap <strong>Add</strong>. The app appears on your home screen.</li>
  </ol>
  <button class="btn primary wide" type="button" data-close>Got it</button>
</dialog>
<footer class="site">
  <div class="container">
    <div class="cols">
      <div>
        <div class="fbrand"><img src="/logo-tile.webp" alt="" width="30" height="30" loading="lazy" />ProfJero Connect</div>
        <p style="margin:0">Bulk SMS, data bundles and an SMS API for Ghana.</p>
        <p style="margin:8px 0 0">${biz('address', B.address)}</p>
      </div>
      <nav aria-labelledby="f-product"><h2 id="f-product">Product</h2><ul>
        <li><a href="/pricing">Pricing</a></li><li><a href="/data">Buy data</a></li><li><a href="/data/track">Track an order</a></li><li><a href="/check-number">Check my MTN number</a></li><li><a href="/developers">API docs</a></li>
      </ul></nav>
      <nav aria-labelledby="f-company"><h2 id="f-company">Company</h2><ul>
        <li><a href="/about">About us</a></li><li><a href="/terms">Terms</a></li><li><a href="/privacy">Privacy</a></li><li><a href="/signup">Create account</a></li><li><a href="/login">Sign in</a></li>
      </ul></nav>
      <div><h2>Contact</h2><ul>
        <li><a data-biz-mail href="mailto:${B.email}">${biz('email', B.email)}</a></li>
        <li><a data-biz-tel href="tel:${B.phone.replace(/\s+/g, '')}">${biz('phone', B.phone)}</a></li>
        <li data-wach-wrap><a class="wach" data-wach href="${B.whatsappChannel}" target="_blank" rel="noopener noreferrer">WhatsApp Channel</a></li>
      </ul></div>
    </div>
    <div class="legal">© ${year} ${biz('legalName', B.legalName)} (trading as ${biz('tradingName', B.tradingName)})<span data-biz-reg="short"></span></div>
  </div>
</footer>`;
}
