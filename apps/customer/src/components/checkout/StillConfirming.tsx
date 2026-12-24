import { useContext, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, Copy, Hourglass, Loader2, RefreshCw } from 'lucide-react';
import { AccountContext } from '../../lib/account';
import type { PaymentCheck } from '../../lib/paystack';

const SUPPORT_EMAIL_FALLBACK = (import.meta.env.VITE_SUPPORT_EMAIL as string | undefined) || '';

/**
 * Shown when the customer started paying but the gateway hadn't confirmed
 * within the time limit. Keeps checking quietly in the background and moves
 * on by itself once the payment confirms.
 */
export function StillConfirming({
  reference,
  check,
  onPaid,
  ordersHref,
  ordersLabel = 'My orders',
  everyMs = (typeof window !== 'undefined' && window.__pjCheckoutTiming?.everyMs) || 10_000,
}: {
  reference: string;
  check: () => Promise<PaymentCheck>;
  onPaid: () => void;
  ordersHref: string;
  ordersLabel?: string;
  everyMs?: number;
}) {
  const account = useContext(AccountContext);
  const supportEmail = account?.config.supportEmail || SUPPORT_EMAIL_FALLBACK;
  const [copied, setCopied] = useState(false);
  const [checking, setChecking] = useState(true);
  // After the automatic checks stop: one check per tap, with a short pause between taps.
  const [manual, setManual] = useState<'idle' | 'checking' | 'not_yet' | 'error'>('idle');
  const [cooling, setCooling] = useState(false);
  const checkAgain = async () => {
    if (manual === 'checking' || cooling) return;
    setManual('checking');
    try {
      const r = await check();
      if (r === 'paid') return paidRef.current();
      setManual('not_yet');
    } catch {
      setManual('error');
    }
    setCooling(true);
    window.setTimeout(() => setCooling(false), 5000);
  };
  const paidRef = useRef(onPaid);
  useEffect(() => {
    paidRef.current = onPaid;
  }, [onPaid]);

  useEffect(() => {
    let stop = false;
    let n = 0;
    let timer: number | undefined;
    const tick = async () => {
      if (stop) return;
      const r = await check().catch((): PaymentCheck => 'pending');
      if (stop) return;
      if (r === 'paid') return paidRef.current();
      // Two minutes of quiet checks (each reads the database); after that, My Orders and the bell take over.
      if (++n >= 12) return setChecking(false);
      timer = window.setTimeout(tick, everyMs);
    };
    timer = window.setTimeout(tick, everyMs);
    return () => {
      stop = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [check, everyMs]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(reference);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard blocked: the reference is on screen */
    }
  };

  return (
    <div role="status" aria-live="polite" data-testid="still-confirming" className="rounded-xl border border-amber-200 bg-amber-50 dark:border-amber-500/30 dark:bg-amber-500/10 p-4">
      <div className="flex items-start gap-3">
        <Hourglass className="w-5 h-5 text-amber-700 dark:text-amber-300 shrink-0 mt-0.5" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold text-amber-950 dark:text-amber-100">We're still confirming your payment.</p>
          <p className="mt-1 text-xs text-amber-900 dark:text-amber-100/90">
            You won't be charged twice. Check{' '}
            <Link to={ordersHref} className="font-semibold underline">{ordersLabel}</Link>
            {' '}or{' '}
            {supportEmail ? (
              <a href={`mailto:${supportEmail}?subject=${encodeURIComponent(`Payment ${reference}`)}`} className="font-semibold underline">contact support</a>
            ) : (
              'contact support'
            )}
            .
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
            <span className="text-amber-900 dark:text-amber-100/90">Reference</span>
            <code className="px-2 py-1 rounded-md bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-500/30 font-mono text-[11px] text-slate-900 dark:text-slate-100 break-all">{reference}</code>
            <button type="button" onClick={copy} className="inline-flex items-center gap-1 font-semibold text-amber-900 dark:text-amber-100 hover:underline">
              {copied ? <Check className="w-3.5 h-3.5" aria-hidden="true" /> : <Copy className="w-3.5 h-3.5" aria-hidden="true" />}
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
          {checking ? (
            <p className="mt-2 inline-flex items-center gap-1.5 text-[11px] text-amber-900/80 dark:text-amber-100/70">
              <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" /> Still checking. This page moves on by itself once it's confirmed.
            </p>
          ) : (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void checkAgain()}
                disabled={manual === 'checking' || cooling}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-900 px-3 py-2 text-xs font-semibold text-white hover:bg-amber-950 disabled:opacity-60 dark:bg-amber-200 dark:text-amber-950 dark:hover:bg-amber-100"
              >
                {manual === 'checking' ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />}
                {manual === 'checking' ? 'Checking…' : 'Check payment again'}
              </button>
              {manual === 'not_yet' && <span className="text-[11px] text-amber-900 dark:text-amber-100/90">Not confirmed yet. If you approved it on your phone, try again in a moment.</span>}
              {manual === 'error' && <span className="text-[11px] text-amber-900 dark:text-amber-100/90">Couldn't check just now. Try again in a moment.</span>}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
