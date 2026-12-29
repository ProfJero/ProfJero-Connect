import { useCallback, useEffect, useState } from 'react';
import { BellRing, Smartphone, Trash2 } from 'lucide-react';
import { PUSH_KIND_LABELS, type AdminPushDevice, type AdminPushState, type PushKind } from '@profjero/shared';
import { apiFetch, ApiError } from '../../lib/api';
import { SectionCard, Toggle } from './fields';

const SW_URL = '/push-sw.js';
const btn = 'inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold disabled:opacity-50';
const primary = `${btn} bg-[#1976d2] hover:bg-[#1565c0] text-white`;
const secondary = `${btn} border border-slate-200 text-slate-700 hover:bg-slate-50`;

type Support = 'yes' | 'ios-install' | 'no';

function support(): Support {
  if (typeof window === 'undefined') return 'no';
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
  const standalone = window.matchMedia?.('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;
  if ('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window) return 'yes';
  return ios && !standalone ? 'ios-install' : 'no';
}

/** "Chrome on Android" from the browser's own description. */
function deviceLabel(): string {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iPhone' : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'device';
  return `${browser} on ${os}`;
}

function keyBytes(b64url: string): Uint8Array {
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function currentSubscription(): Promise<PushSubscription | null> {
  const reg = await navigator.serviceWorker?.getRegistration(SW_URL).catch(() => undefined);
  return (await reg?.pushManager.getSubscription().catch(() => null)) ?? null;
}

function when(iso: string | null): string {
  if (!iso) return 'not yet';
  return new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export function PushCard() {
  const [state, setState] = useState<AdminPushState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [can] = useState<Support>(support);

  const load = useCallback(async () => {
    try {
      const sub = can === 'yes' ? await currentSubscription() : null;
      setState(await apiFetch<AdminPushState>(`/admin/push${sub ? `?endpoint=${encodeURIComponent(sub.endpoint)}` : ''}`));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [can]);
  useEffect(() => { void load(); }, [load]);

  const run = async (id: string, fn: () => Promise<string | void>) => {
    setBusy(id);
    setNote(null);
    try {
      const msg = await fn();
      if (msg) setNote({ tone: 'ok', text: msg });
      await load();
    } catch (e) {
      setNote({ tone: 'error', text: e instanceof ApiError || e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
    }
  };

  const turnOn = () => run('on', async () => {
    if (!state?.publicKey) throw new Error('Push is not set up on the server yet.');
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') throw new Error(perm === 'denied' ? 'Notifications are blocked for this site. Allow them in the browser\'s site settings, then try again.' : 'Permission was not given.');
    const reg = await navigator.serviceWorker.register(SW_URL, { scope: '/' });
    await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(state.publicKey) as BufferSource });
    await apiFetch('/admin/push/devices', { method: 'POST', body: JSON.stringify({ subscription: sub.toJSON(), label: deviceLabel() }) });
    return 'Push is on for this device.';
  });

  const remove = (d: AdminPushDevice) => run(`rm-${d.id}`, async () => {
    await apiFetch(`/admin/push/devices/${d.id}`, { method: 'DELETE' });
    if (d.thisDevice) await (await currentSubscription())?.unsubscribe().catch(() => undefined);
    return `Removed ${d.label}.`;
  });

  const setKind = (d: AdminPushDevice, k: PushKind, on: boolean) => run(`k-${d.id}-${k}`, async () => {
    const kinds = on ? [...d.kinds, k] : d.kinds.filter((x) => x !== k);
    await apiFetch(`/admin/push/devices/${d.id}`, { method: 'PATCH', body: JSON.stringify({ kinds }) });
  });

  const test = () => run('test', async () => {
    const r = await apiFetch<{ sent: number; failed: number; removed: number }>('/admin/push/test', { method: 'POST' });
    return `Sent to ${r.sent} device${r.sent === 1 ? '' : 's'}${r.failed ? `, ${r.failed} failed` : ''}${r.removed ? `, ${r.removed} no longer active and removed` : ''}.`;
  });

  const here = state?.devices.find((d) => d.thisDevice);

  return (
    <SectionCard title="Push to this device" description="A notification on your phone or computer when something needs you now, even when this site isn't open. Each admin sets up their own devices.">
      <div className="space-y-4" data-testid="push-card">
        {error && <p role="alert" className="text-xs text-rose-600">Couldn't load push settings: {error}</p>}
        {state && !state.publicKey && (
          <p className="text-xs rounded-lg bg-amber-50 border border-amber-200 text-amber-900 px-3 py-2">
            Push isn't set up on the server yet: the API Worker needs the secrets <code className="font-mono">VAPID_PUBLIC_KEY</code> and <code className="font-mono">VAPID_PRIVATE_KEY</code>.
          </p>
        )}
        {can === 'ios-install' && (
          <p className="text-xs rounded-lg bg-sky-50 border border-sky-200 text-sky-900 px-3 py-2">
            On iPhone and iPad, push works once this site is on your Home Screen: tap Share → Add to Home Screen, open it from there, then come back here (iOS 16.4 or later).
          </p>
        )}
        {can === 'no' && <p className="text-xs text-slate-600">This browser doesn't support push notifications.</p>}

        {state?.publicKey && can === 'yes' && (
          <div className="flex flex-wrap items-center gap-2">
            {here ? (
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700"><BellRing className="w-4 h-4" aria-hidden="true" /> On for this device</span>
            ) : (
              <button type="button" className={primary} onClick={() => void turnOn()} disabled={busy !== null}>
                <BellRing className="w-3.5 h-3.5" aria-hidden="true" /> {busy === 'on' ? 'Turning on…' : 'Turn on for this device'}
              </button>
            )}
            <button type="button" className={secondary} onClick={() => void test()} disabled={busy !== null || !state.devices.length}>
              {busy === 'test' ? 'Sending…' : 'Send a test notification'}
            </button>
          </div>
        )}
        <div aria-live="polite" className={note?.tone === 'error' ? 'text-xs text-rose-600' : 'text-xs text-emerald-700'}>{note?.text}</div>

        {state && state.devices.length > 0 && (
          <ul className="space-y-3">
            {state.devices.map((d) => (
              <li key={d.id} className="rounded-xl border border-slate-200 p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex items-start gap-2">
                    <Smartphone className="w-4 h-4 mt-0.5 text-slate-500" aria-hidden="true" />
                    <div>
                      <p className="text-sm font-semibold text-slate-900">{d.label}{d.thisDevice && <span className="ml-2 text-[11px] font-semibold text-[#1976d2]">This device</span>}</p>
                      <p className="text-[11px] text-slate-500">Added {when(d.createdAt)} · last delivered {when(d.lastOkAt)}</p>
                      {d.lastError && <p className="text-[11px] text-rose-600">Last attempt failed: {d.lastError}</p>}
                    </div>
                  </div>
                  <button type="button" className={secondary} onClick={() => void remove(d)} disabled={busy !== null} aria-label={`Remove ${d.label}`}>
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" /> Remove
                  </button>
                </div>
                <div className="mt-2 divide-y divide-slate-100">
                  {state.allowedKinds.map((k) => (
                    <Toggle key={k} id={`push-${d.id}-${k}`} label={PUSH_KIND_LABELS[k]} checked={d.kinds.includes(k)} disabled={busy !== null} onChange={(on) => void setKind(d, k, on)} />
                  ))}
                </div>
              </li>
            ))}
          </ul>
        )}
        {state && state.devices.length === 0 && state.publicKey && can === 'yes' && (
          <p className="text-xs text-slate-600">No devices yet. Turn it on here, and on your phone from the same page.</p>
        )}
        <p className="text-[11px] text-slate-500">Notifications show the order reference, the provider and the problem, never a customer's full phone number, email or PIN. Each problem is sent when it starts and at most every few hours while it continues.</p>
      </div>
    </SectionCard>
  );
}
