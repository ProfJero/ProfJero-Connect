import { useState } from 'react';
import { Plus, RotateCcw, Trash2 } from 'lucide-react';
import { DEFAULT_CONTENT_RULES, matchContentRules, type ContentRule } from '@profjero/shared';
import { inputCls } from './fields';
import { cn } from '../../lib/utils';

/**
 * Settings → SMS → Content rules. Each rule is a list of words or phrases
 * that either blocks a message outright or only warns the sender.
 * Ordinary business wording must never match — use the tester below.
 */
export function ContentRulesEditor({ rules, disabled, onChange }: { rules: ContentRule[]; disabled: boolean; onChange: (r: ContentRule[]) => void }) {
  const [sample, setSample] = useState('');
  const update = (i: number, patch: Partial<ContentRule>) => onChange(rules.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const remove = (i: number) => onChange(rules.filter((_, j) => j !== i));
  const add = () =>
    onChange([...rules, { id: `rule-${Date.now().toString(36)}`, label: 'New rule', terms: ['example phrase'], action: 'warn', enabled: true }]);
  const matches = sample.trim() ? matchContentRules(sample, rules) : [];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h4 className="text-xs font-bold text-slate-900">Content rules</h4>
          <p className="text-[11px] text-slate-600 mt-0.5 max-w-2xl">
            Checked on every send (app, API, admin, campaigns) before any units are used. <strong>Block</strong> refuses the message;{' '}
            <strong>Warn</strong> only shows the sender a warning. Keep these to genuinely risky wording — phishing, impersonation and scams.
            Words or phrases match whole words, ignoring case; separate them with commas.
          </p>
        </div>
        <div className="flex gap-2">
          <button type="button" disabled={disabled} onClick={() => onChange(DEFAULT_CONTENT_RULES)} className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-300 bg-white text-[11px] font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50">
            <RotateCcw className="w-3 h-3" /> Defaults
          </button>
          <button type="button" disabled={disabled || rules.length >= 50} onClick={add} className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-[#1976d2] text-white text-[11px] font-semibold hover:bg-[#155cd0] disabled:opacity-50">
            <Plus className="w-3 h-3" /> Add rule
          </button>
        </div>
      </div>

      <ul className="space-y-3">
        {rules.map((r, i) => (
          <li key={r.id} className={cn('rounded-lg border p-3', r.enabled ? 'border-slate-200 bg-white' : 'border-slate-200 bg-slate-50 opacity-75')}>
            <div className="grid grid-cols-1 md:grid-cols-12 gap-2 items-end">
              <div className="md:col-span-5">
                <label htmlFor={`cr-label-${i}`} className="block text-[11px] font-semibold text-slate-700 mb-1">Rule name (shown to senders)</label>
                <input id={`cr-label-${i}`} disabled={disabled} maxLength={80} value={r.label} onChange={(e) => update(i, { label: e.target.value })} className={inputCls} />
              </div>
              <div className="md:col-span-3">
                <label htmlFor={`cr-action-${i}`} className="block text-[11px] font-semibold text-slate-700 mb-1">When it matches</label>
                <select id={`cr-action-${i}`} disabled={disabled} value={r.action} onChange={(e) => update(i, { action: e.target.value as 'block' | 'warn' })} className={inputCls}>
                  <option value="block">Block the message</option>
                  <option value="warn">Warn only</option>
                </select>
              </div>
              <label className="md:col-span-2 flex items-center gap-2 text-[11px] font-semibold text-slate-700 pb-2">
                <input type="checkbox" disabled={disabled} checked={r.enabled} onChange={(e) => update(i, { enabled: e.target.checked })} /> Enabled
              </label>
              <div className="md:col-span-2 flex justify-end pb-1">
                <button type="button" disabled={disabled} onClick={() => remove(i)} aria-label={`Delete rule ${r.label}`} className="inline-flex items-center gap-1 px-2 py-1.5 rounded-md border border-rose-200 text-rose-700 text-[11px] font-semibold hover:bg-rose-50 disabled:opacity-50">
                  <Trash2 className="w-3 h-3" /> Delete
                </button>
              </div>
              <div className="md:col-span-12">
                <label htmlFor={`cr-terms-${i}`} className="block text-[11px] font-semibold text-slate-700 mb-1">Words or phrases (comma-separated)</label>
                <textarea
                  id={`cr-terms-${i}`}
                  disabled={disabled}
                  rows={2}
                  value={r.terms.join(', ')}
                  onChange={(e) => update(i, { terms: e.target.value.split(',').map((t) => t.trim()).filter((t) => t.length >= 2).slice(0, 100) })}
                  className={cn(inputCls, 'resize-y')}
                />
              </div>
            </div>
          </li>
        ))}
        {rules.length === 0 && <li className="text-[11px] text-slate-600">No rules: nothing is blocked or flagged by ProfJero (the SMS provider still applies its own filter).</li>}
      </ul>

      <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
        <label htmlFor="cr-test" className="block text-[11px] font-semibold text-slate-700 mb-1">Try a message against these rules</label>
        <textarea id="cr-test" rows={2} value={sample} onChange={(e) => setSample(e.target.value)} className={cn(inputCls, 'resize-y')} placeholder="Paste a message to see whether it would be blocked or flagged" />
        {sample.trim() && (
          <p role="status" className={cn('mt-1.5 text-[11px] font-semibold', matches.some((m) => m.action === 'block') ? 'text-rose-700' : matches.length ? 'text-amber-800' : 'text-emerald-700')}>
            {matches.length === 0
              ? 'Allowed — no rule matches.'
              : matches.map((m) => `${m.action === 'block' ? 'Blocked' : 'Warning'}: ${m.label} (matched "${m.term}")`).join(' · ')}
          </p>
        )}
      </div>
    </div>
  );
}
