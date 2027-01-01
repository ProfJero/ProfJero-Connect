import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import {
  AlertTriangle,
  ArrowRight,
  Banknote,
  CheckCircle2,
  Clock,
  GraduationCap,
  Loader2,
  MessageSquare,
  Phone,
  RefreshCw,
  TrendingUp,
  Wallet,
  Wifi,
  type LucideIcon,
} from 'lucide-react';
import type { AdminAlert } from '@profjero/shared';
import { apiFetch } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { cn } from '../../lib/utils';
import { TONE } from '../../lib/tones';
import { StatTile } from '../../components/ui/StatTile';

export type OverviewRange = 'year' | 'today' | '7' | '30' | '90';

interface ServiceSummary {
  id: 'sms' | 'data' | 'checkers';
  name: string;
  salesGhs: number;
  profitGhs: number | null;
  orders: number;
  succeeded: number;
  failed: number;
  successRate: number | null;
  unit: string;
  link: string;
}
interface WalletSummary {
  id: string;
  name: string;
  balance: number | null;
  unit: 'ghs' | 'credits';
  checkedAt: string | null;
  lowAt: number | null;
  low: boolean;
  idle: boolean;
  stopped: boolean;
  link: string;
}
interface ActivityItem {
  kind: 'sms' | 'data' | 'checkers' | 'topup';
  id: string;
  at: string;
  title: string;
  detail: string;
  status: 'ok' | 'pending' | 'failed';
  statusLabel: string;
  link: string;
}
export interface BusinessOverviewData {
  range: OverviewRange;
  /** The calendar year shown (range 'year'). Older APIs omit it. */
  year?: number | null;
  /** 'month' for a year: series dates are YYYY-MM. */
  granularity?: 'day' | 'month';
  from: string;
  to: string;
  profitVisible: boolean;
  services: ServiceSummary[];
  totals: { salesGhs: number; profitGhs: number | null; orders: number };
  series: Array<{ date: string; smsGhs: number; dataGhs: number; checkersGhs: number }>;
  wallets: WalletSummary[];
  recent: ActivityItem[];
  smsCostMissing: boolean;
  truncated: boolean;
}

export const RANGES: Array<{ id: OverviewRange; label: string }> = [
  { id: 'year', label: 'This year' },
  { id: 'today', label: 'Today' },
  { id: '7', label: '7 days' },
  { id: '30', label: '30 days' },
  { id: '90', label: '90 days' },
];

/** Validated categorical slots 1–3 (light surface), one per service, never re-ordered. */
const SERIES = [
  { key: 'smsGhs', name: 'Bulk SMS', color: '#257de0' },
  { key: 'dataGhs', name: 'Data bundles', color: '#f47230' },
  { key: 'checkersGhs', name: 'Results checkers', color: '#00b894' },
] as const;

const SERVICE_META: Record<ServiceSummary['id'] | 'airtime', { icon: LucideIcon; tile: string }> = {
  sms: { icon: MessageSquare, tile: 'bg-blue-100 text-blue-700' },
  data: { icon: Wifi, tile: 'bg-orange-100 text-orange-700' },
  checkers: { icon: GraduationCap, tile: 'bg-teal-100 text-teal-700' },
  airtime: { icon: Phone, tile: 'bg-fuchsia-100 text-fuchsia-700' },
};

/** Coloured top edge per service. */
const SERVICE_TOP: Record<ServiceSummary['id'], string> = { sms: 'border-t-blue-600', data: 'border-t-orange-500', checkers: 'border-t-teal-600' };

const ghs = (n: number) => `GH₵${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const pct = (r: number | null) => (r === null ? '—' : `${(r * 100).toFixed(r >= 0.995 || r === 0 ? 0 : 1)}%`);

function ago(iso: string | null): string {
  if (!iso) return 'never checked';
  const m = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
}

/**
 * Date range: this year (default, from 1 January Ghana time), a past year
 * from the year list, or today / 7 / 30 / 90 days.
 */
export function RangePicker({ value, onChange, year, years, onYear }: { value: OverviewRange; onChange: (r: OverviewRange) => void; year?: number; years?: number[]; onYear?: (y: number) => void }) {
  const thisYear = new Date().getUTCFullYear();
  const pastYear = value === 'year' && year !== undefined && year !== thisYear;
  return (
    <div className="flex flex-wrap items-center gap-2">
    {onYear && years && years.length > 1 && (
      <select
        aria-label="Year"
        value={year ?? thisYear}
        onChange={(e) => { onYear(Number(e.target.value)); onChange('year'); }}
        className={cn('h-8 rounded-lg border bg-white px-2 text-xs font-semibold text-slate-800 shadow-sm', pastYear ? 'border-[#1976d2] ring-1 ring-[#1976d2]' : 'border-slate-200')}
      >
        {years.map((y) => <option key={y} value={y}>{y === thisYear ? `${y} (this year)` : y}</option>)}
      </select>
    )}
    <div role="group" aria-label="Date range" className="inline-flex flex-wrap rounded-lg border border-slate-200 bg-white p-0.5 shadow-sm">
      {RANGES.map((r) => (
        <button
          key={r.id}
          type="button"
          aria-pressed={r.id === 'year' ? value === 'year' && !pastYear : value === r.id}
          onClick={() => { if (r.id === 'year') onYear?.(thisYear); onChange(r.id); }}
          className={cn(
            'px-3 py-1.5 text-xs font-semibold rounded-md',
            (r.id === 'year' ? value === 'year' && !pastYear : value === r.id) ? 'bg-[#1565c0] text-white shadow-sm' : 'text-slate-700 hover:bg-slate-100',
          )}
        >
          {r.label}
        </button>
      ))}
    </div>
    </div>
  );
}

export function TotalsRow({ data, needsAction }: { data: BusinessOverviewData; needsAction: number }) {
  const t = data.totals;
  const profitBad = data.profitVisible && t.profitGhs !== null && t.profitGhs < 0;
  return (
    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
      <StatTile tone="info" icon={Banknote} label="Sales, all services" value={ghs(t.salesGhs)} note={`${t.orders.toLocaleString('en-US')} orders and top-ups`} />
      {data.profitVisible ? (
        <StatTile
          tone={profitBad ? 'bad' : 'ok'}
          icon={TrendingUp}
          label="Profit, all services"
          value={t.profitGhs === null ? '—' : ghs(t.profitGhs)}
          valueTone={profitBad ? 'bad' : undefined}
          note={t.profitGhs === null ? 'Set the SMS cost per unit to see it' : 'After gateway fees and provider costs'}
        />
      ) : (
        <StatTile tone="off" icon={TrendingUp} label="Profit, all services" value="Hidden" note="Finance and admins only" />
      )}
      <StatTile
        tone={needsAction ? 'warn' : 'ok'}
        icon={needsAction ? AlertTriangle : CheckCircle2}
        label="Needs action"
        value={needsAction.toLocaleString('en-US')}
        valueTone={needsAction ? 'warn' : undefined}
        note={needsAction ? 'See the list below' : 'Nothing waiting'}
      />
    </div>
  );
}

export function ServiceCards({ data }: { data: BusinessOverviewData }) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
      {data.services.map((s) => {
        const meta = SERVICE_META[s.id];
        const Icon = meta.icon;
        return (
          <Link
            key={s.id}
            to={s.link}
            className={cn('group rounded-xl border p-4 shadow-sm hover:shadow focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 border-t-4', TONE[s.id].tile, SERVICE_TOP[s.id])}
          >
            <div className="flex items-center gap-2.5">
              <span className={cn('w-9 h-9 rounded-lg flex items-center justify-center', meta.tile)}><Icon className="w-[18px] h-[18px]" strokeWidth={2} /></span>
              <h3 className="text-sm font-bold text-slate-900 flex-1">{s.name}</h3>
              <ArrowRight className="w-4 h-4 text-slate-400 group-hover:text-blue-600" aria-hidden="true" />
            </div>
            <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
              <div>
                <dt className="text-slate-600">Sales</dt>
                <dd className="font-bold text-slate-900 tabular-nums">{ghs(s.salesGhs)}</dd>
              </div>
              <div>
                <dt className="text-slate-600">Profit</dt>
                <dd className={cn('font-bold tabular-nums', s.profitGhs !== null && s.profitGhs < 0 ? 'text-rose-700' : 'text-slate-900')}>
                  {!data.profitVisible ? 'Hidden' : s.profitGhs === null ? '—' : ghs(s.profitGhs)}
                </dd>
              </div>
              <div>
                <dt className="text-slate-600">{s.unit === 'top-ups' ? 'Top-ups' : 'Orders'}</dt>
                <dd className="font-bold text-slate-900 tabular-nums">{s.orders.toLocaleString('en-US')}</dd>
              </div>
              <div>
                <dt className="text-slate-600">{s.id === 'sms' ? 'Messages delivered' : 'Success rate'}</dt>
                <dd className="font-bold text-slate-900 tabular-nums">
                  {pct(s.successRate)}
                  {s.failed > 0 && <span className="ml-1 font-medium text-rose-700">({s.failed.toLocaleString('en-US')} failed)</span>}
                </dd>
              </div>
            </dl>
          </Link>
        );
      })}
      <div className={cn('rounded-xl border border-dashed p-4', TONE.airtime.tile)}>
        <div className="flex items-center gap-2.5">
          <span className={cn('w-9 h-9 rounded-lg flex items-center justify-center', SERVICE_META.airtime.tile)}><Phone className="w-[18px] h-[18px]" strokeWidth={2} /></span>
          <h3 className="text-sm font-bold text-slate-700">Airtime</h3>
        </div>
        <p className="mt-3 text-xs text-slate-600">Not live yet. Its sales and profit appear here once it launches.</p>
      </div>
    </div>
  );
}

function shortDate(iso: string) {
  // A year's chart comes by month (YYYY-MM).
  if (iso.length === 7) return new Date(`${iso}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' });
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
}

export function SalesChart({ data }: { data: BusinessOverviewData }) {
  const [table, setTable] = useState(false);
  const rows = data.series;
  const monthly = data.granularity === 'month';
  const empty = rows.every((r) => r.smsGhs + r.dataGhs + r.checkersGhs === 0);
  return (
    <section aria-labelledby="sales-chart-h" className="bg-white rounded-xl border border-slate-200/80 p-4 shadow-sm">
      <div className="flex items-center justify-between gap-2 mb-2">
        <div>
          <h2 id="sales-chart-h" className="text-sm font-bold text-slate-900">Sales by service</h2>
          <p className="text-[11px] text-slate-600">GH₵ per {monthly ? 'month' : 'day'}, stacked</p>
        </div>
        <button type="button" onClick={() => setTable((v) => !v)} aria-pressed={table} className="text-xs font-semibold text-blue-700 hover:underline">
          {table ? 'Show chart' : 'Show as table'}
        </button>
      </div>
      {table ? (
        <div className="overflow-x-auto max-h-72">
          <table className="w-full text-xs">
            <thead className="text-left text-slate-600 sticky top-0 bg-white">
              <tr><th className="py-1.5 pr-3 font-semibold">{monthly ? 'Month' : 'Day'}</th>{SERIES.map((s) => <th key={s.key} className="py-1.5 pr-3 font-semibold text-right">{s.name}</th>)}<th className="py-1.5 font-semibold text-right">Total</th></tr>
            </thead>
            <tbody className="tabular-nums text-slate-800">
              {[...rows].reverse().map((r) => (
                <tr key={r.date} className="border-t border-slate-100">
                  <td className="py-1.5 pr-3">{shortDate(r.date)}</td>
                  {SERIES.map((s) => <td key={s.key} className="py-1.5 pr-3 text-right">{ghs(r[s.key])}</td>)}
                  <td className="py-1.5 text-right font-semibold">{ghs(r.smsGhs + r.dataGhs + r.checkersGhs)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : empty ? (
        <p className="h-28 flex items-center justify-center text-xs text-slate-600">No sales in this period yet.</p>
      ) : (
        <div className="h-64" role="img" aria-label={`${monthly ? 'Monthly' : 'Daily'} sales by service, ${rows.length} ${monthly ? 'months' : 'days'}. Use "Show as table" for the figures.`}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={rows} margin={{ top: 4, right: 4, bottom: 0, left: 0 }} barCategoryGap="20%">
              <CartesianGrid vertical={false} stroke="#e2e8f0" />
              <XAxis dataKey="date" tickFormatter={shortDate} tick={{ fontSize: 10, fill: '#475569' }} axisLine={false} tickLine={false} minTickGap={monthly ? 4 : 24} interval={monthly ? 0 : 'preserveEnd'} />
              <YAxis tick={{ fontSize: 10, fill: '#475569' }} axisLine={false} tickLine={false} width={48} tickFormatter={(v: number) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : String(v))} />
              <Tooltip
                cursor={{ fill: 'rgba(148,163,184,0.15)' }}
                formatter={(v) => ghs(Number(v))}
                labelFormatter={(l) => shortDate(String(l))}
                contentStyle={{ fontSize: 12, borderRadius: 8, borderColor: '#e2e8f0' }}
              />
              <Legend iconType="square" iconSize={10} wrapperStyle={{ fontSize: 11, color: '#334155' }} />
              {SERIES.map((s, i) => (
                <Bar key={s.key} dataKey={s.key} name={s.name} stackId="sales" fill={s.color} stroke="#ffffff" strokeWidth={2} radius={i === SERIES.length - 1 ? [4, 4, 0, 0] : 0} maxBarSize={28} />
              ))}
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </section>
  );
}

/** "Needs action" groups, built from the live alerts so the counts match the bell. */
const ACTION_GROUPS: Array<{ id: string; label: string; types: string[]; ids?: string[]; link: string }> = [
  { id: 'held', label: 'Orders on hold', types: ['data_orders_held', 'checker_orders_held'], link: '/providers/data/orders?filter=on_hold' },
  { id: 'review', label: 'Needs attention', types: ['data_orders_review', 'checker_orders_review', 'data_delivery_disputed'], link: '/providers/data/orders?filter=review' },
  { id: 'refunds', label: 'Failed refunds', types: ['data_refunds_failed', 'checker_refunds_failed'], link: '/providers/data/orders?filter=refunds' },
  { id: 'owed', label: 'Refunds owed by providers', types: ['data_provider_refunds_due'], link: '/providers/data/orders' },
  { id: 'complaints', label: 'Customer complaints', types: ['data_complaints'], link: '/providers/data/complaints' },
  { id: 'texts', label: 'Checker texts not sent', types: ['checker_sms_failed'], link: '/checkers' },
  { id: 'paused', label: 'Providers stopped', types: ['data_provider_paused'], ids: ['checker_supplier_paused'], link: '/providers/data/providers' },
];

export function needsActionGroups(alerts: AdminAlert[]) {
  return ACTION_GROUPS.map((g) => {
    const hits = alerts.filter((a) => g.types.includes(a.type) || (g.ids ?? []).includes(a.id));
    return { ...g, count: hits.reduce((n, a) => n + (a.count || 1), 0), link: hits.length === 1 ? hits[0].link : hits[0]?.link ?? g.link };
  });
}

export function NeedsAction({ alerts }: { alerts: AdminAlert[] }) {
  const groups = needsActionGroups(alerts);
  return (
    <section aria-labelledby="needs-h" className="bg-white rounded-xl border border-slate-200/80 p-4 shadow-sm">
      <h2 id="needs-h" className="text-sm font-bold text-slate-900">Needs action</h2>
      <ul className="mt-2 divide-y divide-slate-100">
        {groups.map((g) => (
          <li key={g.id}>
            <Link to={g.link} className="flex items-center gap-2.5 py-2 text-xs hover:bg-slate-50 -mx-2 px-2 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500">
              {g.count > 0 ? <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" aria-hidden="true" /> : <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" aria-hidden="true" />}
              <span className="flex-1 text-slate-800">{g.label}</span>
              <span className={cn('px-2 py-0.5 rounded-full font-bold tabular-nums', g.count > 0 ? 'bg-amber-100 text-amber-900' : 'bg-emerald-50 text-emerald-800')}>
                {g.count > 0 ? g.count : 'None'}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Refresh routes per wallet; providers that are stopped or switched off are never called from here. */
function refreshPath(w: WalletSummary): string | null {
  if (w.unit === 'credits') return `/admin/providers/${encodeURIComponent(w.id)}/refresh-balance`;
  if (w.id === 'idatagh') return '/admin/checkers/supplier/refresh';
  return `/admin/providers/data/routing/providers/${encodeURIComponent(w.id)}/balance`;
}

export function ProviderWallets({ wallets, onRefreshed }: { wallets: WalletSummary[]; onRefreshed: () => void }) {
  const { user } = useAuth();
  const canRefresh = user?.role === 'super_admin' || user?.role === 'admin';
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const refreshAll = async () => {
    setBusy(true);
    setNote(null);
    const targets = wallets.filter((w) => !w.idle && !w.stopped);
    let failed = 0;
    // One at a time, so each provider gets a single request.
    for (const w of targets) {
      const path = refreshPath(w);
      if (!path) continue;
      try {
        await apiFetch(path, { method: 'POST', body: JSON.stringify({}) });
      } catch {
        failed++;
      }
    }
    setBusy(false);
    setNote(failed ? `${failed} of ${targets.length} couldn't be refreshed. Open the provider to see why.` : `Updated ${targets.length} wallet${targets.length === 1 ? '' : 's'}.`);
    onRefreshed();
  };
  return (
    <section aria-labelledby="wallets-h" className="bg-white rounded-xl border border-slate-200/80 p-4 shadow-sm">
      <div className="flex items-center justify-between gap-2">
        <h2 id="wallets-h" className="text-sm font-bold text-slate-900">Provider wallets</h2>
        {canRefresh && (
          <button type="button" onClick={refreshAll} disabled={busy} className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-700 hover:underline disabled:opacity-60">
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />} Refresh
          </button>
        )}
      </div>
      <p className="text-[11px] text-slate-600">Saved balances, updated hourly. Stopped or switched-off providers aren't contacted.</p>
      {note && <p role="status" className="mt-1 text-[11px] text-slate-700">{note}</p>}
      <ul className="mt-2 divide-y divide-slate-100">
        {wallets.map((w) => (
          <li key={w.id}>
            <Link to={w.link} className="flex items-center gap-2.5 py-2 text-xs -mx-2 px-2 rounded-md hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500">
              <Wallet className={cn('w-4 h-4 shrink-0', w.low || w.stopped ? 'text-rose-700' : 'text-slate-500')} aria-hidden="true" />
              <span className="flex-1 min-w-0">
                <span className="block font-semibold text-slate-800 truncate">{w.name}</span>
                <span className="block text-[11px] text-slate-600">
                  {w.stopped ? 'Stopped · ' : w.idle ? 'Not in use · ' : ''}
                  {ago(w.checkedAt)}
                </span>
              </span>
              <span className={cn('font-bold tabular-nums text-right', w.low ? 'text-rose-700' : 'text-slate-900')}>
                {w.balance === null ? '—' : w.unit === 'ghs' ? ghs(w.balance) : `${w.balance.toLocaleString('en-US')} credits`}
                {w.low && <span className="block text-[10px] font-bold uppercase text-rose-700">Low</span>}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

const KIND_META: Record<ActivityItem['kind'], { icon: LucideIcon; tile: string; label: string }> = {
  sms: { icon: MessageSquare, tile: 'bg-blue-50 text-blue-700', label: 'SMS' },
  data: { icon: Wifi, tile: 'bg-orange-50 text-orange-700', label: 'Data' },
  checkers: { icon: GraduationCap, tile: 'bg-teal-50 text-teal-700', label: 'Checker' },
  topup: { icon: Wallet, tile: 'bg-slate-100 text-slate-700', label: 'Top-up' },
};

export function RecentActivity({ items }: { items: ActivityItem[] }) {
  return (
    <section aria-labelledby="recent-h" className="bg-white rounded-xl border border-slate-200/80 p-4 shadow-sm">
      <h2 id="recent-h" className="text-sm font-bold text-slate-900">Recent activity</h2>
      {items.length === 0 ? (
        <p className="mt-3 text-xs text-slate-600">Nothing yet.</p>
      ) : (
        <ul className="mt-2 divide-y divide-slate-100">
          {items.map((i) => {
            const m = KIND_META[i.kind];
            const Icon = m.icon;
            return (
              <li key={`${i.kind}:${i.id}`}>
                <Link to={i.link} className="flex items-center gap-2.5 py-2 text-xs -mx-2 px-2 rounded-md hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500">
                  <span className={cn('w-7 h-7 rounded-md flex items-center justify-center shrink-0', m.tile)}><Icon className="w-3.5 h-3.5" aria-hidden="true" /></span>
                  <span className="flex-1 min-w-0">
                    <span className="block font-semibold text-slate-800 truncate"><span className="sr-only">{m.label}: </span>{i.title}</span>
                    <span className="block text-[11px] text-slate-600 truncate">{i.detail} · {ago(i.at)}</span>
                  </span>
                  <span
                    className={cn(
                      'inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0',
                      i.status === 'ok' ? 'bg-emerald-50 text-emerald-800' : i.status === 'failed' ? 'bg-rose-50 text-rose-800' : 'bg-amber-50 text-amber-900',
                    )}
                  >
                    {i.status === 'pending' && <Clock className="w-3 h-3" aria-hidden="true" />}
                    {i.statusLabel}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
