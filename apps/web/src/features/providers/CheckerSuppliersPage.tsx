import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, CheckCircle2, Copy, Link2, Loader2, PlayCircle, RefreshCw, Save, Smartphone } from 'lucide-react';
import { useApi } from '../../lib/useApi';
import { apiFetch } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { timeAgo } from '../../lib/datetime';
import { cn } from '../../lib/utils';
import { ProviderHeader, ProviderRows, ProvidersLayout, type PillTone } from './ProviderShell';

interface WebhookStatus { expectedUrl: string | null; tokenSet: boolean; registeredAt: string | null; lastWebhookAt: string | null; problems: string[]; ok: boolean }
interface Overview {
  settings: Record<string, unknown> & { lowBalanceGhs: number | null };
  supplier: { configured: boolean; paused: boolean; pauseReason: string | null; balanceGhs: number | null; balanceAt: string | null; infoError: string | null; lowBalance: boolean };
  setup: { pinKey: { keySet: boolean; keyId: string | null; sampled: number; unreadable: number }; webhook: WebhookStatus };
}

const ghs = (n: number | null | undefined) => (n == null ? '—' : `GH₵${n.toFixed(2)}`);
const btn = 'inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border text-xs font-semibold disabled:opacity-50 transition whitespace-nowrap';

/** Admin → Providers → Results checkers & airtime: iDataGH, in the same card as every other supplier. */
export function CheckerSuppliersPage() {
  const { user } = useAuth();
  const role = user?.role ?? 'viewer';
  const canOperate = role === 'super_admin' || role === 'admin';
  const canMoney = ['super_admin', 'admin', 'finance'].includes(role);
  const ov = useApi<Overview>('/admin/checkers');
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [alertDraft, setAlertDraft] = useState<string | null>(null);
  const [recovery, setRecovery] = useState<{ scanned: number; recovered: number; failed: number } | null>(null);

  const run = async <T,>(key: string, fn: () => Promise<T>, ok: (r: T) => string) => {
    setBusy(key);
    setNote(null);
    try {
      const r = await fn();
      setNote({ ok: true, text: ok(r) });
      ov.reload();
    } catch (e) {
      setNote({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
    }
  };
  const post = <T,>(path: string, body: unknown = {}) => apiFetch<T>(path, { method: 'POST', body: JSON.stringify(body) });

  const d = ov.data;
  const recover = async () => {
    if (!window.confirm("Fetch every PIN that the current key can't read again from iDataGH, and store it with the current key?\n\nUse this only if CHECKER_PIN_KEY was lost or changed.")) return;
    let cursor: string | null = null;
    const total = { scanned: 0, recovered: 0, failed: 0 };
    await run('recover', async () => {
      for (let i = 0; i < 200; i++) {
        const r: { scanned: number; recovered: number; failed: number; nextCursor: string | null } = await post('/admin/checkers/recovery/pins', { cursor });
        total.scanned += r.scanned; total.recovered += r.recovered; total.failed += r.failed;
        setRecovery({ ...total });
        cursor = r.nextCursor;
        if (!cursor) break;
      }
      return total;
    }, (t) => `Recovery done: ${t.recovered} PIN${t.recovered === 1 ? '' : 's'} re-stored${t.failed ? `, ${t.failed} couldn't be fetched` : ''}.`);
  };

  return (
    <ProvidersLayout>
      {ov.error && !d && <div role="alert" className="p-3 rounded-lg border bg-rose-50 border-rose-200 text-sm text-rose-900">Couldn't load: {ov.error.message}</div>}
      {!d && !ov.error && <div className="h-64 max-w-md bg-white rounded-xl border border-slate-200 animate-pulse" />}
      {d && (() => {
        const s = d.supplier;
        const w = d.setup.webhook;
        const k = d.setup.pinKey;
        const threshold = d.settings.lowBalanceGhs;
        const pills: Array<{ label: string; tone: PillTone }> = [
          !s.configured ? { label: 'No API key', tone: 'warn' } : s.paused ? { label: 'Paused', tone: 'bad' } : { label: 'Active', tone: 'ok' },
          ...(s.lowBalance ? [{ label: 'Low balance', tone: 'warn' as PillTone }] : []),
        ];
        return (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            <article className="bg-white rounded-xl border border-slate-200 p-4 space-y-3 shadow-xs">
              <ProviderHeader id="idatagh" name="iDataGH" subtitle="Results checkers (BECE, WASSCE)" pills={pills} />
              <ProviderRows rows={[
                { label: 'Wallet', value: ghs(s.balanceGhs), tone: s.lowBalance ? 'warn' : undefined, hint: s.balanceAt ? `checked ${timeAgo(s.balanceAt)}` : 'not checked yet' },
                { label: 'API key', value: s.configured ? '✓ Set' : 'Not set', tone: s.configured ? undefined : 'bad', hint: s.configured ? undefined : 'Add IDATAGH_API_KEY to the API Worker.' },
                { label: 'PIN encryption key', value: k.keySet ? `✓ Set (key ${k.keyId})` : 'Not set', tone: k.keySet ? (k.unreadable > 0 ? 'bad' : undefined) : 'bad', hint: k.keySet ? (k.unreadable > 0 ? `${k.unreadable} of the last ${k.sampled} PINs can't be read` : undefined) : 'Add CHECKER_PIN_KEY. Nothing can be sold until it is set.' },
                { label: 'Webhook', value: w.ok ? `✓ ${w.lastWebhookAt ? `Receiving · ${timeAgo(w.lastWebhookAt)}` : 'Registered'}` : 'Not ready', tone: w.ok ? undefined : 'warn', hint: w.ok ? (w.registeredAt ? `registered ${timeAgo(w.registeredAt)}` : undefined) : (w.problems.join(' ') || 'Not registered.') },
                { label: 'Low-balance alert', value: threshold != null ? `Below GH₵${threshold}` : 'Off', tone: threshold == null ? 'warn' : undefined, hint: 'Email on the drop, a reminder every 24 h, and "back to normal" after a top-up.' },
              ]} />
              {s.paused && <p className="text-xs text-rose-900 bg-rose-50 border border-rose-200 rounded-md px-2.5 py-2"><strong>Requests stopped.</strong> {s.pauseReason}</p>}
              {s.infoError && <p className="text-xs text-rose-900 bg-rose-50 border border-rose-200 rounded-md px-2.5 py-2"><strong>Recent error.</strong> {s.infoError}</p>}
              {canMoney && (
                <div className="flex items-end gap-2">
                  <label className="flex-1 text-[11px] font-semibold text-slate-700">Alert below (GH₵)
                    <input type="number" min={0} step={1} placeholder="Off" value={alertDraft ?? (threshold ?? '')} onChange={(e) => setAlertDraft(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500" />
                  </label>
                  <button type="button" disabled={alertDraft === null || busy !== null} className={cn(btn, 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50')}
                    onClick={() => run('alert', async () => {
                      const value = alertDraft === null || alertDraft.trim() === '' ? null : Math.max(0, Number(alertDraft));
                      await apiFetch('/admin/settings/checkers', { method: 'PUT', body: JSON.stringify({ ...d.settings, lowBalanceGhs: value }) });
                      setAlertDraft(null);
                    }, () => 'Low-balance alert saved.')}>
                    {busy === 'alert' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />} Save
                  </button>
                </div>
              )}
              <div className="flex flex-wrap gap-1.5">
                {s.paused && canOperate && (
                  <button type="button" disabled={busy !== null} onClick={() => run('resume', () => post('/admin/checkers/supplier/resume'), () => 'iDataGH requests resumed.')} className={cn(btn, 'border-blue-600 bg-blue-600 text-white hover:bg-blue-700')}>
                    {busy === 'resume' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <PlayCircle className="w-3.5 h-3.5" />} Resume
                  </button>
                )}
                <button type="button" disabled={busy !== null} onClick={() => run('refresh', () => post('/admin/checkers/supplier/refresh'), () => 'Stock and balance checked.')}
                  className={cn(btn, s.paused ? 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50' : 'border-blue-600 bg-blue-600 text-white hover:bg-blue-700')}>
                  {busy === 'refresh' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />} Check now
                </button>
                {w.expectedUrl && (
                  <button type="button" onClick={() => { void navigator.clipboard.writeText(w.expectedUrl!); setNote({ ok: true, text: 'Webhook address copied.' }); }} className={cn(btn, 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50')}>
                    <Copy className="w-3.5 h-3.5" /> Copy webhook address
                  </button>
                )}
                {canOperate && w.tokenSet && (
                  <button type="button" disabled={busy !== null} onClick={() => run('register', () => post<WebhookStatus>('/admin/checkers/webhook/register'), (r) => (r.ok ? 'Webhook registered with iDataGH. Its signing secret is stored encrypted.' : `Registered, but: ${r.problems.join(' ')}`))}
                    className={cn(btn, 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50')}>
                    {busy === 'register' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Link2 className="w-3.5 h-3.5" />} {w.registeredAt ? 'Register webhook again' : 'Register webhook'}
                  </button>
                )}
                {canOperate && k.keySet && k.unreadable > 0 && (
                  <button type="button" disabled={busy !== null} onClick={recover} className={cn(btn, 'border-rose-300 bg-white text-rose-800 hover:bg-rose-50')}>
                    {busy === 'recover' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />} Re-fetch PINs
                  </button>
                )}
              </div>
              {recovery && <p className="text-xs text-slate-700">Checked {recovery.scanned} · re-stored {recovery.recovered} · failed {recovery.failed}</p>}
              {s.configured && k.keySet && w.ok && k.unreadable === 0 && !s.paused && (
                <p className="flex items-center gap-1.5 text-xs font-semibold text-emerald-800"><CheckCircle2 className="w-4 h-4" /> Ready to sell</p>
              )}
              <Link to="/checkers" className="inline-flex items-center gap-1 text-xs font-semibold text-blue-700 hover:underline">Prices, orders and texts <ArrowRight className="w-3.5 h-3.5" /></Link>
            </article>

            <article className="bg-white rounded-xl border border-dashed border-slate-300 p-4 space-y-3">
              <ProviderHeader id="airtime" name="Airtime" subtitle="MTN, Telecel and AirtelTigo top-ups" pills={[{ label: 'Coming soon', tone: 'off' }]} />
              <p className="flex items-start gap-2 text-xs text-slate-700"><Smartphone className="w-4 h-4 shrink-0 mt-px text-slate-500" /> iDataGH also sells airtime. When it goes live, its card appears here with the same wallet, alert and webhook rows.</p>
            </article>
          </div>
        );
      })()}
      {note && <p role={note.ok ? 'status' : 'alert'} className={cn('text-sm', note.ok ? 'text-emerald-800' : 'text-rose-800')}>{note.text}</p>}
    </ProvidersLayout>
  );
}
