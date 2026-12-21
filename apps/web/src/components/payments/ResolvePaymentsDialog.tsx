import { useEffect, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { Modal } from '../ui/Modal';

export type CloseStatus = 'failed' | 'expired' | 'abandoned';

const OPTIONS: Array<{ value: CloseStatus; label: string; hint: string }> = [
  { value: 'expired', label: 'Expired', hint: 'Never paid and too old to complete.' },
  { value: 'abandoned', label: 'Abandoned', hint: 'The customer left checkout without paying.' },
  { value: 'failed', label: 'Failed', hint: 'The payment attempt failed (declined, wrong PIN, …).' },
];

interface Props {
  open: boolean;
  /** How many payments this applies to. */
  count: number;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: (status: CloseStatus, reason: string) => void;
}

/**
 * Confirm closing one or more payments as not paid. Asks for a reason
 * (kept on the payment and in the audit log). Never credits a wallet.
 */
export function ResolvePaymentsDialog({ open, count, busy, error, onClose, onConfirm }: Props) {
  const [status, setStatus] = useState<CloseStatus>('expired');
  const [reason, setReason] = useState('');
  useEffect(() => {
    if (open) {
      setStatus('expired');
      setReason('');
    }
  }, [open]);
  const valid = reason.trim().length >= 3;
  const what = count === 1 ? 'this payment' : `${count} payments`;

  return (
    <Modal open={open} title={`Mark ${what} as not paid`} onClose={onClose} locked={busy}>
      <form
        className="space-y-4 text-sm text-slate-800"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid && !busy) onConfirm(status, reason.trim());
        }}
      >
        <fieldset>
          <legend className="text-xs font-semibold text-slate-700 mb-2">New status</legend>
          <div className="space-y-2">
            {OPTIONS.map((o) => (
              <label
                key={o.value}
                className={`flex items-start gap-2.5 p-2.5 rounded-lg border cursor-pointer ${status === o.value ? 'border-blue-500 bg-blue-50' : 'border-slate-200 hover:bg-slate-50'}`}
              >
                <input
                  type="radio"
                  name="close-status"
                  value={o.value}
                  checked={status === o.value}
                  onChange={() => setStatus(o.value)}
                  className="mt-0.5"
                />
                <span>
                  <span className="font-semibold text-slate-900">{o.label}</span>
                  <span className="block text-xs text-slate-600">{o.hint}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <div>
          <label htmlFor="close-reason" className="text-xs font-semibold text-slate-700">
            Reason <span className="font-normal text-slate-500">(saved in the audit log)</span>
          </label>
          <textarea
            id="close-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={3}
            maxLength={500}
            placeholder="e.g. Customer confirmed they did not complete payment"
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>

        <div className="flex items-start gap-2 p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={2} />
          <span>
            No wallet is credited. Each payment is checked with Paystack first; one Paystack shows as paid is
            refused (use Re-check to credit it). If a payment completes later, it is still credited automatically.
          </span>
        </div>

        {error && <p className="text-xs text-rose-700" role="alert">{error}</p>}

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="px-3.5 py-2 rounded-lg border border-slate-300 text-slate-700 text-xs font-semibold hover:bg-slate-50 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={!valid || busy}
            className="px-3.5 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold disabled:opacity-50"
          >
            {busy ? 'Saving…' : `Mark as ${OPTIONS.find((o) => o.value === status)!.label.toLowerCase()}`}
          </button>
        </div>
      </form>
    </Modal>
  );
}
