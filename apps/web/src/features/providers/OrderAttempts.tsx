import { useApi } from '../../lib/useApi';
import { formatDateTime } from '../../lib/datetime';
import { cn } from '../../lib/utils';

interface Attempt {
  id: string;
  n: number;
  provider: string;
  providerName: string;
  reference: string;
  providerOrderId: string | null;
  packageCode: string;
  expectedCostGhs: number | null;
  chargedGhs: number | null;
  status: string;
  providerStatus: string | null;
  failureCode: string | null;
  message: string | null;
  trigger: string;
  sentAt: string;
  deliveredAt: string | null;
  failedAt: string | null;
  providerRefunded: boolean | null;
}
interface Timeline {
  provider: string;
  routing: { mode: string; chosen: string | null; shadowChosen?: string | null; scores?: Array<{ provider: string; score: number }>; candidates: Array<{ provider: string; eligible: boolean; reason: string }> } | null;
  attempts: Attempt[];
  events: Array<{ event: string; detail: string; actor: string | null; at: string }>;
}

const TONE: Record<string, string> = {
  delivered: 'bg-emerald-100 text-emerald-900',
  processing: 'bg-blue-100 text-blue-900',
  sending: 'bg-blue-100 text-blue-900',
  failed: 'bg-rose-100 text-rose-900',
  rejected: 'bg-rose-100 text-rose-900',
  not_accepted: 'bg-slate-200 text-slate-800',
  not_placed: 'bg-slate-200 text-slate-800',
  unknown: 'bg-amber-100 text-amber-900',
  needs_attention: 'bg-amber-100 text-amber-900',
};
const LABEL: Record<string, string> = {
  not_accepted: 'Not taken',
  not_placed: 'Never placed',
  needs_attention: 'Needs attention',
  unknown: 'No reply',
};
const NAMES: Record<string, string> = { elitedata: 'EliteDataGH', ordermart: 'OrderMart', dataplug: 'DataPlug' };
const ghs = (n: number | null) => (n == null ? '—' : `GH₵${n.toFixed(2)}`);

/** Order details → which providers were tried, why, and what each said. */
export function OrderAttempts({ orderId }: { orderId: string }) {
  const { data, loading, error } = useApi<Timeline>(`/admin/providers/data/routing/orders/${orderId}`);
  if (loading && !data) return <p className="text-[11px] text-slate-600">Loading provider attempts…</p>;
  if (error) return <p className="text-[11px] text-rose-700">Couldn't load provider attempts: {error.message}</p>;
  if (!data) return null;
  return (
    <div className="space-y-3">
      {data.attempts.length === 0 ? (
        <p className="text-[11px] text-slate-600">Handled by {NAMES[data.provider] ?? data.provider} (sent before attempt tracking).</p>
      ) : (
        <ol className="space-y-1.5" aria-label="Provider attempts">
          {data.attempts.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] bg-white border border-slate-200 rounded-md px-2.5 py-1.5">
              <span className="font-bold text-slate-900">#{a.n} {a.providerName}</span>
              <span className={cn('px-1.5 py-px rounded font-semibold', TONE[a.status] ?? 'bg-slate-100 text-slate-800')}>{LABEL[a.status] ?? a.status}</span>
              <span className="text-slate-700">{formatDateTime(a.sentAt)}</span>
              <span className="text-slate-700">cost {ghs(a.chargedGhs ?? a.expectedCostGhs)}</span>
              <span className="font-mono text-slate-700">{a.packageCode}</span>
              {a.providerOrderId && <span className="font-mono text-slate-700">id {a.providerOrderId}</span>}
              {a.failureCode && <span className="text-rose-800 font-semibold">{a.failureCode}</span>}
              {a.status === 'failed' && a.providerRefunded === false && <span className="text-amber-900 font-semibold">Provider hasn't refunded us yet</span>}
              {a.message && <span className="basis-full text-slate-700 break-words">{a.message}</span>}
            </li>
          ))}
        </ol>
      )}
      {data.routing && data.routing.mode !== 'legacy' && (
        <div className="text-[11px]">
          <p className="font-semibold text-slate-800">Last routing decision</p>
          <ul className="mt-1 space-y-0.5">
            {data.routing.candidates.map((c) => (
              <li key={c.provider} className={c.eligible ? 'text-emerald-800' : 'text-slate-700'}>
                {NAMES[c.provider] ?? c.provider}: {c.reason}
              </li>
            ))}
          </ul>
          {data.routing.mode === 'smart' ? (
            <p className="mt-1 text-slate-800" data-testid="routing-pick">Smart routing picked {NAMES[data.routing.chosen ?? ''] ?? data.routing.chosen ?? '—'}.</p>
          ) : data.routing.shadowChosen !== undefined && (
            <p className="mt-1 text-slate-800" data-testid="routing-pick">
              Smart routing would have picked {NAMES[data.routing.shadowChosen ?? ''] ?? data.routing.shadowChosen ?? '—'}
              {data.routing.shadowChosen && data.routing.shadowChosen === data.routing.chosen ? ' (same as priority).' : '.'}
            </p>
          )}
        </div>
      )}
      {data.events.length > 0 && (
        <details className="text-[11px]">
          <summary className="cursor-pointer font-semibold text-[#1565c0]">History ({data.events.length})</summary>
          <ul className="mt-1 space-y-0.5 text-slate-700">
            {data.events.map((e, i) => (
              <li key={i}><span className="tabular-nums">{formatDateTime(e.at)}</span> · <span className="font-semibold">{e.event}</span> · {e.detail}{e.actor ? ` (${e.actor.replace(/^admin:/, '')})` : ''}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
