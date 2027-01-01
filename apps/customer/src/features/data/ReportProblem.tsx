import { useEffect, useState } from 'react';
import { CheckCircle2, ChevronDown, Loader2, MessageSquareWarning, Send } from 'lucide-react';
import { api, errorMessage } from '../../lib/api';
import { formatDateTime } from '../../lib/format';
import { cn } from '../../lib/utils';

interface Message { id: string; from: 'support' | 'you' | 'team'; message: string; at: string; needsResponse?: boolean }
interface Complaint {
  orderId: string;
  status: 'received' | 'checking' | 'needs_reply' | 'resolved';
  issue: 'not_received' | 'partial' | 'other';
  details: string;
  messages: Message[];
  outcome: string | null;
  outcomeText: string | null;
  canReply: boolean;
  createdAt: string;
}
interface View { complaint: Complaint | null; canReport: boolean; reportUntil: string | null; reason: string | null }

const STEPS: Array<{ id: Complaint['status'] | 'checking'; label: string }> = [
  { id: 'received', label: 'Received' },
  { id: 'checking', label: 'Being checked' },
  { id: 'resolved', label: 'Resolved' },
];
const ISSUES: Array<{ id: Complaint['issue']; label: string }> = [
  { id: 'not_received', label: 'I didn’t receive it' },
  { id: 'partial', label: 'I received less than I paid for' },
  { id: 'other', label: 'Something else' },
];
const FROM: Record<Message['from'], string> = { support: 'ProfJero support', team: 'ProfJero support', you: 'You' };

/**
 * "Didn't get it? Report a problem" on a delivered order, and the report's
 * progress afterwards. Guests use the private order link (long order ID).
 */
export function ReportProblem({ orderId, apiBase, delivered }: { orderId: string; apiBase: string; delivered: boolean }) {
  const [view, setView] = useState<View | null>(null);
  const [open, setOpen] = useState(false);
  const [issue, setIssue] = useState<Complaint['issue']>('not_received');
  const [details, setDetails] = useState('');
  const [owing, setOwing] = useState({ airtime: false, bundle: false, momo: false });
  const [reply, setReply] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const path = `${apiBase}/orders/${encodeURIComponent(orderId)}/complaint`;

  useEffect(() => {
    let cancelled = false;
    if (!delivered) return;
    api.get<View>(path).then((v) => !cancelled && setView(v)).catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [path, delivered]);

  if (!view || (!view.complaint && !view.canReport)) return null;

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const v = await api.post<View>(path, { issue, details, owingAirtime: owing.airtime, owingBundle: owing.bundle, owingMomo: owing.momo });
      setView(v);
      setOpen(false);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const sendReply = async () => {
    setBusy(true);
    setError(null);
    try {
      setView(await api.post<View>(`${path}/reply`, { message: reply }));
      setReply('');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const c = view.complaint;
  if (!c) {
    return (
      <section className="mt-5 rounded-xl border border-slate-200 dark:border-slate-700 p-4" data-testid="report-problem">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          className="w-full flex items-center justify-between gap-2 text-left"
        >
          <span className="flex items-center gap-2 text-sm font-semibold text-slate-800 dark:text-slate-100">
            <MessageSquareWarning className="w-4 h-4 text-[#1764e0] dark:text-blue-400" strokeWidth={2.25} /> Didn’t get it? Report a problem
          </span>
          <ChevronDown className={cn('w-4 h-4 text-slate-500 transition', open && 'rotate-180')} />
        </button>
        {open && (
          <div className="mt-3 space-y-3">
            <p className="text-xs text-slate-600 dark:text-slate-300">
              First check the data balance on the phone that received it (MTN: *124#, Telecel: *126#, AirtelTigo: *504#). Bundles sometimes arrive a little after the text.
              {view.reportUntil && <> You can report until {formatDateTime(view.reportUntil)}.</>}
            </p>
            <fieldset>
              <legend className="text-xs font-semibold text-slate-700 dark:text-slate-200">What happened?</legend>
              <div className="mt-1.5 grid gap-1.5">
                {ISSUES.map((i) => (
                  <label key={i.id} className={cn('flex items-center gap-2 rounded-lg border px-3 py-2 text-xs cursor-pointer', issue === i.id ? 'border-[#1764e0] bg-blue-50 dark:bg-blue-500/10 dark:border-blue-400' : 'border-slate-200 dark:border-slate-700')}>
                    <input type="radio" name="issue" value={i.id} checked={issue === i.id} onChange={() => setIssue(i.id)} className="accent-[#1764e0]" />
                    <span className="text-slate-800 dark:text-slate-100">{i.label}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            <div>
              <label htmlFor="complaint-details" className="text-xs font-semibold text-slate-700 dark:text-slate-200">Tell us more</label>
              <textarea
                id="complaint-details"
                rows={3}
                maxLength={1000}
                value={details}
                onChange={(e) => setDetails(e.target.value)}
                placeholder="For example: I checked my balance at 9 pm and the bundle isn’t there."
                className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-[#1764e0]"
              />
              <p className="text-[11px] text-slate-500 dark:text-slate-400 text-right">{details.trim().length}/1000</p>
            </div>
            <fieldset>
              <legend className="text-xs font-semibold text-slate-700 dark:text-slate-200">Tick any that apply</legend>
              <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-slate-700 dark:text-slate-200">
                {([['airtime', 'Airtime was taken'], ['bundle', 'Another bundle was taken'], ['momo', 'Mobile Money was taken twice']] as const).map(([k, label]) => (
                  <label key={k} className="flex items-center gap-1.5">
                    <input type="checkbox" checked={owing[k]} onChange={(e) => setOwing((o) => ({ ...o, [k]: e.target.checked }))} className="accent-[#1764e0]" /> {label}
                  </label>
                ))}
              </div>
            </fieldset>
            {error && <p role="alert" className="text-xs text-rose-600 dark:text-rose-400">{error}</p>}
            <button
              type="button"
              onClick={submit}
              disabled={busy || details.trim().length < 10}
              className="w-full inline-flex items-center justify-center gap-1.5 bg-[#1764e0] hover:bg-[#1257c4] disabled:opacity-60 text-white text-xs font-bold px-5 py-2.5 rounded-lg"
            >
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-3.5 h-3.5" />} Send report
            </button>
          </div>
        )}
      </section>
    );
  }

  const reached = c.status === 'resolved' ? 2 : c.status === 'received' ? 0 : 1;
  return (
    <section className="mt-5 rounded-xl border border-slate-200 dark:border-slate-700 p-4" data-testid="complaint-status" aria-live="polite">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-800 dark:text-slate-100">
        {c.status === 'resolved' ? <CheckCircle2 className="w-4 h-4 text-emerald-600" strokeWidth={2.25} /> : <MessageSquareWarning className="w-4 h-4 text-amber-600" strokeWidth={2.25} />}
        Your report
      </h2>
      <ol className="mt-3 grid grid-cols-3 gap-2" aria-label="Report progress">
        {STEPS.map((s, i) => (
          <li key={s.id} className="flex flex-col items-center gap-1 text-center">
            <span className={cn('h-1.5 w-full rounded-full', i <= reached ? (c.status === 'resolved' ? 'bg-emerald-500' : 'bg-[#1764e0]') : 'bg-slate-200 dark:bg-slate-700')} />
            <span className={cn('text-[11px] font-semibold', i <= reached ? 'text-slate-800 dark:text-slate-100' : 'text-slate-500 dark:text-slate-400')}>{s.label}</span>
          </li>
        ))}
      </ol>
      {c.status === 'needs_reply' && (
        <p className="mt-3 rounded-lg bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 px-3 py-2 text-xs text-amber-900 dark:text-amber-200">
          Support has a question for you. Please answer below so we can finish checking.
        </p>
      )}
      {c.outcomeText && (
        <p className="mt-3 rounded-lg bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/30 px-3 py-2 text-xs text-emerald-900 dark:text-emerald-200">{c.outcomeText}</p>
      )}
      <ul className="mt-3 space-y-2">
        <li className="rounded-lg bg-slate-50 dark:bg-slate-800/60 px-3 py-2 text-xs text-slate-800 dark:text-slate-100">
          <div className="flex justify-between gap-2 text-[11px] font-semibold text-slate-600 dark:text-slate-300"><span>You</span><span className="font-normal">{formatDateTime(c.createdAt)}</span></div>
          <p className="mt-0.5 whitespace-pre-wrap">{c.details}</p>
        </li>
        {c.messages.map((m) => (
          <li key={m.id} className={cn('rounded-lg px-3 py-2 text-xs', m.from === 'you' ? 'bg-slate-50 dark:bg-slate-800/60 text-slate-800 dark:text-slate-100' : 'bg-blue-50 dark:bg-blue-500/10 text-slate-900 dark:text-slate-100')}>
            <div className="flex justify-between gap-2 text-[11px] font-semibold text-slate-600 dark:text-slate-300"><span>{FROM[m.from]}</span><span className="font-normal">{formatDateTime(m.at)}</span></div>
            <p className="mt-0.5 whitespace-pre-wrap">{m.message}</p>
          </li>
        ))}
      </ul>
      {c.canReply && (
        <div className="mt-3">
          <label htmlFor="complaint-reply" className="sr-only">Your reply</label>
          <textarea
            id="complaint-reply"
            rows={2}
            maxLength={1000}
            value={reply}
            onChange={(e) => setReply(e.target.value)}
            placeholder={c.status === 'needs_reply' ? 'Your answer' : 'Add more details (optional)'}
            className="w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-[#1764e0]"
          />
          {error && <p role="alert" className="text-xs text-rose-600 dark:text-rose-400">{error}</p>}
          <button
            type="button"
            onClick={sendReply}
            disabled={busy || reply.trim().length < 2}
            className="mt-1.5 inline-flex items-center gap-1.5 bg-[#1764e0] hover:bg-[#1257c4] disabled:opacity-60 text-white text-xs font-bold px-4 py-2 rounded-lg"
          >
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />} Send
          </button>
        </div>
      )}
    </section>
  );
}
