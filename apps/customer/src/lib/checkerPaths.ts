import { useLocation } from 'react-router-dom';

/**
 * Results-checker pages live in two places: the signed-in dashboard
 * (/services/checkers…) and the public site (/checkers…) for visitors and
 * search engines. Links on those pages stay on whichever side they're on.
 */
export function useCheckerPaths() {
  const inApp = useLocation().pathname.startsWith('/services/');
  const base = inApp ? '/services/checkers' : '/checkers';
  return {
    inApp,
    buy: base,
    mine: inApp ? `${base}/orders` : '/checkers/track',
    order: (id: string) => `${base}/orders/${encodeURIComponent(id)}`,
  };
}
