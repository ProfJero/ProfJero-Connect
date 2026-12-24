import { useEffect, useState } from 'react';
import { Clock } from 'lucide-react';

/**
 * "Temporarily unavailable, back shortly": shown when the API answers that the
 * service is paused (the free database quota is used up until its daily reset).
 * Hides itself once the reset time has passed.
 */
export function UnavailableBanner() {
  const [until, setUntil] = useState<number | null>(null);
  useEffect(() => {
    const on = (e: Event) => {
      const at = Date.parse((e as CustomEvent<{ retryAt: string | null }>).detail?.retryAt ?? '');
      setUntil(Number.isFinite(at) ? at : Date.now() + 15 * 60_000);
    };
    window.addEventListener('pj:unavailable', on);
    return () => window.removeEventListener('pj:unavailable', on);
  }, []);
  useEffect(() => {
    if (until === null) return;
    const t = window.setTimeout(() => setUntil(null), Math.max(1000, until - Date.now()));
    return () => window.clearTimeout(t);
  }, [until]);
  if (until === null) return null;
  return (
    <div role="status" className="fixed inset-x-0 top-0 z-[60] flex items-center justify-center gap-2 bg-amber-100 px-4 py-2.5 text-sm font-medium text-amber-950 shadow dark:bg-amber-900 dark:text-amber-50">
      <Clock className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span>Temporarily unavailable, back shortly. Your money and orders are safe.</span>
    </div>
  );
}
