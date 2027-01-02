import { useState } from 'react';
import { Megaphone, X } from 'lucide-react';
import { MARKETING_WORDING, type MemberMarketing } from '@profjero/shared';
import { api } from '../../lib/api';
import { useApi } from '../../lib/useApi';

/**
 * Asked once on the dashboard. "Yes" turns offers on; "No thanks" or
 * closing it is saved as a no, and it never shows again. The choice can
 * be changed any time in Settings → Notifications.
 */
export function OffersPrompt() {
  const state = useApi<MemberMarketing>('/customer/me/marketing');
  const [answered, setAnswered] = useState<'yes' | 'no' | null>(null);
  const [busy, setBusy] = useState(false);
  if (!state.data || state.data.promptAnswered || state.data.optIn) {
    if (answered !== 'yes') return null;
  }
  const answer = async (optIn: boolean) => {
    setBusy(true);
    setAnswered(optIn ? 'yes' : 'no');
    try {
      await api.put('/customer/me/marketing', { optIn, source: 'prompt' });
    } catch {
      /* it asks again next time */
    } finally {
      setBusy(false);
    }
  };
  if (answered === 'no') return null;
  if (answered === 'yes') {
    return (
      <p role="status" className="rounded-2xl border border-emerald-200 dark:border-emerald-500/30 bg-emerald-50 dark:bg-emerald-500/10 px-4 py-3 text-xs font-semibold text-emerald-800 dark:text-emerald-200">
        Thanks. You’ll get offers and updates by text or email. You can stop any time in Settings.
      </p>
    );
  }
  return (
    <section aria-labelledby="offers-q" className="relative rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-5">
      <span className="hidden sm:flex w-10 h-10 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-700 dark:bg-brand-500/10 dark:text-brand-200">
        <Megaphone className="w-5 h-5" strokeWidth={2} aria-hidden="true" />
      </span>
      <div className="flex-1 pr-8 sm:pr-0">
        <h2 id="offers-q" className="text-sm font-bold text-slate-900 dark:text-slate-100">Would you like offers and updates?</h2>
        <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-300">{MARKETING_WORDING} At most one a day. Stop any time.</p>
      </div>
      <div className="flex gap-2">
        <button type="button" disabled={busy} onClick={() => answer(true)} className="px-4 py-2 rounded-lg bg-[#1764e0] hover:bg-[#1257c7] text-white text-xs font-bold disabled:opacity-60">Yes, send me offers</button>
        <button type="button" disabled={busy} onClick={() => answer(false)} className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-60">No thanks</button>
      </div>
      <button type="button" aria-label="Close (counts as no thanks)" disabled={busy} onClick={() => answer(false)} className="absolute top-3 right-3 p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800">
        <X className="w-4 h-4" aria-hidden="true" />
      </button>
    </section>
  );
}
