import { isActive, onResume } from './activity';
import type { ContentRule } from '@profjero/shared/content-rules';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useApi } from './useApi';
import type { NotificationsResponse } from './types';
import { SUPPORT_EMAIL } from './config';

/**
 * Account-wide data several screens show at once: the wallet balance
 * (topbar, dashboard, wallet, send SMS) and the unread notification count
 * (topbar bell, sidebar badge). One fetch each, shared, refreshed after
 * actions that change them — so a send or top-up updates every place.
 */

export interface WalletData {
  availableUnits: number;
  reservedUnits: number;
  totalUnits: number;
  lowBalanceThreshold: number | null;
  updatedAt: string | null;
}

interface AccountContextValue {
  wallet: {
    data: WalletData | null;
    loading: boolean;
    error: Error | null;
    refresh: () => void;
  };
  unreadCount: number;
  refreshNotifications: () => void;
  /** Move the unread badge at once (before the server answers); cleared by the next refresh. */
  bumpUnread: (delta: number) => void;
  /** Changes whenever the server's notification state is re-read (lists refresh on it). */
  notificationsStamp: unknown;
  config: PlatformConfig;
}

/** Operator-controlled settings (admin dashboard → Settings). */
export interface PlatformConfig {
  platformName: string;
  supportEmail: string | null;
  supportPhone: string | null;
  /** Completes "usually takes …", e.g. "up to 1 business day". */
  senderIdReviewSla: string;
  maxRecipientsPerSend: number;
  topupsEnabled: boolean;
  topupsDisabledMessage: string | null;
  /** ProfJero's content rules (block / warn), checked as the customer types. */
  contentRules: ContentRule[];
  /** Badge next to each service ("New", "Soon"…), set in admin → Settings → Services. */
  serviceBadges: Record<string, string | null>;
}

/** Service badges shown until the settings load (admin → Settings → Services sets the real ones). */
// eslint-disable-next-line react-refresh/only-export-components
export const DEFAULT_SERVICE_BADGES: Record<string, string | null> = { sms: null, data: null, checkers: 'New', airtime: 'Soon' };

/** Used until /customer/config answers (and if it can't be reached). */
const DEFAULT_CONFIG: PlatformConfig = {
  platformName: 'ProfJero Connect',
  supportEmail: SUPPORT_EMAIL,
  supportPhone: null,
  senderIdReviewSla: 'up to 1 business day',
  maxRecipientsPerSend: 1000,
  topupsEnabled: true,
  topupsDisabledMessage: null,
  contentRules: [],
  serviceBadges: DEFAULT_SERVICE_BADGES,
};

// eslint-disable-next-line react-refresh/only-export-components
export const AccountContext = createContext<AccountContextValue | null>(null);

/** Poll interval for the unread badge; notifications are not push yet. */
// Every 2 minutes, only while the tab is visible (each check is one count on the server).
const NOTIFICATION_POLL_MS = 120_000;

export function AccountProvider({ children }: { children: ReactNode }) {
  const wallet = useApi<WalletData>('/customer/wallet');
  const notifications = useApi<NotificationsResponse>('/customer/notifications?summary=1');
  const configApi = useApi<Partial<PlatformConfig>>('/customer/config');
  const refreshNotifications = notifications.refresh;
  // Optimistic badge change, keyed to the response it adjusts: a fresh response drops it.
  const [bump, setBump] = useState<{ base: unknown; delta: number }>({ base: null, delta: 0 });
  const delta = bump.base === notifications.data ? bump.delta : 0;
  const bumpUnread = useCallback(
    (d: number) => setBump((b) => ({ base: notifications.data, delta: (b.base === notifications.data ? b.delta : 0) + d })),
    [notifications.data],
  );

  useEffect(() => {
    // Only while someone is looking (tab visible, active in the last 10 minutes); once when they come back.
    const id = window.setInterval(() => {
      if (isActive()) refreshNotifications();
    }, NOTIFICATION_POLL_MS);
    const off = onResume(refreshNotifications);
    return () => {
      window.clearInterval(id);
      off();
    };
  }, [refreshNotifications]);

  const refreshWallet = wallet.refresh;
  const value = useMemo<AccountContextValue>(
    () => ({
      wallet: {
        data: wallet.data,
        loading: wallet.loading && !wallet.data,
        error: wallet.error,
        refresh: refreshWallet,
      },
      unreadCount: Math.max(0, (notifications.data?.unreadCount ?? 0) + delta),
      refreshNotifications,
      bumpUnread,
      notificationsStamp: notifications.data,
      config: {
        ...DEFAULT_CONFIG,
        ...configApi.data,
        // An unset support email in Settings falls back to the build-time one.
        supportEmail: configApi.data?.supportEmail ?? DEFAULT_CONFIG.supportEmail,
      },
    }),
    [wallet.data, wallet.loading, wallet.error, refreshWallet, notifications.data, refreshNotifications, bumpUnread, delta, configApi.data],
  );

  return <AccountContext.Provider value={value}>{children}</AccountContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAccount(): AccountContextValue {
  const ctx = useContext(AccountContext);
  if (!ctx) throw new Error('useAccount must be used inside <AccountProvider>');
  return ctx;
}

/** Wallet balance from the shared account context. */
// eslint-disable-next-line react-refresh/only-export-components
export function useWallet() {
  return useAccount().wallet;
}

/** Refresh balance + notifications after an action that changes both. */
// eslint-disable-next-line react-refresh/only-export-components
export function useRefreshAccount() {
  const { wallet, refreshNotifications } = useAccount();
  const refreshWallet = wallet.refresh;
  return useCallback(() => {
    refreshWallet();
    refreshNotifications();
  }, [refreshWallet, refreshNotifications]);
}

/** Operator-controlled platform settings (support contact, limits, …). */
// eslint-disable-next-line react-refresh/only-export-components
export function usePlatformConfig(): PlatformConfig {
  return useAccount().config;
}
