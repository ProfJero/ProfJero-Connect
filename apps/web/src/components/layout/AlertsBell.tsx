import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Bell, Check, CheckCircle2, RefreshCw } from 'lucide-react';
import { useAdminData } from '../../lib/adminData';
import { AlertRow } from './AlertRow';

/**
 * Topbar bell: live operational alerts computed by GET /admin/alerts.
 * Each can be marked read or unread (per admin); serious problems still
 * happening stay listed, and keep a red dot on the bell, until resolved.
 */
export function AlertsBell() {
  const { alerts, unreadCount, ongoingCount, alertsLoading, alertsError, markAlertsSeen, setAlertRead, refreshAlerts } = useAdminData();
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const critical = ongoingCount;
  const toggle = () => setOpen((o) => !o);

  return (
    <div className="relative">
      <button
        type="button"
        onClick={toggle}
        aria-label={
          unreadCount > 0
            ? `Alerts (${unreadCount} new)`
            : critical > 0
              ? `Alerts (${critical} critical)`
              : 'Alerts'
        }
        aria-expanded={open}
        aria-haspopup="dialog"
        className="relative p-2 rounded-lg text-slate-600 hover:bg-slate-100 transition-colors"
      >
        <Bell className="w-5 h-5" />
        {unreadCount === 0 && critical > 0 && (
          // Serious problems (e.g. email failing) keep a red dot until fixed, even once read.
          <span data-testid="alerts-ongoing-dot" className="absolute top-1.5 right-1.5 w-2.5 h-2.5 bg-red-500 rounded-full ring-2 ring-white" aria-hidden="true" />
        )}
        {unreadCount > 0 && (
          <span className="absolute top-1 right-1 min-w-4 h-4 px-1 bg-red-500 text-white rounded-full text-[10px] font-bold flex items-center justify-center leading-none">
            {unreadCount > 9 ? '9+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} aria-hidden="true" />
          <div
            ref={panelRef}
            role="dialog"
            aria-label="Alerts"
            // Phones: pinned to the screen edges below the top bar (the bell isn't at the far right, so a panel anchored to it ran off the left edge).
            className="fixed sm:absolute inset-x-2 sm:inset-x-auto sm:right-0 top-[4.25rem] sm:top-full sm:mt-2 sm:w-[380px] max-h-[calc(100dvh-5rem)] flex flex-col bg-white rounded-xl shadow-xl border border-slate-200 z-40 overflow-hidden"
          >
            <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Alerts</h3>
                <p className="text-[11px] text-slate-600" aria-live="polite">{unreadCount > 0 ? `${unreadCount} unread` : 'Nothing unread'}{critical > 0 ? ` · ${critical} still happening` : ''}</p>
              </div>
              <div className="flex items-center gap-1">
                {unreadCount > 0 && (
                  <button type="button" onClick={() => void markAlertsSeen()} className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-700 hover:bg-blue-50 px-2 py-1 rounded-md">
                    <Check className="w-3.5 h-3.5" /> Mark all as read
                  </button>
                )}
                <button type="button" onClick={refreshAlerts} className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100" aria-label="Refresh alerts">
                  <RefreshCw className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
            <div className="max-h-[60vh] overflow-y-auto divide-y divide-slate-100">
              {alertsLoading ? (
                <p className="px-4 py-6 text-xs text-slate-500">Loading…</p>
              ) : alertsError ? (
                <p className="px-4 py-6 text-xs text-rose-600">Couldn't load alerts: {alertsError.message}</p>
              ) : alerts.length === 0 ? (
                <div className="px-4 py-8 text-center">
                  <CheckCircle2 className="w-8 h-8 text-emerald-500 mx-auto" />
                  <p className="text-xs font-semibold text-slate-700 mt-2">All clear</p>
                  <p className="text-[11px] text-slate-500">No pending requests, low balances or stuck messages.</p>
                </div>
              ) : (
                alerts.map((a) => (
                  <AlertRow
                    key={a.id}
                    alert={a}
                    onOpen={() => {
                      setOpen(false);
                      if (a.unread) void setAlertRead(a.id, true);
                      navigate(a.link);
                    }}
                    onToggleRead={(read) => void setAlertRead(a.id, read)}
                  />
                ))
              )}
            </div>
            <Link to="/alerts" onClick={() => setOpen(false)} className="block text-center text-xs font-semibold text-blue-700 hover:bg-slate-50 py-2.5 border-t border-slate-100">
              See all alerts
            </Link>
          </div>
        </>
      )}
    </div>
  );
}
