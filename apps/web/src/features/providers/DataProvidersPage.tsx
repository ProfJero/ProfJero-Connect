import { useMemo, useState, type FormEvent } from 'react';
import { usePaged } from '../../lib/usePaged';
import { TablePager } from '../../components/ui/TablePager';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowDown, ArrowUp, ArrowLeft, Loader2, PauseCircle, PlayCircle, RefreshCw, Save, Wallet } from 'lucide-react';
import { Card } from '../../components/ui/Card';
import { TableScroll } from '../../components/ui/TableScroll';
import { useApi } from '../../lib/useApi';
import { apiFetch } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { formatDateTime, timeAgo } from '../../lib/datetime';
import { cn } from '../../lib/utils';
import { ProviderHeader, ProvidersLayout, type PillTone } from './ProviderShell';

type ProviderId = 'elitedata' | 'ordermart' | 'dataplug';
interface ProviderCfg { enabled: boolean; lowBalanceGhs: number | null; maxPerMinute: number; depositFeePercent?: number | null }
interface RoutingSettings {
  mode: 'legacy' | 'priority' | 'smart';
  smartShadow: boolean;
  smartFailurePenaltyGhs: number;
  smartMinutePenaltyGhs: number;
  smartMinSamples: number;
  smartWindowDays: number;
  priority: ProviderId[];
  maxProvidersPerOrder: number;
  providers: Record<ProviderId, ProviderCfg>;
  dataplugMtnNetwork: 'mtn' | 'mtn_express';
  ordermartAirtelTigoNetwork: 'AIRTELTIGO' | 'AT_BIGTIME';
  reconcileWindowMin: number;
  priceSyncMinutes: number;
  providerRefundAlertHours: number;
  complaintWindowDays?: number;
  complaintAlertHours?: number;
  mtnNotApprovedPolicy: 'block' | 'allow_with_warning' | 'hold_until_approved' | 'dataplug_verification';
  approvalWaitHours: number;
  verificationAlertDays?: number;
  verificationCancelEnabled?: boolean;
  trialMaxPerHour?: number;
  trialMaxPerDay?: number;
  mtnPrecheck: boolean;
}
interface ProviderRow {
  id: ProviderId;
  name: string;
  configured: boolean;
  testMode: boolean;
  enabled: boolean;
  priority: number;
  lowBalanceGhs: number | null;
  maxPerMinute: number;
  usedThisMinute: number;
  trials?: { hour: number; day: number; maxPerHour: number; maxPerDay: number } | null;
  weeklyTarget?: { delivered: number | null; target: number; weekStart: string } | null;
  guard: { open: boolean; openReason: string | null; openedAt: string | null; consecutiveFailures: number };
  balance: number | null;
  balanceAt: string | null;
  lowBalance: boolean;
  packages: number;
  packagesSyncedAt: string | null;
  last24h: { orders: number; delivered: number; failed: number; successRate: number | null; typicalMinutes: number | null; p90Minutes: number | null };
  keyInfo?: { length?: number; last4?: string; spaces?: boolean; lineBreak?: boolean; bearerPrefix?: boolean; baseHost: string } | null;
  record?: { windowDays: number | null; computedAt: string | null; delivered: number; failed: number; successRate: number | null; typicalMinutes: number | null };
  status: 'no_key' | 'circuit_open' | 'off' | 'active';
}
interface Overview { routing: RoutingSettings; providers: ProviderRow[] }
interface CompareCell { provider: ProviderId; packageCode: string | null; source: string | null; override: string | null; costGhs: number | null; listCostGhs?: number | null; costSource?: 'observed' | 'list' | null; costSamples?: number; profitGhs: number | null; atOrAbovePrice: boolean }
interface CompareRow { bundleId: string; label: string; network: string; size: string; sellPriceGhs: number; onSale: boolean; providers: CompareCell[]; routerChoice: ProviderId | null }
interface Comparison { mode: string; rows: CompareRow[]; packages: Record<ProviderId, Array<{ code: string; network: string; sizeGb: number | null; sizeText: string | null; costGhs: number }>> }
interface RefundDue { id: string; orderId: string; provider: ProviderId; providerName: string; providerOrderId: string | null; owedGhs: number; failedAt: string | null; sentAt: string; overdue: boolean; failureCode: string | null }

const ghs = (n: number | null | undefined) => (n == null ? '—' : `GH₵${n.toFixed(2)}`);
const STATUS: Record<ProviderRow['status'], { label: string; cls: string }> = {
  active: { label: 'Active', cls: 'bg-emerald-100 text-emerald-900' },
  off: { label: 'Switched off', cls: 'bg-slate-200 text-slate-800' },
  circuit_open: { label: 'Paused', cls: 'bg-rose-100 text-rose-900' },
  no_key: { label: 'No API key', cls: 'bg-amber-100 text-amber-900' },
};
const STATUS_TONE: Record<ProviderRow['status'], PillTone> = { active: 'ok', off: 'off', circuit_open: 'bad', no_key: 'warn' };
const TABS = [
  { id: 'providers', label: 'Providers & routing' },
  { id: 'prices', label: 'Prices & mapping' },
  { id: 'smart', label: 'Smart routing' },
  { id: 'refunds', label: 'Provider refunds due' },
  { id: 'verification', label: 'MTN verification' },
] as const;
const input = 'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500';
const btn = 'inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border text-xs font-semibold disabled:opacity-50 transition whitespace-nowrap';

/**
 * Admin → Data providers: which providers take data orders, in what order,
 * their wallets and health, price comparison and package mapping, and money
 * providers owe us for failed orders.
 */
export function DataProvidersPage() {
  const { user } = useAuth();
  const role = user?.role ?? 'viewer';
  const canOperate = ['super_admin', 'admin'].includes(role);
  const canSettle = ['super_admin', 'admin', 'finance'].includes(role);
  const [params, setParams] = useSearchParams();
  const tab = (TABS.find((t) => t.id === params.get('tab'))?.id ?? 'providers') as (typeof TABS)[number]['id'];

  return (
    <ProvidersLayout actions={
      <Link to="/providers/data/orders" className={cn(btn, 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50')}>
        <ArrowLeft className="w-3.5 h-3.5" strokeWidth={2.5} /> Data Orders
      </Link>
    }>
      <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Data provider sections">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setParams({ tab: t.id }, { replace: true })}
            className={cn('px-3.5 py-2 rounded-lg text-xs font-semibold border transition', tab === t.id ? 'bg-slate-900 border-slate-900 text-white' : 'bg-white border-slate-300 text-slate-800 hover:bg-slate-50')}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'providers' && <ProvidersTab canOperate={canOperate} />}
      {tab === 'prices' && <PricesTab canOperate={canOperate} />}
      {tab === 'smart' && <SmartTab canOperate={canOperate} />}
      {tab === 'refunds' && <RefundsTab canSettle={canSettle} />}
      {tab === 'verification' && <VerificationTab canOperate={canOperate} />}
    </ProvidersLayout>
  );
}

function ErrorNote({ text }: { text: string | null }) {
  if (!text) return null;
  return <p role="alert" className="text-xs font-semibold text-rose-800 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">{text}</p>;
}

// ─────────────────────────────────────────────────────────────────────

function ProvidersTab({ canOperate }: { canOperate: boolean }) {
  const { data, loading, error, reload } = useApi<Overview>('/admin/providers/data/routing/providers');
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [draft, setDraft] = useState<RoutingSettings | null>(null);
  const [saved, setSaved] = useState(false);
  const settings = draft ?? data?.routing ?? null;

  const act = async (key: string, path: string, confirmText?: string) => {
    if (confirmText && !window.confirm(confirmText)) return;
    setBusy(key);
    setErr(null);
    try {
      await apiFetch(path, { method: 'POST', body: '{}' });
      reload();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };
  const save = async () => {
    if (!settings) return;
    setBusy('save');
    setErr(null);
    setSaved(false);
    try {
      await apiFetch('/admin/settings/dataRouting', { method: 'PUT', body: JSON.stringify(settings) });
      setDraft(null);
      setSaved(true);
      reload();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };
  const edit = (patch: Partial<RoutingSettings>) => settings && (setSaved(false), setDraft({ ...settings, ...patch }));
  const editProvider = (id: ProviderId, patch: Partial<ProviderCfg>) => settings && edit({ providers: { ...settings.providers, [id]: { ...settings.providers[id], ...patch } } });
  const move = (id: ProviderId, dir: -1 | 1) => {
    if (!settings) return;
    const list = [...settings.priority];
    const i = list.indexOf(id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    edit({ priority: list });
  };

  if (loading && !data) return <p className="text-sm text-slate-700">Loading…</p>;
  if (error) return <ErrorNote text={error.message} />;
  if (!data || !settings) return null;
  const ordered = [...data.providers].sort((a, b) => settings.priority.indexOf(a.id) - settings.priority.indexOf(b.id));

  return (
    <div className="space-y-5">
      <ErrorNote text={err} />
      {settings.mode === 'legacy' && (
        <Card className="p-4 border-blue-200 bg-blue-50">
          <p className="text-sm font-semibold text-blue-950">Routing is in legacy mode: every order goes to EliteDataGH only, exactly as before.</p>
          <p className="text-xs text-blue-900 mt-1">Switch to priority mode below once a provider has its API key, prices synced and is switched on.</p>
        </Card>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {ordered.map((p, idx) => {
          const st = STATUS[p.status];
          const cfg = settings.providers[p.id];
          return (
            <Card key={p.id} className="p-4 space-y-3">
              <ProviderHeader
                id={p.id}
                name={p.name}
                subtitle={`Priority ${idx + 1}${p.trials ? ' · approval trials' : ''}`}
                pills={[
                  { label: st.label, tone: STATUS_TONE[p.status] },
                  ...(p.lowBalance ? [{ label: 'Low balance', tone: 'warn' as PillTone }] : []),
                  ...(p.testMode ? [{ label: 'Test key', tone: 'info' as PillTone }] : []),
                ]}
                right={canOperate ? (
                  <div className="flex flex-col gap-1">
                    <button type="button" aria-label={`Move ${p.name} up`} disabled={idx === 0} onClick={() => move(p.id, -1)} className="p-1 rounded border border-slate-300 bg-white text-slate-800 disabled:opacity-40"><ArrowUp className="w-3.5 h-3.5" /></button>
                    <button type="button" aria-label={`Move ${p.name} down`} disabled={idx === ordered.length - 1} onClick={() => move(p.id, 1)} className="p-1 rounded border border-slate-300 bg-white text-slate-800 disabled:opacity-40"><ArrowDown className="w-3.5 h-3.5" /></button>
                  </div>
                ) : undefined}
              />
              {p.guard.open && <p className="text-xs text-rose-900 bg-rose-50 border border-rose-200 rounded-md px-2.5 py-2">{p.guard.openReason ?? 'Stopped.'}</p>}
              <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
                <div>
                  <dt className="text-slate-600 font-semibold">Wallet</dt>
                  <dd className={cn('font-bold tabular-nums', p.lowBalance ? 'text-rose-800' : 'text-slate-900')}>{ghs(p.balance)}</dd>
                  <dd className="text-[11px] text-slate-600">{p.balanceAt ? timeAgo(p.balanceAt) : 'not checked'}</dd>
                </div>
                <div>
                  <dt className="text-slate-600 font-semibold">Last 24 h</dt>
                  <dd className="font-bold text-slate-900">{p.last24h.orders} orders</dd>
                  <dd className="text-[11px] text-slate-600">{p.last24h.successRate != null ? `${p.last24h.successRate}% delivered` : 'no finished orders'}</dd>
                </div>
                <div>
                  <dt className="text-slate-600 font-semibold">Typical delivery</dt>
                  <dd className="font-bold text-slate-900">
                    {p.last24h.typicalMinutes != null ? `${p.last24h.typicalMinutes} min` : p.record?.typicalMinutes != null ? `${p.record.typicalMinutes} min` : '—'}
                  </dd>
                  {p.last24h.p90Minutes != null ? (
                    <dd className="text-[11px] text-slate-600">90% within {p.last24h.p90Minutes} min</dd>
                  ) : p.last24h.typicalMinutes == null && p.record?.typicalMinutes != null ? (
                    <dd className="text-[11px] text-slate-600">last {p.record.windowDays ?? 30} days</dd>
                  ) : null}
                </div>
                <div>
                  <dt className="text-slate-600 font-semibold">Packages</dt>
                  <dd className="font-bold text-slate-900">{p.packagesSyncedAt ? p.packages : p.id === 'elitedata' ? 'Catalogue prices' : p.packages}</dd>
                  <dd className="text-[11px] text-slate-600">{p.packagesSyncedAt ? `synced ${timeAgo(p.packagesSyncedAt)}` : p.id === 'elitedata' ? 'Sync prices for live costs' : 'never synced'}</dd>
                </div>
                {p.keyInfo && (
                  <div className="col-span-2">
                    <dt className="text-slate-600 font-semibold">Stored API key</dt>
                    <dd className="text-slate-900 font-mono text-[11.5px]">
                      {p.keyInfo.length ? `••••${p.keyInfo.last4 ?? ''} · ${p.keyInfo.length} characters` : 'Not set'}
                    </dd>
                    <dd className="text-[11px] text-slate-600">Sent as "Authorization: Bearer …" to {p.keyInfo.baseHost}</dd>
                    {(p.keyInfo.spaces || p.keyInfo.lineBreak || p.keyInfo.bearerPrefix) && (
                      <dd className="text-[11px] font-semibold text-rose-800">
                        Check the pasted key: {[p.keyInfo.bearerPrefix && 'it starts with "Bearer"', p.keyInfo.spaces && 'it has spaces', p.keyInfo.lineBreak && 'it has a line break'].filter(Boolean).join(', ')}. Paste only the token.
                      </dd>
                    )}
                  </div>
                )}
                <div className="col-span-2">
                  <dt className="text-slate-600 font-semibold">Delivery record{p.record?.windowDays ? ` (last ${p.record.windowDays} days)` : ''}</dt>
                  <dd className="text-slate-900">
                    {p.record && p.record.delivered + p.record.failed > 0
                      ? `${p.record.delivered} delivered · ${p.record.failed} failed · ${p.record.successRate}% delivered`
                      : 'No finished orders yet'}
                  </dd>
                </div>
                <div className="col-span-2">
                  <dt className="text-slate-600 font-semibold">Requests this minute</dt>
                  <dd className="text-slate-900">{p.usedThisMinute} of {p.maxPerMinute}</dd>
                </div>
                {p.trials && (
                  <div className="col-span-2">
                    <dt className="text-slate-600 font-semibold">Approval trials</dt>
                    <dd className={cn('text-slate-900', (p.trials.hour >= p.trials.maxPerHour || p.trials.day >= p.trials.maxPerDay) && 'text-amber-800 font-semibold')}>
                      {p.trials.hour} of {p.trials.maxPerHour} this hour · {p.trials.day} of {p.trials.maxPerDay} today
                      {(p.trials.hour >= p.trials.maxPerHour || p.trials.day >= p.trials.maxPerDay) && ' (limit reached: new trials wait)'}
                    </dd>
                  </div>
                )}
                {p.weeklyTarget && (
                  <div className="col-span-2" data-testid="weekly-target">
                    <dt className="text-slate-600 font-semibold">Delivered this week (discount target)</dt>
                    <dd className="text-slate-900">
                      {p.weeklyTarget.delivered === null ? 'Not available right now' : `${p.weeklyTarget.delivered.toLocaleString('en-GB')} of ${p.weeklyTarget.target.toLocaleString('en-GB')}`}
                      <span className="text-slate-600"> · since Monday {new Date(`${p.weeklyTarget.weekStart}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })}. For information only; routing ignores it.</span>
                    </dd>
                    {p.weeklyTarget.delivered !== null && (
                      <div className="mt-1 h-1.5 rounded-full bg-slate-200 overflow-hidden" aria-hidden="true">
                        <div className="h-full rounded-full bg-violet-600" style={{ width: `${Math.min(100, (p.weeklyTarget.delivered / p.weeklyTarget.target) * 100)}%` }} />
                      </div>
                    )}
                  </div>
                )}
              </dl>
              {canOperate && (
                <div className="space-y-2 pt-2 border-t border-slate-100">
                  <label className="flex items-center gap-2 text-xs font-semibold text-slate-800">
                    <input type="checkbox" checked={cfg.enabled} disabled={!p.configured} onChange={(e) => editProvider(p.id, { enabled: e.target.checked })} />
                    Send orders to {p.name}
                  </label>
                    <div className="grid grid-cols-2 gap-2">
                      <label className="text-[11px] font-semibold text-slate-700">Low wallet alert (GH₵)
                        <input type="number" min={0} step="1" className={input} value={cfg.lowBalanceGhs ?? ''} onChange={(e) => editProvider(p.id, { lowBalanceGhs: e.target.value === '' ? null : Number(e.target.value) })} />
                      </label>
                      <label className="text-[11px] font-semibold text-slate-700">Max requests / min
                        <input type="number" min={1} max={600} className={input} value={cfg.maxPerMinute} onChange={(e) => editProvider(p.id, { maxPerMinute: Number(e.target.value) || 1 })} />
                      </label>
                    </div>
                  <label className="block text-[11px] font-semibold text-slate-700">Wallet top-up fee (%)
                    <input type="number" min={0} max={20} step="0.01" placeholder="General setting" className={input} value={cfg.depositFeePercent ?? ''} onChange={(e) => editProvider(p.id, { depositFeePercent: e.target.value === '' ? null : Number(e.target.value) })} />
                    <span className="block font-normal text-slate-600">What it costs you to add money to this provider&apos;s wallet. Empty uses the general setting (Settings → Payments).</span>
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {p.guard.open ? (
                      <button type="button" disabled={busy !== null} onClick={() => act(`resume:${p.id}`, `/admin/providers/data/routing/providers/${p.id}/resume`, `Resume ${p.name}? Only do this once the problem is fixed.`)} className={cn(btn, 'border-emerald-300 bg-white text-emerald-800 hover:bg-emerald-50')}>
                        {busy === `resume:${p.id}` ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <PlayCircle className="w-3.5 h-3.5" />} Resume
                      </button>
                    ) : (
                      <button type="button" disabled={busy !== null} onClick={() => act(`pause:${p.id}`, `/admin/providers/data/routing/providers/${p.id}/pause`, `Stop all requests to ${p.name}?`)} className={cn(btn, 'border-rose-300 bg-white text-rose-800 hover:bg-rose-50')}>
                        {busy === `pause:${p.id}` ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <PauseCircle className="w-3.5 h-3.5" />} Pause
                      </button>
                    )}
                    {p.configured && (
                      <button type="button" disabled={busy !== null} title={p.guard.open ? 'Reads the balance only, to check the API key. Nothing is ordered.' : undefined} onClick={() => act(`bal:${p.id}`, `/admin/providers/data/routing/providers/${p.id}/balance`)} className={cn(btn, 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50')}>
                        {busy === `bal:${p.id}` ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Wallet className="w-3.5 h-3.5" />} {p.guard.open ? 'Check key (balance only)' : 'Balance'}
                      </button>
                    )}
                    {p.configured && !p.guard.open && (
                      <button type="button" disabled={busy !== null} onClick={() => act(`sync:${p.id}`, `/admin/providers/data/routing/providers/${p.id}/sync`)} className={cn(btn, 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50')}>
                        {busy === `sync:${p.id}` ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />} Sync prices
                      </button>
                    )}
                  </div>
                  {!p.configured && <p className="text-[11px] text-amber-900">Add its API key as a Worker secret to use it.</p>}
                </div>
              )}
            </Card>
          );
        })}
      </div>

      <Card className="p-4 sm:p-5 space-y-4">
        <h2 className="text-sm font-bold text-slate-900">Routing settings</h2>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          <label className="text-xs font-semibold text-slate-800">Mode
            <select className={input} disabled={!canOperate} value={settings.mode} onChange={(e) => edit({ mode: e.target.value as RoutingSettings['mode'] })}>
              <option value="legacy">Legacy: EliteDataGH only (as before)</option>
              <option value="priority">Priority: first suitable provider in order</option>
              <option value="smart">Smart: best price, success rate and speed</option>
            </select>
            <span className="block mt-1 text-[11px] font-normal text-slate-600">Smart uses the same safety rules; check the Smart routing tab before switching.</span>
          </label>
          <label className="text-xs font-semibold text-slate-800">Shadow smart routing (record only)
            <select className={input} disabled={!canOperate} value={settings.smartShadow ? 'on' : 'off'} onChange={(e) => edit({ smartShadow: e.target.value === 'on' })}>
              <option value="on">On: record what smart routing would pick</option>
              <option value="off">Off</option>
            </select>
          </label>
          <label className="text-xs font-semibold text-slate-800">Cost of a failed delivery (GH₵, smart routing)
            <input type="number" step="0.5" min={0} max={50} className={input} disabled={!canOperate} value={settings.smartFailurePenaltyGhs} onChange={(e) => edit({ smartFailurePenaltyGhs: Math.max(0, Number(e.target.value) || 0) })} />
          </label>
          <label className="text-xs font-semibold text-slate-800">Cost per minute of delivery time (GH₵, smart routing)
            <input type="number" step="0.01" min={0} max={1} className={input} disabled={!canOperate} value={settings.smartMinutePenaltyGhs} onChange={(e) => edit({ smartMinutePenaltyGhs: Math.max(0, Number(e.target.value) || 0) })} />
          </label>
          <label className="text-xs font-semibold text-slate-800">Providers tried per order (most)
            <select className={input} disabled={!canOperate} value={settings.maxProvidersPerOrder} onChange={(e) => edit({ maxProvidersPerOrder: Number(e.target.value) })}>
              {[1, 2, 3].map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          <label className="text-xs font-semibold text-slate-800">Alert when a provider hasn't refunded a failed order after (hours)
            <input type="number" min={1} max={720} className={input} disabled={!canOperate} value={settings.providerRefundAlertHours} onChange={(e) => edit({ providerRefundAlertHours: Number(e.target.value) || 48 })} />
          </label>
          <label className="text-xs font-semibold text-slate-800">Customers can report a problem for (days after delivery)
            <input type="number" min={1} max={30} className={input} disabled={!canOperate} value={settings.complaintWindowDays ?? 7} onChange={(e) => edit({ complaintWindowDays: Math.min(30, Math.max(1, Number(e.target.value) || 7)) })} />
            <span className="block mt-1 text-[11px] font-normal text-slate-600">OrderMart orders: 3 days at most (their limit).</span>
          </label>
          <label className="text-xs font-semibold text-slate-800">Alert when a complaint has no answer after (hours)
            <input type="number" min={6} max={240} className={input} disabled={!canOperate} value={settings.complaintAlertHours ?? 48} onChange={(e) => edit({ complaintAlertHours: Math.min(240, Math.max(6, Number(e.target.value) || 48)) })} />
          </label>
          <label className="text-xs font-semibold text-slate-800">Check MTN numbers before payment
            <select className={input} disabled={!canOperate} value={settings.mtnPrecheck ? 'on' : 'off'} onChange={(e) => edit({ mtnPrecheck: e.target.value === 'on' })}>
              <option value="on">On: check with OrderMart (free, needs its live key)</option>
              <option value="off">Off: don&apos;t check</option>
            </select>
            <span className="block mt-1 text-[11px] font-normal text-slate-600">If the check can&apos;t run, customers can still buy.</span>
          </label>
          <label className="text-xs font-semibold text-slate-800">MTN numbers not approved for data
            <select className={input} disabled={!canOperate} value={settings.mtnNotApprovedPolicy} onChange={(e) => edit({ mtnNotApprovedPolicy: e.target.value as RoutingSettings['mtnNotApprovedPolicy'] })}>
              <option value="block">Block at checkout</option>
              <option value="allow_with_warning">Allow, with a warning to the customer</option>
              <option value="hold_until_approved">Hold until approved (one trial, then wait)</option>
              <option value="dataplug_verification">Send to DataPlug and wait for MTN verification</option>
            </select>
            <span className="block mt-1 text-[11px] font-normal text-slate-600">
              {settings.mtnNotApprovedPolicy === 'dataplug_verification'
                ? 'The customer ticks the verification warning and pays. The order goes only to DataPlug (normal MTN, never OrderMart) and waits there until MTN verifies the number; it is never refunded on our own timer, only when DataPlug reports it failed, refunded or cancelled. If DataPlug refuses the number, the customer is refunded straight away and texted to try again in about 2 weeks. One waiting order per number.'
                : settings.mtnNotApprovedPolicy === 'hold_until_approved'
                ? 'The customer agrees to wait and pays. One trial is sent through DataPlug (EliteDataGH only while DataPlug is paused; never OrderMart), once only. If it fails, the order waits: the number is rechecked about every 30 minutes and the order is sent as soon as MTN approves it, or refunded in full after the waiting time. One waiting order per number.'
                : 'With a warning, the customer must tick "I understand delivery may fail" before paying; failed orders are refunded automatically.'}
            </span>
          </label>
          {settings.mtnNotApprovedPolicy === 'hold_until_approved' && (
            <label className="text-xs font-semibold text-slate-800">Waiting time before refund (hours)
              <input type="number" min={6} max={240} className={input} disabled={!canOperate} value={settings.approvalWaitHours ?? 72} onChange={(e) => edit({ approvalWaitHours: Math.round(Number(e.target.value) || 72) })} />
              <span className="block mt-1 text-[11px] font-normal text-slate-600">6 to 240 hours. Default 72 (3 days). Applies to new orders.</span>
            </label>
          )}
          {settings.mtnNotApprovedPolicy === 'hold_until_approved' && (
            <label className="text-xs font-semibold text-slate-800">Trials per provider (most)
              <span className="mt-1 flex gap-2">
                <input type="number" min={1} max={50} aria-label="Trials per hour" className={input} disabled={!canOperate} value={settings.trialMaxPerHour ?? 5} onChange={(e) => edit({ trialMaxPerHour: Math.min(50, Math.max(1, Math.round(Number(e.target.value) || 5))) })} />
                <input type="number" min={1} max={200} aria-label="Trials per day" className={input} disabled={!canOperate} value={settings.trialMaxPerDay ?? 20} onChange={(e) => edit({ trialMaxPerDay: Math.min(200, Math.max(1, Math.round(Number(e.target.value) || 20))) })} />
              </span>
              <span className="block mt-1 text-[11px] font-normal text-slate-600">Per hour, then per day. Default 5 and 20. Trials go to DataPlug; EliteDataGH only while DataPlug is paused. Over the limit, trials wait for the next window.</span>
            </label>
          )}
          {settings.mtnNotApprovedPolicy === 'dataplug_verification' && (
            <label className="text-xs font-semibold text-slate-800">Alert me after (days waiting)
              <input type="number" min={1} max={90} className={input} disabled={!canOperate} value={settings.verificationAlertDays ?? 14} onChange={(e) => edit({ verificationAlertDays: Math.min(90, Math.max(1, Math.round(Number(e.target.value) || 14))) })} />
              <span className="block mt-1 text-[11px] font-normal text-slate-600">Default 14. You get a bell alert and one email per order waiting longer.</span>
            </label>
          )}
          {settings.mtnNotApprovedPolicy === 'dataplug_verification' && (
            <label className="text-xs font-semibold text-slate-800 flex items-start gap-2">
              <input type="checkbox" className="mt-0.5" disabled checked={false} readOnly />
              <span>Let customers cancel waiting orders (Cancel and refund)
                <span className="block mt-1 text-[11px] font-normal text-slate-600">Available once DataPlug releases cancellation in its API.</span>
              </span>
            </label>
          )}
          <label className="text-xs font-semibold text-slate-800">DataPlug MTN network
            <select className={input} disabled={!canOperate} value={settings.dataplugMtnNetwork} onChange={(e) => edit({ dataplugMtnNetwork: e.target.value as RoutingSettings['dataplugMtnNetwork'] })}>
              <option value="mtn">MTN (standard)</option>
              <option value="mtn_express">MTN Express</option>
            </select>
          </label>
          <label className="text-xs font-semibold text-slate-800">OrderMart AirtelTigo network
            <select className={input} disabled={!canOperate} value={settings.ordermartAirtelTigoNetwork} onChange={(e) => edit({ ordermartAirtelTigoNetwork: e.target.value as RoutingSettings['ordermartAirtelTigoNetwork'] })}>
              <option value="AIRTELTIGO">AirtelTigo (iShare)</option>
              <option value="AT_BIGTIME">AT BigTime</option>
            </select>
          </label>
          <label className="text-xs font-semibold text-slate-800">Wait before marking a lost DataPlug order for attention (min)
            <input type="number" min={2} max={120} className={input} disabled={!canOperate} value={settings.reconcileWindowMin} onChange={(e) => edit({ reconcileWindowMin: Number(e.target.value) || 10 })} />
          </label>
          <label className="text-xs font-semibold text-slate-800">Refresh provider prices every (min)
            <input type="number" min={15} max={1440} className={input} disabled={!canOperate} value={settings.priceSyncMinutes} onChange={(e) => edit({ priceSyncMinutes: Number(e.target.value) || 15 })} />
          </label>
        </div>
        {canOperate && (
          <div className="flex items-center gap-3">
            <button type="button" disabled={!draft || busy !== null} onClick={save} className={cn(btn, 'border-[#1565c0] bg-[#1565c0] text-white hover:bg-[#0d47a1]')}>
              {busy === 'save' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />} Save routing
            </button>
            {draft && <button type="button" onClick={() => setDraft(null)} className="text-xs font-semibold text-slate-700 hover:underline">Discard changes</button>}
            {saved && <span role="status" className="text-xs font-semibold text-emerald-800">Saved.</span>}
          </div>
        )}
      </Card>
      {canOperate && <WebhooksCard />}
      <NumberCheckCard />
    </div>
  );
}

interface WebhookSetupRow { provider: 'ordermart' | 'dataplug'; expectedUrl: string | null; tokenSet: boolean; signingSecretSet: boolean }
interface WebhookCheckResult {
  provider: 'ordermart' | 'dataplug';
  ok: boolean;
  keyMode: 'live' | 'test' | 'none';
  registered: boolean;
  active: boolean | null;
  events: string[];
  registeredUrlMasked: string | null;
  urlMatches: boolean | null;
  differsAtChar: number | null;
  signingSecretSet: boolean;
  problems: string[];
}

/**
 * The exact webhook address for each provider, to copy straight from here
 * (never retype it or copy it from a message), and a live check of what the
 * provider has saved. Secrets are never shown.
 */
function WebhooksCard() {
  const { data, error } = useApi<{ webhooks: WebhookSetupRow[] }>('/admin/providers/data/routing/webhooks');
  const [copied, setCopied] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, WebhookCheckResult>>({});
  const [err, setErr] = useState<string | null>(null);
  const copy = async (p: string, url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(p);
      window.setTimeout(() => setCopied(null), 2500);
    } catch {
      setErr('Copy failed: select the address and copy it by hand.');
    }
  };
  const check = async (p: string) => {
    setBusy(p); setErr(null);
    try {
      const r = await apiFetch<WebhookCheckResult>(`/admin/providers/data/routing/webhooks/${p}/check`, { method: 'POST', body: '{}' });
      setResults((x) => ({ ...x, [p]: r }));
    } catch (x) {
      setErr(x instanceof Error ? x.message : String(x));
    } finally {
      setBusy(null);
    }
  };
  if (error) return <ErrorNote text={error.message} />;
  if (!data) return null;
  return (
    <Card className="p-4 space-y-4">
      <div>
        <h2 className="text-sm font-bold text-slate-900">Webhooks</h2>
        <p className="text-xs text-slate-700">Copy each address with its Copy button and paste it into the provider&apos;s webhook settings. Don&apos;t retype it or copy it from a message: the last part is a secret and must match exactly.</p>
      </div>
      {data.webhooks.map((w) => {
        const name = PROVIDER_LABEL[w.provider] ?? w.provider;
        const r = results[w.provider];
        return (
          <div key={w.provider} className="space-y-2 border-t border-slate-200 pt-3 first:border-0 first:pt-0">
            <h3 className="text-xs font-bold text-slate-900">{name}</h3>
            {w.expectedUrl ? (
              <div className="flex flex-wrap items-center gap-2">
                <input readOnly aria-label={`${name} webhook address`} value={w.expectedUrl} onFocus={(e) => e.currentTarget.select()} className={cn(input, 'font-mono text-[11px] flex-1 min-w-0')} />
                <button type="button" onClick={() => copy(w.provider, w.expectedUrl!)} className={cn(btn, 'border-slate-300 bg-white text-slate-900 hover:bg-slate-50')}>{copied === w.provider ? 'Copied' : 'Copy'}</button>
              </div>
            ) : (
              <p className="text-xs font-semibold text-rose-800">The webhook token isn&apos;t set on the API yet.</p>
            )}
            <p className="text-[11px] text-slate-700">Signing secret on the API: <strong className={w.signingSecretSet ? 'text-emerald-800' : 'text-rose-800'}>{w.signingSecretSet ? 'set' : 'not set'}</strong></p>
            <button type="button" onClick={() => check(w.provider)} disabled={busy !== null} className={cn(btn, 'border-[#1565c0] bg-[#1565c0] text-white hover:bg-[#0d47a1]')}>
              {busy === w.provider ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null} Check {name} webhook (live)
            </button>
            <div aria-live="polite">
              {r && (
                <div data-testid={`webhook-check-${w.provider}`} className={cn('rounded-lg border p-3 text-xs', r.ok ? 'border-emerald-300 bg-emerald-50 text-emerald-900' : 'border-rose-300 bg-rose-50 text-rose-900')}>
                  <p className="font-bold">{r.ok ? `${name} has the right address, switched on.` : `${name}'s webhook needs attention.`}</p>
                  <ul className="mt-1 space-y-0.5">
                    <li>Checked with the {r.keyMode} key</li>
                    {r.registeredUrlMasked && <li>Saved at {name}: <span className="font-mono break-all">{r.registeredUrlMasked}</span></li>}
                    {r.urlMatches !== null && <li>Address matches: <strong>{r.urlMatches ? 'yes' : `no (differs from character ${r.differsAtChar})`}</strong></li>}
                    {r.active !== null && <li>Switched on: <strong>{r.active ? 'yes' : 'no'}</strong></li>}
                    {r.events.length > 0 && <li>Events: {r.events.join(', ')}</li>}
                    {r.problems.map((x) => <li key={x} className="font-semibold">{x}</li>)}
                  </ul>
                </div>
              )}
            </div>
          </div>
        );
      })}
      <ErrorNote text={err} />
    </Card>
  );
}

/** Support tool: can this MTN number receive data right now? */
function NumberCheckCard() {
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<{ status: string; message: string | null; unavailableReason: string | null } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const run = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setErr(null); setRes(null);
    try {
      setRes(await apiFetch('/admin/providers/data/routing/check-number', { method: 'POST', body: JSON.stringify({ phone }) }));
    } catch (x) {
      setErr(x instanceof Error ? x.message : String(x));
    } finally {
      setBusy(false);
    }
  };
  const label: Record<string, string> = {
    approved: 'Approved by MTN: can receive data',
    not_approved: 'Not approved by MTN yet: data would likely fail',
    invalid: 'Not a valid Ghana mobile number',
    not_needed: 'Not an MTN number check',
    not_checked: 'Could not check',
  };
  return (
    <Card className="p-4 space-y-3">
      <div>
        <h2 className="text-sm font-bold text-slate-900">Check an MTN number</h2>
        <p className="text-xs text-slate-700">Ask whether MTN has approved a number for data. Nothing is ordered or charged.</p>
      </div>
      <form onSubmit={run} className="flex flex-wrap items-end gap-3">
        <label className="text-xs font-semibold text-slate-800">Phone number
          <input className={cn(input, 'w-48')} inputMode="tel" placeholder="024 123 4567" value={phone} onChange={(e) => setPhone(e.target.value)} />
        </label>
        <button type="submit" disabled={busy || phone.trim().length < 9} className={cn(btn, 'border-[#1565c0] bg-[#1565c0] text-white hover:bg-[#0d47a1]')}>
          {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null} Check number
        </button>
      </form>
      <div aria-live="polite" className="mt-3">
        {res && (
          <p className={cn('text-sm font-semibold', res.status === 'approved' ? 'text-emerald-800' : res.status === 'not_checked' ? 'text-slate-800' : 'text-rose-800')} data-testid="admin-number-check">
            {label[res.status] ?? res.status}
            {res.unavailableReason && <span className="block text-xs font-normal text-slate-700">{res.unavailableReason}</span>}
          </p>
        )}
        <ErrorNote text={err} />
      </div>
    </Card>
  );
}

// ─────────────────────────────────────────────────────────────────────

function PricesTab({ canOperate }: { canOperate: boolean }) {
  const { data, loading, error, reload } = useApi<Comparison>('/admin/providers/data/routing/comparison');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [network, setNetwork] = useState('all');
  const networks = useMemo(() => [...new Set((data?.rows ?? []).map((r) => r.network))], [data]);
  const NAMES: Record<ProviderId, string> = { elitedata: 'EliteDataGH', ordermart: 'OrderMart', dataplug: 'DataPlug' };

  const setMapping = async (bundleId: string, provider: ProviderId, code: string | null) => {
    setBusy(`${bundleId}:${provider}`);
    setErr(null);
    try {
      await apiFetch('/admin/providers/data/routing/mapping', { method: 'PUT', body: JSON.stringify({ bundleId, provider, code }) });
      reload();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  if (loading && !data) return <p className="text-sm text-slate-700">Loading…</p>;
  if (error) return <ErrorNote text={error.message} />;
  if (!data) return null;
  const rows = data.rows.filter((r) => network === 'all' || r.network === network);
  const ids: ProviderId[] = ['ordermart', 'dataplug', 'elitedata'];

  return (
    <div className="space-y-4">
      <ErrorNote text={err} />
      <Card className="p-3 flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-slate-700">Cost and profit per bundle after the gateway and top-up fees. <span className="font-semibold text-rose-800">Red</span> means the provider's cost is at or above our price. "Auto" packages were matched by network and size.</p>
        <label className="text-xs font-semibold text-slate-800 flex items-center gap-2">Network
          <select className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-900" value={network} onChange={(e) => setNetwork(e.target.value)}>
            <option value="all">All</option>
            {networks.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
      </Card>
      <Card className="overflow-hidden">
        <TableScroll label="Provider price comparison">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-left text-slate-700">
              <tr>
                <th scope="col" className="px-3 py-2.5 font-semibold">Bundle</th>
                <th scope="col" className="px-3 py-2.5 font-semibold text-right">Our price</th>
                {ids.map((id) => <th key={id} scope="col" className="px-3 py-2.5 font-semibold">{NAMES[id]}</th>)}
                <th scope="col" className="px-3 py-2.5 font-semibold">Goes to now</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((r) => (
                <tr key={r.bundleId} className="align-top">
                  <td className="px-3 py-2.5">
                    <div className="font-semibold text-slate-900">{r.network} {r.size}</div>
                    <div className="text-[11px] text-slate-600">{r.onSale ? 'On sale' : 'Not on sale'}</div>
                  </td>
                  <td className="px-3 py-2.5 text-right font-semibold text-slate-900 tabular-nums">{ghs(r.sellPriceGhs)}</td>
                  {ids.map((id) => {
                    const c = r.providers.find((x) => x.provider === id)!;
                    const options = data.packages[id] ?? [];
                    return (
                      <td key={id} className={cn('px-3 py-2.5 min-w-[160px]', c.atOrAbovePrice && 'bg-rose-50')}>
                        {c.packageCode ? (
                          <>
                            <div className={cn('font-semibold tabular-nums', c.atOrAbovePrice ? 'text-rose-800' : 'text-slate-900')}>{ghs(c.costGhs)}</div>
                            <div className="text-[10.5px] text-slate-600">
                              {c.costSource === 'observed'
                                ? `actual, avg of last ${c.costSamples} · list ${ghs(c.listCostGhs ?? null)}`
                                : c.source === 'catalog' ? 'catalogue cost (sync for live price)' : 'live list price'}
                            </div>
                            <div className={cn('text-[11px] tabular-nums', (c.profitGhs ?? 0) < 0 ? 'text-rose-800 font-semibold' : 'text-emerald-800')}>profit {ghs(c.profitGhs)}</div>
                            <div className="text-[10.5px] text-slate-600 font-mono truncate max-w-[170px]" title={c.packageCode}>{c.packageCode} · {c.source === 'catalog' ? 'catalogue' : c.source}</div>
                          </>
                        ) : (
                          <div className="text-[11px] text-slate-600">{c.override === 'none' ? 'Excluded' : 'No matching package'}</div>
                        )}
                        {canOperate && (
                          <select
                            aria-label={`${NAMES[id]} package for ${r.network} ${r.size}`}
                            className="mt-1 w-full max-w-[170px] rounded border border-slate-300 bg-white px-1.5 py-1 text-[11px] text-slate-900"
                            disabled={busy !== null}
                            value={c.override ?? ''}
                            onChange={(e) => setMapping(r.bundleId, id, e.target.value === '' ? null : e.target.value)}
                          >
                            <option value="">Automatic</option>
                            <option value="none">Don't use for this bundle</option>
                            {options.map((p) => <option key={p.code} value={p.code}>{p.network} {p.sizeText ?? `${p.sizeGb}GB`} · {ghs(p.costGhs)}</option>)}
                          </select>
                        )}
                      </td>
                    );
                  })}
                  <td className="px-3 py-2.5 font-semibold text-slate-900">{r.routerChoice ? NAMES[r.routerChoice] : <span className="text-rose-800">No provider</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      </Card>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────

function RefundsTab({ canSettle }: { canSettle: boolean }) {
  const { data, loading, error, reload } = useApi<{ alertHours: number; attempts: RefundDue[] }>('/admin/providers/data/routing/refunds-due');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const settle = async (a: RefundDue) => {
    const note = window.prompt(`Mark ${a.providerName}'s refund for order ${a.orderId} (${ghs(a.owedGhs)}) as settled. Add a note:`);
    if (note === null) return;
    setBusy(a.id);
    setErr(null);
    try {
      await apiFetch(`/admin/providers/data/routing/refunds-due/${a.id}/settle`, { method: 'POST', body: JSON.stringify({ note }) });
      reload();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };
  if (loading && !data) return <p className="text-sm text-slate-700">Loading…</p>;
  if (error) return <ErrorNote text={error.message} />;
  if (!data) return null;
  const total = data.attempts.reduce((n, a) => n + a.owedGhs, 0);
  return (
    <div className="space-y-4">
      <ErrorNote text={err} />
      <Card className="p-4">
        <p className="text-sm font-semibold text-slate-900">{data.attempts.length === 0 ? 'No money owed by providers.' : `Providers owe us ${ghs(total)} for ${data.attempts.length} failed order${data.attempts.length === 1 ? '' : 's'}.`}</p>
        <p className="text-xs text-slate-600 mt-1">When a provider takes an order and then fails to deliver it, it should return the cost to our provider wallet. These are checked with the provider every hour, and you get an alert after {data.alertHours} hours.</p>
      </Card>
      {data.attempts.length > 0 && (
        <Card className="overflow-hidden">
          <TableScroll label="Provider refunds due">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 text-left text-slate-700">
                <tr>
                  <th scope="col" className="px-3 py-2.5 font-semibold">Provider</th>
                  <th scope="col" className="px-3 py-2.5 font-semibold">Order</th>
                  <th scope="col" className="px-3 py-2.5 font-semibold text-right">Owed</th>
                  <th scope="col" className="px-3 py-2.5 font-semibold">Failed</th>
                  <th scope="col" className="px-3 py-2.5 font-semibold text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.attempts.map((a) => (
                  <tr key={a.id} className={cn(a.overdue && 'bg-rose-50/60')}>
                    <td className="px-3 py-2.5 font-semibold text-slate-900">{a.providerName}</td>
                    <td className="px-3 py-2.5">
                      <div className="font-mono text-slate-800">{a.orderId}</div>
                      <div className="text-[11px] text-slate-600">Provider id {a.providerOrderId ?? '—'}{a.failureCode ? ` · ${a.failureCode}` : ''}</div>
                    </td>
                    <td className="px-3 py-2.5 text-right font-semibold tabular-nums text-slate-900">{ghs(a.owedGhs)}</td>
                    <td className="px-3 py-2.5">
                      <div className="text-slate-800">{formatDateTime(a.failedAt ?? a.sentAt)}</div>
                      {a.overdue && <div className="text-[11px] font-semibold text-rose-800">Overdue</div>}
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      {canSettle && (
                        <button type="button" disabled={busy !== null} onClick={() => settle(a)} className={cn(btn, 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50')}>
                          {busy === a.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null} Mark settled
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        </Card>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────
// Smart routing: delivery record and shadow comparison
// ─────────────────────────────────────────────────────────────────────

interface PerfRow { provider: ProviderId; network: string; attempts: number; delivered: number; failed: number; notAccepted: number; rawSuccessRate: number | null; successRate: number; medianMinutes: number | null }
interface PerfReport {
  performance: PerfRow[];
  computedAt: string | null;
  windowDays: number | null;
  mode: RoutingSettings['mode'];
  smartShadow: boolean;
  weights: { failurePenaltyGhs: number; minutePenaltyGhs: number; minSamples: number; windowDays: number };
  shadow: {
    days: number;
    orders: number;
    compared: number;
    agreed: number;
    costDifferenceGhs: number;
    disagreed: Array<{ orderId: string; at: string; network: string; actual: ProviderId | null; smart: ProviderId | null; actualCostGhs: number | null; smartCostGhs: number | null; outcome: string }>;
  };
}
const PROVIDER_LABEL: Record<string, string> = { ordermart: 'OrderMart', dataplug: 'DataPlug', elitedata: 'EliteDataGH' };
const pct = (x: number | null) => (x === null ? '—' : `${Math.round(x * 1000) / 10}%`);

interface ProgressFeed { network: string; enabled: boolean; statusColor: string | null; message: string | null; minMinutes: number | null; maxMinutes: number | null; updatedAt: string | null; fetchedAt: string }
interface ShownEstimate { tone: 'green' | 'amber' | 'red'; text: string; source: 'live' | 'record' }
const FEED_NAME: Record<string, string> = { mtn: 'MTN', mtn_express: 'MTN Express', telecel: 'Telecel', airteltigo: 'AirtelTigo' };
const TONE_DOT: Record<string, string> = { green: 'bg-emerald-500', amber: 'bg-amber-500', orange: 'bg-amber-500', yellow: 'bg-amber-500', red: 'bg-red-500' };

/** DataPlug's live Delivery Progress feed (its own words, for admin only) and what customers are shown. */
function DeliveryProgressCard() {
  const { data, error } = useApi<{ configured: boolean; lead: string | null; feeds: ProgressFeed[]; shown: Record<string, ShownEstimate | null> }>('/admin/providers/data/routing/delivery-progress');
  return (
    <Card className="p-4 sm:p-5 space-y-3" data-testid="delivery-progress">
      <div>
        <h2 className="text-sm font-bold text-slate-900">Live delivery estimates</h2>
        <p className="text-xs text-slate-700">
          Customers see an estimate under the network choice on Buy data and on pending orders, in our own words.
          It comes from DataPlug's live feed while DataPlug gets orders first, otherwise from the delivery record below. Refreshed every 5 minutes.
        </p>
      </div>
      {error && <ErrorNote text={error.message} />}
      {data && !data.configured && (
        <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
          DataPlug's progress key isn't set, so estimates come from our own delivery record. Add the Worker secret <code className="font-mono">DATAPLUG_PROGRESS_KEY</code> (the dpk_ key from DataPlug).
        </p>
      )}
      {data && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
          <div>
            <h3 className="text-xs font-bold text-slate-800 mb-1.5">Customers see now</h3>
            <ul className="space-y-1.5">
              {(['MTN', 'Telecel', 'AirtelTigo'] as const).map((n) => {
                const e = data.shown[n];
                return (
                  <li key={n} className="flex items-start gap-2 text-xs text-slate-900">
                    <span className={cn('mt-1 w-2 h-2 rounded-full shrink-0', e ? TONE_DOT[e.tone] : 'bg-slate-300')} aria-hidden="true" />
                    <span><strong>{n}:</strong> {e ? <>{e.text} <span className="text-slate-600">({e.source === 'live' ? 'live feed' : 'our record'})</span></> : <span className="text-slate-600">nothing shown</span>}</span>
                  </li>
                );
              })}
            </ul>
          </div>
          {data.configured && (
            <div>
              <h3 className="text-xs font-bold text-slate-800 mb-1.5">DataPlug's feed (admin only)</h3>
              {data.feeds.length === 0 ? <p className="text-xs text-slate-700">No answer from DataPlug right now.</p> : (
                <ul className="space-y-1.5">
                  {data.feeds.map((f) => (
                    <li key={f.network} className="text-xs text-slate-900">
                      <span className={cn('inline-block mr-1.5 w-2 h-2 rounded-full align-middle', f.enabled ? TONE_DOT[f.statusColor ?? ''] ?? 'bg-slate-400' : 'bg-red-500')} aria-hidden="true" />
                      <strong>{FEED_NAME[f.network] ?? f.network}:</strong>{' '}
                      {!f.enabled ? 'switched off at DataPlug' : f.minMinutes !== null && f.maxMinutes !== null ? `${f.minMinutes}–${f.maxMinutes} min` : 'no estimate'}
                      {f.message && <span className="block text-slate-600 pl-3.5">“{f.message}”</span>}
                      {f.updatedAt && <span className="block text-slate-500 pl-3.5">Updated {new Date(f.updatedAt).toLocaleString()}</span>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

function SmartTab({ canOperate }: { canOperate: boolean }) {
  const { data, loading, error, reload } = useApi<PerfReport>('/admin/providers/data/routing/performance');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const refresh = async () => {
    setBusy(true); setErr(null);
    try {
      await apiFetch('/admin/providers/data/routing/performance/refresh', { method: 'POST', body: '{}' });
      reload();
    } catch (x) {
      setErr(x instanceof Error ? x.message : String(x));
    } finally {
      setBusy(false);
    }
  };
  if (loading && !data) return <p className="text-sm text-slate-700">Loading…</p>;
  if (error) return <ErrorNote text={error.message} />;
  if (!data) return null;
  const sh = data.shadow;
  const agreeRate = sh.compared ? sh.agreed / sh.compared : null;
  return (
    <div className="space-y-4">
      <Card className="p-4 sm:p-5 space-y-2">
        <h2 className="text-sm font-bold text-slate-900">How smart routing decides</h2>
        <p className="text-xs text-slate-800 leading-relaxed">
          For each order, every provider that passes the safety checks gets a score: its price,
          plus <strong>GH₵{data.weights.failurePenaltyGhs.toFixed(2)}</strong> × its recent failure rate,
          plus <strong>GH₵{data.weights.minutePenaltyGhs.toFixed(2)}</strong> × its typical delivery minutes. The lowest score wins.
          A provider with fewer than {data.weights.minSamples} finished orders is assumed to succeed 90% of the time until its own record builds up.
        </p>
        <p className="text-xs text-slate-800">
          Now: <strong>{data.mode === 'smart' ? 'Smart routing is choosing providers.' : data.mode === 'priority' ? (data.smartShadow ? 'Priority order is choosing; smart routing is recorded in the shadow.' : 'Priority order is choosing; the shadow is off.') : 'Legacy mode: EliteDataGH only, no scoring.'}</strong>
        </p>
      </Card>

      <DeliveryProgressCard />

      <Card className="p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-slate-900">Delivery record (last {data.windowDays ?? data.weights.windowDays} days)</h2>
            <p className="text-xs text-slate-700">{data.computedAt ? `Updated ${new Date(data.computedAt).toLocaleString()}. Refreshed every 15 minutes.` : 'Not worked out yet.'} Number problems aren't counted against a provider.</p>
          </div>
          {canOperate && (
            <button type="button" onClick={refresh} disabled={busy} className={cn(btn, 'border-slate-300 bg-white text-slate-900 hover:bg-slate-50')}>
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null} Recompute now
            </button>
          )}
        </div>
        <ErrorNote text={err} />
        {data.performance.length === 0 ? (
          <p className="text-sm text-slate-800">No provider orders in this period yet.</p>
        ) : (
          <TableScroll label="Delivery record by provider and network">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-slate-800 border-b border-slate-200">
                  {['Provider', 'Network', 'Orders sent', 'Delivered', 'Failed', 'Not taken', 'Success', 'Used for scoring', 'Typical delivery'].map((h) => <th key={h} scope="col" className="py-2 pr-3 font-semibold">{h}</th>)}
                </tr>
              </thead>
              <tbody>
                {data.performance.map((r) => (
                  <tr key={`${r.provider}:${r.network}`} className="border-b border-slate-100 text-slate-900">
                    <td className="py-2 pr-3 font-semibold">{PROVIDER_LABEL[r.provider] ?? r.provider}</td>
                    <td className="py-2 pr-3">{r.network}</td>
                    <td className="py-2 pr-3">{r.attempts}</td>
                    <td className="py-2 pr-3">{r.delivered}</td>
                    <td className="py-2 pr-3">{r.failed}</td>
                    <td className="py-2 pr-3">{r.notAccepted}</td>
                    <td className={cn('py-2 pr-3 font-semibold', r.rawSuccessRate !== null && r.rawSuccessRate < 0.8 ? 'text-rose-800' : '')}>{pct(r.rawSuccessRate)}</td>
                    <td className="py-2 pr-3">{pct(r.successRate)}</td>
                    <td className="py-2 pr-3">{r.medianMinutes === null ? '—' : `${r.medianMinutes} min`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        )}
      </Card>

      <Card className="p-4 sm:p-5 space-y-3">
        <h2 className="text-sm font-bold text-slate-900">Shadow comparison (last {sh.days} days)</h2>
        {sh.compared === 0 ? (
          <p className="text-sm text-slate-800">No orders compared yet. Orders routed in Priority mode with the shadow on appear here.</p>
        ) : (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <Stat label="Orders compared" value={String(sh.compared)} />
              <Stat label="Same provider picked" value={`${sh.agreed} (${pct(agreeRate)})`} />
              <Stat label="Cost if smart had picked" value={`${sh.costDifferenceGhs > 0 ? '+' : ''}GH₵${sh.costDifferenceGhs.toFixed(2)}`} hint={sh.costDifferenceGhs > 0 ? 'more in provider costs, for better expected delivery' : sh.costDifferenceGhs < 0 ? 'saved in provider costs' : 'no difference'} />
            </div>
            {sh.disagreed.length > 0 && (
              <TableScroll label="Orders where smart routing would have picked differently">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-left text-slate-800 border-b border-slate-200">
                      {['Order', 'When', 'Network', 'Sent to', 'Smart pick', 'Cost', 'Smart cost', 'Outcome'].map((h) => <th key={h} scope="col" className="py-2 pr-3 font-semibold">{h}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {sh.disagreed.map((d) => (
                      <tr key={d.orderId} className="border-b border-slate-100 text-slate-900">
                        <td className="py-2 pr-3 font-mono">{d.orderId}</td>
                        <td className="py-2 pr-3">{new Date(d.at).toLocaleString()}</td>
                        <td className="py-2 pr-3">{d.network}</td>
                        <td className="py-2 pr-3">{d.actual ? PROVIDER_LABEL[d.actual] : '—'}</td>
                        <td className="py-2 pr-3 font-semibold">{d.smart ? PROVIDER_LABEL[d.smart] : '—'}</td>
                        <td className="py-2 pr-3">{ghs(d.actualCostGhs)}</td>
                        <td className="py-2 pr-3">{ghs(d.smartCostGhs)}</td>
                        <td className="py-2 pr-3">{d.outcome.replace(/_/g, ' ')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableScroll>
            )}
          </>
        )}
      </Card>
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
      <p className="text-[11px] font-semibold text-slate-700">{label}</p>
      <p className="text-lg font-bold text-slate-900">{value}</p>
      {hint && <p className="text-[11px] text-slate-700">{hint}</p>}
    </div>
  );
}

interface VerifyNumber {
  phone: string;
  state: 'refused' | 'waiting';
  firstSeenAt: string;
  lastSeenAt: string;
  orderCount: number;
  waitingSince: string | null;
  sentToProviderAt: string | null;
}

/** Local format for emailing to DataPlug support: 0241234567. */
const localNumber = (p: string) => (p.startsWith('233') ? `0${p.slice(3)}` : p);

function VerificationTab({ canOperate }: { canOperate: boolean }) {
  const [days, setDays] = useState(30);
  const { data, loading, error, reload } = useApi<{ days: number; alertDays: number; numbers: VerifyNumber[]; longWaits: Array<{ orderId: string; phone: string; bundleLabel: string; since: string | null }> }>(`/admin/providers/data/routing/verification?days=${days}`);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const numbers = data?.numbers ?? [];
  const { pageRows: pagedNumbers, pager } = usePaged(numbers, 'admin.verifyNumbers', { resetKey: days });
  const unsent = numbers.filter((n) => !n.sentToProviderAt);
  const copy = async () => {
    const text = (unsent.length ? unsent : numbers).map((n) => localNumber(n.phone)).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setNote(`Copied ${unsent.length || numbers.length} number${(unsent.length || numbers.length) === 1 ? '' : 's'}, one per line.`);
    } catch {
      setNote('Copy failed: select the numbers in the table instead.');
    }
  };
  const markSent = async () => {
    if (!unsent.length) return;
    if (!window.confirm(`Mark ${unsent.length} number${unsent.length === 1 ? '' : 's'} as sent to DataPlug support?`)) return;
    setBusy(true);
    try {
      const r = await apiFetch<{ marked: number }>('/admin/providers/data/routing/verification/mark-sent', { method: 'POST', body: JSON.stringify({ phones: unsent.map((n) => n.phone) }) });
      setNote(`Marked ${r.marked} as sent.`);
      reload();
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-4">
      <Card>
        <div className="p-4 flex flex-wrap items-center gap-3 justify-between">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Numbers waiting for MTN verification</h2>
            <p className="text-xs text-slate-700 mt-0.5">Numbers DataPlug refused, or is holding until MTN verifies them. Copy them into an email to DataPlug support.</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="text-xs font-semibold text-slate-800 flex items-center gap-1.5">Seen in
              <select className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-900" value={days} onChange={(e) => setDays(Number(e.target.value))}>
                <option value={7}>Last 7 days</option>
                <option value={30}>Last 30 days</option>
                <option value={90}>Last 90 days</option>
              </select>
            </label>
            <button type="button" className={cn(btn, 'bg-slate-900 border-slate-900 text-white hover:bg-slate-800')} disabled={!numbers.length} onClick={copy}>Copy numbers{unsent.length ? ` (${unsent.length} not sent)` : ''}</button>
            {canOperate && <button type="button" className={cn(btn, 'bg-white border-slate-300 text-slate-800 hover:bg-slate-50')} disabled={!unsent.length || busy} onClick={markSent}>Mark as sent to DataPlug</button>}
          </div>
        </div>
        {note && <p role="status" className="px-4 pb-3 text-xs text-slate-800">{note}</p>}
      </Card>
      {data && data.longWaits.length > 0 && (
        <div role="alert" className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          {data.longWaits.length} paid order{data.longWaits.length === 1 ? ' has' : 's have'} waited over {data.alertDays} days: {data.longWaits.slice(0, 5).map((w) => w.orderId).join(', ')}{data.longWaits.length > 5 ? '…' : ''}
        </div>
      )}
      {loading && !data && <p className="text-sm text-slate-700">Loading…</p>}
      {error && <ErrorNote text={error.message} />}
      {data && (
        <Card>
          <TableScroll>
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs font-semibold text-slate-700">
                <tr>
                  <th className="px-4 py-2">Number</th>
                  <th className="px-4 py-2">State</th>
                  <th className="px-4 py-2">Orders</th>
                  <th className="px-4 py-2">First seen</th>
                  <th className="px-4 py-2">Last seen</th>
                  <th className="px-4 py-2">Sent to DataPlug</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {numbers.length === 0 && (
                  <tr><td colSpan={6} className="px-4 py-6 text-center text-slate-700">No numbers waiting in this period.</td></tr>
                )}
                {pagedNumbers.map((n) => (
                  <tr key={n.phone}>
                    <td className="px-4 py-2 font-mono text-slate-900">{localNumber(n.phone)}</td>
                    <td className="px-4 py-2">
                      <span className={cn('inline-flex rounded-full px-2 py-0.5 text-xs font-semibold', n.state === 'waiting' ? 'bg-amber-100 text-amber-900' : 'bg-rose-100 text-rose-900')}>
                        {n.state === 'waiting' ? `Waiting${n.waitingSince ? ` since ${formatDateTime(n.waitingSince)}` : ''}` : 'Refused (refunded)'}
                      </span>
                    </td>
                    <td className="px-4 py-2 text-slate-900">{n.orderCount}</td>
                    <td className="px-4 py-2 text-slate-800">{formatDateTime(n.firstSeenAt)}</td>
                    <td className="px-4 py-2 text-slate-800">{timeAgo(n.lastSeenAt)}</td>
                    <td className="px-4 py-2 text-slate-800">{n.sentToProviderAt ? formatDateTime(n.sentToProviderAt) : 'Not yet'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
          <TablePager pager={pager} label="numbers" />
        </Card>
      )}
    </div>
  );
}
