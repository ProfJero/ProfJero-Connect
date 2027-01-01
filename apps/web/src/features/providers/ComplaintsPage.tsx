import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowLeft, CheckCircle2, Hand, Loader2, MessageSquareWarning, RefreshCw, Send, StickyNote } from 'lucide-react';
import { Card } from '../../components/ui/Card';
import { useApi } from '../../lib/useApi';
import { apiFetch } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { formatDateTime, timeAgo } from '../../lib/datetime';
import { cn } from '../../lib/utils';

interface Message { id: string; from: 'support' | 'you' | 'team'; message: string; at: string; needsResponse?: boolean }
interface AdminComplaint {
  orderId: string;
  ref: string | null;
  status: 'received' | 'checking' | 'needs_reply' | 'resolved';
  issue: 'not_received' | 'partial' | 'other';
  details: string;
  messages: Message[];
  outcome: 'provider_refunded' | 'confirmed_sent' | 'resent' | 'closed' | null;
  outcomeText: string | null;
  canReply: boolean;
  createdAt: string;
  updatedAt: string;
  provider: string | null;
  providerLabel: string;
  providerComplaintId: string | null;
  providerStatus: string | null;
  manual: boolean;
  manualReason: string | null;
  providerError: string | null;
  owing: { airtime: boolean; bundle: boolean; momo: boolean };
  evidence: Array<{ url: string; at: string | null }>;
  notes: Array<{ by: string; note: string; at: string }>;
  network: string;
  bundleLabel: string;
  recipientNumber: string;
  deliveredAt: string | null;
  customer: string;
  lastProviderUpdateAt: string | null;
}

const FILTERS = [
  { id: 'open', label: 'Open' },
  { id: 'needs_team', label: 'Needs us' },
  { id: 'resolved', label: 'Resolved' },
  { id: 'all', label: 'All' },
] as const;

const STATUS: Record<AdminComplaint['status'], { label: string; cls: string }> = {
  received: { label: 'Received', cls: 'bg-blue-50 text-blue-800 ring-blue-200' },
  checking: { label: 'Being checked', cls: 'bg-amber-50 text-amber-800 ring-amber-200' },
  needs_reply: { label: 'Waiting for the customer', cls: 'bg-orange-50 text-orange-900 ring-orange-300' },
  resolved: { label: 'Resolved', cls: 'bg-emerald-50 text-emerald-800 ring-emerald-200' },
};
const ISSUE: Record<AdminComplaint['issue'], string> = { not_received: 'Not received', partial: 'Received less', other: 'Something else' };
const OUTCOME: Record<NonNullable<AdminComplaint['outcome']>, string> = {
  provider_refunded: 'Provider refunded us: in Refunds needing action',
  confirmed_sent: 'Network confirms it was delivered',
  resent: 'Sent again after the report',
  closed: 'Closed with support’s answer',
};
const FROM: Record<Message['from'], string> = { support: 'Provider support', you: 'Customer', team: 'Our team' };

const phone = (n: string) => {
  const l = n.startsWith('233') ? `0${n.slice(3)}` : n;
  return l.length === 10 ? `${l.slice(0, 3)} ${l.slice(3, 6)} ${l.slice(6)}` : l;
};

/** Admin → Data orders → Complaints ("Report a problem" from customers). */
export function ComplaintsPage() {
  const [params, setParams] = useSearchParams();
  const filter = FILTERS.find((f) => f.id === params.get('filter'))?.id ?? 'open';
  const { data, loading, error, reload } = useApi<{ complaints: AdminComplaint[] }>(`/admin/providers/data/complaints?filter=${filter}`);
  const { user } = useAuth();
  const role = user?.role ?? 'viewer';
  const canOperate = ['super_admin', 'admin', 'support'].includes(role);
  const canDecide = ['super_admin', 'admin'].includes(role);
  const list = data?.complaints ?? [];

  return (
    <main className="p-4 sm:p-6 lg:p-7 space-y-5 flex-1">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3.5">
          <div className="w-11 h-11 rounded-xl bg-[#1976d2] flex items-center justify-center text-white shadow-sm shrink-0">
            <MessageSquareWarning className="w-6 h-6" strokeWidth={2} />
          </div>
          <div>
            <h1 className="text-xl font-bold text-slate-900 tracking-tight">Complaints</h1>
            <p className="text-xs text-slate-600 mt-0.5">
              “Report a problem” on delivered data orders. DataPlug and OrderMart reports go to the provider automatically; EliteDataGH ones are handled here by hand.
              Nothing is refunded to the customer automatically.
            </p>
          </div>
        </div>
        <div className="flex gap-2">
          <button type="button" onClick={reload} className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-lg border border-slate-300 bg-white text-slate-800 text-xs font-semibold hover:bg-slate-50 transition">
            <RefreshCw className={cn('w-3.5 h-3.5', loading && 'animate-spin')} strokeWidth={2.5} /> Reload
          </button>
          <Link to="/providers/data/orders" className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-lg border border-slate-300 bg-white text-slate-800 text-xs font-semibold hover:bg-slate-50 transition">
            <ArrowLeft className="w-3.5 h-3.5" strokeWidth={2.5} /> Data orders
          </Link>
        </div>
      </div>

      <Card className="p-3 sm:p-4">
        <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Complaint filter">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              role="tab"
              aria-selected={f.id === filter}
              onClick={() => setParams(f.id === 'open' ? {} : { filter: f.id }, { replace: true })}
              className={cn('px-3 py-1.5 rounded-lg text-xs font-semibold border transition', f.id === filter ? 'bg-[#1976d2] border-[#1976d2] text-white' : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50')}
            >
              {f.label}
            </button>
          ))}
        </div>
      </Card>

      {error && <p role="alert" className="text-sm text-rose-700">{error.message}</p>}
      {!loading && !error && list.length === 0 && (
        <Card className="p-8 text-center">
          <CheckCircle2 className="w-8 h-8 text-emerald-600 mx-auto" strokeWidth={2} />
          <p className="mt-2 text-sm font-semibold text-slate-800">No complaints here</p>
          <p className="text-xs text-slate-600 mt-1">Customers can report a problem on a delivered order for up to 7 days (3 for OrderMart orders).</p>
        </Card>
      )}
      <div className="space-y-4" data-testid="complaints-list">
        {list.map((c) => (
          <ComplaintCard key={c.orderId} c={c} canOperate={canOperate} canDecide={canDecide} onChange={reload} />
        ))}
      </div>
    </main>
  );
}

function ComplaintCard({ c, canOperate, canDecide, onChange }: { c: AdminComplaint; canOperate: boolean; canDecide: boolean; onChange: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [reply, setReply] = useState('');
  const [note, setNote] = useState('');
  const [outcome, setOutcome] = useState<'confirmed_sent' | 'resent' | 'provider_refunded' | 'closed'>('confirmed_sent');
  const [outcomeNote, setOutcomeNote] = useState('');
  const question = c.messages.some((m) => m.needsResponse);
  const base = `/admin/providers/data/complaints/${c.orderId}`;

  const act = async (what: string, path: string, body?: unknown) => {
    setBusy(what);
    setErr(null);
    try {
      await apiFetch(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) });
      setReply('');
      setNote('');
      setOutcomeNote('');
      onChange();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };
  const st = STATUS[c.status];
  const input = 'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-[#1976d2]';
  const btn = 'inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold transition disabled:opacity-60';

  return (
    <div data-testid="complaint-card"><Card className="p-4 sm:p-5">
      <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Link to={`/providers/data/orders?q=${encodeURIComponent(c.ref ?? c.orderId)}`} className="font-mono text-sm font-bold text-[#1565c0] hover:underline">{c.ref ?? c.orderId}</Link>
            <span className={cn('px-2 py-0.5 rounded-full text-[11px] font-semibold ring-1', st.cls)}>{st.label}</span>
            <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-800 ring-1 ring-slate-300">{c.providerLabel}</span>
            {c.manual && c.status !== 'resolved' && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-rose-50 text-rose-800 ring-1 ring-rose-200"><Hand className="w-3 h-3" /> Handle by hand</span>
            )}
          </div>
          <p className="mt-1.5 text-xs text-slate-700">
            <strong className="font-semibold text-slate-900">{ISSUE[c.issue]}</strong> · {c.bundleLabel} to <span className="font-mono">{phone(c.recipientNumber)}</span> · {c.customer}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-600">
            Reported {formatDateTime(c.createdAt)}{c.deliveredAt ? ` · delivered ${formatDateTime(c.deliveredAt)}` : ''}
            {c.providerComplaintId ? ` · provider ref ${c.providerComplaintId}` : ''}
            {c.providerStatus ? ` · provider status “${c.providerStatus}”` : ''}
            {c.lastProviderUpdateAt ? ` · last update ${timeAgo(c.lastProviderUpdateAt)}` : ''}
          </p>
        </div>
        {canOperate && c.status !== 'resolved' && (
          <button type="button" disabled={busy !== null} onClick={() => act('refresh', `${base}/refresh`)} className={cn(btn, 'border border-slate-300 bg-white text-slate-800 hover:bg-slate-50 shrink-0')}>
            <RefreshCw className={cn('w-3.5 h-3.5', busy === 'refresh' && 'animate-spin')} /> Check provider now
          </button>
        )}
      </div>

      <blockquote className="mt-3 rounded-lg bg-slate-50 border border-slate-200 px-3 py-2 text-xs text-slate-800 whitespace-pre-wrap">{c.details}</blockquote>
      {(c.owing.airtime || c.owing.bundle || c.owing.momo) && (
        <p className="mt-1.5 text-[11px] text-slate-700">Customer says they are owed: {[c.owing.airtime && 'airtime', c.owing.bundle && 'a bundle', c.owing.momo && 'mobile money'].filter(Boolean).join(', ')}</p>
      )}
      {c.manual && c.manualReason && c.status !== 'resolved' && (
        <p className="mt-2 rounded-lg bg-rose-50 border border-rose-200 px-3 py-2 text-xs text-rose-900">{c.manualReason}</p>
      )}
      {c.outcome && (
        <p className={cn('mt-2 rounded-lg px-3 py-2 text-xs border', c.outcome === 'provider_refunded' ? 'bg-amber-50 border-amber-300 text-amber-950' : 'bg-emerald-50 border-emerald-200 text-emerald-900')}>
          <strong className="font-semibold">{OUTCOME[c.outcome]}.</strong>{' '}
          {c.outcome === 'provider_refunded' ? <Link to="/providers/data/orders?filter=refunds" className="font-semibold underline">Refund or replace it</Link> : c.outcomeText}
        </p>
      )}

      {c.messages.length > 0 && (
        <ol className="mt-3 space-y-2" aria-label="Messages">
          {c.messages.map((m) => (
            <li key={m.id} className={cn('rounded-lg px-3 py-2 text-xs border', m.from === 'support' ? 'bg-blue-50 border-blue-200 text-blue-950' : m.from === 'team' ? 'bg-slate-50 border-slate-200 text-slate-900' : 'bg-white border-slate-300 text-slate-900')}>
              <div className="flex justify-between gap-2 text-[11px] font-semibold text-slate-700">
                <span>{FROM[m.from]}{m.needsResponse ? ' · asked a question' : ''}</span>
                <span className="font-normal">{formatDateTime(m.at)}</span>
              </div>
              <p className="mt-0.5 whitespace-pre-wrap">{m.message}</p>
            </li>
          ))}
        </ol>
      )}
      {c.evidence.length > 0 && (
        <p className="mt-2 text-[11px] text-slate-700">Evidence: {c.evidence.map((e, i) => <a key={e.url} href={e.url} target="_blank" rel="noreferrer noopener" className="font-semibold text-[#1565c0] underline mr-2">file {i + 1}</a>)}</p>
      )}
      {c.notes.length > 0 && (
        <details className="mt-2">
          <summary className="text-[11px] font-semibold text-slate-700 cursor-pointer">Team notes ({c.notes.length})</summary>
          <ul className="mt-1 space-y-1">
            {c.notes.map((n, i) => <li key={i} className="text-[11px] text-slate-700"><span className="font-semibold">{n.by.replace(/^admin:/, '')}</span> · {formatDateTime(n.at)}: {n.note}</li>)}
          </ul>
        </details>
      )}

      {canOperate && c.status !== 'resolved' && (
        <div className="mt-4 grid gap-3 lg:grid-cols-2">
          <div>
            <label htmlFor={`reply-${c.orderId}`} className="text-[11px] font-semibold text-slate-800">{question ? 'Answer support for the customer' : 'Reply to the customer'}</label>
            <textarea id={`reply-${c.orderId}`} rows={2} maxLength={1000} className={cn(input, 'mt-1')} value={reply} onChange={(e) => setReply(e.target.value)} placeholder={question ? 'This goes to the provider’s support.' : 'The customer sees this on their order.'} />
            <div className="mt-1.5 flex flex-wrap gap-2">
              <button type="button" disabled={busy !== null || reply.trim().length < 2} onClick={() => act('reply', `${base}/reply`, { message: reply })} className={cn(btn, 'bg-[#1976d2] text-white hover:bg-[#1565c0]')}>
                {busy === 'reply' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />} Send
              </button>
              <input aria-label="Team note" className={cn(input, 'flex-1 min-w-[10rem]')} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Private team note" maxLength={500} />
              <button type="button" disabled={busy !== null || note.trim().length < 2} onClick={() => act('note', `${base}/note`, { note })} className={cn(btn, 'border border-slate-300 bg-white text-slate-800 hover:bg-slate-50')}>
                <StickyNote className="w-3.5 h-3.5" /> Add note
              </button>
            </div>
          </div>
          {canDecide && (
            <div>
              <label htmlFor={`outcome-${c.orderId}`} className="text-[11px] font-semibold text-slate-800">Record the outcome</label>
              <div className="mt-1 flex flex-col sm:flex-row gap-2">
                <select id={`outcome-${c.orderId}`} className={cn(input, 'sm:w-56')} value={outcome} onChange={(e) => setOutcome(e.target.value as typeof outcome)}>
                  <option value="confirmed_sent">Network confirms delivered</option>
                  <option value="resent">Sent again</option>
                  <option value="provider_refunded">Provider refunded us</option>
                  <option value="closed">Close (other)</option>
                </select>
                <input aria-label="Outcome note" className={input} value={outcomeNote} onChange={(e) => setOutcomeNote(e.target.value)} placeholder="What the provider said (required)" maxLength={500} />
              </div>
              <button type="button" disabled={busy !== null || outcomeNote.trim().length < 3} onClick={() => act('outcome', `${base}/outcome`, { outcome, note: outcomeNote })} className={cn(btn, 'mt-1.5 bg-emerald-700 text-white hover:bg-emerald-800')}>
                {busy === 'outcome' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />} Save outcome
              </button>
              <p className="mt-1 text-[11px] text-slate-600">“Provider refunded us” moves the order to Refunds needing action. The customer is not refunded until you refund or replace it there.</p>
            </div>
          )}
        </div>
      )}
      {err && <p role="alert" className="mt-2 text-xs text-rose-700">{err}</p>}
    </Card></div>
  );
}
