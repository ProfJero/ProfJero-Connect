import { useState } from 'react';
import { Check, Loader2, Tag, X } from 'lucide-react';
import { api, errorMessage } from '../../lib/api';
import { formatGhs } from '../../lib/format';

/** What a code does to one item, as the server works it out. */
export interface AppliedPromo {
  code: string;
  priceGhs: number;
  discountGhs: number;
  bonusUnits: number;
}

export type PromoItem =
  | { service: 'data'; bundleId: string }
  | { service: 'checkers'; exam: 'bece' | 'wassce' }
  | { service: 'sms'; packageId?: string; units?: number; amountGhs?: number };

/**
 * "Have a promo code?" at checkout. Checking only previews the price; the
 * checkout works it out again on the server, with the customer's limits.
 */
export function PromoCodeField({ item, applied, onChange, phone }: { item: PromoItem | null; applied: AppliedPromo | null; onChange: (p: AppliedPromo | null) => void; phone?: string }) {
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const check = async () => {
    const c = code.trim().toUpperCase();
    if (!item || c.length < 3) return;
    setBusy(true);
    setMessage(null);
    try {
      const r = await api.post<{ valid: boolean; message: string | null; priceGhs: number; discountGhs: number; bonusUnits: number }>('/public/promotions/check', { code: c, ...item, ...(phone ? { phone } : {}) });
      if (r.valid) onChange({ code: c, priceGhs: r.priceGhs, discountGhs: r.discountGhs, bonusUnits: r.bonusUnits });
      else {
        onChange(null);
        setMessage(r.message ?? "That code isn't valid.");
      }
    } catch (err) {
      setMessage(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  if (applied) {
    return (
      <div className="mt-3 flex items-center gap-2 rounded-lg bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/30 px-3 py-2 text-xs" data-testid="promo-applied">
        <Check className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-300 shrink-0" strokeWidth={2.5} aria-hidden />
        <span className="flex-1 text-emerald-900 dark:text-emerald-100">
          <strong className="font-mono">{applied.code}</strong>{' '}
          {applied.discountGhs > 0 ? `saves you ${formatGhs(applied.discountGhs)}` : `adds ${applied.bonusUnits.toLocaleString()} bonus units`}
        </span>
        <button type="button" onClick={() => { onChange(null); setCode(''); }} className="text-emerald-900 dark:text-emerald-100 hover:underline font-semibold inline-flex items-center gap-1">
          <X className="w-3 h-3" aria-hidden /> Remove
        </button>
      </div>
    );
  }

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="mt-3 inline-flex items-center gap-1.5 text-xs font-semibold text-[#1764e0] dark:text-blue-400 hover:underline">
        <Tag className="w-3.5 h-3.5" aria-hidden /> Have a promo code?
      </button>
    );
  }

  return (
    <div className="mt-3">
      <label htmlFor="promo-code" className="block text-[11px] font-semibold text-slate-700 dark:text-slate-200 mb-1">Promo code</label>
      <div className="flex gap-2">
        <input
          id="promo-code"
          value={code}
          onChange={(e) => { setCode(e.target.value.toUpperCase()); setMessage(null); }}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void check(); } }}
          maxLength={24}
          autoComplete="off"
          className="flex-1 min-w-0 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-3 py-2 text-sm font-mono uppercase text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#1764e0]"
          aria-describedby={message ? 'promo-msg' : undefined}
        />
        <button type="button" onClick={() => void check()} disabled={busy || !item || code.trim().length < 3} className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-600 text-xs font-bold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50">
          {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-label="Checking" /> : 'Apply'}
        </button>
      </div>
      <p id="promo-msg" role="status" aria-live="polite" className="mt-1 text-[11px] text-rose-700 dark:text-rose-300 min-h-[1em]">{message ?? (item ? '' : 'Choose what to buy first.')}</p>
    </div>
  );
}

/** Old price crossed out, then the new one. */
export function SalePrice({ priceGhs, wasGhs, className }: { priceGhs: number; wasGhs: number | null; className?: string }) {
  if (wasGhs === null || wasGhs <= priceGhs) return <span className={className}>{formatGhs(priceGhs)}</span>;
  return (
    <span className={className}>
      <span className="sr-only">Now {formatGhs(priceGhs)}, was {formatGhs(wasGhs)}</span>
      <span aria-hidden>
        {formatGhs(priceGhs)} <s className="ml-1 text-[0.8em] font-medium text-slate-500 dark:text-slate-400">{formatGhs(wasGhs)}</s>
      </span>
    </span>
  );
}

/**
 * The rule behind an offer ("New customers only") or why this customer can't
 * have it ("Limit reached"): muted when the offer isn't theirs.
 */
export function OfferLabel({ label, blocked, className = '' }: { label: string | null; blocked?: boolean; className?: string }) {
  if (!label) return null;
  return (
    <span
      data-testid="offer-label"
      className={`inline-block text-[10px] font-bold px-1.5 py-0.5 rounded ${blocked ? 'bg-slate-100 text-slate-700 dark:bg-slate-700/60 dark:text-slate-200' : 'bg-sky-100 text-sky-900 dark:bg-sky-500/20 dark:text-sky-100'} ${className}`}
    >
      {label}
    </span>
  );
}
