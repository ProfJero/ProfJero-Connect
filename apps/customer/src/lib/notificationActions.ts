import { useCallback, useState } from 'react';
import { api } from './api';
import { useAccount } from './account';
import type { CustomerNotification } from './types';

/**
 * Mark notifications read / unread / all read. The change shows at once
 * (dot, bold title and the bell's count) and is then saved; if saving
 * fails, it's undone.
 */
export function useNotificationActions(onAllRead?: () => void) {
  const { refreshNotifications, bumpUnread } = useAccount();
  // id → readAt override (null = unread), until the list is refetched.
  const [overrides, setOverrides] = useState<Record<string, string | null>>({});

  const view = useCallback(
    (n: CustomerNotification): CustomerNotification => (n.id in overrides ? { ...n, readAt: overrides[n.id] } : n),
    [overrides],
  );

  const setRead = useCallback(
    (n: CustomerNotification, read: boolean) => {
      const current = n.id in overrides ? overrides[n.id] : n.readAt;
      if ((current !== null) === read) return;
      setOverrides((o) => ({ ...o, [n.id]: read ? new Date().toISOString() : null }));
      bumpUnread(read ? -1 : 1);
      api
        .post(`/customer/notifications/${encodeURIComponent(n.id)}/${read ? 'read' : 'unread'}`)
        .then(refreshNotifications, () => {
          setOverrides((o) => ({ ...o, [n.id]: n.readAt }));
          bumpUnread(read ? 1 : -1);
        });
    },
    [overrides, bumpUnread, refreshNotifications],
  );

  const markAll = useCallback(
    async (items: CustomerNotification[], unreadTotal: number) => {
      const now = new Date().toISOString();
      setOverrides((o) => {
        const next = { ...o };
        for (const n of items) next[n.id] = n.readAt ?? now;
        return next;
      });
      bumpUnread(-unreadTotal);
      await api.post('/customer/notifications/read-all').catch(() => bumpUnread(unreadTotal));
      refreshNotifications();
      onAllRead?.();
    },
    [bumpUnread, refreshNotifications, onAllRead],
  );

  const reset = useCallback(() => setOverrides({}), []);
  return { view, setRead, markAll, reset };
}
