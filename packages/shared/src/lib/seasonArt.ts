import type { ThemeId } from '../schemas/themes';

/**
 * Seasonal decorations, drawn with small inline SVG and CSS (no images), used
 * by the public pages and the customer app alike. Rules: decorations sit on
 * the logo, header and hero only; nothing flashes or blinks; the only motion
 * is a slow drift, switched off for "reduce motion".
 */

const NATIONAL: ThemeId[] = ['independence', 'republic', 'founders', 'farmers'];
export const isNationalTheme = (id: ThemeId) => NATIONAL.includes(id);

/** A small emoji for the greeting ribbon (decorative; hidden from screen readers). */
export const SEASON_ICON: Record<ThemeId, string> = {
  christmas: '🎄',
  new_year: '🎆',
  valentine: '💝',
  easter: '🐣',
  eid_fitr: '🌙',
  eid_adha: '🌙',
  independence: '🇬🇭',
  republic: '🇬🇭',
  founders: '🇬🇭',
  farmers: '🌾',
};

const star = (fill: string) =>
  `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 1.5l3 7 7.6.6-5.8 5 1.8 7.4L12 17.6l-6.6 3.9 1.8-7.4-5.8-5 7.6-.6z" fill="${fill}"/></svg>`;

/** The decoration on the logo's corner. */
export function logoBadge(id: ThemeId): string {
  switch (id) {
    case 'christmas':
      return `<svg class="pjs-hat" viewBox="0 0 40 30" aria-hidden="true" focusable="false"><path d="M4 24C10 6 22 0 34 8l-4 6c-6-4-12 0-16 10z" fill="#c8102e"/><rect x="1" y="21" width="21" height="7" rx="3.5" fill="#fff"/><circle cx="34" cy="9" r="4" fill="#fff"/></svg>`;
    case 'new_year':
      return `<span class="pjs-corner">${star('#ffb703')}</span>`;
    case 'valentine':
      return `<span class="pjs-corner"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 21s-8-5.2-8-11a4.5 4.5 0 0 1 8-2.8A4.5 4.5 0 0 1 20 10c0 5.8-8 11-8 11z" fill="#e11d48"/></svg></span>`;
    case 'easter':
      return `<span class="pjs-corner"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><ellipse cx="12" cy="13" rx="7.5" ry="9.5" fill="#f5d0fe"/><path d="M5 12l3 2 4-2 4 2 3-2" stroke="#a78bfa" stroke-width="1.6" fill="none"/><path d="M5.4 16l3.3-1.6 3.3 1.6 3.3-1.6 3.3 1.6" stroke="#34d399" stroke-width="1.6" fill="none"/></svg></span>`;
    case 'eid_fitr':
    case 'eid_adha':
      return `<span class="pjs-corner"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M15 3a9 9 0 1 0 6 15.7A7.5 7.5 0 1 1 15 3z" fill="#ffb703"/><path d="M19 6l.7 1.6 1.7.1-1.3 1.1.4 1.7L19 9.6l-1.5.9.4-1.7-1.3-1.1 1.7-.1z" fill="#ffb703"/></svg></span>`;
    case 'farmers':
      return `<span class="pjs-corner"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M20 4C9 4 4 9 4 20c11 0 16-5 16-16z" fill="#006b3f"/><path d="M5 19L16 8" stroke="#fcd116" stroke-width="1.6"/></svg></span>`;
    default:
      return `<span class="pjs-corner pjs-star">${star('#111')}</span>`;
  }
}

/** Pieces for the hero; positions are fixed so the page looks the same every load. */
const SPOTS: Array<[number, number, number]> = [
  [6, 10, 0], [14, 62, 7], [22, 30, 13], [31, 78, 3], [39, 16, 18], [47, 52, 9],
  [56, 8, 15], [63, 70, 5], [71, 36, 20], [79, 84, 11], [86, 22, 2], [93, 58, 16],
];

function pieces(cls: string, html: (i: number) => string, count = SPOTS.length): string {
  return SPOTS.slice(0, count)
    .map(([x, , d], i) => `<i class="pjs-p ${cls}" style="left:${x}%;animation-delay:-${d * 1.4}s">${html(i)}</i>`)
    .join('');
}

const heart = '<svg viewBox="0 0 24 24"><path d="M12 21s-8-5.2-8-11a4.5 4.5 0 0 1 8-2.8A4.5 4.5 0 0 1 20 10c0 5.8-8 11-8 11z" fill="currentColor"/></svg>';
const lantern = (c: string) =>
  `<svg viewBox="0 0 20 40"><path d="M10 0v8" stroke="rgba(255,255,255,.55)" stroke-width="1"/><path d="M6 8h8l3 6v12l-3 6H6l-3-6V14z" fill="${c}"/><rect x="7" y="15" width="6" height="11" rx="2" fill="rgba(255,250,220,.75)"/></svg>`;

/** Decorations layered behind the hero's text (empty for themes without hero art). */
export function heroLayer(id: ThemeId): string {
  switch (id) {
    case 'christmas': {
      const lights = ['#ef4444', '#facc15', '#22c55e', '#60a5fa'];
      const bulbs = Array.from({ length: 24 }, (_, i) => `<b style="background:${lights[i % 4]}"></b>`).join('');
      return `${pieces('pjs-snow', () => '')}<div class="pjs-lights">${bulbs}</div>`;
    }
    case 'new_year': {
      const c = ['#ffb703', '#ffffff', '#7cb0ff'];
      return pieces('pjs-confetti', (i) => `<b style="background:${c[i % 3]}"></b>`);
    }
    case 'valentine':
      return pieces('pjs-heart', () => heart, 8);
    case 'easter': {
      const c = ['#f5d0fe', '#bbf7d0', '#fde68a', '#bfdbfe'];
      return pieces('pjs-egg', (i) => `<b style="background:${c[i % 4]}"></b>`, 8);
    }
    case 'eid_fitr':
    case 'eid_adha':
      return `<div class="pjs-lanterns">${['#ffb703', '#7cb0ff', '#ffb703', '#34d399', '#ffb703'].map((c, i) => `<i style="left:${8 + i * 21}%;animation-delay:-${i * 1.3}s">${lantern(c)}</i>`).join('')}</div>`;
    default:
      return '';
  }
}

/** Red, gold and green strip under the header, for Ghana's national days. */
export const GHANA_STRIP = '<div class="pjs-strip" aria-hidden="true"><i style="background:#ce1126"></i><i style="background:#fcd116"></i><i style="background:#006b3f"></i></div>';

/** All the styling, added once to the page while a theme shows (about 2 KB). */
export const SEASON_CSS = `
.pjs-logo{position:relative;display:inline-flex;flex:none}
.pjs-logo .pjs-hat{position:absolute;left:-9px;top:-15px;width:34px;transform:rotate(-18deg);pointer-events:none}
.pjs-logo .pjs-corner{position:absolute;right:-7px;top:-7px;width:18px;height:18px;pointer-events:none;filter:drop-shadow(0 1px 1px rgba(0,0,0,.25))}
.pjs-logo .pjs-corner svg{display:block;width:100%;height:100%}
.pjs-logo .pjs-star{background:#fcd116;border-radius:50%;padding:2px}
.pjs-ribbon{display:flex;align-items:center;gap:10px;padding:8px 16px;font-family:inherit;font-weight:600;font-size:14px;line-height:1.4;background:#fff6e0;color:#4a3300;border-bottom:1px solid #f0dca6}
.pjs-ribbon.pjs-national{background:#eef4fe;color:#0b3d91;border-bottom-color:#d6e3fb}
.pjs-ribbon p{margin:0;flex:1;min-width:0}
.pjs-ribbon button{flex:none;background:transparent;border:1px solid currentColor;border-radius:8px;padding:3px 10px;font:inherit;font-size:12px;color:inherit;cursor:pointer;opacity:.85}
.pjs-ribbon button:hover{opacity:1}
.pjs-ribbon button:focus-visible{outline:2px solid currentColor;outline-offset:2px}
.dark .pjs-ribbon,:root[data-theme=dark] .pjs-ribbon{background:#2a2108;color:#fde68a;border-bottom-color:#4a3a10}
.dark .pjs-ribbon.pjs-national,:root[data-theme=dark] .pjs-ribbon.pjs-national{background:#14223f;color:#cfe0ff;border-bottom-color:#24324d}
@media (prefers-color-scheme:dark){:root:not([data-theme=light]):not(.light) .pjs-ribbon:not(.pjs-app){background:#2a2108;color:#fde68a;border-bottom-color:#4a3a10}:root:not([data-theme=light]):not(.light) .pjs-ribbon.pjs-national:not(.pjs-app){background:#14223f;color:#cfe0ff;border-bottom-color:#24324d}}
.pjs-strip{position:absolute;left:0;right:0;bottom:0;height:4px;display:flex;pointer-events:none}
.pjs-strip i{flex:1}
.pjs-hero{isolation:isolate}
.pjs-layer{position:absolute;inset:0;overflow:hidden;pointer-events:none;z-index:-1}
.pjs-p{position:absolute;top:-24px;display:block;animation:pjs-fall 26s linear infinite}
.pjs-snow{width:6px;height:6px;border-radius:50%;background:rgba(255,255,255,.5)}
.pjs-snow:nth-child(3n){width:4px;height:4px;background:rgba(255,255,255,.45)}
.pjs-confetti b{display:block;width:6px;height:10px;border-radius:2px;opacity:.75;transform:rotate(25deg)}
.pjs-heart{width:14px;height:14px;color:rgba(255,160,190,.7)}
.pjs-heart svg{display:block;width:100%;height:100%}
.pjs-egg b{display:block;width:10px;height:13px;border-radius:50% 50% 50% 50%/60% 60% 40% 40%;opacity:.7}
.pjs-ribbon p{overflow-wrap:anywhere}
@media (max-width:640px){.pjs-ribbon{font-size:13px;padding:7px 12px}.pjs-ribbon button{font-size:11px;padding:3px 8px}}
@keyframes pjs-fall{from{transform:translateY(0)}to{transform:translateY(760px)}}
.pjs-lights{position:absolute;left:0;right:0;top:0;height:16px;display:flex;justify-content:space-around;align-items:flex-end;padding:0 12px;border-top:1px solid rgba(255,255,255,.25)}
.pjs-lights b{width:8px;height:11px;border-radius:50% 50% 45% 45%;opacity:.85;box-shadow:0 0 6px rgba(255,255,255,.35)}
.pjs-lanterns i{position:absolute;top:0;width:20px;height:40px;transform-origin:top center;animation:pjs-sway 7s ease-in-out infinite alternate}
.pjs-lanterns svg{display:block;width:100%;height:100%}
@keyframes pjs-sway{from{transform:rotate(-4deg)}to{transform:rotate(4deg)}}
@media (prefers-reduced-motion:reduce){.pjs-p,.pjs-lanterns i{animation:none!important}.pjs-p{top:auto}.pjs-p:nth-child(odd){top:18%}.pjs-p:nth-child(even){top:62%}}
`;

/** Remembered per theme and season, so hiding lasts until the next theme. */
export const seasonHideKey = (id: ThemeId, endsAt: string | null) => `pjc.season.hidden.${id}.${(endsAt ?? 'always').slice(0, 10)}`;
