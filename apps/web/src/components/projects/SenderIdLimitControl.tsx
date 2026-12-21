import { useState } from 'react';
import { apiFetch, ApiError } from '../../lib/api';

type Mode = 'default' | 'custom' | 'unlimited';

/**
 * Per-account Sender ID limit: the platform default (Settings → SMS),
 * a number of its own, or unlimited.
 */
export function SenderIdLimitControl({
  projectId,
  limit,
  used,
  onSaved,
}: {
  projectId: string;
  /** Project's override: null/undefined = default, -1 = unlimited. */
  limit: number | null | undefined;
  used: number;
  onSaved: () => void;
}) {
  const initialMode: Mode = limit === -1 ? 'unlimited' : limit === null || limit === undefined ? 'default' : 'custom';
  const [mode, setMode] = useState<Mode>(initialMode);
  const [num, setNum] = useState(limit && limit > 0 ? String(limit) : '5');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const save = async () => {
    let value: number | null = null;
    if (mode === 'unlimited') value = -1;
    if (mode === 'custom') {
      const n = Number(num);
      if (!Number.isInteger(n) || n < 0 || n > 1000) return setMsg({ ok: false, text: 'Enter a whole number from 0 to 1000.' });
      value = n;
    }
    setBusy(true);
    setMsg(null);
    try {
      await apiFetch(`/admin/projects/${projectId}`, { method: 'PATCH', body: JSON.stringify({ senderIdLimit: value }) });
      setMsg({ ok: true, text: 'Saved.' });
      onSaved();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof ApiError || err instanceof Error ? err.message : 'Save failed.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-4 pt-4 border-t border-slate-100 flex flex-col sm:flex-row sm:items-end gap-3 text-xs">
      <div>
        <label htmlFor="sid-limit-mode" className="block font-semibold text-slate-800 mb-1">Sender ID limit</label>
        <select
          id="sid-limit-mode"
          value={mode}
          onChange={(e) => setMode(e.target.value as Mode)}
          className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900"
        >
          <option value="default">Platform default (Settings → SMS)</option>
          <option value="custom">Custom limit</option>
          <option value="unlimited">Unlimited</option>
        </select>
      </div>
      {mode === 'custom' && (
        <div>
          <label htmlFor="sid-limit-num" className="block font-semibold text-slate-800 mb-1">Most Sender IDs</label>
          <input
            id="sid-limit-num"
            type="number"
            min={0}
            max={1000}
            value={num}
            onChange={(e) => setNum(e.target.value)}
            className="w-28 rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900"
          />
        </div>
      )}
      <button
        type="button"
        onClick={save}
        disabled={busy}
        className="px-4 py-2 rounded-lg bg-[#1976d2] hover:bg-[#1565c0] text-white font-semibold disabled:opacity-60"
      >
        {busy ? 'Saving…' : 'Save limit'}
      </button>
      <p className="text-slate-600 sm:ml-auto">
        {used} in use (approved + waiting, house names excluded).
        {msg && <span role="status" className={msg.ok ? 'ml-2 text-emerald-700 font-semibold' : 'ml-2 text-rose-700 font-semibold'}>{msg.text}</span>}
      </p>
    </div>
  );
}
