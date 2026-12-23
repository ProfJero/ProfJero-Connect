import { AlertTriangle, AlertCircle, Info, Circle, CircleCheck } from 'lucide-react';
import type { AdminAlert } from '@profjero/shared';
import { timeAgo } from '../../lib/datetime';
import { cn } from '../../lib/utils';

const ICON = { error: AlertCircle, warning: AlertTriangle, info: Info } as const;
const TONE = {
  error: 'bg-rose-50 text-rose-700',
  warning: 'bg-amber-50 text-amber-800',
  info: 'bg-blue-50 text-blue-700',
} as const;

/** One alert: opens its list; separate button to mark it read / unread. */
export function AlertRow({
  alert: a,
  onOpen,
  onToggleRead,
  roomy,
}: {
  alert: AdminAlert;
  onOpen: () => void;
  onToggleRead: (read: boolean) => void;
  roomy?: boolean;
}) {
  const Icon = ICON[a.severity];
  const ongoing = a.ongoing ?? a.severity === 'error';
  return (
    <div className={cn('flex items-start', a.unread && 'bg-blue-50/50')}>
      <button
        type="button"
        onClick={onOpen}
        className={cn('flex-1 min-w-0 text-left flex items-start gap-3 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-600', roomy ? 'px-5 py-4' : 'px-4 py-3')}
      >
        <span className={cn('w-8 h-8 rounded-lg flex items-center justify-center shrink-0', TONE[a.severity])}>
          <Icon className="w-4 h-4" />
        </span>
        <span className="min-w-0 flex-1">
          <span className={cn('block text-xs text-slate-900', a.unread ? 'font-bold' : 'font-semibold')}>
            {a.unread && <span className="sr-only">Unread: </span>}
            {a.title}
          </span>
          <span className={cn('block text-slate-600 leading-snug mt-0.5', roomy ? 'text-xs' : 'text-[11px]')}>{a.body}</span>
          <span className="mt-1 flex flex-wrap items-center gap-2">
            <span className="text-[10px] text-slate-500">{timeAgo(a.latestAt)}</span>
            {ongoing && (
              <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wide text-rose-800 bg-rose-100 rounded px-1.5 py-0.5">
                <span className="w-1.5 h-1.5 rounded-full bg-rose-600" aria-hidden="true" /> Still happening
              </span>
            )}
          </span>
        </span>
      </button>
      <button
        type="button"
        onClick={() => onToggleRead(a.unread)}
        title={a.unread ? 'Mark as read' : 'Mark as unread'}
        aria-label={`${a.unread ? 'Mark as read' : 'Mark as unread'}: ${a.title}`}
        className={cn('shrink-0 p-1.5 rounded-lg text-slate-500 hover:text-blue-700 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600', roomy ? 'mt-4 mr-3' : 'mt-3 mr-2')}
      >
        {a.unread ? <CircleCheck className="w-4 h-4" /> : <Circle className="w-4 h-4" />}
      </button>
    </div>
  );
}
