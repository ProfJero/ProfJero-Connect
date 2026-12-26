/**
 * Draws the seasonal theme on the public pages (home, pricing, about, terms,
 * privacy, developers). Loaded only while a theme shows; the small loader in
 * each page passes the theme in window.pjSeasonTheme.
 */
import { GHANA_STRIP, SEASON_CSS, SEASON_ICON, heroLayer, isNationalTheme, logoBadge, seasonHideKey } from '../../../packages/shared/src/lib/seasonArt.ts';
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
  try {
    if (!preview && localStorage.getItem(key) === '1') return;
  } catch {
    /* storage blocked: show it */
  }

  const added: Element[] = [];
  const style = document.createElement('style');
  style.textContent = SEASON_CSS;
  document.head.appendChild(style);
  added.push(style);

  const header = document.querySelector('header.site');

  // Greeting ribbon, above the header.
  const ribbon = document.createElement('div');
  ribbon.className = `pjs-ribbon${isNationalTheme(t.id) ? ' pjs-national' : ''}`;
  ribbon.setAttribute('role', 'region');
  ribbon.setAttribute('aria-label', `${t.name} greeting`);
  const p = document.createElement('p');
  const icon = document.createElement('span');
  icon.setAttribute('aria-hidden', 'true');
  icon.textContent = `${SEASON_ICON[t.id]} `;
  p.appendChild(icon);
  p.appendChild(document.createTextNode(t.greeting));
  ribbon.appendChild(p);
  const hide = document.createElement('button');
  hide.type = 'button';
  hide.textContent = 'Hide decorations';
  hide.addEventListener('click', () => {
    try {
      localStorage.setItem(key, '1');
    } catch {
      /* not remembered, still hidden now */
    }
    for (const el of added) el.remove();
    document.querySelectorAll('.pjs-hero').forEach((h) => h.classList.remove('pjs-hero'));
    document.querySelectorAll('.pjs-logo').forEach((l) => {
      const img = l.querySelector('img');
      if (img && l.parentNode) l.parentNode.replaceChild(img, l);
    });
  });
  ribbon.appendChild(hide);
  if (header?.parentNode) header.parentNode.insertBefore(ribbon, header);
  else document.body.insertBefore(ribbon, document.body.firstChild);
  added.push(ribbon);

  // Logo corner.
  document.querySelectorAll('header.site .brand img').forEach((img) => {
    const wrap = document.createElement('span');
    wrap.className = 'pjs-logo';
    img.parentNode?.replaceChild(wrap, img);
    wrap.appendChild(img);
    wrap.insertAdjacentHTML('beforeend', logoBadge(t.id));
  });

  // Ghana strip under the header.
  if (header && isNationalTheme(t.id)) {
    header.insertAdjacentHTML('beforeend', GHANA_STRIP);
    if (header.lastElementChild) added.push(header.lastElementChild);
  }

  // Hero art, behind the text.
  const art = heroLayer(t.id);
  if (art) {
    document.querySelectorAll('section.hero').forEach((hero) => {
      const layer = document.createElement('div');
      layer.className = 'pjs-layer';
      layer.setAttribute('aria-hidden', 'true');
      layer.innerHTML = art;
      hero.classList.add('pjs-hero');
      hero.insertBefore(layer, hero.firstChild);
      added.push(layer);
    });
  }
})();
