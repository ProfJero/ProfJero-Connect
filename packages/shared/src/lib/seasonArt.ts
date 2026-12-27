import type { ThemeId } from '../schemas/themes';

/**
 * Seasonal decorations, drawn with small inline SVG and CSS (no images), used
 * by the public pages and the customer app alike.
 *
 * Rules: decorations sit in the header, logo and hero only, and never take up
 * space: every piece is absolutely positioned (or replaces text in place), so
 * nothing on the page moves (no layout shift). Nothing flashes: the only
 * motion is a slow fade, drift or sway, and all of it stops for "reduce motion".
 */

const NATIONAL: ThemeId[] = ['independence', 'republic', 'founders', 'farmers'];
export const isNationalTheme = (id: ThemeId) => NATIONAL.includes(id);

const GH = { red: '#ce1126', gold: '#fcd116', green: '#006b3f' };

// ─── Small icons (decorative; always aria-hidden) ─────────────────────

const svg = (body: string, vb = '0 0 24 24') => `<svg viewBox="${vb}" aria-hidden="true" focusable="false">${body}</svg>`;
const STAR = (fill: string) => svg(`<path d="M12 1.8l2.9 6.6 7.2.6-5.5 4.8 1.7 7.1L12 17.2l-6.3 3.7 1.7-7.1-5.5-4.8 7.2-.6z" fill="${fill}"/>`);
const HOLLY = svg(
  '<path d="M12 13C9 9 4 10 2.5 7.5c2.5 0 3-2 5-1.8C7 3.5 9.5 3 11 5.5 11.6 3.6 14 3 15 5c1.4-1.6 4-.6 3.7 1.6 2-.2 3.4 1.5 2.8 2.9C19 9.8 15 9 12 13z" fill="#1f7a3f"/><circle cx="10.5" cy="14.5" r="2.4" fill="#d1162f"/><circle cx="14" cy="15.5" r="2.4" fill="#e11d37"/><circle cx="12" cy="18.6" r="2.4" fill="#c1121f"/>',
);
const SPARKLE = svg('<path d="M12 2l1.8 6.2L20 10l-6.2 1.8L12 18l-1.8-6.2L4 10l6.2-1.8z" fill="#ffd166"/><circle cx="19" cy="4.5" r="1.4" fill="#e5e7eb"/><circle cx="5" cy="18.5" r="1.2" fill="#e5e7eb"/>');
const HEART = (fill = '#fb7185') => svg(`<path d="M12 21s-8-5.2-8-11a4.5 4.5 0 0 1 8-2.8A4.5 4.5 0 0 1 20 10c0 5.8-8 11-8 11z" fill="${fill}"/>`);
const CROSS = svg('<path d="M10.6 2h2.8v6h5.6v2.8h-5.6V22h-2.8V10.8H5V8h5.6z" fill="#fde68a"/><path d="M4 21c2-3 4.5-4 8-4s6 1 8 4" stroke="#86efac" stroke-width="1.6" fill="none"/>');
const CRESCENT = svg('<path d="M15 3a9 9 0 1 0 6 15.7A7.5 7.5 0 1 1 15 3z" fill="#f5c451"/><path d="M19 6l.7 1.6 1.7.1-1.3 1.1.4 1.7L19 9.6l-1.5.9.4-1.7-1.3-1.1 1.7-.1z" fill="#f5c451"/>');
const FLAG = svg(`<rect x="1" y="5" width="22" height="4.7" fill="${GH.red}"/><rect x="1" y="9.7" width="22" height="4.6" fill="${GH.gold}"/><rect x="1" y="14.3" width="22" height="4.7" fill="${GH.green}"/><path d="M12 9.6l.8 1.8 2 .2-1.5 1.3.5 1.9L12 13.8l-1.8 1 .5-1.9-1.5-1.3 2-.2z" fill="#111"/>`);
const LEAF = svg(`<path d="M20 3C9 3 4 8.5 4 19.5c11 0 16-5.5 16-16.5z" fill="#16a34a"/><path d="M5.5 18.5L15.5 8.5" stroke="${GH.gold}" stroke-width="1.5"/>`);

/** The icon shown in the greeting label. */
export const SEASON_ICON_SVG: Record<ThemeId, string> = {
  christmas: HOLLY,
  new_year: SPARKLE,
  valentine: HEART(),
  easter: CROSS,
  eid_fitr: CRESCENT,
  eid_adha: CRESCENT,
  independence: FLAG,
  republic: FLAG,
  founders: FLAG,
  farmers: LEAF,
};

// ─── Logo ─────────────────────────────────────────────────────────────

/** The decoration on the logo, sized as a share of the logo so it fits any logo size. */
export function logoBadge(id: ThemeId): string {
  switch (id) {
    case 'christmas':
      // A Santa hat with its fur band resting on the logo's top-left corner.
      return `<svg class="pjs-hat" viewBox="0 0 64 48" aria-hidden="true" focusable="false">
<path d="M8 36C12 16 26 4 44 6c7 1 11 6 12 12l-5 3c-2-5-6-7-11-6-11 2-18 11-21 21z" fill="#d1162f"/>
<path d="M44 6c7 1 11 6 12 12l-5 3c-1-4-4-7-9-7z" fill="#a50f25"/>
<rect x="2" y="32" width="38" height="12" rx="6" fill="#fff"/><rect x="2" y="32" width="38" height="12" rx="6" fill="none" stroke="#e5e7eb"/>
<circle cx="54" cy="22" r="6.5" fill="#fff" stroke="#e5e7eb"/></svg>`;
    case 'new_year':
      return `<span class="pjs-corner">${SPARKLE}</span>`;
    case 'valentine':
      return `<span class="pjs-corner">${HEART('#e11d48')}</span>`;
    case 'easter':
      return `<span class="pjs-corner pjs-disc" style="background:#f5d0fe">${svg('<ellipse cx="12" cy="13" rx="6.5" ry="8.5" fill="#fff7ed"/><path d="M5.8 11.5l3 2 3.2-2 3.2 2 3-2" stroke="#a78bfa" stroke-width="1.5" fill="none"/><path d="M6 15.6l3-1.5 3 1.5 3-1.5 3 1.5" stroke="#34d399" stroke-width="1.5" fill="none"/>')}</span>`;
    case 'eid_fitr':
    case 'eid_adha':
      return `<span class="pjs-corner">${CRESCENT}</span>`;
    case 'farmers':
      return `<span class="pjs-corner pjs-disc" style="background:${GH.gold}">${LEAF}</span>`;
    default:
      return `<span class="pjs-corner pjs-disc" style="background:${GH.gold}">${STAR('#111')}</span>`;
  }
}

// ─── Header edge (hangs below the header; takes no space) ─────────────

/** Christmas: a draped wire of small bulbs. Repeats to any width; each bulb fades slowly in turn. */
function lights(): string {
  const colours = ['#e11d37', '#16a34a', '#f5b301', '#2f7df6'];
  const units = Array.from({ length: 48 }, (_, i) => {
    const c = colours[i % 4];
    return `<span class="pjs-bulb" style="animation-delay:-${((i * 7) % 12) * 0.35}s">${svg(
      `<path d="M0 1.5Q28 13 56 1.5" fill="none" stroke="#2c4a35" stroke-width="1.6"/><rect x="25" y="6.2" width="6" height="4.2" rx="1" fill="#4b5563"/><ellipse cx="28" cy="15.4" rx="4.3" ry="6" fill="${c}"/><ellipse cx="26.7" cy="13.6" rx="1.3" ry="2" fill="#fff" opacity=".55"/>`,
      '0 0 56 22',
    )}</span>`;
  }).join('');
  return `<div class="pjs-edge pjs-lights" aria-hidden="true">${units}</div>`;
}

/** Eid: gold lanterns hanging on fine chains, swaying gently. */
function lanterns(): string {
  const spots = [6, 18, 31, 69, 81, 94];
  return `<div class="pjs-edge pjs-lanterns" aria-hidden="true">${spots
    .map(
      (x, i) =>
        `<i style="left:${x}%;--l:${10 + (i % 3) * 7}px;animation-delay:-${i * 1.1}s">${svg(
          '<path d="M10 0v8" stroke="#d4a72c" stroke-width="1"/><path d="M7 8h6l1 2H6z" fill="#b8860b"/><path d="M6 10h8l3 6v10l-3 6H6l-3-6V16z" fill="#f5c451"/><path d="M7.5 14h5l1.8 3.5v7.2L12.5 28h-5l-1.8-3.3v-7.2z" fill="#fff4c2" opacity=".85"/><path d="M8 32h4l-2 4z" fill="#b8860b"/>',
          '0 0 20 36',
        )}</i>`,
    )
    .join('')}</div>`;
}

/** Ghana's national days: a red, gold and green ribbon with the black star at its centre. */
function ghanaRibbon(farmers: boolean): string {
  return `<div class="pjs-edge pjs-ribbon-gh" aria-hidden="true"><i style="background:${GH.red}"></i><i style="background:${GH.gold}"></i><i style="background:${GH.green}"></i><span class="pjs-medal">${farmers ? LEAF : STAR('#111')}</span></div>`;
}

/** Valentine's Day: a fine rose-pink garland of small hearts. Easter: pastel beads. New Year: gold and silver beads. */
function garland(kind: 'hearts' | 'pastel' | 'gold'): string {
  const n = 40;
  const pastel = ['#f5d0fe', '#bbf7d0', '#fde68a', '#bfdbfe'];
  const items = Array.from({ length: n }, (_, i) => {
    if (kind === 'hearts') return `<span class="pjs-bead pjs-bead-h">${HEART(i % 2 ? '#fb7185' : '#f9a8d4')}</span>`;
    const c = kind === 'gold' ? (i % 2 ? '#f5c451' : '#e5e7eb') : pastel[i % 4];
    return `<span class="pjs-bead"><b style="background:${c}"></b></span>`;
  }).join('');
  return `<div class="pjs-edge pjs-garland" aria-hidden="true">${items}</div>`;
}

/** What hangs from the bottom edge of the header. */
export function headerEdge(id: ThemeId): string {
  switch (id) {
    case 'christmas':
      return lights();
    case 'eid_fitr':
    case 'eid_adha':
      return lanterns();
    case 'valentine':
      return garland('hearts');
    case 'easter':
      return garland('pastel');
    case 'new_year':
      return garland('gold');
    default:
      return ghanaRibbon(id === 'farmers');
  }
}

// ─── Hero (behind the text; never over text or buttons) ───────────────

const SPOTS: Array<[number, number, number]> = [
  [1, 18, 0], [4, 70, 7], [7, 40, 13], [93, 14, 3], [96, 64, 18], [98, 38, 9],
  [3, 88, 15], [91, 86, 5], [5, 6, 11], [95, 8, 16],
];

/** Pieces fall only down the hero's outer edges, away from the text column. */
function falling(cls: string, html: (i: number) => string, count = SPOTS.length): string {
  return SPOTS.slice(0, count)
    .map(([x, , d], i) => `<i class="pjs-p ${cls}" style="left:${x}%;animation-delay:-${(d * 1.7).toFixed(1)}s">${html(i)}</i>`)
    .join('');
}

/** New Year: confetti bursts out from the top once, then stays still. */
function confetti(): string {
  const c = ['#f5c451', '#e5e7eb', '#ffd166', '#cbd5e1', '#fbbf24'];
  const pieces: Array<[number, number, number]> = [
    [2, 22, 30], [5, 58, -20], [8, 12, 60], [3, 84, 15], [93, 18, -40], [96, 64, 25], [99, 30, 70], [92, 76, -15],
    [6, 40, 45], [97, 46, -60], [4, 100, 10], [95, 96, -30], [7, 4, 80], [94, 6, -70],
  ];
  return pieces
    .map(([x, y, r], i) => `<i class="pjs-c" style="--x:${x};--y:${y};--r:${r}deg;animation-delay:${(i % 5) * 0.06}s"><b style="background:${c[i % 5]}"></b></i>`)
    .join('');
}

/** Soft colour wash in the hero's corners, in the theme's colours. */
const WASH: Record<ThemeId, string> = {
  christmas: 'radial-gradient(520px 300px at 0% 0%,rgba(209,22,47,.28),transparent 70%),radial-gradient(420px 260px at 100% 100%,rgba(245,179,1,.16),transparent 70%)',
  new_year: 'radial-gradient(560px 320px at 50% 0%,rgba(245,196,81,.22),transparent 70%)',
  valentine: 'radial-gradient(520px 300px at 0% 0%,rgba(244,114,182,.26),transparent 70%)',
  easter: 'radial-gradient(520px 300px at 0% 0%,rgba(216,180,254,.24),transparent 70%),radial-gradient(420px 260px at 100% 100%,rgba(134,239,172,.16),transparent 70%)',
  eid_fitr: 'radial-gradient(560px 320px at 100% 0%,rgba(245,196,81,.2),transparent 70%)',
  eid_adha: 'radial-gradient(560px 320px at 100% 0%,rgba(245,196,81,.2),transparent 70%)',
  independence: `radial-gradient(480px 280px at 0% 0%,rgba(206,17,38,.24),transparent 70%),radial-gradient(480px 280px at 100% 100%,rgba(0,107,63,.26),transparent 70%)`,
  republic: `radial-gradient(480px 280px at 0% 0%,rgba(206,17,38,.24),transparent 70%),radial-gradient(480px 280px at 100% 100%,rgba(0,107,63,.26),transparent 70%)`,
  founders: `radial-gradient(480px 280px at 0% 0%,rgba(206,17,38,.24),transparent 70%),radial-gradient(480px 280px at 100% 100%,rgba(0,107,63,.26),transparent 70%)`,
  farmers: `radial-gradient(520px 300px at 0% 0%,rgba(22,163,74,.3),transparent 70%),radial-gradient(420px 260px at 100% 100%,rgba(252,209,22,.16),transparent 70%)`,
};

/** Decorations layered behind the hero's text. */
export function heroLayer(id: ThemeId): string {
  const wash = `<div class="pjs-wash" style="background:${WASH[id]}"></div>`;
  switch (id) {
    case 'christmas':
      return wash + falling('pjs-snow', () => '');
    case 'new_year':
      return wash + confetti();
    case 'valentine':
      return wash + falling('pjs-heart', (i) => HEART(i % 2 ? 'rgba(251,113,133,.7)' : 'rgba(249,168,212,.65)'), 8);
    case 'easter':
      return wash;
    case 'eid_fitr':
    case 'eid_adha':
      return wash + `<i class="pjs-moon">${CRESCENT}</i>`;
    default:
      return wash + `<i class="pjs-bigstar">${STAR('rgba(0,0,0,.28)')}</i>`;
  }
}

// ─── Styling (added once while a theme shows) ─────────────────────────

export const SEASON_CSS = `
.pjs-logo{position:relative;display:inline-flex;flex:none}
.pjs-logo .pjs-hat{position:absolute;width:96%;left:-34%;top:-36%;transform:rotate(-22deg);transform-origin:70% 90%;pointer-events:none;filter:drop-shadow(0 1px 1.5px rgba(0,0,0,.35));z-index:1}
.pjs-logo .pjs-corner{position:absolute;right:-24%;top:-24%;width:50%;height:50%;min-width:16px;min-height:16px;pointer-events:none;filter:drop-shadow(0 1px 1.5px rgba(0,0,0,.3));z-index:1}
.pjs-logo .pjs-corner svg{display:block;width:100%;height:100%}
.pjs-logo .pjs-disc{border-radius:50%;padding:13%;box-sizing:border-box;box-shadow:0 0 0 1.5px #fff}
.pjs-edge{position:absolute;left:0;right:0;top:100%;pointer-events:none;overflow:hidden;z-index:1}
.pjs-lights{height:26px;display:flex;margin-top:-2px}
.pjs-bulb{flex:none;width:46px;height:24px;animation:pjs-twinkle 4.2s ease-in-out infinite alternate}
.pjs-bulb svg{display:block;width:100%;height:100%}
@keyframes pjs-twinkle{from{opacity:1}to{opacity:.55}}
.pjs-lanterns{height:52px}
.pjs-lanterns i{position:absolute;top:0;width:16px;height:calc(29px + var(--l));transform-origin:top center;animation:pjs-sway 7s ease-in-out infinite alternate}
.pjs-lanterns i svg{position:absolute;bottom:0;left:0;width:16px;height:29px}
.pjs-lanterns i::before{content:"";position:absolute;left:7.5px;top:0;width:1px;height:var(--l);background:#d4a72c}
@keyframes pjs-sway{from{transform:rotate(-3deg)}to{transform:rotate(3deg)}}
.pjs-ribbon-gh{height:24px;display:flex;flex-direction:column}
.pjs-ribbon-gh i{display:block;height:2px}
.pjs-ribbon-gh .pjs-medal{position:absolute;left:50%;top:0;width:20px;height:20px;margin-left:-10px;border-radius:50%;background:${GH.gold};box-shadow:0 0 0 1.5px #fff,0 2px 4px rgba(0,0,0,.25);padding:3px;box-sizing:border-box}
.pjs-ribbon-gh .pjs-medal svg{display:block;width:100%;height:100%}
.pjs-garland{height:16px;display:flex;justify-content:space-between;padding:0 6px}
.pjs-garland::before{content:"";position:absolute;left:0;right:0;top:3px;height:1px;background:rgba(203,213,225,.7)}
.pjs-bead{position:relative;flex:none;width:12px;height:14px}
.pjs-bead b{position:absolute;left:3px;top:0;width:6px;height:6px;border-radius:50%}
.pjs-bead-h svg{display:block;width:12px;height:12px}
.pjs-hero{isolation:isolate}
.pjs-layer{position:absolute;inset:0;overflow:hidden;pointer-events:none;z-index:-1}
.pjs-wash{position:absolute;inset:0}
.pjs-p{position:absolute;top:-24px;display:block;animation:pjs-fall 30s linear infinite}
.pjs-snow{width:6px;height:6px;border-radius:50%;background:rgba(255,255,255,.7);box-shadow:0 0 4px rgba(255,255,255,.5)}
.pjs-snow:nth-child(3n){width:4px;height:4px;background:rgba(255,255,255,.55)}
.pjs-heart{width:14px;height:14px}
.pjs-heart svg{display:block;width:100%;height:100%}
@keyframes pjs-fall{from{transform:translateY(0)}to{transform:translateY(760px)}}
.pjs-c{position:absolute;left:50%;top:6%;transform:translate(calc((var(--x) - 50) * 1vw),calc(var(--y) * 4.6px)) rotate(var(--r));animation:pjs-burst 1.4s cubic-bezier(.15,.75,.3,1) both}
.pjs-c b{display:block;width:7px;height:11px;border-radius:2px;opacity:.9}
@keyframes pjs-burst{from{transform:translate(0,0) rotate(0) scale(.2);opacity:0}30%{opacity:1}}
.pjs-moon{position:absolute;right:4%;top:14%;width:120px;height:120px;opacity:.22}
.pjs-bigstar{position:absolute;right:3%;bottom:16%;width:160px;height:160px;opacity:.5}
.pjs-moon svg,.pjs-bigstar svg{display:block;width:100%;height:100%}
.pjs-label{display:inline-flex!important;align-items:center;gap:8px;max-width:100%;white-space:nowrap}
.pjs-label .pjs-ico{flex:none;width:18px;height:18px;display:inline-block}
.pjs-label .pjs-ico svg{display:block;width:100%;height:100%}
.pjs-label .pjs-txt{min-width:0;overflow:hidden;text-overflow:ellipsis}
.pjs-label .pjs-x{flex:none;display:inline-grid;place-items:center;width:22px;height:22px;margin:-3px -6px -3px 0;border:0;border-radius:50%;background:rgba(255,255,255,.14);color:inherit;font:inherit;font-size:14px;line-height:1;cursor:pointer}
.pjs-label .pjs-x:hover{background:rgba(255,255,255,.26)}
.pjs-label .pjs-x:focus-visible{outline:2px solid #fff;outline-offset:2px}
.pjs-label.pjs-christmas{border-color:rgba(245,179,1,.7)!important;box-shadow:inset 0 0 0 1px rgba(209,22,47,.35)}
.pjs-label.pjs-new_year{border-color:rgba(245,196,81,.75)!important}
.pjs-label.pjs-valentine{border-color:rgba(251,113,133,.7)!important}
.pjs-label.pjs-easter{border-color:rgba(216,180,254,.75)!important}
.pjs-label.pjs-eid{border-color:rgba(245,196,81,.75)!important}
.pjs-label.pjs-gh{border-color:rgba(252,209,22,.75)!important}
.pjs-toast{position:fixed;z-index:58;left:16px;right:16px;bottom:calc(16px + env(safe-area-inset-bottom));display:flex;align-items:center;gap:12px;padding:12px 14px;border-radius:16px;background:#fff;color:#0b1730;border:1px solid #e3e9f3;box-shadow:0 18px 40px -18px rgba(11,23,48,.45);font-family:inherit;font-size:14px;line-height:1.4;animation:pjs-in .35s ease-out both}
@media (min-width:768px){.pjs-toast{left:24px;right:auto;bottom:24px;width:360px}}
.pjs-toast .pjs-ico{flex:none;width:34px;height:34px;border-radius:10px;display:grid;place-items:center;background:#f1f5fb}
.pjs-toast .pjs-ico svg{width:22px;height:22px}
.pjs-toast p{margin:0;flex:1;min-width:0}
.pjs-toast strong{display:block;font-weight:700}
.pjs-toast .pjs-hide{background:none;border:0;padding:0;margin-top:2px;font:inherit;font-size:12.5px;font-weight:600;color:#1453c4;text-decoration:underline;text-underline-offset:2px;cursor:pointer}
.pjs-toast .pjs-close{flex:none;align-self:flex-start;width:28px;height:28px;border:0;border-radius:8px;background:transparent;color:#4a5875;font-size:18px;line-height:1;cursor:pointer}
.pjs-toast .pjs-close:hover{background:#f1f5fb}
.pjs-toast button:focus-visible{outline:2px solid #1764e0;outline-offset:2px}
.dark .pjs-toast,:root[data-theme=dark] .pjs-toast{background:#111a2e;color:#e7edf8;border-color:#24324d}
.dark .pjs-toast .pjs-ico,:root[data-theme=dark] .pjs-toast .pjs-ico{background:#1a2b4f}
.dark .pjs-toast .pjs-hide,:root[data-theme=dark] .pjs-toast .pjs-hide{color:#9cc2ff}
.dark .pjs-toast .pjs-close,:root[data-theme=dark] .pjs-toast .pjs-close{color:#a6b3cb}
@media (prefers-color-scheme:dark){:root:not([data-theme=light]):not(.light) .pjs-toast:not(.pjs-app){background:#111a2e;color:#e7edf8;border-color:#24324d}:root:not([data-theme=light]):not(.light) .pjs-toast:not(.pjs-app) .pjs-hide{color:#9cc2ff}:root:not([data-theme=light]):not(.light) .pjs-toast:not(.pjs-app) .pjs-ico{background:#1a2b4f}}
@media (max-width:1100px){.pjs-p{display:none}.pjs-c{animation:pjs-burst 1.4s cubic-bezier(.15,.75,.3,1) both,pjs-fade .8s ease-in 2.2s forwards}}
@keyframes pjs-fade{to{opacity:0;visibility:hidden}}
@keyframes pjs-in{from{transform:translateY(12px)}}
@media (prefers-reduced-motion:reduce){.pjs-bulb,.pjs-lanterns i,.pjs-p,.pjs-c,.pjs-toast{animation:none!important}.pjs-p{top:auto}.pjs-p:nth-child(odd){top:24%}.pjs-p:nth-child(even){top:66%}}
@media (prefers-reduced-motion:reduce) and (max-width:1100px){.pjs-c{display:none}}
`;

/** Remembered per theme and season, so hiding lasts until the next theme. */
export const seasonHideKey = (id: ThemeId, endsAt: string | null) => `pjc.season.hidden.${id}.${(endsAt ?? 'always').slice(0, 10)}`;
/** The greeting card in the app is shown once per visit. */
export const SEASON_TOAST_KEY = 'pjc.season.toastShown';
/** Class for the hero label, so each theme can tint its border. */
export const labelClass = (id: ThemeId) => `pjs-label pjs-${isNationalTheme(id) ? 'gh' : id.startsWith('eid') ? 'eid' : id}`;
