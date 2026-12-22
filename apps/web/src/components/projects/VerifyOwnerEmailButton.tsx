import { useState } from 'react';
import { MailCheck, Loader2 } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { useAuth } from '../../lib/auth';

/**
 * Super admin: confirm the account owner's current sign-in email (for
 * example after they changed it) and copy it into our records. Audited.
 */
export function VerifyOwnerEmailButton({ projectId, onDone }: { projectId: string; onDone: () => void }) {
  const { user } = useAuth();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  if (user?.role !== 'super_admin') return null;

  const run = async () => {
    if (!window.confirm("Mark the owner's current sign-in email as verified?\n\nOnly do this if you know the address belongs to them. This is recorded in the audit log.")) return;
    setBusy(true);
    setMsg(null);
    try {
      const r = await apiFetch<{ email: string; previousEmail: string | null; alreadyVerified: boolean }>(`/admin/projects/${projectId}/owner/verify-email`, { method: 'POST', body: '{}' });
      setMsg({ ok: true, text: `${r.email} is verified${r.previousEmail ? ` (was ${r.previousEmail})` : ''}.` });
      onDone();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Could not verify the email.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <button type="button" onClick={run} disabled={busy} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-60">
        {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <MailCheck className="w-3.5 h-3.5" aria-hidden="true" />} Mark owner's email verified
      </button>
      {msg && <span role="status" className={msg.ok ? 'text-emerald-700 font-semibold' : 'text-rose-700 font-semibold'}>{msg.text}</span>}
    </div>
  );
}
