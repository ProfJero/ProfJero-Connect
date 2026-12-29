import { useEffect } from 'react';
import { Clock } from 'lucide-react';
import { useApi } from '../lib/useApi';
import { isActive, onResume } from '../lib/activity';
import { cn } from '../lib/utils';

export interface DeliveryEstimate {
  network: string;
  tone: 'green' | 'amber' | 'red';
  text: string;
  minMinutes: number | null;
  maxMinutes: number | null;
  source: 'live' | 'record';
}

/** How long data is taking right now, per network (shared server cache; refreshed every 2 minutes while open). */
export function useDeliveryEstimates(enabled = true): Record<string, DeliveryEstimate | null> {
  const r = useApi<{ estimates: Record<string, DeliveryEstimate | null> }>(enabled ? '/public/data/delivery-estimates' : null);
  const { refresh } = r;
  // Paused while the tab is hidden or idle, like the rest of the app; one refresh on return.
  useEffect(() => {
    if (!enabled) return;
    const t = window.setInterval(() => { if (isActive()) refresh(); }, 120_000);
    const off = onResume(refresh);
    return () => { window.clearInterval(t); off(); };
  }, [enabled, refresh]);
  return r.data?.estimates ?? {};
}

const TONE = {
  green: { dot: 'bg-emerald-500', box: 'bg-emerald-50 dark:bg-emerald-500/10 border-emerald-200 dark:border-emerald-500/30 text-emerald-900 dark:text-emerald-100' },
  amber: { dot: 'bg-amber-500', box: 'bg-amber-50 dark:bg-amber-500/10 border-amber-200 dark:border-amber-500/30 text-amber-900 dark:text-amber-100' },
  red: { dot: 'bg-red-500', box: 'bg-red-50 dark:bg-red-500/10 border-red-200 dark:border-red-500/30 text-red-900 dark:text-red-100' },
} as const;

/** One line: "Usually delivered in 11–34 minutes right now." Hidden at night (the night notice says it instead) or with no estimate. */
export function DeliveryEstimateLine({ estimate, night, prefix, className }: { estimate: DeliveryEstimate | null | undefined; night?: boolean; prefix?: string; className?: string }) {
  if (!estimate || night) return null;
  const t = TONE[estimate.tone];
  return (
    <p
      role="status"
      data-testid="delivery-estimate"
      data-tone={estimate.tone}
      className={cn('flex items-start gap-2 px-3 py-2 rounded-lg border text-xs', t.box, className)}
    >
      <span className={cn('mt-1 w-2 h-2 rounded-full shrink-0', t.dot)} aria-hidden="true" />
      <Clock className="w-3.5 h-3.5 shrink-0 mt-px opacity-70" strokeWidth={2} aria-hidden="true" />
      <span>{prefix ? `${prefix} ` : ''}{prefix ? estimate.text.charAt(0).toLowerCase() + estimate.text.slice(1) : estimate.text}</span>
    </p>
  );
}
