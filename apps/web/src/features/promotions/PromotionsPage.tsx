import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { BadgePercent, AlertTriangle, CalendarClock, CheckCircle2, CircleSlash, Eye, PlayCircle, Tag, Ticket } from 'lucide-react';
import { DEFAULT_PER_CUSTOMER_LIMIT, type Promotion } from '@profjero/shared';
import { ApiError, apiFetch } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { cn } from '../../lib/utils';
import { StatTile, StatusChip } from '../../components/ui/StatTile';
import { TablePager } from '../../components/ui/TablePager';
import { usePaged } from '../../lib/usePaged';
import type { Tone } from '../../lib/tones';

type Status = 'live' | 'scheduled' | 'ended' | 'off';
type Row = Promotion & { status: Status; uses: number; discountGivenGhs: number };
interface MarginRow { item: string; service: 'data' | 'checkers' | 'sms'; priceGhs: number; promoPriceGhs: number; bonusUnits: number; profitGhs: number | null }
interface Report { uses: number; salesGhs: number; discountGivenGhs: number; profitGhs: number | null }

interface Form {
  name: string;
  kind: 'sale' | 'code';
  code: string;
  badge: string;
  discountType: 'percent' | 'fixed' | 'bonus_units';
  value: string;
  service: 'all' | 'data' | 'checkers' | 'sms';
  networks: string[];
  startsAt: string;
  endsAt: string;
  maxUses: string;
  perCustomer: string;
  minPurchaseGhs: string;
  newCustomersOnly: boolean;
  applyToApi: boolean;
  allowLoss: boolean;
}

/** Ghana is on UTC all year, so Accra time is the UTC wall clock. */
const toLocal = (iso: string | null) => (iso ? new Date(iso).toISOString().slice(0, 16) : '');
const fromLocal = (v: string) => new Date(`${v}:00Z`).toISOString();
const accra = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString('en-GB', { timeZone: 'Africa/Accra', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'no end';
const accraDay = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('en-GB', { timeZone: 'Africa/Accra', day: 'numeric', month: 'short' }) : 'no end');
const ghs = (n: number) => `GH₵${n.toFixed(2)}`;

const blank = (): Form => ({
  name: '',
  kind: 'sale',
  code: '',
  badge: '',
  discountType: 'percent',
  value: '10',
  service: 'data',
  networks: [],
  startsAt: toLocal(new Date().toISOString()),
  endsAt: '',
  maxUses: '',
  perCustomer: String(DEFAULT_PER_CUSTOMER_LIMIT),
  minPurchaseGhs: '0',
  newCustomersOnly: false,
  applyToApi: false,
  allowLoss: false,
});

const SERVICE_LABEL = { all: 'Everything', data: 'Data bundles', checkers: 'Results checkers', sms: 'SMS top-ups' } as const;
const NETWORKS: Array<[string, string]> = [['MTN', 'MTN'], ['TELECEL', 'Telecel'], ['AIRTELTIGO', 'AirtelTigo']];
const STATUS_TONE: Record<Status, Tone> = { live: 'ok', scheduled: 'info', ended: 'off', off: 'off' };
const STATUS_LABEL: Record<Status, string> = { live: 'Live', scheduled: 'Scheduled', ended: 'Ended', off: 'Off' };

function describe(p: Pick<Promotion, 'discountType' | 'value'>) {
  if (p.discountType === 'percent') return `${p.value}% off`;
  if (p.discountType === 'fixed') return `${ghs(p.value)} off`;
  return `${p.value} bonus SMS units`;
}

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

/** A numbered part of the form. */
function Part({ n, title, hint, children }: { n: number; title: string; hint?: string; children: ReactNode }) {
  const id = `pr-part-${n}`;
  return (
    <section aria-labelledby={id} className="rounded-xl border border-slate-200 bg-slate-50/60 p-4 space-y-3">
      <div className="flex items-start gap-2.5">
        <span className="w-6 h-6 rounded-full bg-blue-700 text-white text-xs font-bold flex items-center justify-center shrink-0" aria-hidden="true">{n}</span>
        <div>
          <h3 id={id} className="text-sm font-bold text-slate-900">{title}</h3>
          {hint && <p className="text-xs text-slate-600">{hint}</p>}
        </div>
      </div>
      {children}
    </section>
  );
}

const input = 'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600';
const label = 'block text-xs font-semibold text-slate-800 mb-1';

/**
 * Admin → Promotions: automatic sale prices and promo codes for data
 * bundles, results checkers and SMS top-ups. Money roles see them and their
 * reports; super admins and admins create, edit and end them.
 */
export function PromotionsPage() {
  const { user } = useAuth();
  const canEdit = user?.role === 'super_admin' || user?.role === 'admin';
  const [rows, setRows] = useState<Row[] | null>(null);
  const [form, setForm] = useState<Form>(blank);
  const [editing, setEditing] = useState<string | null>(null);
  const [margins, setMargins] = useState<MarginRow[] | null>(null);
  const [reports, setReports] = useState<Record<string, Report | 'loading'>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setRows((await apiFetch<{ promotions: Row[] }>('/admin/promotions')).promotions);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load promotions.');
    }
  }, []);
  useEffect(() => {
    const t = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(t);
  }, [load]);

  // The margin table follows the draft, a moment after the last change.
  const draftKey = JSON.stringify([form.discountType, form.value, form.service, form.networks, form.minPurchaseGhs]);
  useEffect(() => {
    const value = Number(form.value);
    if (!(value > 0) || (form.discountType === 'bonus_units' && form.service !== 'sms')) {
      const t = window.setTimeout(() => setMargins(null), 0);
      return () => window.clearTimeout(t);
    }
    const t = window.setTimeout(() => {
      apiFetch<{ rows: MarginRow[] }>('/admin/promotions/margins', {
        method: 'POST',
        body: JSON.stringify({ discountType: form.discountType, value, service: form.service, networks: form.service === 'data' ? form.networks : [], minPurchaseGhs: Number(form.minPurchaseGhs) || 0 }),
      })
        .then((r) => setMargins(r.rows))
        .catch(() => setMargins(null));
    }, 400);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey]);

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }));
  const toggleNetwork = (n: string) => setForm((f) => ({ ...f, networks: f.networks.includes(n) ? f.networks.filter((x) => x !== n) : [...f.networks, n] }));
  const losing = (margins ?? []).filter((m) => m.profitGhs !== null && m.profitGhs < 0);
  const formRef = useRef<HTMLFormElement>(null);
  const counts = { live: 0, scheduled: 0, ended: 0 };
  for (const r of rows ?? []) {
    if (r.status === 'live') counts.live++;
    else if (r.status === 'scheduled') counts.scheduled++;
    else counts.ended++;
  }
  const givenTotal = (rows ?? []).reduce((a, r) => a + r.discountGivenGhs, 0);
  const sample = margins?.find((m) => m.profitGhs === null || m.profitGhs >= 0) ?? margins?.[0] ?? null;
  const { pageRows: pagedPromos, pager } = usePaged(rows ?? [], 'admin.promotions');

  const submit = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    const body = {
      name: form.name,
      kind: form.kind,
      code: form.kind === 'code' ? form.code : null,
      badge: form.badge.trim() || null,
      discountType: form.discountType,
      value: Number(form.value),
      service: form.service,
      networks: form.service === 'data' ? form.networks : [],
      bundleIds: [],
      startsAt: form.startsAt ? fromLocal(form.startsAt) : new Date().toISOString(),
      endsAt: form.endsAt ? fromLocal(form.endsAt) : null,
      maxUses: form.maxUses.trim() ? Number(form.maxUses) : null,
      perCustomer: Number(form.perCustomer) || DEFAULT_PER_CUSTOMER_LIMIT,
      minPurchaseGhs: Number(form.minPurchaseGhs) || 0,
      newCustomersOnly: form.newCustomersOnly,
      applyToApi: form.applyToApi,
      allowLoss: form.allowLoss,
      active: true,
    };
    try {
      await apiFetch(editing ? `/admin/promotions/${editing}` : '/admin/promotions', { method: editing ? 'PUT' : 'POST', body: JSON.stringify(body) });
      setNotice(editing ? 'Saved. Prices update within about a minute.' : 'Saved. It applies within about a minute.');
      setForm(blank());
      setEditing(null);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save.');
    } finally {
      setBusy(false);
    }
  };

  const edit = (p: Row) => {
    setEditing(p.id);
    setNotice(null);
    setError(null);
    setForm({
      name: p.name,
      kind: p.kind,
      code: p.code ?? '',
      badge: p.badge ?? '',
      discountType: p.discountType,
      value: String(p.value),
      service: p.service,
      networks: p.networks,
      startsAt: toLocal(p.startsAt),
      endsAt: toLocal(p.endsAt),
      maxUses: p.maxUses === null ? '' : String(p.maxUses),
      perCustomer: String(p.perCustomer),
      minPurchaseGhs: String(p.minPurchaseGhs),
      newCustomersOnly: p.newCustomersOnly,
      applyToApi: p.applyToApi,
      allowLoss: p.allowLoss,
    });
    window.setTimeout(() => formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0);
  };

  const end = async (p: Row) => {
    if (!window.confirm(`End "${p.name}" now? Prices go back to normal within about a minute.`)) return;
    try {
      await apiFetch(`/admin/promotions/${p.id}/end`, { method: 'POST' });
      setNotice(`Ended "${p.name}".`);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not end it.');
    }
  };

  const report = async (id: string) => {
    setReports((r) => ({ ...r, [id]: 'loading' }));
    try {
      const r = await apiFetch<{ report: Report }>(`/admin/promotions/${id}/report`);
      setReports((x) => ({ ...x, [id]: r.report }));
    } catch {
      setReports((x) => Object.fromEntries(Object.entries(x).filter(([k]) => k !== id)));
      setError('Could not load the report.');
    }
  };

  return (
    <main className="p-4 sm:p-6 lg:p-7 space-y-6 flex-1 w-full max-w-7xl">
      <div className="flex items-start gap-3.5">
        <div className="w-11 h-11 rounded-xl bg-violet-700 flex items-center justify-center text-white shadow-sm shrink-0">
          <BadgePercent className="w-6 h-6" aria-hidden="true" />
        </div>
        <div>
          <h1 className="text-xl font-bold text-slate-900 tracking-tight">Promotions</h1>
          <p className="text-xs text-slate-600 mt-0.5">Sale prices and promo codes. Times are Accra time. The server always works out the price; one promotion per order; nothing sells below cost unless you allow it.</p>
        </div>
      </div>

      {error && <p role="alert" className="text-sm text-red-800 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</p>}
      {notice && <p role="status" className="text-sm text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">{notice}</p>}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <StatTile tone="ok" icon={PlayCircle} label="Live" value={rows ? counts.live : '—'} note="Applying to prices now" />
        <StatTile tone="info" icon={CalendarClock} label="Scheduled" value={rows ? counts.scheduled : '—'} note="Start later" />
        <StatTile tone="off" icon={CircleSlash} label="Ended" value={rows ? counts.ended : '—'} note="Ended or switched off" />
        <StatTile tone="violet" icon={Tag} label="Discount given" value={rows ? ghs(givenTotal) : '—'} note="All promotions, all time" />
      </div>

      <section aria-labelledby="pr-list-h" className="bg-white border border-slate-200 rounded-xl shadow-sm">
        <div className="px-4 sm:px-5 pt-4 pb-3 flex flex-wrap items-center justify-between gap-2 border-b border-slate-100">
          <h2 id="pr-list-h" className="text-base font-bold text-slate-900">All promotions</h2>
          {canEdit && (
            <button type="button" onClick={() => { setEditing(null); setForm(blank()); formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }} className="px-3 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold">
              New promotion
            </button>
          )}
        </div>
        <div className="hidden md:grid grid-cols-[minmax(0,2.2fr)_5rem_minmax(0,1fr)_minmax(0,1.3fr)_minmax(0,1fr)_6.5rem] gap-3 px-5 py-2 text-[11px] font-bold uppercase tracking-wide text-slate-600 bg-slate-50 border-b border-slate-100" aria-hidden="true">
          <span>Promotion</span><span>Type</span><span>Discount</span><span>Dates</span><span>Uses</span><span>Status</span>
        </div>
        {!rows ? (
          <p className="p-5 text-sm text-slate-600">Loading…</p>
        ) : rows.length === 0 ? (
          <p className="p-5 text-sm text-slate-600">No promotions yet. Create one below.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {pagedPromos.map((p) => {
              const rep = reports[p.id];
              const rules = [
                `${p.perCustomer} per customer`,
                p.minPurchaseGhs > 0 ? `min ${ghs(p.minPurchaseGhs)}` : null,
                p.newCustomersOnly ? 'new customers only' : null,
                p.applyToApi ? 'API too' : null,
                p.allowLoss ? 'loss-leader' : null,
              ].filter(Boolean);
              return (
                <li key={p.id} className={cn('px-4 sm:px-5 py-3.5', p.status === 'live' && 'bg-emerald-50/30')}>
                  <div className="grid gap-x-3 gap-y-2 grid-cols-2 md:grid-cols-[minmax(0,2.2fr)_5rem_minmax(0,1fr)_minmax(0,1.3fr)_minmax(0,1fr)_6.5rem] md:items-center">
                    <div className="col-span-2 md:col-span-1 min-w-0">
                      <p className="text-sm font-bold text-slate-900 flex flex-wrap items-center gap-2">
                        {p.name}
                        {p.code && <span className="font-mono text-xs px-1.5 py-0.5 rounded bg-violet-100 text-violet-900">{p.code}</span>}
                        {p.badge && <span className="text-[11px] font-semibold px-1.5 py-0.5 rounded bg-amber-100 text-amber-900">{p.badge}</span>}
                      </p>
                      <p className="text-xs text-slate-700">
                        {SERVICE_LABEL[p.service]}
                        {p.networks.length ? ` (${p.networks.map((n) => NETWORKS.find(([v]) => v === n)?.[1] ?? n).join(', ')})` : ''}
                      </p>
                      <p className="text-[11px] text-slate-600">{rules.join(' · ')}</p>
                    </div>
                    <div className="text-xs"><span className="md:hidden text-slate-600">Type: </span>
                      <span className="inline-flex items-center gap-1 font-semibold text-slate-800">{p.kind === 'code' ? <Ticket className="w-3.5 h-3.5 text-violet-700" aria-hidden="true" /> : <Tag className="w-3.5 h-3.5 text-amber-700" aria-hidden="true" />}{p.kind === 'code' ? 'Code' : 'Sale'}</span>
                    </div>
                    <div className="text-sm font-bold text-slate-900 tabular-nums"><span className="md:hidden text-xs font-normal text-slate-600">Discount: </span>{describe(p)}</div>
                    <div className="text-xs text-slate-800" title={`${accra(p.startsAt)} – ${accra(p.endsAt)}`}><span className="md:hidden text-slate-600">Dates: </span>{accraDay(p.startsAt)} → {accraDay(p.endsAt)}</div>
                    <div className="text-xs text-slate-800 tabular-nums">
                      <span className="md:hidden text-slate-600">Uses: </span>
                      <span className="font-semibold">{p.uses}{p.maxUses !== null ? ` / ${p.maxUses}` : ''}</span>
                      <span className="block text-[11px] text-slate-600">{ghs(p.discountGivenGhs)} given</span>
                    </div>
                    <div><StatusChip tone={STATUS_TONE[p.status]}>{STATUS_LABEL[p.status]}</StatusChip></div>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-2 text-xs font-semibold">
                    <button type="button" onClick={() => void report(p.id)} disabled={rep === 'loading'} className="px-2.5 py-1 rounded-md border border-slate-300 bg-white text-slate-800 hover:bg-slate-50">{rep === 'loading' ? 'Loading…' : 'Report'}</button>
                    {canEdit && p.status !== 'ended' && p.status !== 'off' && (
                      <>
                        <button type="button" onClick={() => edit(p)} className="px-2.5 py-1 rounded-md border border-blue-300 bg-white text-blue-800 hover:bg-blue-50">Edit</button>
                        <button type="button" onClick={() => void end(p)} className="px-2.5 py-1 rounded-md border border-rose-300 bg-white text-rose-800 hover:bg-rose-50">End now</button>
                      </>
                    )}
                  </div>
                  {rep && rep !== 'loading' && (
                    <dl className="mt-2 grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                      {[
                        ['Paid orders', String(rep.uses)],
                        ['Sales', ghs(rep.salesGhs)],
                        ['Discount', ghs(rep.discountGivenGhs)],
                        ['Profit', rep.profitGhs === null ? '— (set the SMS cost per unit)' : ghs(rep.profitGhs)],
                      ].map(([k, v]) => (
                        <div key={k} className="rounded-lg bg-slate-50 border border-slate-200 px-2.5 py-1.5">
                          <dt className="text-slate-600">{k}</dt>
                          <dd className={cn('font-bold text-slate-900 tabular-nums', k === 'Profit' && rep.profitGhs !== null && rep.profitGhs < 0 && 'text-rose-700')}>{v}</dd>
                        </div>
                      ))}
                    </dl>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        <TablePager pager={pager} label="promotions" />
      </section>

      {canEdit ? (
        <form
          ref={formRef}
          className="bg-white border border-slate-200 rounded-xl shadow-sm p-4 sm:p-5 scroll-mt-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
          aria-label={editing ? 'Edit promotion' : 'New promotion'}
        >
          <h2 className="text-base font-bold text-slate-900 mb-4">{editing ? 'Edit promotion' : 'New promotion'}</h2>
          <div className="grid gap-5 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]">
            <div className="space-y-4 min-w-0">
              <Part n={1} title="Type" hint="A sale changes the price shown to everyone. A code applies only when typed at checkout.">
                <Segmented label="Promotion type" value={form.kind} onChange={(v) => set('kind', v)} options={[['sale', 'Sale price (automatic)'], ['code', 'Promo code']]} />
                <div className="grid sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="pr-name" className={label}>Name (admin only)</label>
                    <input id="pr-name" required maxLength={60} value={form.name} onChange={(e) => set('name', e.target.value)} className={input} />
                  </div>
                  {form.kind === 'code' ? (
                    <div>
                      <label htmlFor="pr-code" className={label}>Code customers type</label>
                      <input id="pr-code" required minLength={3} maxLength={24} pattern="[A-Za-z0-9-]+" value={form.code} onChange={(e) => set('code', e.target.value.toUpperCase())} className={cn(input, 'uppercase')} placeholder="XMAS10" />
                    </div>
                  ) : (
                    <div>
                      <label htmlFor="pr-badge" className={label}>Badge next to the price (optional)</label>
                      <input id="pr-badge" maxLength={24} value={form.badge} onChange={(e) => set('badge', e.target.value)} className={input} placeholder="Christmas offer" />
                    </div>
                  )}
                </div>
              </Part>

              <Part n={2} title="Discount">
                <div className="grid sm:grid-cols-[auto_1fr] gap-3 items-end">
                  <Segmented
                    label="Kind of discount"
                    value={form.discountType}
                    onChange={(v) => set('discountType', v)}
                    options={form.service === 'sms' ? [['percent', '% off'], ['fixed', 'GH₵ off'], ['bonus_units', 'Bonus units']] : [['percent', '% off'], ['fixed', 'GH₵ off']]}
                  />
                  <div>
                    <label htmlFor="pr-value" className={label}>{form.discountType === 'percent' ? 'Percent (1–90)' : form.discountType === 'fixed' ? 'GH₵ off each order' : 'Extra SMS units'}</label>
                    <input id="pr-value" type="number" required min={form.discountType === 'fixed' ? 0.01 : 1} max={form.discountType === 'percent' ? 90 : 100000} step={form.discountType === 'fixed' ? 0.01 : 1} value={form.value} onChange={(e) => set('value', e.target.value)} className={cn(input, 'max-w-[10rem]')} />
                  </div>
                </div>
              </Part>

              <Part n={3} title="Applies to">
                <Segmented label="What it applies to" value={form.service} onChange={(v) => setForm((f) => ({ ...f, service: v, discountType: v !== 'sms' && f.discountType === 'bonus_units' ? 'percent' : f.discountType }))} options={Object.entries(SERVICE_LABEL) as Array<[Form['service'], string]>} />
                {form.service === 'data' && (
                  <fieldset>
                    <legend className={label}>Networks (none ticked: all)</legend>
                    <div className="flex flex-wrap gap-4 text-sm text-slate-800">
                      {NETWORKS.map(([v, t]) => (
                        <label key={v} className="inline-flex items-center gap-2">
                          <input type="checkbox" checked={form.networks.includes(v)} onChange={() => toggleNetwork(v)} className="w-4 h-4" />
                          {t}
                        </label>
                      ))}
                    </div>
                  </fieldset>
                )}
                <div className="grid sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="pr-start" className={label}>Starts (Accra time)</label>
                    <input id="pr-start" type="datetime-local" required value={form.startsAt} onChange={(e) => set('startsAt', e.target.value)} className={input} />
                  </div>
                  <div>
                    <label htmlFor="pr-end" className={label}>Ends (Accra time, optional)</label>
                    <input id="pr-end" type="datetime-local" value={form.endsAt} onChange={(e) => set('endsAt', e.target.value)} className={input} />
                  </div>
                </div>
              </Part>

              <Part n={4} title="Rules" hint="Uses are counted per account when signed in, otherwise per phone number.">
                <div className="grid sm:grid-cols-3 gap-3">
                  <div>
                    <label htmlFor="pr-max" className={label}>Total uses (empty: no limit)</label>
                    <input id="pr-max" type="number" min={1} value={form.maxUses} onChange={(e) => set('maxUses', e.target.value)} className={input} />
                  </div>
                  <div>
                    <label htmlFor="pr-per" className={label}>Uses per customer</label>
                    <input id="pr-per" type="number" required min={1} max={1000} value={form.perCustomer} onChange={(e) => set('perCustomer', e.target.value)} className={input} />
                  </div>
                  <div>
                    <label htmlFor="pr-min" className={label}>Minimum purchase (GH₵)</label>
                    <input id="pr-min" type="number" min={0} step={0.01} value={form.minPurchaseGhs} onChange={(e) => set('minPurchaseGhs', e.target.value)} className={input} />
                  </div>
                </div>
                <div className="space-y-2 text-sm text-slate-800">
                  <label className="flex items-start gap-2">
                    <input type="checkbox" checked={form.newCustomersOnly} onChange={(e) => set('newCustomersOnly', e.target.checked)} className="w-4 h-4 mt-0.5" />
                    <span>New customers only <span className="text-slate-600">(no paid order before)</span></span>
                  </label>
                  <label className="flex items-start gap-2">
                    <input type="checkbox" checked={form.applyToApi} onChange={(e) => set('applyToApi', e.target.checked)} className="w-4 h-4 mt-0.5" />
                    <span>Also apply to API orders <span className="text-slate-600">(off: resellers using the API pay normal prices)</span></span>
                  </label>
                  <label className="flex items-start gap-2">
                    <input type="checkbox" checked={form.allowLoss} onChange={(e) => set('allowLoss', e.target.checked)} className="w-4 h-4 mt-0.5" />
                    <span>Allow loss-leader <span className="text-slate-600">(let it sell below cost)</span></span>
                  </label>
                </div>
              </Part>
            </div>

            <div className="space-y-4 min-w-0 lg:sticky lg:top-4 self-start">
              <section aria-labelledby="pr-margin-h" className="rounded-xl border border-slate-200 p-4">
                <div className="flex items-start gap-2.5 mb-2">
                  <span className="w-6 h-6 rounded-full bg-blue-700 text-white text-xs font-bold flex items-center justify-center shrink-0" aria-hidden="true">5</span>
                  <div>
                    <h3 id="pr-margin-h" className="text-sm font-bold text-slate-900">Margin check</h3>
                    <p className="text-xs text-slate-600">Profit per item at the promo price, after the gateway and provider top-up fees.</p>
                  </div>
                </div>
                {losing.length > 0 ? (
                  <p role="alert" className="mb-3 text-sm text-red-800 bg-red-50 border border-red-200 rounded-lg px-3 py-2 flex gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden />
                    {losing.length === 1 ? '1 item sells below cost' : `${losing.length} items sell below cost`} at this discount. Lower it, or tick "Allow loss-leader".
                  </p>
                ) : margins && margins.length > 0 ? (
                  <p className="mb-3 text-xs font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2 flex gap-2">
                    <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden /> All {margins.length} items stay above cost.
                  </p>
                ) : null}
                {!margins ? (
                  <p className="text-sm text-slate-600">Enter a discount to see the table.</p>
                ) : margins.length === 0 ? (
                  <p className="text-sm text-slate-600">Nothing on sale matches yet.</p>
                ) : (
                  <div className="overflow-x-auto max-h-80 overflow-y-auto rounded-lg border border-slate-200">
                    <table className="w-full text-sm">
                      <thead className="sticky top-0 bg-slate-100">
                        <tr className="text-left text-xs text-slate-800">
                          <th scope="col" className="py-2 px-2.5 font-semibold">Item</th>
                          <th scope="col" className="py-2 px-2.5 font-semibold text-right">Price</th>
                          <th scope="col" className="py-2 px-2.5 font-semibold text-right">Promo</th>
                          <th scope="col" className="py-2 px-2.5 font-semibold text-right">Profit</th>
                        </tr>
                      </thead>
                      <tbody>
                        {margins.map((m, i) => {
                          const loss = m.profitGhs !== null && m.profitGhs < 0;
                          return (
                            <tr key={m.item} className={cn('border-t border-slate-100', loss ? 'bg-red-50' : i % 2 ? 'bg-slate-50/60' : 'bg-white')}>
                              <td className="py-1.5 px-2.5 text-slate-900">{m.item}</td>
                              <td className="py-1.5 px-2.5 text-right text-slate-700 tabular-nums line-through decoration-slate-400">{ghs(m.priceGhs)}</td>
                              <td className="py-1.5 px-2.5 text-right text-slate-900 font-semibold tabular-nums">{ghs(m.promoPriceGhs)}{m.bonusUnits ? ` +${m.bonusUnits}` : ''}</td>
                              <td className={cn('py-1.5 px-2.5 text-right tabular-nums font-bold', loss ? 'text-red-800' : 'text-emerald-800')}>
                                {m.profitGhs === null ? '—' : loss ? `Loss ${ghs(-m.profitGhs)}` : ghs(m.profitGhs)}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              <section aria-labelledby="pr-preview-h" className="rounded-xl border border-slate-200 p-4">
                <div className="flex items-start gap-2.5 mb-3">
                  <span className="w-6 h-6 rounded-full bg-blue-700 text-white text-xs font-bold flex items-center justify-center shrink-0" aria-hidden="true">6</span>
                  <div>
                    <h3 id="pr-preview-h" className="text-sm font-bold text-slate-900 flex items-center gap-1.5"><Eye className="w-4 h-4 text-slate-600" aria-hidden="true" />Preview</h3>
                    <p className="text-xs text-slate-600">Roughly what customers see.</p>
                  </div>
                </div>
                {!sample ? (
                  <p className="text-sm text-slate-600">The preview appears once the margin table has items.</p>
                ) : form.kind === 'sale' ? (
                  <div className="rounded-xl border border-slate-200 bg-white p-3 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-slate-900 truncate">{sample.item}</p>
                      {form.badge.trim() && <span className="mt-1 inline-block text-[11px] font-bold px-1.5 py-0.5 rounded bg-amber-100 text-amber-900">{form.badge.trim()}</span>}
                    </div>
                    <div className="text-right shrink-0">
                      <p className="text-xs text-slate-600 line-through">{ghs(sample.priceGhs)}</p>
                      <p className="text-lg font-extrabold text-blue-800 tabular-nums">{ghs(sample.promoPriceGhs)}{sample.bonusUnits ? <span className="block text-xs font-semibold text-emerald-800">+{sample.bonusUnits} bonus units</span> : null}</p>
                    </div>
                  </div>
                ) : (
                  <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-2 text-sm">
                    <p className="text-xs font-semibold text-slate-700">Have a promo code?</p>
                    <div className="flex gap-2">
                      <span className="flex-1 font-mono uppercase rounded-lg border border-slate-300 px-3 py-1.5 text-slate-900">{form.code || 'CODE'}</span>
                      <span className="px-3 py-1.5 rounded-lg bg-slate-800 text-white text-xs font-semibold self-center">Apply</span>
                    </div>
                    <p className="text-emerald-800 font-semibold">{sample.item}: <span className="line-through text-slate-600 font-normal">{ghs(sample.priceGhs)}</span> {ghs(sample.promoPriceGhs)}</p>
                  </div>
                )}
              </section>
            </div>
          </div>

          <div className="flex flex-wrap justify-end gap-2 pt-4 mt-4 border-t border-slate-100">
            {editing && (
              <button type="button" onClick={() => { setEditing(null); setForm(blank()); }} className="px-4 py-2 rounded-lg border border-slate-300 text-sm font-semibold text-slate-800 hover:bg-slate-50">
                Cancel
              </button>
            )}
            <button type="submit" disabled={busy || (losing.length > 0 && !form.allowLoss)} className="px-4 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold disabled:opacity-50">
              {busy ? 'Saving…' : editing ? 'Save changes' : 'Save promotion'}
            </button>
          </div>
        </form>
      ) : (
        <p className="text-sm text-slate-700 bg-white border border-slate-200 rounded-xl p-5">Only super admins and admins can create or change promotions.</p>
      )}
    </main>
  );
}
