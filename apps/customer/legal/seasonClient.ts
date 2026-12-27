/**
 * Draws the seasonal theme on the public pages (home, pricing, about, terms,
 * privacy). Loaded only while a theme shows; the small loader in each page
 * passes the theme in window.pjSeasonTheme.
 *
 * Nothing here takes up space: the greeting replaces the hero's label in
 * place (or floats as a card on pages without one), and every decoration is
 * absolutely positioned, so the header and page never move.
 */
import { SEASON_CSS, SEASON_ICON_SVG, SEASON_TOAST_KEY, headerEdge, heroLayer, labelClass, logoBadge, seasonHideKey } from '../../../packages/shared/src/lib/seasonArt.ts';
import type { PublicTheme } from '../../../packages/shared/src/schemas/themes.ts';

declare global {
  interface Window {
    pjSeasonTheme?: PublicTheme;
  }
}

(function () {
  const t = window.pjSeasonTheme;
  if (!t) return;
  const key = seasonHideKey(t.id, t.endsAt);
  const preview = /[?&]theme_preview=/.test(location.search);
  const store = (k: string, v: string, s: Storage | null) => {
    try {
      s?.setItem(k, v);
    } catch {
      /* storage blocked */
    }
  };
  const read = (k: string, s: () => Storage) => {
    try {
      return s().getItem(k);
    } catch {
      return null;
    }
  };
  if (!preview && read(key, () => localStorage) === '1') return;

  const undo: Array<() => void> = [];
  const add = (el: Element) => undo.push(() => el.remove());

  const style = document.createElement('style');
  style.textContent = SEASON_CSS;
  document.head.appendChild(style);
  add(style);

  const hideAll = () => {
    store(key, '1', localStorage);
    while (undo.length) undo.pop()!();
  };

  // Logo.
  document.querySelectorAll('header.site .brand img').forEach((img) => {
    const wrap = document.createElement('span');
    wrap.className = 'pjs-logo';
    img.parentNode?.replaceChild(wrap, img);
    wrap.appendChild(img);
    wrap.insertAdjacentHTML('beforeend', logoBadge(t.id));
    undo.push(() => wrap.parentNode?.replaceChild(img, wrap));
  });

  // Lights, lanterns or ribbon hanging from the header's bottom edge.
  const header = document.querySelector('header.site');
  if (header) {
    header.insertAdjacentHTML('beforeend', headerEdge(t.id));
    if (header.lastElementChild) add(header.lastElementChild);
  }

  // Hero art, behind the text.
  document.querySelectorAll('section.hero').forEach((hero) => {
    const layer = document.createElement('div');
    layer.className = 'pjs-layer';
    layer.setAttribute('aria-hidden', 'true');
    layer.innerHTML = heroLayer(t.id);
    hero.classList.add('pjs-hero');
    hero.insertBefore(layer, hero.firstChild);
    add(layer);
    undo.push(() => hero.classList.remove('pjs-hero'));
  });

  // The greeting: in the hero's own label, in place, so nothing moves.
  const kicker = document.querySelector<HTMLElement>('section.hero .kicker');
  const hide = (label: string) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'pjs-x';
    b.setAttribute('aria-label', label);
    b.title = label;
    b.textContent = '×';
    b.addEventListener('click', hideAll);
    return b;
  };
  if (kicker) {
    const before = Array.from(kicker.childNodes);
    const cls = kicker.className;
    kicker.textContent = '';
    kicker.className = `${cls} ${labelClass(t.id)}`;
    const ico = document.createElement('span');
    ico.className = 'pjs-ico';
    ico.innerHTML = SEASON_ICON_SVG[t.id];
    const txt = document.createElement('span');
    txt.className = 'pjs-txt';
    txt.textContent = t.greeting;
    kicker.append(ico, txt, hide('Hide decorations'));
    // Keep it on one line, as the label was, so nothing below moves: shrink the text a little to fit on narrow phones.
    kicker.title = t.greeting;
    const fit = () => {
      txt.style.fontSize = '';
      let size = parseFloat(getComputedStyle(txt).fontSize);
      while (txt.scrollWidth > txt.clientWidth + 1 && size > 11) {
        size -= 0.5;
        txt.style.fontSize = `${size}px`;
      }
    };
    fit();
    // The web font is wider than the fallback: fit again once it has loaded.
    document.fonts?.ready.then(fit).catch(() => {});
    addEventListener('resize', fit);
    undo.push(() => removeEventListener('resize', fit));
    undo.push(() => {
      kicker.className = cls;
      kicker.removeAttribute('title');
      kicker.replaceChildren(...before);
    });
    return;
  }

  // Pages without a hero label: a small card that floats over the page, once per visit.
  if (read(SEASON_TOAST_KEY, () => sessionStorage) === '1' && !preview) return;
  store(SEASON_TOAST_KEY, '1', sessionStorage);
  const card = document.createElement('div');
  card.className = 'pjs-toast';
  card.setAttribute('role', 'region');
  card.setAttribute('aria-label', `${t.name} greeting`);
  card.innerHTML = `<span class="pjs-ico">${SEASON_ICON_SVG[t.id]}</span>`;
  const p = document.createElement('p');
  const strong = document.createElement('strong');
  strong.textContent = t.greeting;
  const off = document.createElement('button');
  off.type = 'button';
  off.className = 'pjs-hide';
  off.textContent = 'Hide decorations';
  off.addEventListener('click', hideAll);
  p.append(strong, off);
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'pjs-close';
  close.setAttribute('aria-label', 'Close greeting');
  close.textContent = '×';
  close.addEventListener('click', () => card.remove());
  card.append(p, close);
  document.body.appendChild(card);
  add(card);
})();
