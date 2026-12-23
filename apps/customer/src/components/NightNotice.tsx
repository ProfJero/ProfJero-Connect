import { useEffect, useState } from 'react';
import { Moon } from 'lucide-react';
import { isInNightWindow, type NightNotice } from '@profjero/shared/night-notice';
import { useApi } from '../lib/useApi';
import { cn } from '../lib/utils';

/** The notice to show now (re-checked every minute), or null outside its hours. */
export function useActiveNightNotice(notice: NightNotice | null | undefined): string | null {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!notice) return;
    const t = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(t);
  }, [notice]);
  return notice && isInNightWindow(notice.start, notice.end, now) ? notice.message : null;
}

/** For pages without the catalogue: reads the notice from the public bundle list (shared cache). */
export function useNightNotice(enabled = true): string | null {
  const catalog = useApi<{ nightNotice?: NightNotice | null }>(enabled ? '/public/data/bundles' : null);
  return useActiveNightNotice(catalog.data?.nightNotice ?? null);
}

export function NightNoticeBanner({ message, className }: { message: string | null; className?: string }) {
  if (!message) return null;
  return (
    <div
      role="status"
      data-testid="night-notice"
      className={cn(
        'flex items-start gap-2.5 p-3.5 rounded-xl bg-indigo-50 dark:bg-indigo-500/10 border border-indigo-200 dark:border-indigo-500/30 text-xs text-indigo-900 dark:text-indigo-100',
        className,
      )}
    >
      <Moon className="w-4 h-4 shrink-0 mt-px" strokeWidth={2} aria-hidden="true" />
      <span>{message}</span>
    </div>
  );
}
