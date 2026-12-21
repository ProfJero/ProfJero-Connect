import { useState, type FormEvent } from 'react';
import { AlertCircle } from 'lucide-react';
import { Modal } from '../ui/Modal';
import { apiFetch, ApiError } from '../../lib/api';
import { useApi } from '../../lib/useApi';
import type { ProjectListResponse } from '@profjero/shared';

const inputCls =
  'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:outline-none focus:border-[#1976d2] focus:ring-2 focus:ring-[#1976d2]/20';

function ErrorBox({ message }: { message: string }) {
  return (
    <div role="alert" className="flex items-start gap-2.5 p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-xs">
      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={2} />
      <span className="font-medium leading-relaxed">{message}</span>
    </div>
  );
}

function Buttons({ busy, label, onClose }: { busy: boolean; label: string; onClose: () => void }) {
  return (
    <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
      <button type="button" onClick={onClose} disabled={busy} className="px-4 py-2 rounded-lg text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 transition">
        Cancel
      </button>
      <button type="submit" disabled={busy} className="px-4 py-2 rounded-lg bg-[#1976d2] hover:bg-[#1565c0] text-white text-xs font-semibold disabled:opacity-60 transition min-w-[110px]">
        {busy ? 'Saving…' : label}
      </button>
    </div>
  );
}

const errText = (err: unknown) => (err instanceof ApiError || err instanceof Error ? err.message : 'Something went wrong.');

// ---------- Set network status by hand ----------

export type NetworkChoice = 'verified' | 'review' | 'rejected';

function NetworkStatusForm({ value, onClose, onDone }: { value: string; onClose: () => void; onDone: () => void }) {
  const [status, setStatus] = useState<NetworkChoice>('verified');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (note.trim().length < 3) return setError('Add a short note saying how you confirmed it.');
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/admin/sender-ids/${encodeURIComponent(value)}/network-status`, {
        method: 'POST',
        body: JSON.stringify({ status, note: note.trim() }),
      });
      onDone();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open title={`Network status of "${value}"`} onClose={onClose} locked={busy}>
      <form onSubmit={submit} className="p-5 space-y-4" noValidate>
        <p className="text-[11px] text-slate-600 leading-relaxed">
          Use this after checking with the SMS provider. Your choice is kept by the automatic sync unless the provider later
          reports a rejection. Customers using this name see the new status straight away. The change is recorded in the audit log.
        </p>
        {error && <ErrorBox message={error} />}
        <fieldset>
          <legend className="block text-xs font-medium text-slate-800 mb-1.5">Status</legend>
          <div className="grid grid-cols-3 gap-2">
            {([
              ['verified', 'Verified'],
              ['review', 'In review'],
              ['rejected', 'Rejected'],
            ] as const).map(([k, label]) => (
              <label key={k} className={`flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border text-xs font-semibold cursor-pointer ${status === k ? 'border-[#1976d2] bg-blue-50 text-[#0d47a1]' : 'border-slate-300 text-slate-800 hover:bg-slate-50'}`}>
                <input type="radio" name="network-status" value={k} checked={status === k} onChange={() => setStatus(k)} className="sr-only" />
                {label}
              </label>
            ))}
          </div>
          {status === 'review' && <p className="mt-1.5 text-[11px] text-amber-800">While "In review", customers can't send with this name.</p>}
          {status === 'rejected' && <p className="mt-1.5 text-[11px] text-rose-800">Customers can't send with it and are told it wasn't approved (your note is shown as the reason).</p>}
        </fieldset>
        <div>
          <label htmlFor="network-note" className="block text-xs font-medium text-slate-800 mb-1">Note <span className="text-rose-600">*</span></label>
          <textarea id="network-note" rows={3} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Confirmed approved on the provider dashboard (ticket 62096)." className={`${inputCls} resize-none`} />
        </div>
        <Buttons busy={busy} label="Save status" onClose={onClose} />
      </form>
    </Modal>
  );
}

export function NetworkStatusModal({ value, onClose, onDone }: { value: string | null; onClose: () => void; onDone: () => void }) {
  return value ? <NetworkStatusForm value={value} onClose={onClose} onDone={onDone} /> : null;
}

// ---------- Assign a Sender ID to an account ----------

function AssignForm({ initialValue, onClose, onDone }: { initialValue: string; onClose: () => void; onDone: () => void }) {
  const projects = useApi<ProjectListResponse>('/admin/projects');
  const [value, setValue] = useState(initialValue);
  const [projectId, setProjectId] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const list = (projects.data?.projects ?? []).filter((p) => p.status !== 'archived').sort((a, b) => a.name.localeCompare(b.name));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const v = value.trim();
    if (!v) return setError('Enter the Sender ID.');
    if (!projectId) return setError('Choose the account.');
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/admin/sender-ids/${encodeURIComponent(v)}/assign`, {
        method: 'POST',
        body: JSON.stringify({ projectId, notes: notes.trim() || undefined }),
      });
      onDone();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open title="Assign a Sender ID to an account" onClose={onClose} locked={busy}>
      <form onSubmit={submit} className="p-5 space-y-4" noValidate>
        <p className="text-[11px] text-slate-600 leading-relaxed">
          The account gets the Sender ID approved, without a request. Use it for platform names such as PJ-Connect: customers
          can never request a reserved name themselves, so it stays blocked for everyone else. It is registered with the SMS
          provider automatically.
        </p>
        {error && <ErrorBox message={error} />}
        <div>
          <label htmlFor="assign-value" className="block text-xs font-medium text-slate-800 mb-1">Sender ID</label>
          <input id="assign-value" value={value} maxLength={11} onChange={(e) => setValue(e.target.value)} placeholder="PJ-Connect" className={`${inputCls} font-mono`} />
          <p className="mt-1 text-[11px] text-slate-600">Up to 11 letters, numbers, spaces, hyphens or underscores. Letter case is kept.</p>
        </div>
        <div>
          <label htmlFor="assign-project" className="block text-xs font-medium text-slate-800 mb-1">Account</label>
          <select id="assign-project" value={projectId} onChange={(e) => setProjectId(e.target.value)} className={inputCls}>
            <option value="">{projects.loading ? 'Loading accounts…' : 'Choose an account'}</option>
            {list.map((p) => (
              <option key={p.id} value={p.id}>{p.name}{p.contactEmail ? ` · ${p.contactEmail}` : ''}</option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="assign-notes" className="block text-xs font-medium text-slate-800 mb-1">Note (optional)</label>
          <input id="assign-notes" value={notes} maxLength={300} onChange={(e) => setNotes(e.target.value)} placeholder="House Sender ID for ProfJero Digital Studio" className={inputCls} />
        </div>
        <Buttons busy={busy} label="Assign" onClose={onClose} />
      </form>
    </Modal>
  );
}

export function AssignSenderIdModal({ open, initialValue = '', onClose, onDone }: { open: boolean; initialValue?: string; onClose: () => void; onDone: () => void }) {
  return open ? <AssignForm initialValue={initialValue} onClose={onClose} onDone={onDone} /> : null;
}
