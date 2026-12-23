import { useState } from 'react';
import { ShieldAlert, ShieldCheck, PauseCircle, PlayCircle, Activity, ChevronDown, ChevronUp, Loader2 } from 'lucide-react';
import { Card } from '../../components/ui/Card';
import { TableScroll } from '../../components/ui/TableScroll';
import { useApi } from '../../lib/useApi';
import { apiFetch } from '../../lib/api';
import { formatDateTime, timeAgo } from '../../lib/datetime';
import { cn } from '../../lib/utils';

interface ProviderStatus {
  guard: {
    open: boolean;
    openedAt: string | null;
    openReason: string | null;
    consecutiveFailures: number;
    lastOutcome: string | null;
    resumedAt: string | null;
    resumedBy: string | null;
  };
  sales: { paused: boolean; pausedByAdmin: boolean; message: string | null };
  limits: { maxPerMinute: number; usedThisMinute: number; maxRetries: number; circuitThreshold: number; autoRetry: boolean };
}

interface ProviderCall {
  at: string;
  kind: 'purchase' | 'status' | 'recent' | 'balance';
  orderId: string | null;
  recipient: string | null;
  attempt: number | null;
  trigger: string;
  httpStatus: number | null;
  outcome: string;
  message: string | null;
}

interface Activity {
  logged: { total: number; byKind: Record<string, number>; calls: ProviderCall[] };
  reconstructed: {
    purchaseRequests: number;
    autoRetries: number;
    manualRetries: number;
    orders: Array<{ id: string; recipient: string | null; bundle: string | null; status: string | null; purchaseRequests: number; autoRetries: number; manualRetries: number; providerError: string | null }>;
  };
}

const local = (n: string | null) => (n && n.startsWith('233') ? `0${n.slice(3)}` : n ?? '—');
const KIND: Record<ProviderCall['kind'], string> = { purchase: 'Purchase', status: 'Status check', recent: 'Recent orders', balance: 'Balance' };
const OUTCOME_TONE: Record<string, string> = {
  accepted: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  ok: 'bg-slate-50 text-slate-700 border-slate-200',
  rejected: 'bg-red-50 text-red-800 border-red-200',
  account: 'bg-red-50 text-red-800 border-red-200',
  throttled: 'bg-red-50 text-red-800 border-red-200',
  balance: 'bg-amber-50 text-amber-900 border-amber-200',
  unknown: 'bg-amber-50 text-amber-900 border-amber-200',
  error: 'bg-amber-50 text-amber-900 border-amber-200',
};

/**
 * Data Orders → provider protection: circuit breaker state with Resume,
 * the data sales switch, the limits in force and the request log.
 */
export function ProviderGuardPanel({ canControl, onChange }: { canControl: boolean; onChange?: () => void }) {
  const { data, reload } = useApi<ProviderStatus>('/admin/providers/data/provider/status');
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [showLog, setShowLog] = useState(false);
  const activity = useApi<Activity>(showLog ? '/admin/providers/data/provider/activity?hours=24' : null);

  const act = async (key: string, path: string, init: RequestInit, confirmText?: string) => {
    if (confirmText && !window.confirm(confirmText)) return;
    setBusy(key);
    setErr(null);
    try {
      await apiFetch(path, init);
      reload();
      onChange?.();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  if (!data) return null;
  const { guard, sales, limits } = data;

  return (
    <div className="space-y-3">
      {guard.open && (
        <div role="alert" className="rounded-xl border border-red-300 bg-red-50 p-4 flex flex-col sm:flex-row sm:items-center gap-3">
          <ShieldAlert className="w-6 h-6 text-red-700 shrink-0" strokeWidth={2.2} />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-bold text-red-900">{sales.paused ? 'Provider requests are stopped' : 'EliteDataGH requests are stopped'}</p>
            <p className="text-xs text-red-900 mt-0.5 break-words">
              {guard.openReason ?? 'Stopped.'} {guard.openedAt ? `Since ${formatDateTime(guard.openedAt)}.` : ''}{' '}
              {sales.paused
                ? 'Nothing is sent to the provider and new data purchases are paused. Paid orders wait on hold and are refunded automatically if not delivered in time.'
                : 'Nothing is sent to EliteDataGH. New orders go to the other providers ticked in Data providers.'}
            </p>
          </div>
          {canControl && (
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => act('resume', '/admin/providers/data/provider/resume', { method: 'POST', body: '{}' },
                'Resume sending to the data provider?\n\nOnly do this once the provider problem is fixed (account unlocked, wallet topped up). Held orders are then retried one by one, within the limits below.')}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-lg bg-red-700 text-white text-xs font-bold hover:bg-red-800 disabled:opacity-60 transition shrink-0"
            >
              {busy === 'resume' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <PlayCircle className="w-4 h-4" strokeWidth={2.4} />} Resume provider
            </button>
          )}
        </div>
      )}

      <Card className="p-4">
        <div className="flex flex-col lg:flex-row lg:items-center gap-3">
          <div className="flex items-start gap-3 flex-1 min-w-0">
            {sales.paused
              ? <PauseCircle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" strokeWidth={2.2} />
              : <ShieldCheck className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" strokeWidth={2.2} />}
            <div className="min-w-0">
              <p className="text-sm font-bold text-slate-900">
                {sales.paused ? 'Data sales are paused' : 'Data sales are open'}
                {sales.paused && !sales.pausedByAdmin && guard.open ? ' (provider stopped)' : ''}
              </p>
              <p className="text-xs text-slate-700 mt-0.5">
                {limits.usedThisMinute} of {limits.maxPerMinute} provider requests used this minute · up to {limits.maxRetries} retries per order (15 min, 1 h, 3 h apart) · stops after {limits.circuitThreshold} failures in a row · auto-retry {limits.autoRetry ? 'on' : 'off'}
              </p>
              {sales.pausedByAdmin && (
                <p className="text-xs text-slate-700 mt-0.5">Customers see: “{sales.message || 'Data purchases are temporarily paused. Please try again later.'}”</p>
              )}
            </div>
          </div>
          {canControl && (
            <div className="flex flex-wrap gap-2 shrink-0">
              {sales.pausedByAdmin ? (
                <button type="button" disabled={busy !== null}
                  onClick={() => act('sales', '/admin/providers/data/sales', { method: 'PUT', body: JSON.stringify({ paused: false }) })}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-lg bg-emerald-700 text-white text-xs font-bold hover:bg-emerald-800 disabled:opacity-60 transition">
                  <PlayCircle className="w-4 h-4" strokeWidth={2.4} /> Resume data sales
                </button>
              ) : (
                <button type="button" disabled={busy !== null}
                  onClick={() => {
                    const message = window.prompt('Pause new data purchases?\n\nMessage customers will see (leave blank for the default):', 'Data purchases are temporarily paused. Please try again later.');
                    if (message === null) return;
                    void act('sales', '/admin/providers/data/sales', { method: 'PUT', body: JSON.stringify({ paused: true, message }) });
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-lg border border-amber-400 bg-amber-50 text-amber-900 text-xs font-bold hover:bg-amber-100 disabled:opacity-60 transition">
                  <PauseCircle className="w-4 h-4" strokeWidth={2.4} /> Pause data sales
                </button>
              )}
              {!guard.open && (
                <button type="button" disabled={busy !== null}
                  onClick={() => act('stop', '/admin/providers/data/provider/pause', { method: 'POST', body: '{}' },
                    'Stop ALL requests to the data provider now?\n\nNothing is sent (no purchases, no status checks) until you click Resume provider. New data purchases are paused too.')}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-lg border border-red-300 bg-white text-red-800 text-xs font-bold hover:bg-red-50 disabled:opacity-60 transition">
                  <ShieldAlert className="w-4 h-4" strokeWidth={2.4} /> Stop provider requests
                </button>
              )}
            </div>
          )}
        </div>
        {err && <p role="alert" className="mt-3 text-xs font-semibold text-red-800">{err}</p>}

        <button type="button" onClick={() => setShowLog((v) => !v)} aria-expanded={showLog}
          className="mt-3 inline-flex items-center gap-1.5 text-xs font-bold text-[#1565c0] hover:underline">
          <Activity className="w-3.5 h-3.5" strokeWidth={2.4} /> Provider activity (last 24 h)
          {showLog ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
        </button>

        {showLog && (
          <div className="mt-3 space-y-4">
            {!activity.data ? (
              <p className="text-xs text-slate-700 inline-flex items-center gap-1.5"><Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading…</p>
            ) : (
              <>
                <p className="text-xs text-slate-800">
                  <strong>{activity.data.logged.total}</strong> requests logged
                  {Object.keys(activity.data.logged.byKind).length > 0 && ` (${Object.entries(activity.data.logged.byKind).map(([k, n]) => `${n} ${KIND[k as ProviderCall['kind']]?.toLowerCase() ?? k}`).join(', ')})`}.
                  {' '}From order history: <strong>{activity.data.reconstructed.purchaseRequests}</strong> purchase requests, of which {activity.data.reconstructed.autoRetries} automatic and {activity.data.reconstructed.manualRetries} manual retries.
                </p>
                {activity.data.logged.calls.length > 0 && (
                  <TableScroll>
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="text-left text-slate-700 border-b border-slate-200">
                          <th className="py-2 pr-3 font-semibold">Time</th>
                          <th className="py-2 pr-3 font-semibold">Request</th>
                          <th className="py-2 pr-3 font-semibold">Order</th>
                          <th className="py-2 pr-3 font-semibold">Number</th>
                          <th className="py-2 pr-3 font-semibold">Reply</th>
                          <th className="py-2 pr-3 font-semibold">Why sent</th>
                        </tr>
                      </thead>
                      <tbody>
                        {activity.data.logged.calls.map((c, i) => (
                          <tr key={`${c.at}-${i}`} className="border-b border-slate-100 align-top">
                            <td className="py-2 pr-3 text-slate-800 whitespace-nowrap" title={formatDateTime(c.at)}>{timeAgo(c.at)}</td>
                            <td className="py-2 pr-3 text-slate-900 font-medium whitespace-nowrap">{KIND[c.kind] ?? c.kind}{c.attempt ? ` #${c.attempt}` : ''}</td>
                            <td className="py-2 pr-3 font-mono text-[11px] text-slate-800">{c.orderId ?? '—'}</td>
                            <td className="py-2 pr-3 text-slate-800 whitespace-nowrap">{local(c.recipient)}</td>
                            <td className="py-2 pr-3">
                              <span className={cn('inline-block px-2 py-0.5 rounded border font-semibold', OUTCOME_TONE[c.outcome] ?? OUTCOME_TONE.ok)}>
                                {c.httpStatus ? `${c.httpStatus} ` : ''}{c.outcome}
                              </span>
                              {c.message && <span className="block text-slate-700 mt-0.5 break-words">{c.message}</span>}
                            </td>
                            <td className="py-2 pr-3 text-slate-800">{c.trigger}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </TableScroll>
                )}
              </>
            )}
          </div>
        )}
      </Card>
    </div>
  );
}
