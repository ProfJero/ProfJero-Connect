import { useEffect, useRef, useState } from 'react';
import { Download, PlusSquare, Share, X } from 'lucide-react';
import { useInstall } from '../../lib/install';
import { cn } from '../../lib/utils';

/** The three steps for iPhone/iPad, where Safari has no install prompt. */
function IosSteps({ open, onClose }: { open: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal?.();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      aria-labelledby="ios-install-h"
      className="rounded-3xl p-6 w-[calc(100%-32px)] max-w-sm bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 shadow-2xl backdrop:bg-slate-950/60"
    >
      <h2 id="ios-install-h" className="text-xl font-extrabold">Install on iPhone or iPad</h2>
      <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">Add ProfJero Connect to your home screen in three taps:</p>
      <ol className="mt-5 space-y-3 text-[15px]">
        {[
          <>Tap the Share button <Share className="inline w-4 h-4 text-[#1764e0]" aria-hidden="true" /> in Safari.</>,
          <>Scroll down and tap <strong>Add to Home Screen</strong> <PlusSquare className="inline w-4 h-4 text-[#1764e0]" aria-hidden="true" /></>,
          <>Tap <strong>Add</strong>. The app appears on your home screen.</>,
        ].map((step, i) => (
          <li key={i} className="flex gap-3 items-center">
            <span className="w-7 h-7 shrink-0 rounded-full bg-blue-50 dark:bg-blue-500/15 text-[#0b3d91] dark:text-blue-200 font-extrabold text-sm grid place-items-center">{i + 1}</span>
            <span>{step}</span>
          </li>
        ))}
      </ol>
      <button type="button" onClick={onClose} className="mt-6 w-full min-h-12 rounded-xl bg-[#1764e0] hover:bg-[#1257c4] text-white font-bold">Got it</button>
    </dialog>
  );
}

/** An "Install app" button; renders nothing where installing isn't possible. */
export function InstallAppButton({ className, label = 'Install app' }: { className?: string; label?: string }) {
  const { mode, install } = useInstall();
  const [steps, setSteps] = useState(false);
  if (!mode) return null;
  return (
    <>
      <button
        type="button"
        className={className}
        onClick={async () => { if (!(await install())) setSteps(true); }}
      >
        <Download className="w-4 h-4" strokeWidth={2.2} aria-hidden="true" />
        <span>{label}</span>
      </button>
      <IosSteps open={steps} onClose={() => setSteps(false)} />
    </>
  );
}

const DISMISS_KEY = 'pj_install_dismissed';

/** A small "Get the app" bar for phones; "Not now" hides it for 14 days. */
export function InstallBanner({ className }: { className?: string }) {
  const { mode } = useInstall();
  const [hidden, setHidden] = useState(() => {
    try {
      const t = Number(localStorage.getItem(DISMISS_KEY));
      return !!t && Date.now() - t < 14 * 864e5;
    } catch {
      return false;
    }
  });
  if (!mode || hidden) return null;
  return (
    <>
    {/* Room under the page so the bar never covers its last lines. */}
    <div className="lg:hidden h-28 shrink-0" aria-hidden="true" />
    <div role="region" aria-label="Install the app" className={cn('lg:hidden fixed inset-x-3 bottom-3 z-50 mx-auto max-w-xl flex items-center gap-3 p-3 pl-3.5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-[0_20px_50px_-20px_rgba(10,30,80,.45)]', className)}>
      <img src="/icon-192.png" alt="" width={42} height={42} className="w-[42px] h-[42px] rounded-[11px] shrink-0" />
      <p className="flex-1 min-w-0 text-sm leading-snug text-slate-600 dark:text-slate-300">
        <strong className="block text-[15px] text-slate-900 dark:text-white">Get the ProfJero Connect app</strong>
        Opens in one tap from your home screen.
      </p>
      <InstallAppButton label="Install" className="inline-flex items-center gap-1.5 min-h-10 px-4 rounded-xl bg-[#1764e0] hover:bg-[#1257c4] text-white text-sm font-bold shrink-0" />
      <button
        type="button"
        aria-label="Not now"
        onClick={() => { setHidden(true); try { localStorage.setItem(DISMISS_KEY, String(Date.now())); } catch { /* ignore */ } }}
        className="w-9 h-9 shrink-0 grid place-items-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
      >
        <X className="w-5 h-5" />
      </button>
    </div>
    </>
  );
}
