import { useState } from 'react';
import { MailCheck, Loader2 } from 'lucide-react';
import { useAuth } from '../../lib/auth';
import { SpamHint } from '../ui/SpamHint';

/**
 * Shown when the sign-in email isn't confirmed with Firebase (for example
 * after changing it). Confirming lets the account's stored email follow
 * the new address.
 */
export function ConfirmEmailCard() {
  const { firebaseEmail, firebaseEmailVerified, resendVerification, checkVerification } = useAuth();
  const [busy, setBusy] = useState<'send' | 'check' | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  if (firebaseEmailVerified || !firebaseEmail) return null;

  const send = async () => {
    setBusy('send');
    setNote(null);
    try {
      await resendVerification();
      setNote({ ok: true, text: `Confirmation email sent to ${firebaseEmail}. Open the link in it, then click "I've confirmed it".` });
    } catch (err) {
      setNote({ ok: false, text: err instanceof Error ? err.message : 'Could not send the email.' });
    } finally {
      setBusy(null);
    }
  };
  const check = async () => {
    setBusy('check');
    setNote(null);
    try {
      const done = await checkVerification();
      setNote(done ? { ok: true, text: 'Email confirmed. Your account now uses this address.' } : { ok: false, text: 'Not confirmed yet. Open the link in the email first (check spam), then try again.' });
    } catch (err) {
      setNote({ ok: false, text: err instanceof Error ? err.message : 'Could not check right now.' });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-950 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-100" role="region" aria-label="Confirm your email">
      <div className="flex items-start gap-3">
        <MailCheck className="w-5 h-5 mt-0.5 shrink-0" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="font-semibold">Confirm your sign-in email</p>
          <p className="text-sm mt-1 break-words">
            <strong>{firebaseEmail}</strong> isn't confirmed yet. Confirm it so receipts and account emails go to this address.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" onClick={send} disabled={busy !== null} className="inline-flex items-center gap-1.5 rounded-lg bg-[#1764e0] px-3 py-2 text-sm font-semibold text-white hover:bg-[#1257c4] disabled:opacity-60">
              {busy === 'send' && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />} Send confirmation email
            </button>
            <button type="button" onClick={check} disabled={busy !== null} className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400 bg-white px-3 py-2 text-sm font-semibold text-amber-950 hover:bg-amber-100 disabled:opacity-60 dark:bg-transparent dark:text-amber-100 dark:hover:bg-amber-900/40">
              {busy === 'check' && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />} I've confirmed it
            </button>
          </div>
          {note && <p role="status" className={`mt-2 text-sm ${note.ok ? 'text-emerald-800 dark:text-emerald-300' : 'text-rose-800 dark:text-rose-300'}`}>{note.text}</p>}
          {note?.ok && <SpamHint className="mt-2" />}
        </div>
      </div>
    </div>
  );
}
