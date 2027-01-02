import { useState, type FormEvent } from 'react';
import { BellOff, CheckCircle2, Loader2 } from 'lucide-react';
import { api, errorMessage } from '../../lib/api';
import { inputClass } from '../../components/ui/buttons';

/**
 * /stop — the link at the end of every offer text. The person enters the
 * number (or email) the offer came to, and offers stop straight away.
 * The page never says whether the contact was on the list.
 */
export function StopOffersPage() {
  const [contact, setContact] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (contact.trim().length < 5) {
      setError('Enter the phone number (or email) the offer came to.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<{ message: string }>('/public/offers/stop', { contact: contact.trim() });
      setDone(r.message);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="px-4 sm:px-6 py-10 sm:py-16 flex-1 w-full">
      <div className="max-w-md mx-auto bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-6 sm:p-8 shadow-xs">
        <span className="flex w-11 h-11 items-center justify-center rounded-xl bg-brand-50 text-brand-700 dark:bg-brand-500/10 dark:text-brand-200">
          <BellOff className="w-5 h-5" strokeWidth={2} aria-hidden="true" />
        </span>
        <h1 className="mt-4 text-xl font-extrabold text-slate-900 dark:text-white">Stop offers</h1>
        {done ? (
          <p role="status" className="mt-3 flex items-start gap-2 text-sm text-emerald-800 dark:text-emerald-200">
            <CheckCircle2 className="w-5 h-5 shrink-0" aria-hidden="true" />
            {done}
          </p>
        ) : (
          <>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
              Enter the number the offer was sent to. You’ll stop getting offers at once. Order updates and receipts still come as usual.
            </p>
            <form onSubmit={submit} className="mt-5 space-y-3" noValidate>
              <label htmlFor="stop-contact" className="block text-xs font-semibold text-slate-700 dark:text-slate-200">Phone number or email</label>
              <input
                id="stop-contact"
                value={contact}
                onChange={(e) => setContact(e.target.value)}
                inputMode="tel"
                autoComplete="tel"
                placeholder="024 123 4567"
                className={inputClass + ' text-base sm:text-sm'}
                aria-invalid={Boolean(error)}
                aria-describedby={error ? 'stop-error' : undefined}
              />
              {error && <p id="stop-error" role="alert" className="text-xs text-rose-700 dark:text-rose-300">{error}</p>}
              <button type="submit" disabled={busy} className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-[#1764e0] hover:bg-[#1257c7] text-white text-sm font-bold disabled:opacity-60">
                {busy && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
                Stop offers
              </button>
            </form>
          </>
        )}
      </div>
    </main>
  );
}
