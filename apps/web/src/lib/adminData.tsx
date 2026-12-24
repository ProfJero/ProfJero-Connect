import { isActive, onResume } from './activity';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { AdminAlert, Provider } from '@profjero/shared';
import { apiFetch } from './api';
import { useApi } from './useApi';

/**
 * Data the admin chrome shows on every page: the alert bell and the
 * sidebar's SMS provider balance. Fetched once in AppLayout, polled, and
 * refreshable after actions that change them.
 */
interface AlertsResponse {
  alerts: AdminAlert[];
  unreadCount: number;
  ongoingCount?: number;
  seenAt: string | null;
}

interface AdminDataValue {
  alerts: AdminAlert[];
  unreadCount: number;
  alertsLoading: boolean;
  alertsError: Error | null;
  /** Serious problems still happening (read or not): the bell keeps a red dot while any remain. */
  ongoingCount: number;
  markAlertsSeen: () => Promise<void>;
  setAlertRead: (id: string, read: boolean) => Promise<void>;
  refreshAlerts: () => void;
  smsProvider: Provider | null;
  providersLoading: boolean;
  refreshProviders: () => void;
}

const AdminDataContext = createContext<AdminDataValue | null>(null);
// Every 2 minutes while visible: the bell is shared across servers for 5 minutes anyway.
const POLL_MS = 120_000;

export function AdminDataProvider({ children }: { children: ReactNode }) {
  const alerts = useApi<AlertsResponse>('/admin/alerts');
  const providers = useApi<{ providers: Provider[] }>('/admin/providers');
  // Optimistic read state (shown at once, then saved): id → unread, or "all read".
  const [local, setLocal] = useState<{ base: unknown; allRead: boolean; ids: Record<string, boolean> }>({ base: null, allRead: false, ids: {} });
  const { reload: reloadAlerts } = alerts;
  const { reload: reloadProviders } = providers;

  useEffect(() => {
    // Only while someone is looking (tab visible, active in the last 10 minutes); once when they come back.
    const refresh = () => {
      reloadAlerts();
      reloadProviders();
    };
    const id = window.setInterval(() => {
      if (isActive()) refresh();
    }, POLL_MS);
    const off = onResume(refresh);
    return () => {
      window.clearInterval(id);
      off();
    };
  }, [reloadAlerts, reloadProviders]);

  const markAlertsSeen = useCallback(async () => {
    setLocal({ base: alerts.data, allRead: true, ids: {} });
    try {
      await apiFetch('/admin/alerts/read-all', { method: 'POST' });
    } finally {
      reloadAlerts();
    }
  }, [reloadAlerts, alerts.data]);

  const setAlertRead = useCallback(async (id: string, read: boolean) => {
    setLocal((l) => {
      const same = l.base === alerts.data;
      return { base: alerts.data, allRead: same ? l.allRead : false, ids: { ...(same ? l.ids : {}), [id]: !read } };
    });
    try {
      await apiFetch(`/admin/alerts/${encodeURIComponent(id)}/${read ? 'read' : 'unread'}`, { method: 'POST' });
    } finally {
      reloadAlerts();
    }
  }, [reloadAlerts, alerts.data]);

  const value = useMemo<AdminDataValue>(() => {
    const fresh = local.base === alerts.data;
    const list = (alerts.data?.alerts ?? []).map((a) => {
      if (!fresh) return a;
      if (a.id in local.ids) return { ...a, unread: local.ids[a.id] };
      return local.allRead ? { ...a, unread: false } : a;
    });
    return {
      alerts: list,
      unreadCount: list.filter((a) => a.unread).length,
      ongoingCount: list.filter((a) => a.ongoing ?? a.severity === 'error').length,
      setAlertRead,
      alertsLoading: alerts.loading && !alerts.data,
      alertsError: alerts.error,
      markAlertsSeen,
      refreshAlerts: reloadAlerts,
      smsProvider: providers.data?.providers.find((p) => p.service === 'sms') ?? null,
      providersLoading: providers.loading && !providers.data,
      refreshProviders: reloadProviders,
    };
  }, [alerts.data, alerts.loading, alerts.error, local, markAlertsSeen, setAlertRead, reloadAlerts, providers.data, providers.loading, reloadProviders]);

  return <AdminDataContext.Provider value={value}>{children}</AdminDataContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAdminData(): AdminDataValue {
  const ctx = useContext(AdminDataContext);
  if (!ctx) throw new Error('useAdminData must be used inside <AdminDataProvider>');
  return ctx;
}
