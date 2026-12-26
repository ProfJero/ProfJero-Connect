import { useState } from 'react';
import { Link } from 'react-router-dom';
import { RotateCcw, CheckCircle2 } from 'lucide-react';
import { api, errorMessage } from '../../lib/api';
import { btnPrimary, btnSecondary, cardClass } from '../../components/ui/buttons';
import { Spinner } from '../../components/ui/States';
import { formatPhone } from '../../lib/format';
import { cn } from '../../lib/utils';

interface ResendList {
  pending: { recordId: string; recipient: string; message: string; units: number }[];
  resent: { recipient: string; resentBatchId: string }[];
  resendBatchId: string | null;
}

/**
 * Messages of this send that never left (a fault on our side, settled and
 * refunded): the exact list, and one button to send just those, once.
 */
export function ResendUnsentCard({ batchId, neverSent, viaApi = false, onDone }: { batchId: string; neverSent: number; viaApi?: boolean; onDone: () => void }) {
  const [list, setList] = useState<ResendList | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  if (neverSent === 0) return null;

  const load = async () => {
    setError(null);
    try {
      setList(await api.get<ResendList>(`/customer/sms/batches/${encodeURIComponent(batchId)}/unsent`));
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  const resend = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<{ batch: { id: string }; count: number; replayed: boolean }>(`/customer/sms/batches/${encodeURIComponent(batchId)}/resend-unsent`, {});
      setDone(r.batch.id);
      setConfirming(false);
      setList(null);
      onDone();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const units = list?.pending.reduce((s, p) => s + p.units, 0) ?? 0;

  return (
    <section className={cn(cardClass, 'p-5 border-amber-200 dark:border-amber-900/60')} aria-labelledby="unsent-title">
      <h2 id="unsent-title" className="text-sm font-bold text-slate-900 dark:text-slate-100">
        {neverSent} message{neverSent === 1 ? ' was' : 's were'} never sent
      </h2>
      <p className="text-xs text-slate-600 dark:text-slate-300 mt-1 leading-relaxed">
        A fault on our side stopped {neverSent === 1 ? 'it' : 'them'} before reaching the network. The units are back in your wallet. You can send exactly
        these again; numbers that already got your message are not included.
      </p>

      {viaApi ? (
        <p className="mt-3 text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
          This send came through your API, so resend these from your own system: your API shows each one as failed (not sent). If you&apos;d like us to
          resend them for you, contact support.
        </p>
      ) : done ? (
        <p className="mt-3 text-xs text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5" role="status">
          <CheckCircle2 className="w-4 h-4" aria-hidden /> Sent again.{' '}
          <Link className="font-semibold underline" to={`/messaging/history/${encodeURIComponent(done)}`}>
            See the new send
          </Link>
        </p>
      ) : !list ? (
        <button type="button" onClick={() => void load()} className={cn(btnSecondary, 'mt-3')}>
          <RotateCcw className="w-3.5 h-3.5" aria-hidden /> Review and resend
        </button>
      ) : list.pending.length === 0 ? (
        <p className="mt-3 text-xs text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5">
          <CheckCircle2 className="w-4 h-4" aria-hidden /> Already sent again.
          {list.resendBatchId && (
            <Link className="font-semibold underline" to={`/messaging/history/${encodeURIComponent(list.resendBatchId)}`}>
              See the new send
            </Link>
          )}
        </p>
      ) : (
        <div className="mt-3 space-y-3">
          <ul className="max-h-48 overflow-y-auto rounded-lg border border-slate-200 dark:border-slate-700 divide-y divide-slate-100 dark:divide-slate-800" aria-label="Messages to resend">
            {list.pending.map((p) => (
              <li key={p.recordId} className="px-3 py-2 text-xs">
                <span className="font-semibold text-slate-800 dark:text-slate-100">{formatPhone(p.recipient)}</span>
                <span className="block text-slate-500 dark:text-slate-400 truncate">{p.message}</span>
              </li>
            ))}
          </ul>
          {!confirming ? (
            <button type="button" onClick={() => setConfirming(true)} className={btnPrimary}>
              Resend {list.pending.length} message{list.pending.length === 1 ? '' : 's'}
            </button>
          ) : (
            <div className="rounded-lg bg-slate-50 dark:bg-slate-800/60 p-3 space-y-2" role="group" aria-label="Confirm resend">
              <p className="text-xs text-slate-700 dark:text-slate-200">
                This sends {list.pending.length} message{list.pending.length === 1 ? '' : 's'} as a new send and uses {units} unit{units === 1 ? '' : 's'} from your wallet.
              </p>
              <div className="flex gap-2">
                <button type="button" onClick={() => void resend()} disabled={busy} className={btnPrimary}>
                  {busy ? <Spinner /> : null} Send now
                </button>
                <button type="button" onClick={() => setConfirming(false)} disabled={busy} className={btnSecondary}>
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      )}
      {error && (
        <p className="mt-2 text-xs text-rose-700 dark:text-rose-400" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
