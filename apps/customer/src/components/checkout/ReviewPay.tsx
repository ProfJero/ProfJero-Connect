import { useEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { Lock, RotateCcw, X } from 'lucide-react';
import { formatGhs } from '../../lib/format';
import { preloadCheckout } from '../../lib/paystack';

export interface ReviewDetails {
  /** e.g. "MTN 5GB data bundle". */
  title: string;
  /** e.g. "To 024****567". */
  subtitle?: string;
  /** Short label on the item tile, e.g. "MTN" or "SMS". */
  badge: string;
  /** The short order reference (PJD-2612-0042), when there is one. */
  reference: string | null;
  rows: Array<[label: string, value: string]>;
  /** Our price, after any offer or code. Never the gateway amount. */
  totalGhs: number;
  method: 'mobile_money' | 'card';
  steps: Array<[title: string, text: string]>;
  /** One reassurance line under the steps. */
  note?: string;
}

/** Hide most of an email address: a****@gmail.com. */
export function maskEmail(email: string | null | undefined): string | null {
  if (!email) return null;
  const [user, domain] = email.split('@');
  if (!user || !domain) return null;
  return `${user[0]}****@${domain}`;
}

function ReviewPay({ d, done }: { d: ReviewDetails; done: (pay: boolean) => void }) {
  const payRef = useRef<HTMLButtonElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    payRef.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') done(false);
      // Keep keyboard focus inside the dialog.
      if (e.key === 'Tab' && boxRef.current) {
        const f = boxRef.current.querySelectorAll<HTMLElement>('button');
        const first = f[0];
        const last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = prev; };
  }, [done]);

  const how = d.method === 'card' ? 'Card' : 'Mobile Money';
  return (
    <div className="fixed inset-0 z-[2147482000] flex items-end sm:items-center justify-center bg-slate-950/60 backdrop-blur-[2px] p-0 sm:p-6" onMouseDown={(e) => { if (e.target === e.currentTarget) done(false); }}>
      <div
        ref={boxRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="review-pay-title"
        data-testid="review-pay"
        className="w-full sm:max-w-[880px] max-h-[100dvh] sm:max-h-[92dvh] overflow-y-auto bg-slate-50 dark:bg-slate-950 rounded-t-2xl sm:rounded-2xl shadow-2xl border border-slate-200 dark:border-slate-800"
      >
        <div className="flex items-center gap-3 px-5 py-3.5 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 sticky top-0 z-10">
          <img src="/logo-tile.webp" alt="" width={28} height={28} className="w-7 h-7 rounded-lg" />
          <span className="text-sm font-bold text-slate-900 dark:text-slate-100">ProfJero Connect</span>
          <span className="ml-auto inline-flex items-center gap-1.5 text-[11px] font-semibold text-emerald-800 dark:text-emerald-200 bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/30 rounded-full px-2.5 py-1">
            <Lock className="w-3 h-3" strokeWidth={2.5} aria-hidden="true" /> Secure checkout
          </span>
          <button type="button" onClick={() => done(false)} aria-label="Back, don't pay yet" className="p-1.5 -mr-1 rounded-lg text-slate-500 hover:text-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 dark:text-slate-400 dark:hover:text-slate-100">
            <X className="w-4 h-4" strokeWidth={2.5} />
          </button>
        </div>

        <div className="px-4 sm:px-6 pt-4 sm:pt-6">
          <h2 id="review-pay-title" className="text-xl font-extrabold tracking-tight text-slate-900 dark:text-slate-100">Review and pay</h2>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">Check the details. Nothing is charged until you approve the payment.</p>
        </div>
        <div className="grid gap-4 p-4 sm:p-6 md:grid-cols-[1fr_360px] items-start">
          <section className="order-2 md:order-none bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5">
            <div className="flex items-center gap-3.5 p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
              <span className="grid place-items-center w-11 h-11 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[11px] font-extrabold text-slate-800 dark:text-slate-100 shrink-0">{d.badge}</span>
              <div className="min-w-0">
                <p className="text-sm font-bold text-slate-900 dark:text-slate-100">{d.title}</p>
                {d.subtitle && <p className="text-[13px] text-slate-600 dark:text-slate-300">{d.subtitle}</p>}
              </div>
            </div>
            <h3 className="mt-5 text-sm font-bold text-slate-900 dark:text-slate-100">What happens next</h3>
            <ol className="mt-3 space-y-3.5">
              {d.steps.map(([t, x], i) => (
                <li key={t} className="flex gap-3 text-[13px] text-slate-700 dark:text-slate-300">
                  <span aria-hidden="true" className="grid place-items-center w-6 h-6 rounded-full bg-[#1764e0] text-white text-xs font-bold shrink-0">{i + 1}</span>
                  <span><strong className="block text-slate-900 dark:text-slate-100">{t}</strong>{x}</span>
                </li>
              ))}
            </ol>
            {d.note && (
              <p className="mt-4 flex items-start gap-1.5 text-xs text-slate-600 dark:text-slate-300">
                <RotateCcw className="w-3.5 h-3.5 mt-px shrink-0" strokeWidth={2} aria-hidden="true" /> {d.note}
              </p>
            )}
          </section>

          <section className="order-1 md:order-none bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5" aria-label="Order summary">
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">Order summary</h3>
            <dl className="mt-2 text-[13px]">
              {d.reference && (
                <div className="flex items-center justify-between gap-3 py-2.5 border-b border-slate-100 dark:border-slate-800">
                  <dt className="text-slate-600 dark:text-slate-300">Reference</dt>
                  <dd className="font-mono text-xs font-bold text-blue-900 dark:text-blue-200 bg-blue-50 dark:bg-blue-500/10 border border-blue-200 dark:border-blue-500/30 rounded-md px-2 py-0.5" data-testid="review-ref">{d.reference}</dd>
                </div>
              )}
              {d.rows.map(([k, v]) => (
                <div key={k} className="flex justify-between gap-3 py-2.5 border-b border-slate-100 dark:border-slate-800">
                  <dt className="text-slate-600 dark:text-slate-300">{k}</dt>
                  <dd className="font-semibold text-right text-slate-900 dark:text-slate-100 break-all">{v}</dd>
                </div>
              ))}
              <div className="flex justify-between gap-3 py-2.5">
                <dt className="text-slate-600 dark:text-slate-300">Pay with</dt>
                <dd className="font-semibold text-slate-900 dark:text-slate-100">{how}</dd>
              </div>
            </dl>
            <div className="mt-1 pt-3 border-t border-slate-200 dark:border-slate-700 flex items-baseline justify-between">
              <span className="text-sm font-semibold text-slate-700 dark:text-slate-200">Total</span>
              <span className="text-2xl font-extrabold tracking-tight text-slate-900 dark:text-slate-100" data-testid="review-total">{formatGhs(d.totalGhs)}</span>
            </div>
            <button
              ref={payRef}
              type="button"
              onClick={() => done(true)}
              data-testid="review-pay-button"
              className="mt-4 w-full inline-flex items-center justify-center gap-2 bg-[#1764e0] hover:bg-[#1253bd] text-white text-[15px] font-bold px-4 py-3.5 rounded-xl shadow-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1764e0]"
            >
              <Lock className="w-4 h-4" strokeWidth={2.5} aria-hidden="true" /> Pay {formatGhs(d.totalGhs)}
            </button>
            <button type="button" onClick={() => done(false)} className="mt-2 w-full text-sm font-semibold text-[#1253bd] dark:text-blue-300 py-2.5 rounded-xl hover:bg-blue-50 dark:hover:bg-blue-500/10">
              Back
            </button>
            <p className="mt-2 text-[11px] leading-snug text-slate-600 dark:text-slate-400">
              Payments are processed securely by Paystack. We never see your card details or Mobile Money PIN.
            </p>
          </section>
        </div>
      </div>
    </div>
  );
}

/**
 * Show the "Review and pay" step for an order that's been created but not
 * paid. Resolves true when the customer chooses to pay, false if they go back.
 * The payment window's script loads meanwhile, so it opens straight away.
 */
export function reviewBeforePay(d: ReviewDetails): Promise<boolean> {
  preloadCheckout();
  const opener = document.activeElement as HTMLElement | null;
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  return new Promise<boolean>((resolve) => {
    let finished = false;
    const done = (pay: boolean) => {
      if (finished) return;
      finished = true;
      root.unmount();
      host.remove();
      if (!pay) opener?.focus?.();
      resolve(pay);
    };
    root.render(<ReviewPay d={d} done={done} />);
  });
}
