import { useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, ArrowRight, Loader2, RefreshCw, Save } from 'lucide-react';
import { useApi } from '../../lib/useApi';
import { apiFetch } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { timeAgo } from '../../lib/datetime';
import { cn } from '../../lib/utils';
import type { Provider, ProviderListResponse } from '@profjero/shared';
import { ProviderHeader, ProviderRows, ProvidersLayout, type PillTone } from './ProviderShell';

const STATUS: Record<string, { label: string; tone: PillTone }> = {
  active: { label: 'Active', tone: 'ok' },
  inactive: { label: 'Switched off', tone: 'off' },
  error: { label: 'Error', tone: 'bad' },
};

interface SettingsResponse {
  settings: { notifications: Record<string, unknown> & { providerLowBalanceCredits: number | null } };
  canEdit: Record<string, boolean>;
}

const btn = 'inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border text-xs font-semibold disabled:opacity-50 transition whitespace-nowrap';

/** Admin → Providers → SMS: the SMS gateway(s), in the same card as every other supplier. */
export function ProvidersListPage() {
  const api = useApi<ProviderListResponse>('/admin/providers');
  const settings = useApi<SettingsResponse>('/admin/settings');
  const sms = (api.data?.providers ?? []).filter((p) => p.service === 'sms');

  return (
    <ProvidersLayout>
      {api.error && (
        <div role="alert" className="flex items-start gap-2.5 p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-xs">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={2} />
          <div className="flex-1">
            <div className="font-semibold">Could not load providers.</div>
            <div className="mt-0.5">{api.error.message}</div>
          </div>
          <button type="button" onClick={() => api.reload()} className="text-[11px] font-semibold underline shrink-0">Retry</button>
        </div>
      )}
      {api.loading && !api.data && <div className="h-56 max-w-md bg-white rounded-xl border border-slate-200 animate-pulse" />}
      {api.data && sms.length === 0 && (
        <div className="bg-white rounded-xl border border-slate-200 p-10 text-center text-sm text-slate-700">No SMS provider is set up yet.</div>
      )}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        {sms.map((p) => (
          <SmsCard key={p.id} provider={p} settings={settings.data ?? null} onChanged={() => { api.reload(); settings.reload(); }} />
        ))}
      </div>
    </ProvidersLayout>
  );
}

function SmsCard({ provider: p, settings, onChanged }: { provider: Provider; settings: SettingsResponse | null; onChanged: () => void }) {
  const { user } = useAuth();
  const canCheck = ['super_admin', 'admin', 'finance'].includes(user?.role ?? '');
  const canEditAlert = settings?.canEdit.notifications ?? false;
  const threshold = settings?.settings.notifications.providerLowBalanceCredits ?? null;
  const [alertDraft, setAlertDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const low = threshold != null && p.credits != null && p.credits < threshold;
  const st = STATUS[p.status] ?? STATUS.inactive;
  const pills = [st, ...(low ? [{ label: 'Low balance', tone: 'warn' as PillTone }] : [])];

  const run = async (key: string, fn: () => Promise<unknown>, ok: string) => {
    setBusy(key);
    setNote(null);
    try {
      await fn();
      setNote({ ok: true, text: ok });
      onChanged();
    } catch (e) {
      setNote({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
    }
  };
  const saveAlert = () => settings && run('alert', async () => {
    const value = alertDraft === null || alertDraft.trim() === '' ? null : Math.max(0, Math.round(Number(alertDraft)));
    await apiFetch('/admin/settings/notifications', { method: 'PUT', body: JSON.stringify({ ...settings.settings.notifications, providerLowBalanceCredits: value }) });
    setAlertDraft(null);
  }, 'Low-balance alert saved.');

  return (
    <article className="bg-white rounded-xl border border-slate-200 p-4 space-y-3 shadow-xs">
      <ProviderHeader id="arkesel" name={p.label} subtitle={`SMS · Arkesel · ${p.id}`} pills={pills} />
      <ProviderRows rows={[
        { label: 'Balance', value: p.credits != null ? `${p.credits.toLocaleString()} units` : '—', tone: low ? 'warn' : undefined, hint: p.balanceCheckedAt ? `checked ${timeAgo(p.balanceCheckedAt)}` : 'not checked yet' },
        { label: 'Cost per unit', value: p.costPerUnitGhs != null ? `GH₵${p.costPerUnitGhs.toFixed(4)}` : 'Not set', tone: p.costPerUnitGhs == null ? 'warn' : undefined, hint: p.costPerUnitGhs == null ? 'Needed for SMS profit. Set it on the details page.' : undefined },
        { label: 'Low-balance alert', value: threshold != null ? `Below ${threshold.toLocaleString()} units` : 'Off', tone: threshold == null ? 'warn' : undefined, hint: 'Email on the drop, a reminder every 24 h, and "back to normal" after a top-up.' },
        { label: 'Delivery reports', value: 'Arkesel webhook (secret token)', hint: 'Missed reports are settled by the 30-minute check.' },
      ]} />
      {canEditAlert && (
        <div className="flex items-end gap-2">
          <label className="flex-1 text-[11px] font-semibold text-slate-700">Alert below (units)
            <input type="number" min={0} step={100} placeholder="Off" value={alertDraft ?? (threshold ?? '')} onChange={(e) => setAlertDraft(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500" />
          </label>
          <button type="button" disabled={alertDraft === null || busy !== null} onClick={saveAlert} className={cn(btn, 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50')}>
            {busy === 'alert' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />} Save
          </button>
        </div>
      )}
      <div className="flex flex-wrap gap-1.5">
        {canCheck && (
          <button type="button" disabled={busy !== null} onClick={() => run('bal', () => apiFetch(`/admin/providers/${p.id}/refresh-balance`, { method: 'POST', body: '{}' }), 'Balance checked.')}
            className={cn(btn, 'border-blue-600 bg-blue-600 text-white hover:bg-blue-700')}>
            {busy === 'bal' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />} Check now
          </button>
        )}
        <Link to={`/providers/${p.id}`} className={cn(btn, 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50')}>
          Details and request log <ArrowRight className="w-3.5 h-3.5" />
        </Link>
      </div>
      {note && <p role={note.ok ? 'status' : 'alert'} className={cn('text-xs', note.ok ? 'text-emerald-800' : 'text-rose-800')}>{note.text}</p>}
    </article>
  );
}
