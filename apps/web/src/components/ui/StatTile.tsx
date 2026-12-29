import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { TONE, type Tone } from '../../lib/tones';
import { cn } from '../../lib/utils';

/** A tinted summary card: coloured label and icon, dark value. */
export function StatTile({ label, value, note, tone = 'off', icon: Icon, valueTone, children, className }: {
  label: string;
  value: ReactNode;
  note?: ReactNode;
  tone?: Tone;
  icon?: LucideIcon;
  /** Colour the value itself (e.g. a loss in red). */
  valueTone?: 'bad' | 'warn';
  children?: ReactNode;
  className?: string;
}) {
  const t = TONE[tone];
  return (
    <div className={cn('rounded-xl border p-4 shadow-sm', t.tile, className)}>
      <div className="flex items-center gap-2">
        {Icon && (
          <span className={cn('w-7 h-7 rounded-lg flex items-center justify-center shrink-0', t.icon)}>
            <Icon className="w-4 h-4" strokeWidth={2} aria-hidden="true" />
          </span>
        )}
        <p className={cn('text-[11px] font-bold uppercase tracking-wide', t.label)}>{label}</p>
      </div>
      <p className={cn('mt-2 text-2xl font-bold tabular-nums', valueTone === 'bad' ? 'text-rose-700' : valueTone === 'warn' ? 'text-amber-800' : 'text-slate-900')}>{value}</p>
      {note && <p className="text-[11px] text-slate-700 mt-0.5">{note}</p>}
      {children}
    </div>
  );
}

/** A small status chip with a dot. Colour is never the only signal: the text says it. */
export function StatusChip({ tone, children }: { tone: Tone; children: ReactNode }) {
  const t = TONE[tone];
  return (
    <span className={cn('inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-xs font-bold whitespace-nowrap', t.chip)}>
      <span className={cn('w-1.5 h-1.5 rounded-full', t.dot)} aria-hidden="true" />
      {children}
    </span>
  );
}
