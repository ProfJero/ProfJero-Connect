import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { GraduationCap, Loader2, MessageSquare, ShoppingBag, TrendingUp, Info } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { cn } from '../../lib/utils';

/** Shape of GET /admin/reports/profit (see apps/api/src/services/profitReport.ts). */
export interface ProfitReport {
  days: number;
  /** 'month' for a calendar year (series dates are YYYY-MM). Older APIs omit it. */
  granularity?: 'day' | 'month';
  from: string;
  to: string;
  fees: { serviceChargePercent: number; gatewayFeePercent: number; providerDepositFeePercent: number };
  sms: {
    payments: number;
    unitsSold: number;
    priceGhs: number;
    serviceChargeGhs: number;
    chargedGhs: number;
    gatewayFeeGhs: number;
    netReceivedGhs: number;
    unitsSent: number;
    messagesSent: number;
    messagesFailed: number;
    costPerUnitGhs: number | null;
    providerCostGhs: number | null;
    profitGhs: number | null;
    avgNetPricePerUnitGhs: number | null;
    unitsInWallets: number;
    byProject: Array<{ projectId: string; name: string; netReceivedGhs: number; unitsSent: number; providerCostGhs: number | null; profitGhs: number | null }>;
  };
  data: {
    orders: number;
    delivered: number;
    pending: number;
    refunded: number;
    held?: number;
    replaced?: number;
    salesGhs: number;
    serviceChargeGhs: number;
    chargedGhs: number;
    gatewayFeeGhs: number;
    providerCostGhs: number;
    depositFeeGhs: number;
    refundLossGhs: number;
    profitGhs: number;
    byNetwork: Array<{ network: string; delivered: number; salesGhs: number; profitGhs: number }>;
    topBundles: Array<{ label: string; delivered: number; salesGhs: number; profitGhs: number }>;
    guestShare: number;
  };
  /** Older API versions don't send this. */
  checkers?: {
    orders: number; delivered: number; held: number; refunded: number;
    salesGhs: number; serviceChargeGhs: number; chargedGhs: number; gatewayFeeGhs: number; supplierCostGhs: number; refundLossGhs: number; profitGhs: number;
    byExam: Array<{ exam: string; delivered: number; salesGhs: number; profitGhs: number }>;
  };
  overall: { revenueGhs: number; netReceivedGhs: number; costsGhs: number | null; profitGhs: number | null; smsShare: number | null; dataShare: number | null; checkersShare?: number | null };
  series: Array<{ date: string; smsRevenueGhs: number; smsProfitGhs: number; dataRevenueGhs: number; dataProfitGhs: number; checkersRevenueGhs?: number; checkersProfitGhs?: number }>;
  topCustomers?: Array<{ projectId: string; name: string; smsGhs: number; dataGhs: number; checkersGhs: number; totalGhs: number; orders: number }>;
  truncated: boolean;
}

const ghs = (n: number) => `GH₵${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const num = (n: number) => n.toLocaleString('en-US');
const SMS_COLOR = '#1976d2';
const DATA_COLOR = '#059669';

function Loading() {
  return (
    <div className="bg-white rounded-xl border border-slate-200/80 p-10 flex justify-center">
      <Loader2 className="w-6 h-6 animate-spin text-slate-500" />
    </div>
  );
}

function Card({ title, icon: Icon, children, className }: { title: string; icon?: typeof TrendingUp; children: ReactNode; className?: string }) {
  return (
    <section className={cn('bg-white rounded-xl border border-slate-200/80 shadow-xs p-5', className)}>
      <h2 className="flex items-center gap-2 text-sm font-bold text-slate-900 mb-3">
        {Icon && <Icon className="w-4 h-4 text-[#1976d2]" strokeWidth={2} />} {title}
      </h2>
      {children}
    </section>
  );
}

function Kpi({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: 'good' | 'bad' }) {
  return (
    <div className="bg-white rounded-xl border border-slate-200/80 shadow-xs p-4">
      <div className="text-[11px] font-semibold text-slate-600">{label}</div>
      <div className={cn('mt-1 text-xl font-bold tabular-nums', tone === 'good' ? 'text-emerald-700' : tone === 'bad' ? 'text-rose-700' : 'text-slate-900')}>{value}</div>
      {hint && <div className="text-[11px] text-slate-600 mt-0.5">{hint}</div>}
    </div>
  );
}

/** A money waterfall: lines that add up to a result. */
function Breakdown({ rows, total }: { rows: Array<{ label: string; value: number | null; sign: '+' | '−'; note?: string }>; total: { label: string; value: number | null } }) {
  return (
    <dl className="text-xs">
      {rows.map((r) => (
        <div key={r.label} className="flex items-baseline justify-between gap-3 py-1.5 border-b border-slate-100">
          <dt className="text-slate-700">
            {r.label}
            {r.note && <span className="block text-[11px] text-slate-500">{r.note}</span>}
          </dt>
          <dd className={cn('tabular-nums font-medium whitespace-nowrap', r.sign === '−' ? 'text-rose-700' : 'text-slate-900')}>
            {r.value === null ? '—' : `${r.sign === '−' ? '− ' : ''}${ghs(r.value)}`}
          </dd>
        </div>
      ))}
      <div className="flex items-baseline justify-between gap-3 pt-2">
        <dt className="font-bold text-slate-900">{total.label}</dt>
        <dd className={cn('tabular-nums font-bold text-base', total.value === null ? 'text-slate-500' : total.value >= 0 ? 'text-emerald-700' : 'text-rose-700')}>
          {total.value === null ? '—' : ghs(total.value)}
        </dd>
      </div>
    </dl>
  );
}

const shortDay = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
export const shortMonth = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' });

function ProfitChart({ report, show }: { report: ProfitReport; show: 'both' | 'sms' | 'data' }) {
  // A year comes by month; weekly buckets past 31 days keep daily bars readable.
  const monthly = report.granularity === 'month';
  const weekly = !monthly && report.days > 31;
  const rows: Array<{ label: string; sms: number; data: number }> = [];
  for (let i = 0; i < report.series.length; i += weekly ? 7 : 1) {
    const chunk = report.series.slice(i, i + (weekly ? 7 : 1));
    rows.push({
      label: monthly ? shortMonth(chunk[0].date) : weekly ? `wk of ${shortDay(chunk[0].date)}` : shortDay(chunk[0].date),
      sms: Math.round(chunk.reduce((s, r) => s + r.smsProfitGhs, 0) * 100) / 100,
      data: Math.round(chunk.reduce((s, r) => s + r.dataProfitGhs, 0) * 100) / 100,
    });
  }
  const label = `Profit per ${monthly ? 'month' : weekly ? 'week' : 'day'}`;
  return (
    <div className="h-64" role="img" aria-label={`${label}: SMS ${ghs(report.sms.profitGhs ?? 0)}, data ${ghs(report.data.profitGhs)} in total`}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={rows} margin={{ top: 5, right: 5, left: -10, bottom: 0 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
          <XAxis dataKey="label" tick={{ fontSize: 10, fill: '#475569' }} interval={monthly ? 0 : 'preserveStartEnd'} />
          <YAxis tick={{ fontSize: 10, fill: '#475569' }} />
          <Tooltip formatter={(v) => ghs(Number(v))} />
          <Legend wrapperStyle={{ fontSize: 11 }} />
          {show !== 'data' && <Bar dataKey="sms" name="SMS profit" fill={SMS_COLOR} />}
          {show !== 'sms' && <Bar dataKey="data" name="Data profit" fill={DATA_COLOR} />}
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

function CostNotice({ report }: { report: ProfitReport }) {
  if (report.sms.costPerUnitGhs !== null) return null;
  return (
    <div role="status" className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-900">
      <Info className="w-4 h-4 shrink-0" />
      <span>
        SMS profit needs the provider's cost per SMS unit. Set it on{' '}
        <Link to="/providers" className="font-semibold underline">Providers</Link> (SMS provider → Cost per unit).
      </span>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────

export function OverviewReport({ report, loading }: { report: ProfitReport | null; loading: boolean }) {
  if (!report) return loading ? <Loading /> : null;
  const { overall, sms, data } = report;
  return (
    <div className="space-y-5">
      <CostNotice report={report} />
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <Kpi label="Total profit (all services)" value={overall.profitGhs !== null ? ghs(overall.profitGhs) : '—'} tone={overall.profitGhs === null ? undefined : overall.profitGhs >= 0 ? 'good' : 'bad'} hint="after gateway, provider and top-up fees" />
        <Kpi label="SMS profit" value={sms.profitGhs !== null ? ghs(sms.profitGhs) : '—'} tone={sms.profitGhs === null ? undefined : sms.profitGhs >= 0 ? 'good' : 'bad'} hint={overall.smsShare !== null ? `${overall.smsShare}% of profit` : undefined} />
        <Kpi label="Data bundle profit" value={ghs(data.profitGhs)} tone={data.profitGhs >= 0 ? 'good' : 'bad'} hint={overall.dataShare !== null ? `${overall.dataShare}% of profit` : undefined} />
        <Kpi label="Sales (prices customers saw)" value={ghs(overall.revenueGhs)} hint={`SMS ${ghs(sms.priceGhs)} · Data ${ghs(data.salesGhs)}${report.checkers ? ` · Checkers ${ghs(report.checkers.salesGhs)}` : ''}`} />
      </div>

      <Card title="Profit over time" icon={TrendingUp}>
        <ProfitChart report={report} show="both" />
      </Card>

      <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-4 gap-5">
        <Card title="SMS" icon={MessageSquare}>
          <Breakdown
            rows={[
              { label: 'Money in (after gateway fee)', value: sms.netReceivedGhs, sign: '+' },
              { label: 'Provider cost of SMS sent', value: sms.providerCostGhs, sign: '−' },
            ]}
            total={{ label: 'SMS profit', value: sms.profitGhs }}
          />
          <Link to="/reports?tab=sms" className="mt-3 inline-block text-[11px] font-semibold text-[#1565c0] hover:underline">SMS report →</Link>
        </Card>
        <Card title="Data bundles" icon={ShoppingBag}>
          <Breakdown
            rows={[
              { label: 'Money in (after gateway fee)', value: data.chargedGhs - data.gatewayFeeGhs, sign: '+' },
              { label: 'Provider cost incl. top-up fee', value: data.providerCostGhs + data.depositFeeGhs, sign: '−' },
              { label: 'Fees lost on refunds', value: data.refundLossGhs, sign: '−' },
            ]}
            total={{ label: 'Data profit', value: data.profitGhs }}
          />
          <Link to="/reports?tab=data" className="mt-3 inline-block text-[11px] font-semibold text-[#1565c0] hover:underline">Data bundle report →</Link>
        </Card>
        {report.checkers && (
          <Card title="Results checkers" icon={GraduationCap}>
            <Breakdown
              rows={[
                { label: 'Money in (after gateway fee)', value: report.checkers.chargedGhs - report.checkers.gatewayFeeGhs, sign: '+' },
                { label: 'iDataGH cost', value: report.checkers.supplierCostGhs, sign: '−' },
                { label: 'Fees lost on refunds', value: report.checkers.refundLossGhs, sign: '−' },
              ]}
              total={{ label: 'Checker profit', value: report.checkers.profitGhs }}
            />
            <p className="mt-2 text-[11px] text-slate-600">{overall.checkersShare != null ? `${overall.checkersShare}% of profit · ` : ''}<Link to="/reports?tab=checkers" className="font-semibold text-[#1565c0] hover:underline">Checkers report →</Link></p>
          </Card>
        )}
        <Card title="Whole platform" icon={TrendingUp}>
          <Breakdown
            rows={[
              { label: 'Money received (after gateway fees)', value: overall.netReceivedGhs, sign: '+' },
              { label: 'All provider costs and fees', value: overall.costsGhs, sign: '−' },
            ]}
            total={{ label: 'Total profit', value: overall.profitGhs }}
          />
          <p className="mt-3 text-[11px] text-slate-600">
            Fees used: {report.fees.serviceChargePercent}% service charge, {report.fees.gatewayFeePercent}% gateway, {report.fees.providerDepositFeePercent}% data provider top-up.{' '}
            <Link to="/settings" className="font-semibold text-[#1565c0] hover:underline">Change</Link>
          </p>
        </Card>
      </div>
      {report.truncated && <p className="text-[11px] text-amber-800">Very busy period: only the first 5,000 records of each kind were counted. Choose a shorter period for exact totals.</p>}
    </div>
  );
}

export function SmsProfitReport({ report, loading }: { report: ProfitReport | null; loading: boolean }) {
  if (!report) return loading ? <Loading /> : null;
  const { sms } = report;
  const marginPerUnit = sms.avgNetPricePerUnitGhs !== null && sms.costPerUnitGhs !== null ? sms.avgNetPricePerUnitGhs - sms.costPerUnitGhs : null;
  return (
    <div className="space-y-5">
      <CostNotice report={report} />
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <Kpi label="SMS profit" value={sms.profitGhs !== null ? ghs(sms.profitGhs) : '—'} tone={sms.profitGhs === null ? undefined : sms.profitGhs >= 0 ? 'good' : 'bad'} hint="cash basis, this period" />
        <Kpi label="Top-ups sold" value={ghs(sms.priceGhs)} hint={`${num(sms.payments)} payment${sms.payments === 1 ? '' : 's'} · ${num(sms.unitsSold)} units`} />
        <Kpi label="SMS units sent" value={num(sms.unitsSent)} hint={`${num(sms.messagesSent)} accepted · ${num(sms.messagesFailed)} failed`} />
        <Kpi label="Margin per unit" value={marginPerUnit !== null ? `GH₵${marginPerUnit.toFixed(4)}` : '—'} hint={sms.costPerUnitGhs !== null ? `cost GH₵${sms.costPerUnitGhs.toFixed(4)} per unit` : 'set the provider cost'} tone={marginPerUnit === null ? undefined : marginPerUnit >= 0 ? 'good' : 'bad'} />
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-5 gap-5">
        <Card title="How SMS profit is worked out" icon={MessageSquare} className="lg:col-span-2">
          <Breakdown
            rows={[
              { label: 'Top-ups (prices customers saw)', value: sms.priceGhs, sign: '+' },
              { label: 'Service charge', value: sms.serviceChargeGhs, sign: '+', note: 'added on the payment page only' },
              { label: 'Payment gateway fee', value: sms.gatewayFeeGhs, sign: '−' },
              { label: 'Provider cost of SMS sent', value: sms.providerCostGhs, sign: '−', note: `${num(sms.unitsSent)} units × provider cost per unit` },
            ]}
            total={{ label: 'SMS profit', value: sms.profitGhs }}
          />
          <p className="mt-3 text-[11px] text-slate-600">
            Cash basis: money taken this period minus the cost of messages sent this period. {num(sms.unitsInWallets)} units are still in customer wallets
            {sms.costPerUnitGhs !== null && ` (provider cost if all are used: ${ghs(sms.unitsInWallets * sms.costPerUnitGhs)})`}.
          </p>
        </Card>
        <Card title="SMS profit over time" icon={TrendingUp} className="lg:col-span-3">
          <ProfitChart report={report} show="sms" />
        </Card>
      </div>
      <Card title="SMS by customer" icon={MessageSquare}>
        {sms.byProject.length === 0 ? (
          <p className="text-xs text-slate-600">No SMS sales or sends in this period.</p>
        ) : (
          <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="SMS by customer">
            <table className="w-full text-xs">
              <thead className="text-left text-slate-700 border-b border-slate-200">
                <tr>
                  <th scope="col" className="py-2 pr-3 font-semibold">Customer</th>
                  <th scope="col" className="py-2 px-3 font-semibold text-right">Money in</th>
                  <th scope="col" className="py-2 px-3 font-semibold text-right">Units sent</th>
                  <th scope="col" className="py-2 px-3 font-semibold text-right">Provider cost</th>
                  <th scope="col" className="py-2 pl-3 font-semibold text-right">Profit</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {sms.byProject.map((p) => (
                  <tr key={p.projectId}>
                    <td className="py-2 pr-3"><Link to={`/projects/${p.projectId}`} className="font-medium text-[#1565c0] hover:underline">{p.name}</Link></td>
                    <td className="py-2 px-3 text-right tabular-nums">{ghs(p.netReceivedGhs)}</td>
                    <td className="py-2 px-3 text-right tabular-nums">{num(p.unitsSent)}</td>
                    <td className="py-2 px-3 text-right tabular-nums">{p.providerCostGhs !== null ? ghs(p.providerCostGhs) : '—'}</td>
                    <td className={cn('py-2 pl-3 text-right tabular-nums font-semibold', p.profitGhs === null ? 'text-slate-500' : p.profitGhs >= 0 ? 'text-emerald-700' : 'text-rose-700')}>{p.profitGhs !== null ? ghs(p.profitGhs) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <h2 className="text-sm font-bold text-slate-900 pt-2">SMS activity</h2>
    </div>
  );
}

export function DataProfitReport({ report, loading }: { report: ProfitReport | null; loading: boolean }) {
  if (!report) return loading ? <Loading /> : null;
  const { data } = report;
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <Kpi label="Data bundle profit" value={ghs(data.profitGhs)} tone={data.profitGhs >= 0 ? 'good' : 'bad'} hint="after all fees" />
        <Kpi label="Bundle sales" value={ghs(data.salesGhs)} hint={`${num(data.delivered)} delivered`} />
        <Kpi label="Orders" value={num(data.orders)} hint={`${num(data.pending)} pending · ${num(data.refunded)} refunded`} />
        <Kpi label="Profit per bundle" value={data.delivered > 0 ? ghs(data.profitGhs / data.delivered) : '—'} hint={`${data.guestShare}% bought without an account`} />
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-5 gap-5">
        <Card title="How data profit is worked out" icon={ShoppingBag} className="lg:col-span-2">
          <Breakdown
            rows={[
              { label: 'Bundle sales (prices customers saw)', value: data.salesGhs, sign: '+' },
              { label: 'Service charge', value: data.serviceChargeGhs, sign: '+', note: 'added on the payment page only' },
              { label: 'Payment gateway fee', value: data.gatewayFeeGhs, sign: '−' },
              { label: 'Provider API price', value: data.providerCostGhs, sign: '−' },
              { label: 'Provider wallet top-up fee', value: data.depositFeeGhs, sign: '−' },
              { label: 'Gateway fees lost on refunds', value: data.refundLossGhs, sign: '−', note: `${num(data.refunded)} refunded order${data.refunded === 1 ? '' : 's'}` },
            ]}
            total={{ label: 'Data profit', value: data.profitGhs }}
          />
        </Card>
        <Card title="Data profit over time" icon={TrendingUp} className="lg:col-span-3">
          <ProfitChart report={report} show="data" />
        </Card>
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <Card title="By network" icon={ShoppingBag}>
          <SimpleTable
            label="Data by network"
            empty="No delivered bundles in this period."
            cols={['Network', 'Delivered', 'Sales', 'Profit']}
            rows={data.byNetwork.map((n) => [n.network, num(n.delivered), ghs(n.salesGhs), ghs(n.profitGhs)])}
          />
        </Card>
        <Card title="Top bundles" icon={ShoppingBag}>
          <SimpleTable
            label="Top bundles"
            empty="No delivered bundles in this period."
            cols={['Bundle', 'Delivered', 'Sales', 'Profit']}
            rows={data.topBundles.map((b) => [b.label, num(b.delivered), ghs(b.salesGhs), ghs(b.profitGhs)])}
          />
        </Card>
      </div>
      <p className="text-[11px] text-slate-600">
        Fees used: {report.fees.serviceChargePercent}% service charge, {report.fees.gatewayFeePercent}% gateway, {report.fees.providerDepositFeePercent}% provider top-up.{' '}
        <Link to="/providers/data/orders" className="font-semibold text-[#1565c0] hover:underline">Data orders</Link>
      </p>
    </div>
  );
}

function SimpleTable({ label, cols, rows, empty }: { label: string; cols: string[]; rows: string[][]; empty: string }) {
  if (rows.length === 0) return <p className="text-xs text-slate-600">{empty}</p>;
  return (
    <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={label}>
      <table className="w-full text-xs">
        <thead className="text-left text-slate-700 border-b border-slate-200">
          <tr>{cols.map((c, i) => <th key={c} scope="col" className={cn('py-2 font-semibold', i > 0 && 'text-right px-2')}>{c}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map((r) => (
            <tr key={r[0]}>{r.map((v, i) => <td key={i} className={cn('py-2', i > 0 ? 'text-right px-2 tabular-nums' : 'font-medium text-slate-900')}>{v}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function CheckersProfitReport({ report, loading }: { report: ProfitReport | null; loading: boolean }) {
  if (!report) return loading ? <Loading /> : null;
  const c = report.checkers;
  if (!c) return <p className="text-sm text-slate-600">The API hasn't been updated yet. This report appears after the next deploy.</p>;
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <Kpi label="Checker profit" value={ghs(c.profitGhs)} tone={c.profitGhs >= 0 ? 'good' : 'bad'} hint="after gateway fee and iDataGH cost" />
        <Kpi label="Checker sales" value={ghs(c.salesGhs)} hint={`${num(c.delivered)} delivered`} />
        <Kpi label="Paid orders" value={num(c.orders)} hint={`${num(c.held)} not delivered yet · ${num(c.refunded)} refunded`} />
        <Kpi label="Profit per checker" value={c.delivered > 0 ? ghs(c.profitGhs / c.delivered) : '—'} />
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <Card title="How checker profit is worked out" icon={GraduationCap}>
          <Breakdown
            rows={[
              { label: 'Checker sales (prices customers saw)', value: c.salesGhs, sign: '+' },
              { label: 'Service charge', value: c.serviceChargeGhs, sign: '+', note: 'added on the payment page only' },
              { label: 'Payment gateway fee', value: c.gatewayFeeGhs, sign: '−' },
              { label: 'iDataGH cost', value: c.supplierCostGhs, sign: '−', note: 'what iDataGH actually charged' },
              { label: 'Gateway fees lost on refunds', value: c.refundLossGhs, sign: '−', note: `${num(c.refunded)} refunded order${c.refunded === 1 ? '' : 's'}` },
            ]}
            total={{ label: 'Checker profit', value: c.profitGhs }}
          />
          <p className="mt-3 text-[11px] text-slate-600">iDataGH's own wallet top-up fee isn't included. Tell us if they charge one.</p>
        </Card>
        <Card title="By exam" icon={GraduationCap}>
          <SimpleTable
            label="Checkers by exam"
            empty="No checkers delivered in this period."
            cols={['Exam', 'Delivered', 'Sales', 'Profit']}
            rows={c.byExam.map((e) => [e.exam, num(e.delivered), ghs(e.salesGhs), ghs(e.profitGhs)])}
          />
          <Link to="/checkers" className="mt-3 inline-block text-[11px] font-semibold text-[#1565c0] hover:underline">Checker orders →</Link>
        </Card>
      </div>
    </div>
  );
}
