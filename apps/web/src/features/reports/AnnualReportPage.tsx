import { useResume } from '../../lib/activity';
import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { AlertCircle, ArrowLeft, Download, Info, Loader2, Printer, RefreshCw, Trophy } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { useApi } from '../../lib/useApi';
import { useAuth } from '../../lib/auth';
import { cn } from '../../lib/utils';
import { shortMonth, type ProfitReport } from '../../components/reports/ProfitReports';

/** Shape of GET /admin/reports/annual (see apps/api/src/services/annualReport.ts). */
interface MonthSummary {
  month: string;
  salesGhs: number;
  profitGhs: number | null;
  sms: { salesGhs: number; profitGhs: number | null; payments: number; sent: number; failed: number; successRate: number | null };
  data: { salesGhs: number; profitGhs: number; orders: number; delivered: number; refunded: number; replaced: number; successRate: number | null };
  checkers: { salesGhs: number; profitGhs: number; orders: number; delivered: number; refunded: number; successRate: number | null };
}
interface AnnualReport {
  year: number;
  years: number[];
  current: boolean;
  report: ProfitReport & { data: ProfitReport['data'] & { replaced: number; held: number } };
  months: MonthSummary[];
  bestMonth: { month: string; by: 'profit' | 'sales'; valueGhs: number } | null;
  storedMonths: number;
}

const ghs = (n: number) => `GH₵${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const num = (n: number) => n.toLocaleString('en-US');
const pct = (r: number | null) => (r === null ? '—' : `${Math.round(r * 1000) / 10}%`);
const longMonth = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', timeZone: 'UTC' });
const rate = (ok: number, bad: number) => (ok + bad > 0 ? ok / (ok + bad) : null);

// Same colours as the dashboard's chart by service.
const SERVICES = [
  { key: 'sms', name: 'Bulk SMS', color: '#257de0' },
  { key: 'data', name: 'Data bundles', color: '#f47230' },
  { key: 'checkers', name: 'Results checkers', color: '#00b894' },
] as const;

/** Spreadsheet download (opens in Excel): months, the year's totals, then top customers. */
function toCsv(a: AnnualReport): string {
  const cell = (v: string | number | null) => {
    const s = v === null ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const line = (cells: Array<string | number | null>) => cells.map(cell).join(',');
  const r = a.report;
  const head = ['Month', 'SMS sales (GHS)', 'SMS profit (GHS)', 'SMS top-ups', 'SMS sent', 'SMS failed', 'Data sales (GHS)', 'Data profit (GHS)', 'Data orders', 'Data delivered', 'Data refunded', 'Data replaced manually', 'Checker sales (GHS)', 'Checker profit (GHS)', 'Checker orders', 'Checkers delivered', 'Checkers refunded', 'Total sales (GHS)', 'Total profit (GHS)'];
  const rows = a.months.map((m) => [
    longMonth(m.month), m.sms.salesGhs, m.sms.profitGhs, m.sms.payments, m.sms.sent, m.sms.failed,
    m.data.salesGhs, m.data.profitGhs, m.data.orders, m.data.delivered, m.data.refunded, m.data.replaced,
    m.checkers.salesGhs, m.checkers.profitGhs, m.checkers.orders, m.checkers.delivered, m.checkers.refunded,
    m.salesGhs, m.profitGhs,
  ]);
  const checkers = r.checkers;
  const total = [
    `Total ${a.year}`, r.sms.priceGhs, r.sms.profitGhs, r.sms.payments, r.sms.messagesSent, r.sms.messagesFailed,
    r.data.salesGhs, r.data.profitGhs, r.data.orders, r.data.delivered, r.data.refunded, r.data.replaced ?? 0,
    checkers?.salesGhs ?? 0, checkers?.profitGhs ?? 0, checkers?.orders ?? 0, checkers?.delivered ?? 0, checkers?.refunded ?? 0,
    r.overall.revenueGhs, r.overall.profitGhs,
  ];
  const out = [
    line([`ProfJero Connect annual report ${a.year}${a.current ? ' (so far)' : ''}`]),
    line([`Ghana time. Sales are prices paid, before the payment service charge. Generated ${new Date().toISOString().slice(0, 10)}.`]),
    '',
    line(head),
    ...rows.map(line),
    line(total),
    '',
    line(['Top customers', 'SMS (GHS)', 'Data (GHS)', 'Checkers (GHS)', 'Total (GHS)', 'Orders']),
    ...(r.topCustomers ?? []).map((c) => line([c.name, c.smsGhs, c.dataGhs, c.checkersGhs, c.totalGhs, c.orders])),
  ];
  // The byte-order mark makes Excel read GH₵ and names correctly.
  return `\uFEFF${out.join('\r\n')}\r\n`;
}

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Kpi({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: 'good' | 'bad' }) {
  return (
    <div data-print-avoid-break className="bg-white rounded-xl border border-slate-200 shadow-xs p-4">
      <div className="text-[11px] font-semibold text-slate-600">{label}</div>
      <div className={cn('mt-1 text-xl font-bold tabular-nums', tone === 'good' ? 'text-emerald-700' : tone === 'bad' ? 'text-rose-700' : 'text-slate-900')}>{value}</div>
      {hint && <div className="text-[11px] text-slate-600 mt-0.5">{hint}</div>}
    </div>
  );
}

function ServiceCard({ name, color, sales, profit, orders, ok, bad, extra, soon }: { name: string; color: string; sales: number; profit: number | null; orders: number; ok: number; bad: number; extra?: string; soon?: boolean }) {
  return (
    <section data-print-avoid-break className="bg-white rounded-xl border border-slate-200 shadow-xs p-4">
      <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
        <span className="w-2.5 h-2.5 rounded-sm" style={{ background: color }} aria-hidden="true" /> {name}
        {soon && <span className="ml-auto text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">Coming later</span>}
      </h3>
      {soon ? (
        <p className="mt-2 text-xs text-slate-600">Airtime will appear here once it's on sale.</p>
      ) : (
        <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
          <div><dt className="text-slate-600">Sales</dt><dd className="font-bold tabular-nums text-slate-900">{ghs(sales)}</dd></div>
          <div><dt className="text-slate-600">Profit</dt><dd className={cn('font-bold tabular-nums', profit === null ? 'text-slate-500' : profit >= 0 ? 'text-emerald-700' : 'text-rose-700')}>{profit === null ? '—' : ghs(profit)}</dd></div>
          <div><dt className="text-slate-600">Orders</dt><dd className="font-semibold tabular-nums text-slate-900">{num(orders)}</dd></div>
          <div><dt className="text-slate-600">Success rate</dt><dd className="font-semibold tabular-nums text-slate-900">{pct(rate(ok, bad))}</dd></div>
        </dl>
      )}
      {extra && !soon && <p className="mt-2 text-[11px] text-slate-600">{extra}</p>}
    </section>
  );
}

/**
 * The annual report: one calendar year (1 January to 31 December, Ghana
 * time), every service by month, best month and top customers. Download
 * as a spreadsheet (CSV, opens in Excel) or save as PDF from the print
 * dialog.
 */
export function AnnualReportPage() {
  const [params, setParams] = useSearchParams();
  const thisYear = new Date().getUTCFullYear();
  const year = Number(params.get('year')) || thisYear;
  const [refreshKey, setRefreshKey] = useState(0);
  const { user } = useAuth();
  const canSee = ['super_admin', 'admin', 'finance'].includes(user?.role ?? '');
  const canRefresh = ['super_admin', 'admin'].includes(user?.role ?? '');
  const api = useApi<AnnualReport>(canSee ? `/admin/reports/annual?year=${year}${refreshKey ? `&refresh=1&k=${refreshKey}` : ''}` : null);
  // Back after being away (tab hidden or idle 10 minutes): refresh once.
  useResume(api.reload);
  const a = api.data;
  const r = a?.report;

  const chart = useMemo(
    () => (a?.months ?? []).map((m) => ({ month: shortMonth(m.month), sms: m.sms.salesGhs, data: m.data.salesGhs, checkers: m.checkers.salesGhs })),
    [a],
  );
  const smsCostKnown = r ? r.sms.costPerUnitGhs !== null : true;

  if (!canSee) {
    return (
      <main className="p-4 sm:p-6 lg:p-7 flex-1">
        <div role="status" className="p-4 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-700">The annual report is available to super admins, admins and finance.</div>
      </main>
    );
  }

  return (
    <main className="p-4 sm:p-6 lg:p-7 space-y-5 flex-1">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <Link to="/reports" data-print-hide className="inline-flex items-center gap-1 text-xs font-semibold text-[#1565c0] hover:underline"><ArrowLeft className="w-3.5 h-3.5" /> Reports</Link>
          <h1 className="mt-1 text-xl font-bold text-slate-900 tracking-tight">Annual report {year}</h1>
          <p className="text-xs text-slate-600 mt-0.5">
            {a?.current ? `1 January to today, Ghana time. Updates as the year goes on.` : `1 January to 31 December ${year}, Ghana time.`} Sales are prices paid, before the payment service charge.
          </p>
        </div>
        <div data-print-hide className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Year"
            value={year}
            onChange={(e) => { setRefreshKey(0); setParams({ year: e.target.value }, { replace: true }); }}
            className="h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-semibold text-slate-800 shadow-xs"
          >
            {(a?.years ?? [year]).map((y) => <option key={y} value={y}>{y === thisYear ? `${y} (this year)` : y}</option>)}
          </select>
          <button type="button" disabled={!a} onClick={() => a && download(`profjero-connect-annual-report-${a.year}.csv`, toCsv(a))} className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-800 shadow-xs hover:bg-slate-50 disabled:opacity-50">
            <Download className="w-3.5 h-3.5" /> Excel (CSV)
          </button>
          <button type="button" disabled={!a} onClick={() => window.print()} className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg bg-[#1976d2] text-white text-xs font-semibold shadow-xs hover:bg-[#1565c0] disabled:opacity-50">
            <Printer className="w-3.5 h-3.5" /> PDF
          </button>
          {canRefresh && a && !a.current && (
            <button type="button" onClick={() => setRefreshKey(Date.now())} title="Work this year's figures out again from the orders" className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 shadow-xs hover:bg-slate-50">
              <RefreshCw className={cn('w-3.5 h-3.5', api.loading && 'animate-spin')} /> Recalculate
            </button>
          )}
        </div>
      </div>

      {api.error && !a && (
        <div className="flex items-start gap-2.5 p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-xs">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <div className="flex-1">Could not load the annual report: {api.error.message}</div>
          <button type="button" onClick={api.reload} className="text-[11px] font-semibold underline shrink-0">Retry</button>
        </div>
      )}
      {!a && !api.error && (
        <div className="bg-white rounded-xl border border-slate-200 p-10 flex justify-center"><Loader2 className="w-6 h-6 animate-spin text-slate-500" /></div>
      )}

      {a && r && (
        <>
          {!smsCostKnown && (
            <div role="status" className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-900">
              <Info className="w-4 h-4 shrink-0" />
              <span>SMS profit needs the provider's cost per SMS unit (Providers → SMS provider → Cost per unit), so total profit shows "—". The best month is picked by sales.</span>
            </div>
          )}
          {r.truncated && (
            <div role="status" className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-900">Some months had more records than one report reads at once, so their figures may be incomplete.</div>
          )}

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Kpi label="Total sales" value={ghs(r.overall.revenueGhs)} hint="All services" />
            <Kpi label="Total profit" value={r.overall.profitGhs === null ? '—' : ghs(r.overall.profitGhs)} tone={r.overall.profitGhs === null ? undefined : r.overall.profitGhs >= 0 ? 'good' : 'bad'} hint="After payment, provider and top-up fees" />
            <Kpi label="Orders" value={num(r.sms.payments + r.data.orders + (r.checkers?.orders ?? 0))} hint={`${num(r.sms.payments)} SMS top-ups · ${num(r.data.orders)} data · ${num(r.checkers?.orders ?? 0)} checkers`} />
            <div data-print-avoid-break className="bg-white rounded-xl border border-slate-200 shadow-xs p-4">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-600"><Trophy className="w-3.5 h-3.5 text-amber-600" /> Best month</div>
              <div className="mt-1 text-xl font-bold text-slate-900">{a.bestMonth ? longMonth(a.bestMonth.month) : '—'}</div>
              <div className="text-[11px] text-slate-600 mt-0.5">{a.bestMonth ? `${ghs(a.bestMonth.valueGhs)} ${a.bestMonth.by === 'profit' ? 'profit' : 'in sales'}` : 'No sales yet'}</div>
            </div>
          </div>

          <div className="grid sm:grid-cols-2 xl:grid-cols-4 gap-3">
            <ServiceCard name="Bulk SMS" color={SERVICES[0].color} sales={r.sms.priceGhs} profit={r.sms.profitGhs} orders={r.sms.payments} ok={r.sms.messagesSent} bad={r.sms.messagesFailed} extra={`${num(r.sms.messagesSent)} messages accepted · ${num(r.sms.messagesFailed)} failed (units returned)`} />
            <ServiceCard name="Data bundles" color={SERVICES[1].color} sales={r.data.salesGhs} profit={r.data.profitGhs} orders={r.data.orders} ok={r.data.delivered} bad={r.data.refunded} extra={`${num(r.data.refunded)} refunded · ${num(r.data.replaced ?? 0)} replaced manually`} />
            <ServiceCard name="Results checkers" color={SERVICES[2].color} sales={r.checkers?.salesGhs ?? 0} profit={r.checkers?.profitGhs ?? 0} orders={r.checkers?.orders ?? 0} ok={r.checkers?.delivered ?? 0} bad={r.checkers?.refunded ?? 0} extra={`${num(r.checkers?.refunded ?? 0)} refunded`} />
            <ServiceCard name="Airtime" color="#94a3b8" sales={0} profit={null} orders={0} ok={0} bad={0} soon />
          </div>

          <section data-print-avoid-break className="bg-white rounded-xl border border-slate-200 shadow-xs p-5">
            <h2 className="text-sm font-bold text-slate-900">Sales by month</h2>
            <p className="text-[11px] text-slate-600 mb-3">Each bar is one month, split by service. The table below has the same figures.</p>
            <div className="h-64" role="img" aria-label={`Sales by month in ${year}, by service. Total ${ghs(r.overall.revenueGhs)}.`}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={chart} margin={{ top: 5, right: 5, left: -6, bottom: 0 }}>
                  <CartesianGrid stroke="#e2e8f0" vertical={false} />
                  <XAxis dataKey="month" interval={0} tick={{ fontSize: 10, fill: '#475569' }} axisLine={false} tickLine={false} />
                  <YAxis tick={{ fontSize: 10, fill: '#475569' }} axisLine={false} tickLine={false} width={48} tickFormatter={(v: number) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : String(v))} />
                  <Tooltip formatter={(v) => ghs(Number(v))} cursor={{ fill: '#f1f5f9' }} contentStyle={{ fontSize: 12, borderRadius: 8, borderColor: '#e2e8f0' }} />
                  <Legend iconType="square" iconSize={10} wrapperStyle={{ fontSize: 11, color: '#334155' }} />
                  {SERVICES.map((s, i) => (
                    <Bar key={s.key} dataKey={s.key} name={s.name} stackId="sales" fill={s.color} stroke="#fff" strokeWidth={1} radius={i === SERVICES.length - 1 ? [4, 4, 0, 0] : 0} isAnimationActive={false} />
                  ))}
                </BarChart>
              </ResponsiveContainer>
            </div>
          </section>

          <section className="bg-white rounded-xl border border-slate-200 shadow-xs">
            <h2 className="px-5 pt-4 text-sm font-bold text-slate-900">Month by month</h2>
            <div className="overflow-x-auto p-3">
              <table className="w-full text-xs tabular-nums">
                <caption className="sr-only">Sales, profit, orders, success rate, refunds and replacements for each month of {year}</caption>
                <thead>
                  <tr className="text-left text-[11px] text-slate-600 border-b border-slate-200">
                    <th scope="col" className="py-2 px-2 font-semibold">Month</th>
                    <th scope="col" className="py-2 px-2 font-semibold text-right">SMS sales</th>
                    <th scope="col" className="py-2 px-2 font-semibold text-right">Data sales</th>
                    <th scope="col" className="py-2 px-2 font-semibold text-right">Checker sales</th>
                    <th scope="col" className="py-2 px-2 font-semibold text-right">Total sales</th>
                    <th scope="col" className="py-2 px-2 font-semibold text-right">Profit</th>
                    <th scope="col" className="py-2 px-2 font-semibold text-right">Orders</th>
                    <th scope="col" className="py-2 px-2 font-semibold text-right">Success</th>
                    <th scope="col" className="py-2 px-2 font-semibold text-right">Refunds</th>
                    <th scope="col" className="py-2 px-2 font-semibold text-right">Replaced</th>
                  </tr>
                </thead>
                <tbody>
                  {a.months.map((m) => {
                    const orders = m.sms.payments + m.data.orders + m.checkers.orders;
                    const ok = m.data.delivered + m.checkers.delivered;
                    const bad = m.data.refunded + m.checkers.refunded;
                    const best = a.bestMonth?.month === m.month;
                    const future = a.current && m.month > new Date().toISOString().slice(0, 7);
                    return (
                      <tr key={m.month} className={cn('border-b border-slate-100', best && 'bg-amber-50', future && 'text-slate-400')}>
                        <th scope="row" className="py-1.5 px-2 text-left font-semibold text-slate-900">{longMonth(m.month)}{best && <span className="ml-1.5 text-[10px] font-bold text-amber-800">Best</span>}</th>
                        <td className="py-1.5 px-2 text-right">{ghs(m.sms.salesGhs)}</td>
                        <td className="py-1.5 px-2 text-right">{ghs(m.data.salesGhs)}</td>
                        <td className="py-1.5 px-2 text-right">{ghs(m.checkers.salesGhs)}</td>
                        <td className="py-1.5 px-2 text-right font-semibold text-slate-900">{ghs(m.salesGhs)}</td>
                        <td className={cn('py-1.5 px-2 text-right font-semibold', m.profitGhs === null ? 'text-slate-500' : m.profitGhs >= 0 ? 'text-emerald-700' : 'text-rose-700')}>{m.profitGhs === null ? '—' : ghs(m.profitGhs)}</td>
                        <td className="py-1.5 px-2 text-right">{num(orders)}</td>
                        <td className="py-1.5 px-2 text-right">{pct(rate(ok, bad))}</td>
                        <td className="py-1.5 px-2 text-right">{num(bad)}</td>
                        <td className="py-1.5 px-2 text-right">{num(m.data.replaced)}</td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-slate-300 font-bold text-slate-900">
                    <th scope="row" className="py-2 px-2 text-left">Total</th>
                    <td className="py-2 px-2 text-right">{ghs(r.sms.priceGhs)}</td>
                    <td className="py-2 px-2 text-right">{ghs(r.data.salesGhs)}</td>
                    <td className="py-2 px-2 text-right">{ghs(r.checkers?.salesGhs ?? 0)}</td>
                    <td className="py-2 px-2 text-right">{ghs(r.overall.revenueGhs)}</td>
                    <td className="py-2 px-2 text-right">{r.overall.profitGhs === null ? '—' : ghs(r.overall.profitGhs)}</td>
                    <td className="py-2 px-2 text-right">{num(r.sms.payments + r.data.orders + (r.checkers?.orders ?? 0))}</td>
                    <td className="py-2 px-2 text-right">{pct(rate(r.data.delivered + (r.checkers?.delivered ?? 0), r.data.refunded + (r.checkers?.refunded ?? 0)))}</td>
                    <td className="py-2 px-2 text-right">{num(r.data.refunded + (r.checkers?.refunded ?? 0))}</td>
                    <td className="py-2 px-2 text-right">{num(r.data.replaced ?? 0)}</td>
                  </tr>
                </tfoot>
              </table>
              <p className="px-2 pt-2 text-[11px] text-slate-600">Success rate and refunds are for data bundles and results checkers. SMS delivery is shown in its card above. "Replaced" are data orders you delivered another way: they count as delivered, with no money refunded.</p>
            </div>
          </section>

          <section data-print-avoid-break className="bg-white rounded-xl border border-slate-200 shadow-xs">
            <h2 className="px-5 pt-4 text-sm font-bold text-slate-900">Top customers</h2>
            <div className="overflow-x-auto p-3">
              <table className="w-full text-xs tabular-nums">
                <caption className="sr-only">The ten biggest customers of {year} by amount spent</caption>
                <thead>
                  <tr className="text-left text-[11px] text-slate-600 border-b border-slate-200">
                    <th scope="col" className="py-2 px-2 font-semibold">Customer</th>
                    <th scope="col" className="py-2 px-2 font-semibold text-right">SMS</th>
                    <th scope="col" className="py-2 px-2 font-semibold text-right">Data</th>
                    <th scope="col" className="py-2 px-2 font-semibold text-right">Checkers</th>
                    <th scope="col" className="py-2 px-2 font-semibold text-right">Total</th>
                    <th scope="col" className="py-2 px-2 font-semibold text-right">Orders</th>
                  </tr>
                </thead>
                <tbody>
                  {(r.topCustomers ?? []).length === 0 && (
                    <tr><td colSpan={6} className="py-4 px-2 text-center text-slate-600">No sales in {year} yet.</td></tr>
                  )}
                  {(r.topCustomers ?? []).map((c, i) => (
                    <tr key={c.projectId} className="border-b border-slate-100">
                      <th scope="row" className="py-1.5 px-2 text-left font-semibold text-slate-900">
                        <span className="text-slate-500 mr-1.5">{i + 1}.</span>
                        {c.projectId === 'guest' ? c.name : <Link to={`/projects/${c.projectId}`} className="text-[#1565c0] hover:underline">{c.name}</Link>}
                      </th>
                      <td className="py-1.5 px-2 text-right">{ghs(c.smsGhs)}</td>
                      <td className="py-1.5 px-2 text-right">{ghs(c.dataGhs)}</td>
                      <td className="py-1.5 px-2 text-right">{ghs(c.checkersGhs)}</td>
                      <td className="py-1.5 px-2 text-right font-semibold text-slate-900">{ghs(c.totalGhs)}</td>
                      <td className="py-1.5 px-2 text-right">{num(c.orders)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <p className="text-[11px] text-slate-500">
            {a.current
              ? 'This month is read live. Past months are stored once they have closed and settled, so the report loads quickly.'
              : `${a.storedMonths} of 12 months are stored, so this report loads without re-reading every order.`}{' '}
            ProfJero Connect · generated {new Date().toLocaleString('en-GB', { timeZone: 'Africa/Accra' })} (Ghana time).
          </p>
        </>
      )}
    </main>
  );
}
