import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Info, Megaphone, RefreshCw, X } from 'lucide-react';
import { CLOSE_TEXT_SUGGESTIONS, closeLabel, type Announcement, type AnnouncementAudience, type AnnouncementKind, type AnnouncementLevel, type AnnouncementSite, type AnnouncementStatus } from '@profjero/shared';
import { ApiError, apiFetch } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { cn } from '../../lib/utils';

type Row = Announcement & { status: AnnouncementStatus };

interface Form {
  kind: AnnouncementKind;
  title: string;
  message: string;
  buttonText: string;
  buttonUrl: string;
  closeText: string;
  level: AnnouncementLevel;
  audience: AnnouncementAudience;
  sites: AnnouncementSite[];
  startsAt: string; // datetime-local, Accra time (= UTC)
  endsAt: string;
  frequency: 'once' | 'every_visit';
  minOpenMinutes: number;
  showAgain: boolean;
}

/** Ghana is on UTC all year, so Accra time is the UTC wall clock. */
const toLocal = (iso: string | null) => (iso ? new Date(iso).toISOString().slice(0, 16) : '');
const fromLocal = (v: string) => new Date(`${v}:00Z`).toISOString();
const accra = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString('en-GB', { timeZone: 'Africa/Accra', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'no end';

const blank = (): Form => ({
  kind: 'banner',
  title: '',
  message: '',
  buttonText: '',
  buttonUrl: '',
  closeText: '',
  level: 'info',
  audience: 'everyone',
  sites: ['customer'],
  startsAt: toLocal(new Date().toISOString()),
  endsAt: '',
  frequency: 'once',
  minOpenMinutes: 15,
  showAgain: false,
});

const KIND_LABEL: Record<AnnouncementKind, string> = { banner: 'Banner', popup: 'Pop-up', update: '"New version" prompt' };
const LEVEL_LABEL: Record<AnnouncementLevel, string> = { info: 'Info', warning: 'Warning', urgent: "Urgent (can't be dismissed)" };
const AUDIENCE_LABEL: Record<AnnouncementAudience, string> = { everyone: 'Everyone', signed_in: 'Signed-in customers', visitors: 'Visitors' };
const STATUS_STYLE: Record<AnnouncementStatus, string> = {
  live: 'bg-emerald-100 text-emerald-800',
  scheduled: 'bg-indigo-100 text-indigo-800',
  ended: 'bg-slate-100 text-slate-700',
};

function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: Array<[T, string]>; onChange: (v: T) => void }) {
  return (
    <fieldset>
      <legend className="block text-xs font-semibold text-slate-800 mb-1.5">{label}</legend>
      <div className="flex flex-wrap gap-1.5">
        {options.map(([v, text]) => (
          <button
            key={v}
            type="button"
            aria-pressed={value === v}
            onClick={() => onChange(v)}
            className={cn('px-3 py-1.5 rounded-lg text-xs font-semibold border', value === v ? 'bg-blue-700 border-blue-700 text-white' : 'bg-white border-slate-300 text-slate-800 hover:border-slate-400')}
          >
            {text}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

const input = 'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600';
const label = 'block text-xs font-semibold text-slate-800 mb-1';

function Preview({ f }: { f: Form }) {
  const title = f.title || 'Your title';
  if (f.kind === 'banner') {
    const tone = f.level === 'urgent' ? 'bg-red-700 text-white' : f.level === 'warning' ? 'bg-amber-50 text-amber-950 border-b border-amber-200' : 'bg-blue-50 text-blue-950 border-b border-blue-200';
    const Icon = f.level === 'info' ? Info : AlertTriangle;
    return (
      <div className={cn('flex flex-wrap items-center gap-2 px-3 py-2.5 text-sm', tone)}>
        <Icon className="w-4 h-4 shrink-0" aria-hidden />
        <p className="flex-1 min-w-0"><strong>{title}</strong>{f.message && <span className="ml-2">{f.message}</span>}</p>
        {f.buttonText && <span className="font-semibold underline">{f.buttonText}</span>}
        {f.level !== 'urgent' && f.closeText.trim() && <span className="font-semibold">{f.closeText.trim()}</span>}
        {f.level !== 'urgent' && <X className="w-4 h-4" aria-hidden />}
      </div>
    );
  }
  if (f.kind === 'popup') {
    return (
      <div className="p-5 bg-slate-700/40 flex justify-center">
        <div className="relative bg-white rounded-2xl p-5 shadow-xl max-w-sm w-full">
          <X className="absolute top-3 right-3 w-4 h-4 text-slate-500" aria-hidden />
          <span className="inline-flex items-center gap-1 text-xs font-bold px-2 py-0.5 rounded-full bg-blue-100 text-blue-800"><Megaphone className="w-3 h-3" aria-hidden /> {f.level === 'urgent' ? 'Important' : f.level === 'warning' ? 'Notice' : 'New'}</span>
          <p className="mt-2 font-bold text-slate-900">{title}</p>
          {f.message && <p className="mt-1 text-sm text-slate-700">{f.message}</p>}
          <div className="mt-4 flex justify-end gap-2 text-sm font-semibold">
            <span className="px-3 py-1.5 rounded-lg border border-slate-300 text-slate-800">{closeLabel({ kind: f.kind, level: f.level, closeText: f.closeText })}</span>
            {f.buttonText && <span className="px-3 py-1.5 rounded-lg bg-blue-700 text-white">{f.buttonText}</span>}
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="p-4 flex justify-end bg-slate-50">
      <div className="rounded-2xl bg-slate-900 text-white p-4 w-72 shadow-xl">
        <p className="text-sm font-bold flex items-center gap-2"><RefreshCw className="w-4 h-4" aria-hidden /> {title}</p>
        {f.message && <p className="text-xs text-slate-300 mt-1">{f.message}</p>}
        <div className="mt-3 flex gap-2 text-xs font-bold">
          <span className="flex-1 text-center bg-white text-slate-900 py-2 rounded-lg">{f.buttonText || 'Refresh now'}</span>
          <span className="px-3 py-2 text-slate-300">{closeLabel({ kind: f.kind, level: f.level, closeText: f.closeText })}</span>
        </div>
      </div>
    </div>
  );
}

/**
 * Admin → Announcements: schedule banners, one-time pop-ups and "new
 * version" prompts for the customer site, the admin site or both.
 */
export function AnnouncementsPage() {
  const { user } = useAuth();
  const canEdit = user?.role === 'super_admin' || user?.role === 'admin';
  const [rows, setRows] = useState<Row[] | null>(null);
  const [form, setForm] = useState<Form>(blank);
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setRows((await apiFetch<{ announcements: Row[] }>('/admin/announcements')).announcements);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load announcements.');
    }
  }, []);
  useEffect(() => {
    const t = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(t);
  }, [load]);

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }));
  const toggleSite = (s: AnnouncementSite) =>
    setForm((f) => ({ ...f, sites: f.sites.includes(s) ? f.sites.filter((x) => x !== s) : [...f.sites, s] }));

  const submit = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    const body = {
      kind: form.kind,
      title: form.title,
      message: form.message,
      buttonText: form.buttonText.trim() || null,
      buttonUrl: form.buttonUrl.trim() || null,
      closeText: form.closeText.trim() || null,
      level: form.level,
      audience: form.audience,
      sites: form.sites,
      startsAt: form.startsAt ? fromLocal(form.startsAt) : new Date().toISOString(),
      endsAt: form.endsAt ? fromLocal(form.endsAt) : null,
      frequency: form.frequency,
      minOpenMinutes: form.minOpenMinutes,
      showAgain: form.showAgain,
    };
    try {
      await apiFetch(editing ? `/admin/announcements/${editing}` : '/admin/announcements', { method: editing ? 'PUT' : 'POST', body: JSON.stringify(body) });
      setNotice(editing ? 'Saved. Everyone sees the change within about a minute.' : 'Published. It shows within about a minute.');
      setForm(blank());
      setEditing(null);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save.');
    } finally {
      setBusy(false);
    }
  };

  const edit = (a: Row) => {
    setEditing(a.id);
    setNotice(null);
    setError(null);
    setForm({
      kind: a.kind,
      title: a.title,
      message: a.message,
      buttonText: a.buttonText ?? '',
      buttonUrl: a.buttonUrl ?? '',
      closeText: a.closeText ?? '',
      level: a.level,
      audience: a.audience,
      sites: a.sites,
      startsAt: toLocal(a.startsAt),
      endsAt: toLocal(a.endsAt),
      frequency: a.frequency,
      minOpenMinutes: a.minOpenMinutes || 15,
      showAgain: false,
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const end = async (a: Row) => {
    if (!window.confirm(`End "${a.title}" now? It disappears for everyone within about a minute.`)) return;
    try {
      await apiFetch(`/admin/announcements/${a.id}/end`, { method: 'POST' });
      setNotice(`Ended "${a.title}".`);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not end it.');
    }
  };

  return (
    <main className="p-4 sm:p-6 lg:p-7 space-y-6 flex-1 w-full max-w-7xl">
      <div className="flex items-start gap-3.5">
        <div className="w-11 h-11 rounded-xl bg-[#1976d2] flex items-center justify-center text-white shadow-sm shrink-0">
          <Megaphone className="w-6 h-6" />
        </div>
        <div>
          <h1 className="text-xl font-bold text-slate-900 tracking-tight">Announcements</h1>
          <p className="text-xs text-slate-600 mt-0.5">Banners, one-time pop-ups and "new version" prompts. Times are Accra time. Changes show within about a minute.</p>
        </div>
      </div>

      {error && <p role="alert" className="text-sm text-red-800 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</p>}
      {notice && <p role="status" className="text-sm text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">{notice}</p>}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)]">
        {canEdit ? (
          <form
            className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
            aria-label={editing ? 'Edit announcement' : 'New announcement'}
          >
            <h2 className="text-base font-bold text-slate-900">{editing ? 'Edit announcement' : 'New announcement'}</h2>
            <Segmented label="Type" value={form.kind} onChange={(v) => set('kind', v)} options={Object.entries(KIND_LABEL) as Array<[AnnouncementKind, string]>} />
            <div>
              <label htmlFor="ann-title" className={label}>Title</label>
              <input id="ann-title" required maxLength={80} value={form.title} onChange={(e) => set('title', e.target.value)} className={input} />
            </div>
            <div>
              <label htmlFor="ann-message" className={label}>Message <span className="font-normal text-slate-600">({280 - form.message.length} left)</span></label>
              <textarea id="ann-message" rows={2} maxLength={280} value={form.message} onChange={(e) => set('message', e.target.value)} className={input} />
            </div>
            <div className="grid sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="ann-btn" className={label}>{form.kind === 'update' ? 'Refresh button text (optional)' : 'Button text (optional)'}</label>
                <input id="ann-btn" maxLength={30} value={form.buttonText} onChange={(e) => set('buttonText', e.target.value)} className={input} />
              </div>
              {form.kind !== 'update' && (
                <div>
                  <label htmlFor="ann-url" className={label}>Button link</label>
                  <input id="ann-url" placeholder="/data or https://…" value={form.buttonUrl} onChange={(e) => set('buttonUrl', e.target.value)} className={input} />
                </div>
              )}
            </div>
            {!(form.level === 'urgent' && form.kind === 'banner') && (
              <div>
                <label htmlFor="ann-close" className={label}>
                  Close button text{' '}
                  <span className="font-normal text-slate-600">
                    {form.kind === 'popup' && form.level === 'urgent' ? '(urgent pop-ups always say "I understand")' : `(empty: "${form.kind === 'update' ? 'Later' : 'Got it'}")`}
                  </span>
                </label>
                <input
                  id="ann-close"
                  list="ann-close-options"
                  maxLength={24}
                  disabled={form.kind === 'popup' && form.level === 'urgent'}
                  placeholder={form.kind === 'update' ? 'Later' : 'Got it'}
                  value={form.closeText}
                  onChange={(e) => set('closeText', e.target.value)}
                  className={cn(input, 'max-w-xs disabled:bg-slate-100')}
                />
                <datalist id="ann-close-options">
                  {CLOSE_TEXT_SUGGESTIONS.map((t) => <option key={t} value={t} />)}
                </datalist>
                <p className="text-[11px] text-slate-600 mt-1">Every announcement that can be closed also has an × button.</p>
              </div>
            )}
            {form.level === 'urgent' && form.kind === 'banner' && <p className="text-xs text-slate-700">Urgent banners can't be closed, so they have no close button.</p>}
            <Segmented label="Level" value={form.level} onChange={(v) => set('level', v)} options={Object.entries(LEVEL_LABEL) as Array<[AnnouncementLevel, string]>} />
            <Segmented label="Who sees it" value={form.audience} onChange={(v) => set('audience', v)} options={Object.entries(AUDIENCE_LABEL) as Array<[AnnouncementAudience, string]>} />
            <fieldset>
              <legend className={label}>Where</legend>
              <div className="flex gap-4 text-sm text-slate-800">
                {(['customer', 'admin'] as const).map((s) => (
                  <label key={s} className="inline-flex items-center gap-2">
                    <input type="checkbox" checked={form.sites.includes(s)} onChange={() => toggleSite(s)} className="w-4 h-4" />
                    {s === 'customer' ? 'Customer site' : 'Admin site'}
                  </label>
                ))}
              </div>
            </fieldset>
            <div className="grid sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="ann-start" className={label}>Starts (Accra time)</label>
                <input id="ann-start" type="datetime-local" required value={form.startsAt} onChange={(e) => set('startsAt', e.target.value)} className={input} />
              </div>
              <div>
                <label htmlFor="ann-end" className={label}>Ends (Accra time, optional)</label>
                <input id="ann-end" type="datetime-local" value={form.endsAt} onChange={(e) => set('endsAt', e.target.value)} className={input} />
              </div>
            </div>
            {form.kind === 'update' ? (
              <div>
                <label htmlFor="ann-open" className={label}>Only for pages open at least (minutes)</label>
                <input id="ann-open" type="number" min={0} max={720} value={form.minOpenMinutes} onChange={(e) => set('minOpenMinutes', Math.max(0, Math.min(720, Number(e.target.value) || 0)))} className={cn(input, 'max-w-[8rem]')} />
                <p className="text-xs text-slate-600 mt-1">Shown only to people whose page was opened before it starts and has been open this long. Someone who has just loaded the page already has the new version, so they never see it.</p>
              </div>
            ) : (
              <Segmented label="How often" value={form.frequency} onChange={(v) => set('frequency', v)} options={[['once', 'Once per person'], ['every_visit', 'Every visit']]} />
            )}
            {editing && (
              <label className="flex items-center gap-2 text-sm text-slate-800">
                <input type="checkbox" checked={form.showAgain} onChange={(e) => set('showAgain', e.target.checked)} className="w-4 h-4" />
                Show it again to people who already dismissed it
              </label>
            )}
            <div className="flex flex-wrap justify-end gap-2 pt-1">
              {editing && (
                <button type="button" onClick={() => { setEditing(null); setForm(blank()); }} className="px-4 py-2 rounded-lg border border-slate-300 text-sm font-semibold text-slate-800 hover:bg-slate-50">
                  Cancel
                </button>
              )}
              <button type="submit" disabled={busy || form.sites.length === 0} className="px-4 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold disabled:opacity-50">
                {busy ? 'Saving…' : editing ? 'Save changes' : 'Publish'}
              </button>
            </div>
          </form>
        ) : (
          <p className="text-sm text-slate-700 bg-white border border-slate-200 rounded-xl p-5">Only super admins and admins can create or change announcements.</p>
        )}

        <div className="space-y-6 min-w-0">
          {canEdit && (
            <section aria-label="Preview" className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <h2 className="px-4 py-2.5 text-xs font-bold text-slate-700 uppercase tracking-wide">Preview</h2>
              <Preview f={form} />
            </section>
          )}
          <section className="bg-white border border-slate-200 rounded-xl p-4">
            <h2 className="text-base font-bold text-slate-900 mb-3">All announcements</h2>
            {!rows ? (
              <p className="text-sm text-slate-600">Loading…</p>
            ) : rows.length === 0 ? (
              <p className="text-sm text-slate-600">None yet.</p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {rows.map((a) => (
                  <li key={a.id} className="py-3 flex flex-wrap items-start gap-x-3 gap-y-1">
                    <div className="flex-1 min-w-[12rem]">
                      <p className="text-sm font-semibold text-slate-900">{a.title}</p>
                      <p className="text-xs text-slate-600">
                        {KIND_LABEL[a.kind]} · {a.level} · {AUDIENCE_LABEL[a.audience]} · {a.sites.map((s) => (s === 'customer' ? 'customer' : 'admin')).join(' + ')} site
                      </p>
                      <p className="text-xs text-slate-600">{accra(a.startsAt)} – {a.endedAt ? `ended ${accra(a.endedAt)}` : accra(a.endsAt)}</p>
                    </div>
                    <span className={cn('text-xs font-bold px-2 py-0.5 rounded-full', STATUS_STYLE[a.status])}>{a.status === 'live' ? 'Live' : a.status === 'scheduled' ? 'Scheduled' : 'Ended'}</span>
                    {canEdit && a.status !== 'ended' && (
                      <div className="w-full flex gap-3 text-xs font-semibold">
                        <button type="button" onClick={() => edit(a)} className="text-blue-800 hover:underline">Edit</button>
                        <button type="button" onClick={() => void end(a)} className="text-red-800 hover:underline">End now</button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </main>
  );
}
