import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Bell, Check, CheckCircle2, RefreshCw } from 'lucide-react';
import { useAdminData } from '../../lib/adminData';
import { AlertRow } from '../../components/layout/AlertRow';
import { cn } from '../../lib/utils';

type Filter = 'all' | 'unread' | 'ongoing';

/**
 * Every live alert, for this admin. Read state is personal; serious
 * problems stay here, labelled "Still happening", until they're resolved.
 */
export function AlertsPage() {
  const { alerts, unreadCount, ongoingCount, alertsLoading, alertsError, markAlertsSeen, setAlertRead, refreshAlerts } = useAdminData();
  const [filter, setFilter] = useState<Filter>('all');
  const navigate = useNavigate();
  const shown = alerts.filter((a) => filter === 'all' || (filter === 'unread' ? a.unread : (a.ongoing ?? a.severity === 'error')));
  const filters: Array<{ id: Filter; label: string; count: number }> = [
    { id: 'all', label: 'All', count: alerts.length },
    { id: 'unread', label: 'Unread', count: unreadCount },
    { id: 'ongoing', label: 'Still happening', count: ongoingCount },
  ];

  return (
    <main className="p-4 sm:p-6 lg:p-7 space-y-6 flex-1 max-w-4xl w-full">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="flex items-start gap-3.5">
          <div className="w-11 h-11 rounded-xl bg-[#1976d2] flex items-center justify-center text-white shadow-sm shrink-0">
            <Bell className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-slate-900 tracking-tight">Alerts</h1>
            <p className="text-xs text-slate-600 mt-0.5">Things that need an operator. Your read state is your own; problems clear when resolved.</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" onClick={refreshAlerts} className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-2 rounded-lg border border-slate-300 bg-white text-slate-800 hover:bg-slate-50">
            <RefreshCw className="w-3.5 h-3.5" /> Refresh
          </button>
          <button type="button" disabled={unreadCount === 0} onClick={() => void markAlertsSeen()} className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-2 rounded-lg bg-blue-700 text-white hover:bg-blue-800 disabled:opacity-50">
            <Check className="w-3.5 h-3.5" /> Mark all as read
          </button>
        </div>
      </div>

      <div role="group" aria-label="Filter alerts" className="flex flex-wrap gap-2">
        {filters.map((f) => (
          <button
            key={f.id}
            type="button"
            aria-pressed={filter === f.id}
            onClick={() => setFilter(f.id)}
            className={cn(
              'px-3 py-1.5 rounded-lg text-xs font-semibold border transition',
              filter === f.id ? 'bg-blue-700 border-blue-700 text-white' : 'bg-white border-slate-300 text-slate-700 hover:border-slate-400',
            )}
          >
            {f.label} <span className="ml-0.5 font-normal opacity-80">{f.count}</span>
          </button>
        ))}
      </div>

      <section className="bg-white rounded-xl border border-slate-200 overflow-hidden divide-y divide-slate-100">
        {alertsLoading ? (
          <p className="px-5 py-8 text-xs text-slate-600">Loading…</p>
        ) : alertsError ? (
          <p className="px-5 py-8 text-xs text-rose-700">Couldn't load alerts: {alertsError.message}</p>
        ) : shown.length === 0 ? (
          <div className="px-5 py-12 text-center">
            <CheckCircle2 className="w-9 h-9 text-emerald-600 mx-auto" />
            <p className="text-sm font-semibold text-slate-800 mt-2">{filter === 'all' ? 'All clear' : 'Nothing here'}</p>
            <p className="text-xs text-slate-600">{filter === 'all' ? 'No pending requests, low balances or stuck orders.' : 'No alerts match this filter.'}</p>
          </div>
        ) : (
          shown.map((a) => (
            <AlertRow
              key={a.id}
              roomy
              alert={a}
              onOpen={() => {
                if (a.unread) void setAlertRead(a.id, true);
                navigate(a.link);
              }}
              onToggleRead={(read) => void setAlertRead(a.id, read)}
            />
          ))
        )}
      </section>
    </main>
  );
}
