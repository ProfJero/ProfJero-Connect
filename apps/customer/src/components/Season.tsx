import { useState, type ReactNode } from 'react';
import { SEASON_ICON_SVG, SEASON_TOAST_KEY, headerEdge, logoBadge } from '@profjero/shared';
import { useSeason } from '../lib/seasonState';

/*
 * Seasonal decorations in the app. All of them overlay the page (absolute or
 * fixed position), so headers and content never move. The artwork is fixed
 * SVG from the shared module, never outside input.
 */

/** Wraps a logo image with the theme's decoration (the Santa hat at Christmas). */
export function SeasonLogo({ children }: { children: ReactNode }) {
  const { theme } = useSeason();
  if (!theme) return <>{children}</>;
  return (
    <span className="pjs-logo">
      {children}
      <span aria-hidden="true" style={{ display: 'contents' }} dangerouslySetInnerHTML={{ __html: logoBadge(theme.id) }} />
    </span>
  );
}

/** Lights, lanterns or ribbon hanging from the bottom edge of a (positioned) header. */
export function SeasonEdge() {
  const { theme } = useSeason();
  if (!theme) return null;
  return <span aria-hidden="true" style={{ display: 'contents' }} dangerouslySetInnerHTML={{ __html: headerEdge(theme.id) }} />;
}

function shownThisVisit(): boolean {
  try {
    return sessionStorage.getItem(SEASON_TOAST_KEY) === '1';
  } catch {
    return false;
  }
}

/** The greeting: a small card floating over the page, once per visit, with "Hide decorations". */
export function SeasonGreeting() {
  const { theme, hide } = useSeason();
  const [closed, setClosed] = useState(shownThisVisit);
  if (!theme || closed) return null;
  const close = () => {
    try {
      sessionStorage.setItem(SEASON_TOAST_KEY, '1');
    } catch {
      /* closed for this page view */
    }
    setClosed(true);
  };
  return (
    <div role="region" aria-label={`${theme.name} greeting`} className="pjs-toast pjs-app">
      <span className="pjs-ico" aria-hidden="true" dangerouslySetInnerHTML={{ __html: SEASON_ICON_SVG[theme.id] }} />
      <p>
        <strong>{theme.greeting}</strong>
        <button type="button" className="pjs-hide" onClick={() => { close(); hide(); }}>
          Hide decorations
        </button>
      </p>
      <button type="button" className="pjs-close" aria-label="Close greeting" onClick={close}>
        ×
      </button>
    </div>
  );
}
