import type { ReactNode } from 'react';
import { SEASON_ICON, isNationalTheme, logoBadge } from '@profjero/shared';
import { useSeason } from '../lib/seasonState';

/** The greeting ribbon, at the top of every page that may show it. */
export function SeasonRibbon() {
  const { theme, hide } = useSeason();
  if (!theme) return null;
  return (
    <div role="region" aria-label={`${theme.name} greeting`} className={`pjs-ribbon pjs-app${isNationalTheme(theme.id) ? ' pjs-national' : ''}`}>
      <p>
        <span aria-hidden="true">{SEASON_ICON[theme.id]} </span>
        {theme.greeting}
      </p>
      <button type="button" onClick={hide}>
        Hide decorations
      </button>
    </div>
  );
}

/** Wraps a logo image with the theme's corner decoration. */
export function SeasonLogo({ children }: { children: ReactNode }) {
  const { theme } = useSeason();
  if (!theme) return <>{children}</>;
  return (
    <span className="pjs-logo">
      {children}
      {/* Fixed artwork from the shared module; no outside input. */}
      <span aria-hidden="true" style={{ display: 'contents' }} dangerouslySetInnerHTML={{ __html: logoBadge(theme.id) }} />
    </span>
  );
}
