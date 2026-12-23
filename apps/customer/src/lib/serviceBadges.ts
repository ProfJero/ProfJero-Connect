import { useContext } from 'react';
import { AccountContext, DEFAULT_SERVICE_BADGES } from './account';

/**
 * The badge text to show next to each service ("New", "Soon"…), from
 * admin → Settings → Services. Null means no badge. Nothing is hard-coded
 * in the pages that show them.
 */
export function useServiceBadges(): Record<string, string | null> {
  const account = useContext(AccountContext);
  return account?.config.serviceBadges ?? DEFAULT_SERVICE_BADGES;
}

/** Quiet grey for "Soon"-type badges, green for the rest. */
export function badgeTone(label: string, live: boolean): 'soon' | 'new' {
  return !live || /^(soon|coming soon)$/i.test(label.trim()) ? 'soon' : 'new';
}
