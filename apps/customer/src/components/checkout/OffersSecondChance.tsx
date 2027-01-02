import { useEffect, useState } from 'react';
import { Check } from 'lucide-react';
import type { OrderOffersAsk, OrderOffersKind } from '@profjero/shared';
import { api } from '../../lib/api';
import { WhatsAppChannelRow } from '../WhatsAppChannel';
import { cn } from '../../lib/utils';

const NO_UNTIL = 'pjc.offersAsk.noUntil';
const SAID_YES = 'pjc.offersAsk.yes';
const QUIET_MS = 90 * 24 * 3600_000;

function read(key: string) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function write(key: string, v: string) {
  try { localStorage.setItem(key, v); } catch { /* private mode */ }
}
/** This browser already answered: yes, or no within the last 90 days. */
function quietHere() {
  if (read(SAID_YES) === '1') return true;
  const until = Number(read(NO_UNTIL) ?? 0);
  return Number.isFinite(until) && until > Date.now();
}

/**
 * A second, one-time chance for guests who didn't tick the offers box at
 * checkout. Shown quietly under a paid order (never while it's delayed or
 * failed), asked once, and never again after an answer. Everyone else sees
 * just the WhatsApp Channel row, as before.
 */
export function OffersSecondChance({ kind, orderId, active }: { kind: OrderOffersKind; orderId: string; active: boolean }) {
  const [ask, setAsk] = useState<OrderOffersAsk | null>(null);
  const [step, setStep] = useState<'ask' | 'own' | 'thanks' | 'not_own' | 'done'>('ask');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!active || quietHere()) return;
    let live = true;
    api.get<OrderOffersAsk>(`/public/offers/ask?kind=${kind}&order=${encodeURIComponent(orderId)}`, { fresh: true })
      .then((r) => { if (live) setAsk(r); })
      .catch(() => undefined);
    return () => { live = false; };
  }, [active, kind, orderId]);

  const send = async (yes: boolean, ownNumber?: boolean) => {
    setBusy(true);
    try {
      const r = await api.post<{ listed: boolean }>('/public/offers/ask', { kind, order: orderId, yes, ...(ownNumber === undefined ? {} : { ownNumber }) });
      if (!yes) {
        write(NO_UNTIL, String(Date.now() + QUIET_MS));
        setStep('done');
      } else if (r.listed) {
        write(SAID_YES, '1');
        setStep('thanks');
      } else {
        setStep('not_own');
      }
    } catch {
      setStep('done');
    } finally {
      setBusy(false);
    }
  };

  const yes = () => (kind === 'data' && ask?.ownNumberFor ? setStep('own') : void send(true));

  if (!active) return null;
  if (!ask?.ask || step === 'done') return <WhatsAppChannelRow />;

  const btn = 'inline-flex items-center justify-center rounded-lg text-xs font-bold px-3.5 py-2 disabled:opacity-60';
  return (
    <section aria-label="Offers and updates" data-testid="offers-second-chance" className="mt-5 pt-4 border-t border-dashed border-slate-200 dark:border-slate-700">
      {step === 'ask' && (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <p className="text-xs text-slate-600 dark:text-slate-300 flex-1 min-w-[220px]">Want offers and updates from ProfJero Connect and other ProfJero services?</p>
          <div className="flex items-center gap-2">
            <button type="button" disabled={busy} onClick={yes} className={cn(btn, 'bg-[#1764e0] hover:bg-[#1257c7] text-white')}>Yes, keep me posted</button>
            <button type="button" disabled={busy} onClick={() => void send(false)} className={cn(btn, 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 font-semibold')}>No thanks</button>
          </div>
        </div>
      )}
      {step === 'own' && (
        <fieldset className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <legend className="sr-only">Is {ask.ownNumberFor} your own number?</legend>
          <p aria-hidden="true" className="text-xs text-slate-600 dark:text-slate-300 flex-1 min-w-[220px]">
            Is <span className="font-mono font-semibold">{ask.ownNumberFor}</span> your own number? We only send offers to your own number{ask.hasEmail ? ' or email' : ''}.
          </p>
          <div className="flex items-center gap-2">
            <button type="button" disabled={busy} onClick={() => void send(true, true)} className={cn(btn, 'bg-[#1764e0] hover:bg-[#1257c7] text-white')}>Yes, it’s mine</button>
            <button type="button" disabled={busy} onClick={() => void send(true, false)} className={cn(btn, 'border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800')}>No</button>
          </div>
        </fieldset>
      )}
      {(step === 'thanks' || step === 'not_own') && (
        <p role="status" className="flex items-start gap-1.5 text-xs text-slate-700 dark:text-slate-200">
          <Check className="w-4 h-4 text-emerald-600 shrink-0" aria-hidden="true" />
          {step === 'thanks'
            ? 'Thanks, you’re on the list. At most one offer a day, and you can stop any time.'
            : 'No problem. We won’t use that number for offers.'}
        </p>
      )}
      <WhatsAppChannelRow className="mt-3 pt-3" />
    </section>
  );
}
