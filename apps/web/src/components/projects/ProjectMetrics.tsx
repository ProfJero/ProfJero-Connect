import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Activity, AlertTriangle, Gauge, History, Loader2, MessageSquare, ShoppingBag, Wallet } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { useApi } from '../../lib/useApi';
import { formatDateTime, timeAgo } from '../../lib/datetime';
import { cn } from '../../lib/utils';

type Panel<T> = { ok: true; data: T } | { ok: false; error: string };

interface Overview {
  days: number;
  pricing: { unitPriceGhs: number | null; costPerUnitGhs: number | null };
  wallet: Panel<{ availableUnits: number; reservedUnits: number; lowBalanceThreshold: number | null; updatedAt: string } | null>;
  transactions: Panel<Array<{ id: string; type: string; availableDelta: number; availableAfter: number; description: string | null; amountGhs: number | null; createdAt: string }>>;
  sms: Panel<{
    batches: number;
    sent: number;
    delivered: number;
    failed: number;
    pending: number;
    unitsUsed: number;
    providerCostGhs: number | null;
    series: Array<{ date: string; sent: number; failed: number; units: number }>;
    recent: Array<{ id: string; senderId: string | null; message: string; status: string; recipients: number; sent: number; failed: number; units: number; source: string; createdAt: string }>;
  }>;
  payments: Panel<{ count: number; units: number; priceGhs: number; chargedGhs: number; gatewayFeeGhs: number; netReceivedGhs: number }>;
  data: Panel<{ orders: number; delivered: number; refunded: number; salesGhs: number; profitGhs: number; recent: Array<{ id: string; bundleLabel: string; recipientNumber: string; orderStatus: string; amountGhs: number; createdAt: string }> }>;
  events: Panel<Array<{ id: string; action: string; summary: string; actorEmail: string | null; createdAt: string }>>;
  limits: { maxRecipientsPerSend: number; sendsPerMinute: number; requestsPerMinute: number; lowBalanceThreshold: number | null; checkoutAttemptsPerMinute: number; senderIdRequestsPerDay: number };
}

const ghs = (n: number) => `GH₵${n.toFixed(2)}`;
const num = (n: number) => n.toLocaleString('en-US');
const phone = (n: string) => (n.startsWith('233') ? `0${n.slice(3)}` : n);
const TXN_LABEL: Record<string, string> = {
  reserve: 'Reserved for sending',
  confirm: 'Sent (charged)',
  release: 'Returned',
  purchase: 'Top-up',
  refund: 'Refund',
  manual_credit: 'Manual credit',
  manual_debit: 'Manual debit',
  reversal: 'Reversal',
  adjustment: 'Adjustment',
};

/** Real metrics for one project (replaces the old "coming soon" panel). */
export function ProjectMetrics({ projectId }: { projectId: string }) {
  const [days, setDays] = useState<7 | 30 | 90>(30);
  const { data, loading, error, reload } = useApi<Overview>(`/admin/projects/${projectId}/overview?days=${days}`);

  if (error && !data) {
    return (
      <Section title="Activity & money" icon={Activity}>
        <p className="text-xs text-rose-800">Couldn't load this project's metrics: {error.message}{' '}
          <button type="button" onClick={reload} className="font-semibold text-[#1565c0] hover:underline">Try again</button>
        </p>
      </Section>
    );
  }
  if (!data) {
    return (
      <div className="bg-white rounded-xl border border-slate-200/80 shadow-xs p-10 flex justify-center">
        <Loader2 className="w-6 h-6 animate-spin text-slate-500" />
      </div>
    );
  }

  const w = data.wallet.ok ? data.wallet.data : null;
  const sms = data.sms.ok ? data.sms.data : null;
  const pay = data.payments.ok ? data.payments.data : null;
  const dat = data.data.ok ? data.data.data : null;
  const low = w && data.limits.lowBalanceThreshold !== null && w.availableUnits <= data.limits.lowBalanceThreshold;
  const smsProfit = pay && sms && sms.providerCostGhs !== null ? pay.netReceivedGhs - sms.providerCostGhs : null;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-bold text-slate-900">Activity & money</h2>
        <div className="flex items-center gap-2">
          {loading && <Loader2 className="w-4 h-4 animate-spin text-slate-500" />}
          <div role="tablist" aria-label="Period" className="inline-flex rounded-lg border border-slate-300 bg-white p-0.5">
            {([7, 30, 90] as const).map((d) => (
              <button
                key={d}
                type="button"
                role="tab"
                aria-selected={days === d}
                onClick={() => setDays(d)}
                className={cn('px-3 py-1.5 rounded-md text-xs font-semibold', days === d ? 'bg-[#1976d2] text-white' : 'text-slate-700 hover:bg-slate-50')}
              >
                {d} days
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Headline numbers */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Stat label="SMS units available" value={w ? num(w.availableUnits) : '—'} hint={w ? `${num(w.reservedUnits)} reserved` : panelError(data.wallet)} tone={low ? 'bad' : 'neutral'} />
        <Stat label={`Messages sent (${days}d)`} value={sms ? num(sms.sent) : '—'} hint={sms ? `${num(sms.delivered)} delivered · ${num(sms.failed)} failed` : panelError(data.sms)} />
        <Stat label={`Top-ups (${days}d)`} value={pay ? ghs(pay.priceGhs) : '—'} hint={pay ? `${pay.count} payment${pay.count === 1 ? '' : 's'} · ${num(pay.units)} units` : panelError(data.payments)} />
        <Stat label={`Data purchases (${days}d)`} value={dat ? ghs(dat.salesGhs) : '—'} hint={dat ? `${dat.delivered} delivered · profit ${ghs(dat.profitGhs)}` : panelError(data.data)} />
      </div>

      {low && (
        <div role="alert" className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-900">
          <AlertTriangle className="w-4 h-4 shrink-0" /> Wallet is at or below its low-balance alert ({num(data.limits.lowBalanceThreshold ?? 0)} units).
        </div>
      )}

      {/* Usage chart + cost estimate */}
      <Section title={`SMS usage — last ${days} days`} icon={MessageSquare}>
        {!sms ? (
          <p className="text-xs text-slate-600">{panelError(data.sms)}</p>
        ) : sms.batches === 0 ? (
          <p className="text-xs text-slate-600">No messages sent in this period.</p>
        ) : (
          <div className="h-56" role="img" aria-label={`Messages sent per day: ${num(sms.sent)} sent, ${num(sms.failed)} failed in ${days} days`}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={sms.series.map((s) => ({ ...s, day: s.date.slice(5) }))} margin={{ top: 5, right: 5, left: -20, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                <XAxis dataKey="day" tick={{ fontSize: 10, fill: '#475569' }} interval="preserveStartEnd" />
                <YAxis tick={{ fontSize: 10, fill: '#475569' }} allowDecimals={false} />
                <Tooltip />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Bar dataKey="sent" name="Accepted" stackId="a" fill="#1976d2" />
                <Bar dataKey="failed" name="Failed" stackId="a" fill="#e11d48" />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
        {sms && (
          <dl className="mt-4 grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
            <Dt label="Units used" value={num(sms.unitsUsed)} />
            <Dt label="Est. provider cost" value={sms.providerCostGhs !== null ? ghs(sms.providerCostGhs) : 'Set cost per unit on Providers'} />
            <Dt label="Top-ups received (after gateway fee)" value={pay ? ghs(pay.netReceivedGhs) : '—'} />
            <Dt label="SMS profit (cash basis)" value={smsProfit !== null ? ghs(smsProfit) : '—'} tone={smsProfit === null ? undefined : smsProfit >= 0 ? 'good' : 'bad'} />
          </dl>
        )}
      </Section>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
        {/* SMS activity */}
        <Section title="Recent SMS activity" icon={Activity}>
          {!sms ? (
            <p className="text-xs text-slate-600">{panelError(data.sms)}</p>
          ) : sms.recent.length === 0 ? (
            <p className="text-xs text-slate-600">No messages in this period.</p>
          ) : (
            <div className="overflow-x-auto -mx-1" tabIndex={0} role="region" aria-label="Recent SMS activity">
              <table className="w-full text-xs">
                <thead className="text-left text-slate-700 border-b border-slate-200">
                  <tr>
                    <th scope="col" className="py-2 px-1 font-semibold">Message</th>
                    <th scope="col" className="py-2 px-1 font-semibold text-right">Sent / failed</th>
                    <th scope="col" className="py-2 px-1 font-semibold text-right">Units</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {sms.recent.map((b) => (
                    <tr key={b.id}>
                      <td className="py-2 px-1">
                        <Link to="/sms-logs" className="font-medium text-slate-900 hover:text-[#1565c0] line-clamp-1">{b.message}</Link>
                        <div className="text-[11px] text-slate-600">{b.senderId ?? '—'} · {b.source === 'api' ? 'API' : 'Dashboard'} · {timeAgo(b.createdAt)}</div>
                      </td>
                      <td className="py-2 px-1 text-right whitespace-nowrap tabular-nums">
                        <span className="text-emerald-700 font-semibold">{num(b.sent)}</span> / <span className={b.failed ? 'text-rose-700 font-semibold' : 'text-slate-600'}>{num(b.failed)}</span>
                      </td>
                      <td className="py-2 px-1 text-right tabular-nums text-slate-800">{num(b.units)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Section>

        {/* Wallet ledger */}
        <Section title="Wallet transactions" icon={Wallet}>
          {!data.transactions.ok ? (
            <p className="text-xs text-slate-600">{data.transactions.error}</p>
          ) : data.transactions.data.length === 0 ? (
            <p className="text-xs text-slate-600">No wallet activity yet.</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {data.transactions.data.map((t) => (
                <li key={t.id} className="py-2 flex items-center justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <div className="font-medium text-slate-900">{TXN_LABEL[t.type] ?? t.type}{t.amountGhs ? ` · ${ghs(t.amountGhs)}` : ''}</div>
                    <div className="text-[11px] text-slate-600 truncate">{t.description ?? ''} · {timeAgo(t.createdAt)}</div>
                  </div>
                  <div className="text-right shrink-0 tabular-nums">
                    <div className={cn('font-semibold', t.availableDelta > 0 ? 'text-emerald-700' : t.availableDelta < 0 ? 'text-rose-700' : 'text-slate-600')}>
                      {t.availableDelta > 0 ? '+' : ''}{num(t.availableDelta)}
                    </div>
                    <div className="text-[11px] text-slate-600">bal {num(t.availableAfter)}</div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Section>

        {/* Data purchases */}
        <Section title="Data bundle purchases" icon={ShoppingBag}>
          {!dat ? (
            <p className="text-xs text-slate-600">{panelError(data.data)}</p>
          ) : dat.recent.length === 0 ? (
            <p className="text-xs text-slate-600">No data purchases in this period.</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {dat.recent.map((o) => (
                <li key={o.id} className="py-2 flex items-center justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <div className="font-medium text-slate-900">{o.bundleLabel}</div>
                    <div className="text-[11px] text-slate-600 font-mono">{phone(o.recipientNumber)} · {timeAgo(o.createdAt)}</div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="font-semibold tabular-nums text-slate-900">{ghs(o.amountGhs)}</div>
                    <div className="text-[11px] text-slate-600">{o.orderStatus.replace('_', ' ')}</div>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {dat && dat.recent.length > 0 && (
            <Link to="/providers/data/orders" className="mt-2 inline-block text-[11px] font-semibold text-[#1565c0] hover:underline">All data orders →</Link>
          )}
        </Section>

        {/* Events */}
        <Section title="Project events" icon={History}>
          {!data.events.ok ? (
            <p className="text-xs text-slate-600">{data.events.error}</p>
          ) : data.events.data.length === 0 ? (
            <p className="text-xs text-slate-600">No admin actions recorded for this project yet.</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {data.events.data.map((e) => (
                <li key={e.id} className="py-2 text-xs">
                  <div className="font-medium text-slate-900">{e.summary || e.action}</div>
                  <div className="text-[11px] text-slate-600">{e.actorEmail ?? 'system'} · {formatDateTime(e.createdAt)}</div>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>

      {/* Limits */}
      <Section title="Limits in force" icon={Gauge}>
        <dl className="grid grid-cols-2 md:grid-cols-3 gap-3 text-xs">
          <Dt label="Recipients per send" value={num(data.limits.maxRecipientsPerSend)} />
          <Dt label="Sends per minute" value={num(data.limits.sendsPerMinute)} />
          <Dt label="API requests per minute" value={num(data.limits.requestsPerMinute)} />
          <Dt label="Low-balance alert" value={data.limits.lowBalanceThreshold !== null ? `${num(data.limits.lowBalanceThreshold)} units` : 'Off'} />
          <Dt label="Checkout attempts per minute" value={num(data.limits.checkoutAttemptsPerMinute)} />
          <Dt label="Sender ID requests per day" value={num(data.limits.senderIdRequestsPerDay)} />
        </dl>
        <p className="mt-3 text-[11px] text-slate-600">
          Spending is limited by the wallet: a send needs enough units. Platform-wide limits are changed in{' '}
          <Link to="/settings" className="font-semibold text-[#1565c0] hover:underline">Settings</Link>.
        </p>
      </Section>
    </div>
  );
}

function panelError<T>(p: Panel<T>): string {
  return p.ok ? '' : p.error;
}

function Section({ title, icon: Icon, children }: { title: string; icon: typeof Activity; children: ReactNode }) {
  return (
    <section className="bg-white rounded-xl border border-slate-200/80 shadow-xs p-5">
      <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900 mb-3">
        <Icon className="w-4 h-4 text-[#1976d2]" strokeWidth={2} /> {title}
      </h3>
      {children}
    </section>
  );
}

function Stat({ label, value, hint, tone = 'neutral' }: { label: string; value: string; hint?: string; tone?: 'neutral' | 'bad' }) {
  return (
    <div className={cn('bg-white rounded-xl border shadow-xs p-4', tone === 'bad' ? 'border-amber-300' : 'border-slate-200/80')}>
      <div className="text-[11px] font-semibold text-slate-600">{label}</div>
      <div className={cn('mt-1 text-lg font-bold tabular-nums', tone === 'bad' ? 'text-amber-800' : 'text-slate-900')}>{value}</div>
      {hint && <div className="text-[11px] text-slate-600">{hint}</div>}
    </div>
  );
}

function Dt({ label, value, tone }: { label: string; value: string; tone?: 'good' | 'bad' }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-3">
      <dt className="text-[11px] font-semibold text-slate-600">{label}</dt>
      <dd className={cn('mt-0.5 font-bold tabular-nums', tone === 'good' ? 'text-emerald-700' : tone === 'bad' ? 'text-rose-700' : 'text-slate-900')}>{value}</dd>
    </div>
  );
}
