import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  AlertTriangle, CheckCircle2, Copy, Eye, GraduationCap, KeyRound, Link2, Loader2, MessageSquare, PauseCircle,
  PlayCircle, RefreshCw, RotateCcw, Save, Search, Send, Wallet, XCircle,
} from 'lucide-react';
import { Card } from '../../components/ui/Card';
import { TableScroll } from '../../components/ui/TableScroll';
import { useApi } from '../../lib/useApi';
import { apiFetch } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { formatDateTime, timeAgo } from '../../lib/datetime';
import { cn } from '../../lib/utils';

type Exam = 'bece' | 'wassce';
type Status = 'pending_payment' | 'processing' | 'on_hold' | 'delivered' | 'refunded' | 'cancelled' | 'needs_attention';

interface Product { exam: Exam; name: string; enabled: boolean; priceGhs: number | null; costGhs: number | null; inStock: boolean | null; website: string | null; profitGhs: number | null; belowCost: boolean }
interface CheckerSettings {
  products: Record<Exam, { enabled: boolean; priceGhs: number | null }>;
  holdHours: number;
  sendPhoneToSupplier: boolean;
  smsSenderId: string;
  lowBalanceGhs: number | null;
  resultsBannerEnabled: boolean;
  resultsBannerMessage: string | null;
}
interface WebhookStatus { expectedUrl: string | null; tokenSet: boolean; signingSecretSet: boolean; secretSource: string; registeredUrlMatches: boolean | null; registeredAt: string | null; registeredBy: string | null; lastWebhookAt: string | null; problems: string[]; ok: boolean }
interface Overview {
  products: Product[];
  settings: CheckerSettings;
  supplier: { configured: boolean; paused: boolean; pauseReason: string | null; balanceGhs: number | null; balanceAt: string | null; infoError: string | null; lowBalance: boolean };
  setup: { pinKey: { keySet: boolean; keyId: string | null; sampled: number; unreadable: number }; webhook: WebhookStatus };
  counts: { held: number; review: number; refundsFailed: number; delivered: number };
}
interface AdminCheckerOrder {
  id: string; exam: Exam; examName: string; quantity: number; phone: string; customerEmail: string | null; projectId: string | null;
  orderStatus: Status; paymentStatus: string; priceGhs: number; customerPaidGhs: number; costGhs: number; gatewayFeeGhs: number; profitGhs: number | null;
  holdReason: string | null; holdUntil: string | null; refundError: string | null; refundStatus: string | null; lastError: string | null;
  smsSentAt: string | null; smsError: string | null; createdAt: string; deliveredAt: string | null;
  lines: Array<{ n: number; status: string; providerOrderId: string | null; costGhs: number | null; pinStored: boolean; lastError: string | null }>;
  history: Array<{ at: string; status: string; note: string | null; actor?: string | null }>;
}

const STATUS: Record<Status, { label: string; cls: string }> = {
  pending_payment: { label: 'Awaiting payment', cls: 'bg-slate-100 text-slate-700 ring-slate-300' },
  processing: { label: 'Buying', cls: 'bg-amber-50 text-amber-800 ring-amber-200' },
  on_hold: { label: 'On hold', cls: 'bg-orange-50 text-orange-900 ring-orange-300' },
  needs_attention: { label: 'Needs attention', cls: 'bg-rose-50 text-rose-800 ring-rose-200' },
  delivered: { label: 'Delivered', cls: 'bg-emerald-50 text-emerald-800 ring-emerald-200' },
  refunded: { label: 'Refunded', cls: 'bg-violet-50 text-violet-800 ring-violet-200' },
  cancelled: { label: 'Not paid', cls: 'bg-slate-100 text-slate-700 ring-slate-300' },
};
const FILTERS = [
  { id: 'paid', label: 'Paid' },
  { id: 'on_hold', label: 'On hold' },
  { id: 'needs_attention', label: 'Needs attention' },
  { id: 'refunds', label: 'Refunds needing action' },
  { id: 'sms', label: 'Text not sent' },
  { id: 'delivered', label: 'Delivered' },
  { id: 'refunded', label: 'Refunded' },
  { id: '', label: 'All' },
];
const ghs = (n: number | null | undefined) => (n === null || n === undefined ? '—' : `GH₵${n.toFixed(2)}`);
const phone = (l: string) => (l.length === 10 ? `${l.slice(0, 3)} ${l.slice(3, 6)} ${l.slice(6)}` : l);

export function CheckersPage() {
  const { user } = useAuth();
  const role = user?.role ?? 'viewer';
  const can = {
    operate: role === 'super_admin' || role === 'admin',
    money: ['super_admin', 'admin', 'finance'].includes(role),
    resend: ['super_admin', 'admin', 'support'].includes(role),
  };
  const [params, setParams] = useSearchParams();
  const filter = FILTERS.find((f) => f.id === (params.get('filter') ?? 'paid'))?.id ?? 'paid';
  const overview = useApi<Overview>('/admin/checkers');
  const list = useApi<{ orders: AdminCheckerOrder[] }>(`/admin/checkers/orders${filter ? `?status=${filter}` : ''}`);
  const [note, setNote] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [revealed, setRevealed] = useState<Record<string, Array<{ n: number; pin: string; serial: string }>>>({});

  const run = async <T,>(key: string, fn: () => Promise<T>, ok: (r: T) => string) => {
    setBusy(key);
    setNote(null);
    try {
      const r = await fn();
      setNote({ tone: 'ok', text: ok(r) });
      overview.reload();
      list.reload();
    } catch (err) {
      setNote({ tone: 'error', text: err instanceof Error ? err.message : 'Action failed.' });
    } finally {
      setBusy(null);
    }
  };
  const post = <T,>(path: string, body: unknown = {}) => apiFetch<T>(path, { method: 'POST', body: JSON.stringify(body) });

  const orderAction = (o: AdminCheckerOrder, action: 'retry' | 'refund' | 'resend' | 'mark-refunded' | 'reveal') => {
    const label = `${o.examName} for ${phone(o.phone)}`;
    if (action === 'refund' && !window.confirm(`Refund ${ghs(o.customerPaidGhs)} in full for ${label}?\n\nOnly orders with nothing bought can be refunded.`)) return;
    if (action === 'retry' && !window.confirm(`Try to buy ${label} again now?\n\nThe same reference is used, so iDataGH never charges twice.`)) return;
    if (action === 'reveal') {
      if (!window.confirm(`Show the serial and PIN for ${label}?\n\nThis is recorded in the audit log with your name. Only do it to help the buyer.`)) return;
      return run(`${o.id}:reveal`, () => post<{ pins: Array<{ n: number; pin: string; serial: string }> }>(`/admin/checkers/orders/${o.id}/reveal`), (r) => {
        setRevealed((prev) => ({ ...prev, [o.id]: r.pins }));
        return `Showing the PIN for ${label}. Recorded in the audit log.`;
      });
    }
    if (action === 'mark-refunded') {
      const text = window.prompt(`Mark ${label} as refunded outside the platform?\n\nNothing is sent to the payment gateway. Say how and when you refunded:`, '');
      if (text === null) return;
      return run(`${o.id}:${action}`, () => post(`/admin/checkers/orders/${o.id}/mark-refunded`, { note: text }), () => `${label}: marked refunded.`);
    }
    return run(`${o.id}:${action}`, () => post<{ order?: AdminCheckerOrder; sent?: boolean }>(`/admin/checkers/orders/${o.id}/${action}`), (r) =>
      action === 'resend' ? (r.sent ? `Texted ${label} again.` : "Couldn't send the text.") : `${label}: ${r.order ? STATUS[r.order.orderStatus].label : 'done'}.`);
  };

  const orders = useMemo(() => {
    const all = list.data?.orders ?? [];
    const t = q.trim().toLowerCase().replace(/\s+/g, '');
    return t ? all.filter((o) => o.id.includes(t) || o.phone.includes(t) || (o.customerEmail ?? '').toLowerCase().includes(t)) : all;
  }, [list.data, q]);
  const ov = overview.data;

  return (
    <main className="p-4 sm:p-6 lg:p-7 space-y-6 flex-1">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="w-10 h-10 rounded-xl bg-blue-50 text-blue-700 flex items-center justify-center"><GraduationCap className="w-5 h-5" /></span>
          <div>
            <h1 className="text-xl font-extrabold text-slate-900">Results checkers</h1>
            <p className="text-sm text-slate-600">BECE and WASSCE checkers from iDataGH. PINs are encrypted and never shown here unless you reveal one.</p>
          </div>
        </div>
        <button type="button" onClick={() => run('refresh', () => post('/admin/checkers/supplier/refresh'), () => 'Stock and balance refreshed.')}
          className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-slate-300 bg-white text-sm font-semibold text-slate-800 hover:bg-slate-50">
          {busy === 'refresh' ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />} Refresh from iDataGH
        </button>
      </div>

      {note && (
        <div role={note.tone === 'error' ? 'alert' : 'status'} className={cn('p-3 rounded-lg border text-sm', note.tone === 'ok' ? 'bg-emerald-50 border-emerald-200 text-emerald-900' : 'bg-rose-50 border-rose-200 text-rose-900')}>{note.text}</div>
      )}
      {overview.error && !ov && <div role="alert" className="p-3 rounded-lg border bg-rose-50 border-rose-200 text-sm text-rose-900">Couldn't load: {overview.error.message}</div>}
      {!ov && !overview.error && <div className="p-10 flex justify-center"><Loader2 className="w-6 h-6 animate-spin text-slate-400" /></div>}

      {ov && (
        <>
          <SetupCard ov={ov} can={can} busy={busy} run={run} post={post} />
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <SupplierCard ov={ov} can={can} busy={busy} run={run} post={post} />
            <Stat icon={AlertTriangle} label="On hold / needs attention" value={`${ov.counts.held} / ${ov.counts.review}`} tone={ov.counts.held + ov.counts.review > 0 ? 'warn' : 'ok'} />
            <Stat icon={RotateCcw} label="Refunds needing action" value={String(ov.counts.refundsFailed)} tone={ov.counts.refundsFailed > 0 ? 'bad' : 'ok'} />
          </div>
          <ProductsCard ov={ov} canEdit={can.money} onSaved={(t) => { setNote({ tone: 'ok', text: t }); overview.reload(); }} onError={(t) => setNote({ tone: 'error', text: t })} />
        </>
      )}

      <Card>
        <div className="px-5 py-4 border-b border-slate-100 flex flex-wrap items-center gap-3 justify-between">
          <div role="tablist" aria-label="Order filter" className="flex flex-wrap gap-1.5">
            {FILTERS.map((f) => (
              <button key={f.id || 'all'} type="button" role="tab" aria-selected={filter === f.id} onClick={() => setParams(f.id === 'paid' ? {} : { filter: f.id || 'all' })}
                className={cn('px-3 py-1.5 rounded-full text-xs font-semibold border', filter === f.id ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50')}>
                {f.label}
              </button>
            ))}
          </div>
          <label className="relative">
            <span className="sr-only">Search orders</span>
            <Search className="w-4 h-4 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Order ID, phone or email" className="pl-8 pr-3 py-2 text-sm rounded-lg border border-slate-300 text-slate-900 placeholder:text-slate-500 w-64" />
          </label>
        </div>
        <TableScroll>
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs font-semibold text-slate-700">
              <tr>
                <th scope="col" className="px-4 py-2.5">Order</th>
                <th scope="col" className="px-4 py-2.5">Buyer</th>
                <th scope="col" className="px-4 py-2.5">Status</th>
                <th scope="col" className="px-4 py-2.5 text-right">Paid</th>
                <th scope="col" className="px-4 py-2.5 text-right">Cost</th>
                <th scope="col" className="px-4 py-2.5 text-right">Profit</th>
                <th scope="col" className="pl-4 pr-8 py-2.5">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {list.loading && !list.data && <tr><td colSpan={7} className="px-4 py-8 text-center text-slate-500"><Loader2 className="w-5 h-5 animate-spin inline" /></td></tr>}
              {list.data && orders.length === 0 && <tr><td colSpan={7} className="px-4 py-8 text-center text-slate-600">No orders here.</td></tr>}
              {orders.map((o) => {
                const st = STATUS[o.orderStatus];
                const bought = o.lines.some((l) => l.status === 'bought');
                const k = (a: string) => busy === `${o.id}:${a}`;
                return (
                  <tr key={o.id} className="align-top">
                    <td className="px-4 py-3">
                      <div className="font-semibold text-slate-900">{o.examName}{o.quantity > 1 ? ` × ${o.quantity}` : ''}</div>
                      <div className="font-mono text-[11px] text-slate-600">{o.id}</div>
                      <div className="text-[11px] text-slate-600">{formatDateTime(o.createdAt)}</div>
                    </td>
                    <td className="px-4 py-3 text-slate-800">
                      <div className="font-mono">{phone(o.phone)}</div>
                      <div className="text-[11px] text-slate-600">{o.projectId ? 'Account' : 'Guest'}{o.customerEmail ? ` · ${o.customerEmail}` : ''}</div>
                    </td>
                    <td className="px-4 py-3">
                      <span className={cn('inline-flex px-2 py-0.5 rounded-full text-[11px] font-semibold ring-1', st.cls)}>{st.label}</span>
                      {o.holdReason && o.orderStatus !== 'delivered' && <div className="mt-1 text-[11px] text-slate-700 max-w-[16rem]">{o.holdReason}</div>}
                      {o.holdUntil && o.orderStatus === 'on_hold' && <div className="text-[11px] text-slate-600">Auto-refund {timeAgo(o.holdUntil)}</div>}
                      {o.refundError && o.orderStatus !== 'refunded' && <div className="mt-1 text-[11px] font-semibold text-rose-700 max-w-[16rem]">Refund failed: {o.refundError}</div>}
                      {o.smsError && <div className="mt-1 text-[11px] text-amber-800">SMS not sent: {o.smsError}</div>}
                      {o.refundStatus === 'manual' && <div className="mt-1 text-[11px] text-slate-600">Refunded outside the platform</div>}
                      {o.lines[0]?.providerOrderId && <div className="text-[11px] text-slate-600">iDataGH #{o.lines.map((l) => l.providerOrderId).filter(Boolean).join(', #')}</div>}
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums text-slate-900">{ghs(o.customerPaidGhs)}</td>
                    <td className="px-4 py-3 text-right tabular-nums text-slate-800">{bought ? ghs(o.costGhs) : '—'}</td>
                    <td className={cn('px-4 py-3 text-right tabular-nums font-semibold', o.profitGhs !== null && o.profitGhs < 0 ? 'text-rose-700' : 'text-slate-900')}>{ghs(o.profitGhs)}</td>
                    <td className="pl-4 pr-8 py-3">
                      <div className="flex flex-wrap gap-1.5">
                        {can.operate && ['on_hold', 'needs_attention', 'processing'].includes(o.orderStatus) && !o.refundError && (
                          <Btn onClick={() => orderAction(o, 'retry')} busy={k('retry')} icon={Send}>Retry</Btn>
                        )}
                        {can.money && !bought && o.paymentStatus === 'paid' && !['refunded', 'delivered'].includes(o.orderStatus) && (
                          <Btn onClick={() => orderAction(o, 'refund')} busy={k('refund')} icon={RotateCcw}>Refund</Btn>
                        )}
                        {can.money && o.refundError && o.orderStatus !== 'refunded' && (
                          <Btn onClick={() => orderAction(o, 'mark-refunded')} busy={k('mark-refunded')} icon={CheckCircle2}>Mark refunded</Btn>
                        )}
                        {can.resend && o.orderStatus === 'delivered' && <Btn onClick={() => orderAction(o, 'resend')} busy={k('resend')} icon={MessageSquare}>Resend SMS</Btn>}
                        {can.operate && o.orderStatus === 'delivered' && !revealed[o.id] && <Btn onClick={() => orderAction(o, 'reveal')} busy={k('reveal')} icon={Eye}>Reveal PIN</Btn>}
                      </div>
                      {revealed[o.id] && (
                        <div className="mt-2 p-2 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-950 space-y-1">
                          {revealed[o.id].map((p) => <div key={p.n} className="font-mono">Serial {p.serial} · PIN {p.pin}</div>)}
                          <button type="button" onClick={() => setRevealed((prev) => { const n = { ...prev }; delete n[o.id]; return n; })} className="font-semibold underline">Hide</button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableScroll>
      </Card>
    </main>
  );
}

type Run = <T>(key: string, fn: () => Promise<T>, ok: (r: T) => string) => Promise<void>;
type Post = <T>(path: string, body?: unknown) => Promise<T>;

function Btn({ onClick, busy, icon: Icon, children }: { onClick: () => void; busy: boolean; icon: typeof Send; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} disabled={busy}
      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-60">
      {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Icon className="w-3.5 h-3.5" />} {children}
    </button>
  );
}

function Stat({ icon: Icon, label, value, tone }: { icon: typeof Send; label: string; value: string; tone: 'ok' | 'warn' | 'bad' }) {
  return (
    <Card className="p-4">
      <div className="flex items-center gap-2 text-xs font-semibold text-slate-700"><Icon className="w-4 h-4" />{label}</div>
      <div className={cn('mt-2 text-2xl font-extrabold tabular-nums', tone === 'bad' ? 'text-rose-700' : tone === 'warn' ? 'text-orange-700' : 'text-slate-900')}>{value}</div>
    </Card>
  );
}

function SupplierCard({ ov, can, busy, run, post }: { ov: Overview; can: { operate: boolean }; busy: string | null; run: Run; post: Post }) {
  const s = ov.supplier;
  return (
    <Card className="p-4">
      <div className="flex items-center gap-2 text-xs font-semibold text-slate-700"><Wallet className="w-4 h-4" />iDataGH wallet</div>
      <div className={cn('mt-2 text-2xl font-extrabold tabular-nums', s.lowBalance ? 'text-rose-700' : 'text-slate-900')}>{ghs(s.balanceGhs)}</div>
      <div className="text-[11px] text-slate-600">{s.balanceAt ? `Checked ${timeAgo(s.balanceAt)}` : 'Not checked yet'}{s.lowBalance ? ' · below your alert level' : ''}</div>
      {s.infoError && <div className="mt-1 text-[11px] text-rose-700">{s.infoError}</div>}
      {s.paused && (
        <div className="mt-2 p-2 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-900">
          <div className="flex items-center gap-1.5 font-semibold"><PauseCircle className="w-4 h-4" />Requests stopped</div>
          <div className="mt-0.5">{s.pauseReason}</div>
          {can.operate && (
            <button type="button" onClick={() => run('resume', () => post('/admin/checkers/supplier/resume'), () => 'iDataGH requests resumed.')}
              className="mt-2 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-rose-700 text-white text-xs font-semibold">
              {busy === 'resume' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <PlayCircle className="w-3.5 h-3.5" />} Resume
            </button>
          )}
        </div>
      )}
    </Card>
  );
}

function SetupCard({ ov, can, busy, run, post }: { ov: Overview; can: { operate: boolean }; busy: string | null; run: Run; post: Post }) {
  const w = ov.setup.webhook;
  const k = ov.setup.pinKey;
  const [recovery, setRecovery] = useState<{ scanned: number; recovered: number; failed: number } | null>(null);
  const items = [
    { ok: ov.supplier.configured, label: 'iDataGH API key', hint: ov.supplier.configured ? 'Set on the API.' : 'Add IDATAGH_API_KEY to the API Worker (Cloudflare → Variables and secrets).' },
    { ok: k.keySet, label: 'PIN encryption key', hint: k.keySet ? `Set (key ${k.keyId}).` : 'Add CHECKER_PIN_KEY to the API Worker. Nothing can be sold until it is set.' },
    { ok: w.ok, label: 'Webhook', hint: w.ok ? `Registered${w.registeredAt ? ` ${timeAgo(w.registeredAt)}` : ''}${w.lastWebhookAt ? ` · last event ${timeAgo(w.lastWebhookAt)}` : ''}.` : w.problems.join(' ') || 'Not registered.' },
  ];
  const allOk = items.every((i) => i.ok) && k.unreadable === 0;
  const recover = async () => {
    if (!window.confirm('Fetch every PIN that the current key can\'t read again from iDataGH, and store it with the current key?\n\nUse this only if CHECKER_PIN_KEY was lost or changed.')) return;
    let cursor: string | null = null;
    const total = { scanned: 0, recovered: 0, failed: 0 };
    await run('recover', async () => {
      for (let i = 0; i < 200; i++) {
        const r: { scanned: number; recovered: number; failed: number; nextCursor: string | null } = await post('/admin/checkers/recovery/pins', { cursor });
        total.scanned += r.scanned; total.recovered += r.recovered; total.failed += r.failed;
        setRecovery({ ...total });
        cursor = r.nextCursor;
        if (!cursor) break;
      }
      return total;
    }, (t) => `Recovery done: ${t.recovered} PIN${t.recovered === 1 ? '' : 's'} re-stored${t.failed ? `, ${t.failed} couldn't be fetched` : ''}.`);
  };
  return (
    <Card className={cn('p-5', !allOk && 'border-amber-300')}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2"><KeyRound className="w-4 h-4" />Setup</h2>
        {allOk && <span className="text-xs font-semibold text-emerald-700 flex items-center gap-1"><CheckCircle2 className="w-4 h-4" />Ready</span>}
      </div>
      <ul className="mt-3 grid gap-2 sm:grid-cols-3">
        {items.map((i) => (
          <li key={i.label} className="flex items-start gap-2 text-sm">
            {i.ok ? <CheckCircle2 className="w-4 h-4 mt-0.5 text-emerald-600 shrink-0" /> : <XCircle className="w-4 h-4 mt-0.5 text-rose-600 shrink-0" />}
            <span><span className="font-semibold text-slate-900">{i.label}</span><span className="block text-xs text-slate-600">{i.hint}</span></span>
          </li>
        ))}
      </ul>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        {w.expectedUrl && (
          <button type="button" onClick={() => void navigator.clipboard.writeText(w.expectedUrl!)} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50">
            <Copy className="w-3.5 h-3.5" /> Copy webhook address
          </button>
        )}
        {can.operate && w.tokenSet && (
          <button type="button" onClick={() => run('register', () => post<WebhookStatus>('/admin/checkers/webhook/register'), (r) => (r.ok ? 'Webhook registered with iDataGH. Its signing secret is stored encrypted.' : `Registered, but: ${r.problems.join(' ')}`))}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-slate-900 text-white text-xs font-semibold">
            {busy === 'register' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Link2 className="w-3.5 h-3.5" />} {w.registeredAt ? 'Register again' : 'Register webhook with iDataGH'}
          </button>
        )}
      </div>
      {k.keySet && k.unreadable > 0 && (
        <div className="mt-4 p-3 rounded-lg bg-rose-50 border border-rose-200 text-sm text-rose-900">
          <p className="font-semibold">{k.unreadable} of the last {k.sampled} PINs can't be read with the current key.</p>
          <p className="text-xs mt-0.5">This happens if CHECKER_PIN_KEY was changed or lost. Recovery fetches them again from iDataGH and stores them with the current key.</p>
          {can.operate && (
            <button type="button" onClick={recover} disabled={busy === 'recover'} className="mt-2 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-rose-700 text-white text-xs font-semibold disabled:opacity-60">
              {busy === 'recover' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />} Re-fetch PINs from iDataGH
            </button>
          )}
          {recovery && <p className="mt-1 text-xs">Checked {recovery.scanned} · re-stored {recovery.recovered} · failed {recovery.failed}</p>}
        </div>
      )}
    </Card>
  );
}

function ProductsCard({ ov, canEdit, onSaved, onError }: { ov: Overview; canEdit: boolean; onSaved: (t: string) => void; onError: (t: string) => void }) {
  const [form, setForm] = useState<CheckerSettings>(ov.settings);
  const [saving, setSaving] = useState(false);
  const dirty = JSON.stringify(form) !== JSON.stringify(ov.settings);
  const setProduct = (exam: Exam, patch: Partial<{ enabled: boolean; priceGhs: number | null }>) =>
    setForm((f) => ({ ...f, products: { ...f.products, [exam]: { ...f.products[exam], ...patch } } }));
  const save = async () => {
    setSaving(true);
    try {
      await apiFetch('/admin/settings/checkers', { method: 'PUT', body: JSON.stringify(form) });
      onSaved('Checker settings saved.');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Save failed.');
    } finally {
      setSaving(false);
    }
  };
  const field = 'px-2.5 py-1.5 rounded-md border border-slate-300 text-sm text-slate-900 bg-white disabled:bg-slate-50';
  return (
    <Card className="p-5 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-bold text-slate-900">Products and prices</h2>
        {canEdit && (
          <button type="button" onClick={save} disabled={!dirty || saving} className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-blue-700 text-white text-sm font-semibold disabled:opacity-50">
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />} Save
          </button>
        )}
      </div>
      <TableScroll>
        <table className="w-full text-sm">
          <thead className="text-left text-xs font-semibold text-slate-700 bg-slate-50">
            <tr><th scope="col" className="px-3 py-2">Exam</th><th scope="col" className="px-3 py-2">On sale</th><th scope="col" className="px-3 py-2">Your price</th><th scope="col" className="px-3 py-2 text-right">iDataGH cost</th><th scope="col" className="px-3 py-2">Stock</th><th scope="col" className="pl-3 pr-8 py-2 text-right">Profit / sale</th></tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {ov.products.map((p) => {
              const f = form.products[p.exam];
              return (
                <tr key={p.exam} className={cn(p.belowCost && 'bg-rose-50')}>
                  <td className="px-3 py-2.5 font-semibold text-slate-900">{p.name}</td>
                  <td className="px-3 py-2.5">
                    <label className="inline-flex items-center gap-2 text-slate-800">
                      <input type="checkbox" checked={f.enabled} disabled={!canEdit} onChange={(e) => setProduct(p.exam, { enabled: e.target.checked })} className="w-4 h-4" />
                      <span className="text-xs">{f.enabled ? 'Yes' : 'No'}</span>
                    </label>
                  </td>
                  <td className="px-3 py-2.5">
                    <label className="sr-only" htmlFor={`price-${p.exam}`}>{p.name} price (GH₵)</label>
                    <input id={`price-${p.exam}`} type="number" min="0.5" step="0.01" inputMode="decimal" value={f.priceGhs ?? ''} disabled={!canEdit}
                      onChange={(e) => setProduct(p.exam, { priceGhs: e.target.value === '' ? null : Number(e.target.value) })} placeholder="Set a price" className={cn(field, 'w-28')} />
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums text-slate-800">{ghs(p.costGhs)}</td>
                  <td className="px-3 py-2.5 text-xs">{p.inStock === null ? <span className="text-slate-600">Unknown</span> : p.inStock ? <span className="text-emerald-700 font-semibold">In stock</span> : <span className="text-rose-700 font-semibold">Out of stock</span>}</td>
                  <td className={cn('pl-3 pr-8 py-2.5 text-right tabular-nums font-semibold', p.belowCost ? 'text-rose-700' : 'text-slate-900')}>
                    {ghs(p.profitGhs)}{p.belowCost && <span className="block text-[11px]">Below cost</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </TableScroll>
      <p className="text-xs text-slate-600">Profit per sale = your price + service charge − payment gateway fee − iDataGH cost (saved prices). An exam is only sold when it's on sale, priced and in stock.</p>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4 border-t border-slate-100 pt-4">
        <label className="text-xs font-semibold text-slate-700">Hold before auto-refund (hours)
          <input type="number" min="1" max="48" value={form.holdHours} disabled={!canEdit} onChange={(e) => setForm({ ...form, holdHours: Number(e.target.value) })} className={cn(field, 'mt-1 w-full')} />
        </label>
        <label className="text-xs font-semibold text-slate-700">SMS Sender ID
          <input value={form.smsSenderId ?? ''} maxLength={11} disabled={!canEdit} onChange={(e) => setForm({ ...form, smsSenderId: e.target.value })} className={cn(field, 'mt-1 w-full')} />
          <span className="mt-1 block text-[11px] font-normal text-slate-600">Must be approved at Arkesel. If a text fails, the order still completes and you get an alert.</span>
        </label>
        <label className="text-xs font-semibold text-slate-700">Low-balance alert (GH₵)
          <input type="number" min="0" step="1" value={form.lowBalanceGhs ?? ''} disabled={!canEdit} onChange={(e) => setForm({ ...form, lowBalanceGhs: e.target.value === '' ? null : Number(e.target.value) })} className={cn(field, 'mt-1 w-full')} />
        </label>
        <label className="flex items-start gap-2 text-xs font-semibold text-slate-700 sm:mt-5">
          <input type="checkbox" checked={form.sendPhoneToSupplier} disabled={!canEdit} onChange={(e) => setForm({ ...form, sendPhoneToSupplier: e.target.checked })} className="w-4 h-4 mt-0.5" />
          <span>Share the buyer's phone with iDataGH<span className="block font-normal text-slate-600">Off: iDataGH may text the PIN too, so we keep it to ourselves.</span></span>
        </label>
      </div>
      <div className="grid gap-3 sm:grid-cols-[auto_1fr] items-start border-t border-slate-100 pt-4">
        <label className="flex items-center gap-2 text-xs font-semibold text-slate-700">
          <input type="checkbox" checked={form.resultsBannerEnabled} disabled={!canEdit} onChange={(e) => setForm({ ...form, resultsBannerEnabled: e.target.checked })} className="w-4 h-4" />
          Results-day banner
        </label>
        <label className="text-xs font-semibold text-slate-700">
          <span className="sr-only">Banner message</span>
          <input value={form.resultsBannerMessage ?? ''} maxLength={160} disabled={!canEdit} onChange={(e) => setForm({ ...form, resultsBannerMessage: e.target.value })} placeholder="e.g. BECE 2026 results are out. Get your checker now." className={cn(field, 'w-full')} />
        </label>
      </div>
    </Card>
  );
}
