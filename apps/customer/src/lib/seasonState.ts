import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { SEASON_CSS, seasonHideKey, type PublicTheme } from '@profjero/shared';
import { PUBLIC_API_URL } from './config';

/**
 * The seasonal theme in the customer app: a greeting ribbon and a decoration
 * on the logo. Never on checkout or payment pages. One request per visit to
 * the cached /public/theme; the styling is added only while a theme shows.
 */

/** Checkout, payment and order pages: no decorations there. */
export const SEASON_EXCLUDED = /^\/(data|checkers|services\/(data|checkers)|wallet\/add-funds)(\/|$)/;

const PREVIEW_KEY = 'pjc.season.preview';

function previewId(): string | null {
  try {
    const m = /[?&]theme_preview=([a-z_]+)/.exec(window.location.search);
    if (m) sessionStorage.setItem(PREVIEW_KEY, m[1]);
    return sessionStorage.getItem(PREVIEW_KEY);
  } catch {
    return null;
  }
}

let request: Promise<PublicTheme | null> | null = null;
function loadTheme(): Promise<PublicTheme | null> {
  if (!PUBLIC_API_URL) return Promise.resolve(null);
  if (!request) {
    const p = previewId();
    request = fetch(`${PUBLIC_API_URL}/public/theme${p ? `?preview=${encodeURIComponent(p)}` : ''}`)
      .then((r) => (r.ok ? (r.json() as Promise<{ theme: PublicTheme | null }>) : { theme: null }))
      .then((d) => d.theme ?? null)
      .catch(() => null);
  }
  return request;
}

const listeners = new Set<() => void>();
const isHidden = (t: PublicTheme) => {
  try {
    return !sessionStorage.getItem(PREVIEW_KEY) && localStorage.getItem(seasonHideKey(t.id, t.endsAt)) === '1';
  } catch {
    return false;
  }
};

/** The theme to draw on this page, or null. */
export function useSeason(): { theme: PublicTheme | null; hide: () => void } {
  const { pathname } = useLocation();
  const [theme, setTheme] = useState<PublicTheme | null>(null);
  const [, bump] = useState(0);

  useEffect(() => {
    let live = true;
    void loadTheme().then((t) => live && setTheme(t));
    const on = () => bump((n) => n + 1);
    listeners.add(on);
    return () => {
      live = false;
      listeners.delete(on);
    };
  }, []);

  const show = theme && !isHidden(theme) && !SEASON_EXCLUDED.test(pathname) ? theme : null;

  useEffect(() => {
    if (!show || document.getElementById('pjs-style')) return;
    const s = document.createElement('style');
    s.id = 'pjs-style';
    s.textContent = SEASON_CSS;
    document.head.appendChild(s);
  }, [show]);

  const hide = () => {
    if (!theme) return;
    try {
      sessionStorage.removeItem(PREVIEW_KEY);
      localStorage.setItem(seasonHideKey(theme.id, theme.endsAt), '1');
    } catch {
      /* hidden for this page view only */
    }
    listeners.forEach((l) => l());
  };

  return { theme: show, hide };
}

