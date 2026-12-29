import type { ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import { Server } from 'lucide-react';
import { cn } from '../../lib/utils';

/**
 * One look for every supplier card (SMS, data, results checkers):
 * initials, name, a short subtitle, status pills on the right, the same
 * label/value rows, then the actions. Keys are never shown.
 */

export type PillTone = 'ok' | 'warn' | 'bad' | 'off' | 'info';
const PILL: Record<PillTone, string> = {
  ok: 'bg-emerald-100 text-emerald-900',
  warn: 'bg-amber-100 text-amber-900',
  bad: 'bg-rose-100 text-rose-900',
  off: 'bg-slate-200 text-slate-800',
  info: 'bg-violet-100 text-violet-900',
};

const AVATAR: Record<string, string> = {
  ordermart: 'bg-sky-700',
  dataplug: 'bg-violet-600',
  elitedata: 'bg-orange-700',
  idatagh: 'bg-emerald-700',
  arkesel: 'bg-blue-700',
  airtime: 'bg-fuchsia-700',
};

const INITIALS: Record<string, string> = { idatagh: 'iD', elitedata: 'ED', ordermart: 'OM', dataplug: 'DP', arkesel: 'AK' };

function initialsOf(name: string): string {
  const caps = name.replace(/[^A-Z]/g, '');
  return (caps.length >= 2 ? caps.slice(0, 2) : name.slice(0, 2)).toUpperCase();
}

export function ProviderHeader({ id, name, subtitle, pills, right }: {
  id: string;
  name: string;
  subtitle?: ReactNode;
  pills: Array<{ label: string; tone: PillTone }>;
  right?: ReactNode;
}) {
  return (
    <div className="flex items-start gap-3">
      <span aria-hidden="true" className={cn('w-10 h-10 rounded-xl text-white text-sm font-extrabold flex items-center justify-center shrink-0', AVATAR[id] ?? 'bg-slate-600')}>
        {INITIALS[id] ?? initialsOf(name)}
      </span>
      <div className="min-w-0 flex-1">
        <h2 className="text-base font-bold text-slate-900 leading-tight">{name}</h2>
        {subtitle && <p className="text-xs text-slate-600 mt-0.5">{subtitle}</p>}
      </div>
      <div className="flex flex-col items-end gap-1 shrink-0">
        {pills.map((p) => (
          <span key={p.label} className={cn('px-2 py-0.5 rounded-full text-[11px] font-semibold whitespace-nowrap', PILL[p.tone])}>{p.label}</span>
        ))}
      </div>
      {right}
    </div>
  );
}

export interface Row {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  tone?: 'bad' | 'warn';
}

export function ProviderRows({ rows }: { rows: Row[] }) {
  return (
    <dl className="divide-y divide-slate-100 border-y border-slate-100 text-xs">
      {rows.map((r) => (
        <div key={r.label} className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-3 py-2">
          <dt className="text-slate-600 font-semibold">{r.label}</dt>
          <dd className={cn('text-slate-900 min-w-0 break-words', r.tone === 'bad' && 'text-rose-800 font-semibold', r.tone === 'warn' && 'text-amber-800 font-semibold')}>
            {r.value}
            {r.hint && <span className="block text-[11px] font-normal text-slate-600">{r.hint}</span>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

const TABS = [
  { to: '/providers', label: 'SMS', end: true },
  { to: '/providers/data', label: 'Data bundles', end: false },
  { to: '/providers/checkers', label: 'Results checkers', end: false },
  { to: '/providers/airtime', label: 'Airtime', end: false },
];

/** The Providers area: one header, a tab per service. */
export function ProvidersLayout({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  return (
    <main className="p-4 sm:p-6 lg:p-7 space-y-5 flex-1">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-3.5">
          <div className="w-11 h-11 rounded-xl bg-blue-600 flex items-center justify-center text-white shadow-sm shrink-0">
            <Server className="w-5 h-5" strokeWidth={2} />
          </div>
          <div>
            <h1 className="text-xl font-bold text-slate-900 tracking-tight">Providers</h1>
            <p className="text-xs text-slate-600 mt-0.5">Every supplier in one place: wallets, keys, webhooks and alerts. Keys are never shown, and customers never see provider names.</p>
          </div>
        </div>
        {actions}
      </div>
      <nav aria-label="Provider types" className="flex flex-wrap gap-1.5">
        {TABS.map((t) => (
          <NavLink key={t.to} to={t.to} end={t.end}
            className={({ isActive }) => cn('px-4 py-2 rounded-full text-sm font-semibold border transition', isActive ? 'bg-blue-600 border-blue-600 text-white' : 'bg-white border-slate-300 text-slate-800 hover:bg-slate-50')}>
            {t.label}
          </NavLink>
        ))}
      </nav>
      {children}
    </main>
  );
}
