import { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, Megaphone, Save, Search, Send, Users } from 'lucide-react';
import type { AdminBuyer, BuyerGroup, ConsentStatus, MarketingSettings } from '@profjero/shared';
import { ApiError, apiFetch, apiFetchText } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { cn } from '../../lib/utils';
import { Modal } from '../../components/ui/Modal';
import { StatTile, StatusChip } from '../../components/ui/StatTile';
import { TablePager } from '../../components/ui/TablePager';
import { usePaged } from '../../lib/usePaged';
import type { Tone } from '../../lib/tones';

interface ListReply { customers: AdminBuyer[]; limit: number; canSeeFull: boolean; canSend: boolean; canExport: boolean }
interface Summary { total: number; optedIn: number; newThisMonth: number }
interface Preview {
  groupId: string;
  groupName: string;
  recipients: number;
  alreadyHadOfferToday: number;
  emailOnly: number;
  segmentsPerText: number;
  units: number;
  text: string;
  warnings: Array<{ word: string; tip: string }>;
  canSendNow: boolean;
  reasons: string[];
  defaultProjectId: string | null;
  defaultSenderId: string | null;
}
interface Filters { q: string; service: string; consent: string; boughtWithinDays: string; notBoughtForDays: string; minSpentGhs: string }
const NO_FILTERS: Filters = { q: '', service: '', consent: '', boughtWithinDays: '', notBoughtForDays: '', minSpentGhs: '' };

const CONSENT: Record<ConsentStatus, { label: string; tone: Tone }> = {
  opted_in: { label: 'Opted in', tone: 'ok' },
  opted_out: { label: 'Opted out', tone: 'bad' },
  said_no: { label: 'Said no', tone: 'off' },
  not_asked: { label: 'Not asked', tone: 'off' },
};
const SERVICE_LABEL: Record<string, string> = { data: 'Data', sms: 'SMS', checkers: 'Checkers' };
const ghs = (n: number) => `GH₵${n.toLocaleString('en-GH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Accra' }) : 'Never');
const selectClass = 'rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600';
const inputClass = 'rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-600';

function query(f: Filters) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(f)) if (v.trim()) p.set(k, v.trim());
  return p.toString();
}

export function CustomersPage() {
  const { user } = useAuth();
  const isOwner = user?.role === 'super_admin';
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [applied, setApplied] = useState<Filters>(NO_FILTERS);
  const [list, setList] = useState<ListReply | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [groups, setGroups] = useState<BuyerGroup[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [sendFor, setSendFor] = useState<BuyerGroup | null>(null);

  const loadList = useCallback(async (f: Filters) => {
    try {
      setList(await apiFetch<ListReply>(`/admin/customers?${query(f)}`));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load customers.');
    }
  }, []);
  const loadGroups = useCallback(async () => {
    apiFetch<{ groups: BuyerGroup[] }>('/admin/customers/groups').then((r) => setGroups(r.groups)).catch(() => setGroups([]));
    apiFetch<Summary>('/admin/customers/summary').then(setSummary).catch(() => setSummary(null));
  }, []);
  useEffect(() => {
    const t = window.setTimeout(() => {
      void loadList(NO_FILTERS);
      void loadGroups();
    }, 0);
    return () => window.clearTimeout(t);
  }, [loadList, loadGroups]);

  const apply = () => {
    setApplied(filters);
    setNotice(null);
    void loadList(filters);
  };
  const rows = list?.customers ?? [];
  const { pageRows, pager } = usePaged(rows, 'admin.customers', { resetKey: query(applied) });
  const canSend = list?.canSend ?? false;

  const saveGroup = async () => {
    const name = window.prompt('Name this group');
    if (!name) return;
    const num = (v: string) => (v.trim() ? Number(v) : null);
    try {
      await apiFetch('/admin/customers/groups', {
        method: 'POST',
        body: JSON.stringify({ name, filter: { service: applied.service || null, consent: applied.consent || null, boughtWithinDays: num(applied.boughtWithinDays), notBoughtForDays: num(applied.notBoughtForDays), minSpentGhs: num(applied.minSpentGhs) } }),
      });
      setNotice(`Saved "${name}".`);
      void loadGroups();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save the group.');
    }
  };
  const removeGroup = async (g: BuyerGroup) => {
    if (!window.confirm(`Delete the group "${g.name}"? Nobody is removed from the list.`)) return;
    await apiFetch(`/admin/customers/groups/${g.id}`, { method: 'DELETE' }).catch(() => undefined);
    void loadGroups();
  };
  const exportCsv = async () => {
    try {
      const text = await apiFetchText('/admin/customers/export', { method: 'POST', body: JSON.stringify(applied) });
      const url = URL.createObjectURL(new Blob([`\uFEFF${text}`], { type: 'text/csv;charset=utf-8' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `customers-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice('Exported. The export is recorded in the audit log.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not export.');
    }
  };

  return (
    <main className="p-4 sm:p-6 lg:p-7 space-y-6 flex-1 w-full max-w-7xl">
      <div className="flex items-start gap-3.5">
        <div className="w-11 h-11 rounded-xl bg-blue-700 flex items-center justify-center text-white shadow-sm shrink-0">
          <Users className="w-6 h-6" aria-hidden="true" />
        </div>
        <div>
          <h1 className="text-xl font-bold text-slate-900 tracking-tight">Customers</h1>
          <p className="text-xs text-slate-600 mt-0.5">Everyone who has an account or opted in at checkout. Offers only ever go to people who said yes, and every offer has a stop link.</p>
        </div>
      </div>

      {error && <p role="alert" className="text-sm text-red-800 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</p>}
      {notice && <p role="status" className="text-sm text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">{notice}</p>}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <StatTile label="Customers" value={summary ? summary.total.toLocaleString() : '—'} tone="info" icon={Users} />
        <StatTile label="Opted in to offers" value={summary ? summary.optedIn.toLocaleString() : '—'} tone="ok" note={summary && summary.total ? `${Math.round((summary.optedIn / summary.total) * 100)}% of the list` : undefined} />
        <StatTile label="New this month" value={summary ? summary.newThisMonth.toLocaleString() : '—'} tone="violet" />
      </div>

      <section aria-labelledby="groups-h" className="space-y-3">
        <h2 id="groups-h" className="text-sm font-bold text-slate-900">Groups</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {(groups ?? []).map((g) => (
            <div key={g.id} className="rounded-xl border border-slate-200 bg-white p-4 flex flex-col gap-2">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-sm font-bold text-slate-900">{g.name}</div>
                  <div className="text-xs text-slate-600">{g.count === undefined ? 'Opted in: —' : `${g.count.toLocaleString()} opted in`}{g.filter.minSpentGhs ? ' (before the amount filter)' : ''}</div>
                </div>
                {!g.builtIn && canSend && (
                  <button type="button" onClick={() => void removeGroup(g)} className="text-xs font-semibold text-slate-600 hover:text-red-800 underline">Delete</button>
                )}
              </div>
              <div className="text-[11px] text-slate-600">Last offer: {g.lastSentAt ? when(g.lastSentAt) : 'never'}</div>
              {canSend && (
                <button type="button" onClick={() => setSendFor(g)} className="mt-auto inline-flex items-center justify-center gap-1.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-bold px-3 py-2">
                  <Megaphone className="w-3.5 h-3.5" aria-hidden="true" /> Send offer
                </button>
              )}
            </div>
          ))}
          {groups === null && <p className="text-sm text-slate-600">Loading groups…</p>}
        </div>
      </section>

      <section aria-labelledby="list-h" className="rounded-xl border border-slate-200 bg-white">
        <div className="p-4 border-b border-slate-200 space-y-3">
          <h2 id="list-h" className="text-sm font-bold text-slate-900">Customer list</h2>
          <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); apply(); }}>
            <label className="flex flex-col gap-1 text-xs font-semibold text-slate-800 min-w-[200px] flex-1">
              Search (exact phone or email)
              <span className="relative">
                <Search className="w-4 h-4 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
                <input value={filters.q} onChange={(e) => setFilters({ ...filters, q: e.target.value })} placeholder="024 123 4567" className={cn(inputClass, 'pl-8 w-full')} />
              </span>
            </label>
            <label className="flex flex-col gap-1 text-xs font-semibold text-slate-800">
              Service
              <select value={filters.service} onChange={(e) => setFilters({ ...filters, service: e.target.value })} className={selectClass}>
                <option value="">All</option><option value="data">Data</option><option value="sms">SMS</option><option value="checkers">Checkers</option>
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs font-semibold text-slate-800">
              Offers
              <select value={filters.consent} onChange={(e) => setFilters({ ...filters, consent: e.target.value })} className={selectClass}>
                <option value="">Anyone</option><option value="opted_in">Opted in</option><option value="opted_out">Opted out</option><option value="said_no">Said no</option><option value="not_asked">Not asked</option>
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs font-semibold text-slate-800">
              Bought in last (days)
              <input inputMode="numeric" value={filters.boughtWithinDays} onChange={(e) => setFilters({ ...filters, boughtWithinDays: e.target.value.replace(/\D/g, ''), notBoughtForDays: '' })} className={cn(inputClass, 'w-28')} />
            </label>
            <label className="flex flex-col gap-1 text-xs font-semibold text-slate-800">
              No purchase for (days)
              <input inputMode="numeric" value={filters.notBoughtForDays} onChange={(e) => setFilters({ ...filters, notBoughtForDays: e.target.value.replace(/\D/g, ''), boughtWithinDays: '' })} className={cn(inputClass, 'w-28')} />
            </label>
            <label className="flex flex-col gap-1 text-xs font-semibold text-slate-800">
              Spent at least (GH₵)
              <input inputMode="decimal" value={filters.minSpentGhs} onChange={(e) => setFilters({ ...filters, minSpentGhs: e.target.value.replace(/[^\d.]/g, '') })} className={cn(inputClass, 'w-28')} />
            </label>
            <button type="submit" className="rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-sm font-semibold px-4 py-2">Apply</button>
            {canSend && <button type="button" onClick={() => void saveGroup()} className="rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-sm font-semibold px-3 py-2">Save as group</button>}
            {list?.canExport && (
              <button type="button" onClick={() => void exportCsv()} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-sm font-semibold px-3 py-2">
                <Download className="w-4 h-4" aria-hidden="true" /> Export CSV
              </button>
            )}
          </form>
          {list && !list.canSeeFull && <p className="text-xs text-slate-600">Numbers and emails are partly hidden for your role.</p>}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-100 text-left text-xs text-slate-700">
              <tr>
                <th scope="col" className="py-2.5 px-3 font-semibold">Customer</th>
                <th scope="col" className="py-2.5 px-3 font-semibold">Phone</th>
                <th scope="col" className="py-2.5 px-3 font-semibold">Email</th>
                <th scope="col" className="py-2.5 px-3 font-semibold">Services</th>
                <th scope="col" className="py-2.5 px-3 font-semibold text-right">Orders</th>
                <th scope="col" className="py-2.5 px-3 font-semibold text-right">Total paid</th>
                <th scope="col" className="py-2.5 px-3 font-semibold">Last purchase</th>
                <th scope="col" className="py-2.5 px-3 font-semibold">Offers</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {pageRows.map((b) => (
                <tr key={b.id} className="hover:bg-slate-50">
                  <td className="py-2.5 px-3">
                    <div className="font-semibold text-slate-900">{b.name ?? (b.kind === 'guest' ? 'Guest' : 'Member')}</div>
                    <div className="text-[11px] text-slate-600">{b.kind === 'member' ? 'Account' : 'Guest'}</div>
                  </td>
                  <td className="py-2.5 px-3 tabular-nums text-slate-800 whitespace-nowrap">{b.phone ?? '—'}</td>
                  <td className="py-2.5 px-3 text-slate-800 break-all">{b.email ?? '—'}</td>
                  <td className="py-2.5 px-3 text-slate-800">{b.services.map((s) => SERVICE_LABEL[s]).join(', ') || '—'}</td>
                  <td className="py-2.5 px-3 text-right tabular-nums text-slate-900">{b.orders}</td>
                  <td className="py-2.5 px-3 text-right tabular-nums font-semibold text-slate-900">{ghs(b.totalPaidGhs)}</td>
                  <td className="py-2.5 px-3 text-slate-800 whitespace-nowrap">{when(b.lastPurchaseAt)}</td>
                  <td className="py-2.5 px-3"><StatusChip tone={CONSENT[b.consent].tone}>{CONSENT[b.consent].label}</StatusChip></td>
                </tr>
              ))}
              {list && rows.length === 0 && (
                <tr><td colSpan={8} className="py-8 text-center text-sm text-slate-600">Nobody matches these filters.</td></tr>
              )}
            </tbody>
          </table>
        </div>
        <div className="p-3 border-t border-slate-200">
          <TablePager pager={pager} label="customers" />
          {list && rows.length >= list.limit && <p className="mt-2 text-xs text-slate-600">Showing the {list.limit} most recent buyers. Narrow the filters to see others.</p>}
        </div>
      </section>

      {canSend && <OfferSettings />}
      {isOwner && <PastMembers onDone={() => { void loadList(applied); void loadGroups(); }} />}

      {sendFor && <SendDialog group={sendFor} onClose={() => setSendFor(null)} onSent={(n) => { setNotice(n); setSendFor(null); void loadGroups(); }} />}
    </main>
  );
}

function SendDialog({ group, onClose, onSent }: { group: BuyerGroup; onClose: () => void; onSent: (notice: string) => void }) {
  const [message, setMessage] = useState('');
  const [projectId, setProjectId] = useState('');
  const [senderId, setSenderId] = useState('PROFJERO');
  const [testNumber, setTestNumber] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [testSent, setTestSent] = useState(false);
  const idem = useMemo(() => `${group.id}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`, [group.id]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      apiFetch<Preview>(`/admin/customers/groups/${group.id}/preview`, { method: 'POST', body: JSON.stringify({ message }) })
        .then((p) => {
          setPreview(p);
          setProjectId((cur) => cur || p.defaultProjectId || '');
          if (p.defaultSenderId) setSenderId((cur) => (cur === 'PROFJERO' ? p.defaultSenderId! : cur));
        })
        .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load the preview.'));
    }, 400);
    return () => window.clearTimeout(t);
  }, [group.id, message]);

  const send = async (test: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const r = await apiFetch<{ recipients: number }>(`/admin/customers/groups/${group.id}/send`, {
        method: 'POST',
        headers: { 'Idempotency-Key': test ? `${idem}-test-${Date.now()}` : idem },
        body: JSON.stringify({ projectId, senderId, message, ...(test ? { testNumber } : {}) }),
      });
      if (test) setTestSent(true);
      else onSent(`Offer sent to ${r.recipients.toLocaleString()} ${r.recipients === 1 ? 'person' : 'people'} in "${group.name}".`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not send.');
    } finally {
      setBusy(false);
    }
  };

  const ready = message.trim().length >= 5 && projectId.trim() && senderId.trim();
  return (
    <Modal open title={`Send an offer to "${group.name}"`} onClose={onClose} locked={busy}>
      <div className="space-y-4 p-5 overflow-y-auto">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="flex flex-col gap-1 text-xs font-semibold text-slate-800">
            Paying account (project ID)
            <input value={projectId} onChange={(e) => setProjectId(e.target.value)} className={inputClass} />
          </label>
          <label className="flex flex-col gap-1 text-xs font-semibold text-slate-800">
            Sender ID
            <input value={senderId} onChange={(e) => setSenderId(e.target.value)} maxLength={11} className={inputClass} />
          </label>
        </div>
        <label className="flex flex-col gap-1 text-xs font-semibold text-slate-800">
          Message
          <textarea value={message} onChange={(e) => setMessage(e.target.value)} rows={4} maxLength={600} className={cn(inputClass, 'resize-y')} placeholder="New MTN prices this week at ProfJero Connect." />
        </label>
        {preview && (
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
            <div className="text-xs font-semibold text-slate-800">What they’ll get</div>
            <p className="whitespace-pre-wrap text-sm text-slate-900 bg-white border border-slate-200 rounded-lg p-2.5">{message.trim() ? preview.text : 'Type a message to see it.'}</p>
            <dl className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
              <div><dt className="text-slate-600">People</dt><dd className="font-bold text-slate-900 tabular-nums">{preview.recipients.toLocaleString()}</dd></div>
              <div><dt className="text-slate-600">Units</dt><dd className="font-bold text-slate-900 tabular-nums">{preview.units.toLocaleString()}</dd></div>
              <div><dt className="text-slate-600">Had an offer today</dt><dd className="font-bold text-slate-900 tabular-nums">{preview.alreadyHadOfferToday}</dd></div>
              <div><dt className="text-slate-600">Email only (not texted)</dt><dd className="font-bold text-slate-900 tabular-nums">{preview.emailOnly}</dd></div>
            </dl>
            {preview.warnings.length > 0 && (
              <ul className="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-lg p-2 list-disc pl-5">
                {preview.warnings.map((w) => <li key={w.word}>“{w.word}” may be filtered: {w.tip}.</li>)}
              </ul>
            )}
            {preview.reasons.length > 0 && (
              <ul className="text-xs text-red-800 bg-red-50 border border-red-200 rounded-lg p-2 list-disc pl-5">
                {preview.reasons.map((r) => <li key={r}>{r}</li>)}
              </ul>
            )}
          </div>
        )}
        <div className="rounded-lg border border-slate-200 p-3 space-y-2">
          <div className="text-xs font-semibold text-slate-800">Send yourself a test first</div>
          <div className="flex flex-wrap gap-2">
            <input value={testNumber} onChange={(e) => setTestNumber(e.target.value)} placeholder="Your number" inputMode="tel" className={cn(inputClass, 'flex-1 min-w-[160px]')} />
            <button type="button" disabled={busy || !ready || testNumber.trim().length < 9} onClick={() => void send(true)} className="rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-sm font-semibold px-3 py-2 disabled:opacity-50">Send test</button>
          </div>
          {testSent && <p role="status" className="text-xs text-emerald-800">Test sent. Check your phone before sending to the group.</p>}
        </div>
        {error && <p role="alert" className="text-sm text-red-800 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} disabled={busy} className="rounded-lg border border-slate-300 bg-white text-slate-800 text-sm font-semibold px-4 py-2">Cancel</button>
          <button type="button" disabled={busy || !ready || !preview?.canSendNow || !testSent} onClick={() => void send(false)}
            title={!testSent ? 'Send yourself a test first' : undefined}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-sm font-bold px-4 py-2 disabled:opacity-50">
            <Send className="w-4 h-4" aria-hidden="true" />
            {preview ? `Send to ${preview.recipients.toLocaleString()} ${preview.recipients === 1 ? 'person' : 'people'}` : 'Send'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

function OfferSettings() {
  const [s, setS] = useState<MarketingSettings | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    apiFetch<{ settings: { marketing: MarketingSettings } }>('/admin/settings').then((r) => setS(r.settings.marketing)).catch(() => setS(null));
  }, []);
  if (!s) return null;
  const num = (v: string, d: number) => (v.trim() === '' ? d : Number(v));
  const save = async () => {
    setError(null);
    try {
      await apiFetch('/admin/settings/marketing', { method: 'PUT', body: JSON.stringify(s) });
      setSaved('Saved.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save.');
    }
  };
  const field = (label: string, value: string | number | null, on: (v: string) => void, w = 'w-24') => (
    <label className="flex flex-col gap-1 text-xs font-semibold text-slate-800">
      {label}
      <input value={value ?? ''} onChange={(e) => { setSaved(null); on(e.target.value); }} className={cn(inputClass, w)} />
    </label>
  );
  return (
    <section aria-labelledby="offer-settings-h" className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
      <h2 id="offer-settings-h" className="text-sm font-bold text-slate-900">Offer limits</h2>
      <p className="text-xs text-slate-600">Ghana time. Leave the paying account empty to use your own account (the one with the support email).</p>
      <div className="flex flex-wrap items-end gap-3">
        {field('Send from (hour)', s.sendFromHour, (v) => setS({ ...s, sendFromHour: num(v, 8) }))}
        {field('Until (hour)', s.sendUntilHour, (v) => setS({ ...s, sendUntilHour: num(v, 20) }))}
        {field('Sends per group per day', s.groupSendsPerDay, (v) => setS({ ...s, groupSendsPerDay: num(v, 1) }))}
        {field('Offers per person per day', s.offersPerPersonPerDay, (v) => setS({ ...s, offersPerPersonPerDay: num(v, 1) }))}
        {field('Paying account (project ID)', s.defaultProjectId, (v) => setS({ ...s, defaultProjectId: v.trim() || null }), 'w-56')}
        {field('Sender ID', s.defaultSenderId, (v) => setS({ ...s, defaultSenderId: v.trim() || null }), 'w-32')}
        <button type="button" onClick={() => void save()} className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-sm font-semibold px-4 py-2">
          <Save className="w-4 h-4" aria-hidden="true" /> Save
        </button>
      </div>
      {saved && <p role="status" className="text-xs text-emerald-800">{saved}</p>}
      {error && <p role="alert" className="text-xs text-red-800">{error}</p>}
    </section>
  );
}

function PastMembers({ onDone }: { onDone: () => void }) {
  const [dry, setDry] = useState<{ members: number; paidOrders: Record<string, number>; reads: number } | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const check = async () => {
    setBusy(true);
    setError(null);
    try {
      setDry(await apiFetch('/admin/customers/backfill'));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not check.');
    } finally {
      setBusy(false);
    }
  };
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await apiFetch<{ updated: number; skippedAlreadyDone: number }>('/admin/customers/backfill', { method: 'POST' });
      setResult(`Done: ${r.updated} members added or updated${r.skippedAlreadyDone ? `, ${r.skippedAlreadyDone} already done` : ''}. Offers stay off for all of them.`);
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not run it.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <section aria-labelledby="past-h" className="rounded-xl border border-slate-200 bg-white p-4 space-y-2">
      <h2 id="past-h" className="text-sm font-bold text-slate-900">Past members’ purchase history</h2>
      <p className="text-xs text-slate-600">One time: adds existing members and their past purchases to the list. It never turns offers on for anyone.</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy} onClick={() => void check()} className="rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-sm font-semibold px-3 py-2 disabled:opacity-50">Check database reads</button>
        {dry && <button type="button" disabled={busy} onClick={() => void run()} className="rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-sm font-semibold px-3 py-2 disabled:opacity-50">Run it ({dry.reads.toLocaleString()} reads)</button>}
      </div>
      {dry && (
        <p className="text-xs text-slate-800">
          {dry.members} members; paid orders: {dry.paidOrders.data} data, {dry.paidOrders.checkers} checkers, {dry.paidOrders.sms} SMS top-ups. About {dry.reads.toLocaleString()} database reads (free limit: 50,000 a day).
        </p>
      )}
      {result && <p role="status" className="text-xs text-emerald-800">{result}</p>}
      {error && <p role="alert" className="text-xs text-red-800">{error}</p>}
    </section>
  );
}
