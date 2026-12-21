import { useState, type FormEvent } from 'react';
import { AlertCircle, Plus, Trash2 } from 'lucide-react';
import { Modal } from '../ui/Modal';
import { apiFetch, ApiError } from '../../lib/api';
import type { PricingSettings } from '@profjero/shared';

interface Props {
  open: boolean;
  service: string;
  settings: PricingSettings;
  onClose: () => void;
  onSaved: () => void;
}

type Row = { minAmountGhs: string; rateGhs: string; label: string };

const field =
  'w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:border-[#1976d2] focus:ring-2 focus:ring-[#1976d2]/20';

function EditSettingsModalForm({ open, service, settings, onClose, onSaved }: Props) {
  const [rows, setRows] = useState<Row[]>(
    settings.customTiers.map((t) => ({ minAmountGhs: String(t.minAmountGhs), rateGhs: String(t.rateGhs), label: t.label })),
  );
  const [usePackageRates, setUsePackageRates] = useState(settings.usePackageRates);
  const [minAmount, setMinAmount] = useState(String(settings.minCustomAmountGhs));
  const [maxAmount, setMaxAmount] = useState(settings.maxCustomAmountGhs !== null ? String(settings.maxCustomAmountGhs) : '');
  const [active, setActive] = useState(settings.active);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const update = (i: number, patch: Partial<Row>) => setRows((r) => r.map((row, j) => (j === i ? { ...row, ...patch } : row)));

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const tiers = [];
    for (const [i, r] of rows.entries()) {
      const min = Number(r.minAmountGhs);
      const rate = Number(r.rateGhs);
      if (r.minAmountGhs.trim() === '' || !Number.isFinite(min) || min < 0) return setError(`Tier ${i + 1}: enter a starting amount of 0 or more.`);
      if (!Number.isFinite(rate) || rate < 0.0001 || rate > 10) return setError(`Tier ${i + 1}: the rate must be between 0.0001 and 10 GHS per unit.`);
      if (!r.label.trim()) return setError(`Tier ${i + 1}: give it a name (e.g. "Small top-up").`);
      tiers.push({ minAmountGhs: min, rateGhs: rate, label: r.label.trim() });
    }
    if (new Set(tiers.map((t) => t.minAmountGhs)).size !== tiers.length) return setError('Each tier needs a different starting amount.');
    const min = Number(minAmount);
    if (!Number.isFinite(min) || min < 0.01) return setError('The minimum custom amount must be at least 0.01.');
    let max: number | null = null;
    if (maxAmount.trim()) {
      max = Number(maxAmount);
      if (!Number.isFinite(max) || max <= min) return setError('The maximum must be more than the minimum (or empty for no limit).');
    }

    setSubmitting(true);
    try {
      await apiFetch(`/admin/pricing/${service}`, {
        method: 'PUT',
        body: JSON.stringify({
          customTiers: tiers.sort((a, b) => a.minAmountGhs - b.minAmountGhs),
          usePackageRates,
          minCustomAmountGhs: min,
          maxCustomAmountGhs: max,
          active,
        }),
      });
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError || err instanceof Error ? err.message : 'Save failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal open={open} title="Custom amount pricing" onClose={() => !submitting && onClose()} locked={submitting}>
      <form onSubmit={handleSubmit} className="p-5 space-y-4" noValidate>
        <p className="text-[11px] text-slate-700 leading-relaxed">
          A custom amount uses the tier with the highest starting amount that is not above it. Units = amount ÷ rate,
          rounded down. The server applies these rules to every checkout and API top-up.
        </p>

        {error && (
          <div role="alert" className="flex items-start gap-2.5 p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-xs">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={2} />
            <span className="font-medium leading-relaxed">{error}</span>
          </div>
        )}

        <fieldset className="space-y-2">
          <legend className="text-xs font-semibold text-slate-800 mb-1">Tiers</legend>
          {rows.map((r, i) => (
            <div key={i} className="grid grid-cols-[1fr_1fr_1.4fr_auto] gap-2 items-end">
              <label className="text-[10px] text-slate-600">
                From (GHS)
                <input type="number" min="0" step="0.01" value={r.minAmountGhs} onChange={(e) => update(i, { minAmountGhs: e.target.value })} className={field} />
              </label>
              <label className="text-[10px] text-slate-600">
                Rate / unit
                <input type="number" min="0.0001" step="0.0001" value={r.rateGhs} onChange={(e) => update(i, { rateGhs: e.target.value })} className={field} />
              </label>
              <label className="text-[10px] text-slate-600">
                Name
                <input type="text" maxLength={40} value={r.label} onChange={(e) => update(i, { label: e.target.value })} className={field} />
              </label>
              <button
                type="button"
                onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}
                aria-label={`Remove tier ${i + 1}`}
                className="p-2 rounded-lg text-slate-600 hover:bg-rose-50 hover:text-rose-700"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          ))}
          {rows.length < 10 && (
            <button
              type="button"
              onClick={() => setRows((rs) => [...rs, { minAmountGhs: '', rateGhs: '', label: '' }])}
              className="inline-flex items-center gap-1 text-xs font-semibold text-[#1976d2]"
            >
              <Plus className="w-3.5 h-3.5" /> Add tier
            </button>
          )}
        </fieldset>

        <label className="flex items-start gap-2.5 p-3 rounded-lg border border-slate-200 cursor-pointer hover:bg-slate-50">
          <input type="checkbox" checked={usePackageRates} onChange={(e) => setUsePackageRates(e.target.checked)} className="mt-0.5 w-4 h-4" />
          <span className="text-[11px] text-slate-700 leading-relaxed">
            <strong className="text-slate-900">Use package rates for larger amounts.</strong> From each active package's price
            upwards, a custom amount gets that package's rate (e.g. GHS 150 gets the Growth rate).
          </span>
        </label>

        <div className="grid grid-cols-2 gap-3">
          <label className="text-xs font-medium text-slate-800">
            Minimum amount (GHS)
            <input type="number" min="0.01" step="0.01" value={minAmount} onChange={(e) => setMinAmount(e.target.value)} className={`${field} mt-1`} />
          </label>
          <label className="text-xs font-medium text-slate-800">
            Maximum amount (GHS)
            <input type="number" min="1" step="1" value={maxAmount} onChange={(e) => setMaxAmount(e.target.value)} placeholder="No limit" className={`${field} mt-1`} />
          </label>
        </div>

        <label className="flex items-start gap-2.5 p-3 rounded-lg border border-slate-200 cursor-pointer hover:bg-slate-50">
          <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} className="mt-0.5 w-4 h-4" />
          <span className="text-[11px] text-slate-700 leading-relaxed">
            Show SMS pricing to customers and on the public pricing page.
          </span>
        </label>

        <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
          <button type="button" onClick={onClose} disabled={submitting} className="px-4 py-2 rounded-lg text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50">
            Cancel
          </button>
          <button type="submit" disabled={submitting} className="px-4 py-2 rounded-lg bg-[#1976d2] hover:bg-blue-700 text-white text-xs font-semibold disabled:opacity-60 min-w-[100px]">
            {submitting ? 'Saving…' : 'Save'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** Mounted only while open, so every opening starts from a fresh form. */
export function EditSettingsModal(props: Props) {
  return props.open ? <EditSettingsModalForm {...props} /> : null;
}
