import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bell, BellOff, Check, Loader2 } from 'lucide-react';
import { NotificationItem } from './NotificationItem';
import { useAccount } from '../../lib/account';
import { useApi } from '../../lib/useApi';
import { useNotificationActions } from '../../lib/notificationActions';
import type { NotificationsResponse } from '../../lib/types';

/** The topbar bell: count badge, and a panel with the latest notifications. */
export function NotificationBell() {
  const { unreadCount } = useAccount();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); button.current?.focus(); } };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);

  return (
    <div ref={wrap} className="relative">
      <button
        ref={button}
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="dialog"
        className="relative p-2 text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors"
        aria-label={unreadCount > 0 ? `Notifications (${unreadCount} unread)` : 'Notifications'}
      >
        <Bell className="w-5 h-5" strokeWidth={2} />
        {unreadCount > 0 && (
          <span className="absolute top-1 right-1 bg-red-500 text-white font-bold text-[9px] min-w-4 h-4 px-1 rounded-full flex items-center justify-center" aria-hidden="true">
            {unreadCount > 9 ? '9+' : unreadCount}
          </span>
        )}
      </button>
      {open && <BellPanel onClose={() => setOpen(false)} />}
    </div>
  );
}

function BellPanel({ onClose }: { onClose: () => void }) {
  const { unreadCount } = useAccount();
  const latest = useApi<NotificationsResponse>('/customer/notifications?limit=6');
  const actions = useNotificationActions(latest.refresh);
  const refreshLatest = latest.refresh;
  // Always show the newest when opened (the first load may come from a short cache).
  useEffect(() => { refreshLatest(); }, [refreshLatest]);
  const items = latest.data?.notifications ?? [];

  return (
    <div
      role="dialog"
      aria-label="Notifications"
      className="fixed sm:absolute left-2 right-2 sm:left-auto sm:right-0 top-[4.25rem] sm:top-full sm:mt-2 sm:w-[23rem] z-50 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-xl shadow-slate-900/10 overflow-hidden"
    >
      <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-slate-100 dark:border-slate-800">
        <div>
          <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">Notifications</h2>
          <p className="text-[11px] text-slate-500 dark:text-slate-400" aria-live="polite">
            {unreadCount > 0 ? `${unreadCount} unread` : 'All caught up'}
          </p>
        </div>
        {unreadCount > 0 && (
          <button
            type="button"
            onClick={() => actions.markAll(items, unreadCount)}
            className="inline-flex items-center gap-1 text-xs font-semibold text-[#1764e0] dark:text-blue-400 hover:underline px-2 py-1 rounded-md"
          >
            <Check className="w-3.5 h-3.5" strokeWidth={2.5} /> Mark all as read
          </button>
        )}
      </div>
      <div className="max-h-[min(26rem,calc(100dvh-10rem))] overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 px-3">
        {!latest.data && latest.loading ? (
          <div className="py-8 flex justify-center"><Loader2 className="w-5 h-5 animate-spin text-slate-400" aria-label="Loading" /></div>
        ) : items.length === 0 ? (
          <div className="py-8 text-center">
            <BellOff className="w-6 h-6 mx-auto text-slate-400" strokeWidth={1.75} />
            <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">No notifications yet.</p>
          </div>
        ) : (
          items.map((n) => (
            <NotificationItem
              key={n.id}
              compact
              item={actions.view(n)}
              onOpen={(x) => { actions.setRead(x, true); onClose(); }}
              onToggleRead={(x, read) => actions.setRead(x, read)}
            />
          ))
        )}
      </div>
      <Link
        to="/notifications"
        onClick={onClose}
        className="block text-center text-xs font-semibold text-[#1764e0] dark:text-blue-400 hover:bg-slate-50 dark:hover:bg-slate-800 py-3 border-t border-slate-100 dark:border-slate-800"
      >
        See all notifications
      </Link>
    </div>
  );
}
