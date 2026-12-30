import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Copy } from 'lucide-react';
import { cn } from '../../lib/utils';

/**
 * A short reference (e.g. PJS-2612-0003). Hover shows the long ID; a tap or
 * click (phones have no hover) opens a small panel with the long ID and a
 * Copy button. Escape or a tap elsewhere closes it.
 */
export function RefChip({
  shortRef,
  fullId,
  className,
  align = 'left',
}: {
  shortRef: string;
  /** The internal ID; when it's the same as shortRef this is plain text. */
  fullId: string;
  className?: string;
  align?: 'left' | 'right';
}) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState<'ref' | 'id' | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLSpanElement>(null);
  const panelId = useId();

  // Drawn above the page (tables clip anything that pops out of them), next to the reference.
  useEffect(() => {
    if (!open) return;
    const place = () => {
      const r = btn.current?.getBoundingClientRect();
      if (!r) return;
      const width = Math.min(288, window.innerWidth - 32);
      const want = align === 'right' ? r.right - width : r.left;
      setPos({ top: r.bottom + 6, left: Math.max(16, Math.min(want, window.innerWidth - width - 16)) });
    };
    place();
    const away = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!btn.current?.contains(t) && !panel.current?.contains(t)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); btn.current?.focus(); } };
    // Follow the reference when the page or a table scrolls; close if it leaves the screen.
    const follow = () => {
      const r = btn.current?.getBoundingClientRect();
      if (!r || r.bottom < 0 || r.top > window.innerHeight) setOpen(false);
      else place();
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc);
    window.addEventListener('scroll', follow, true);
    window.addEventListener('resize', follow);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', esc);
      window.removeEventListener('scroll', follow, true);
      window.removeEventListener('resize', follow);
    };
  }, [open, align]);

  if (!fullId || fullId === shortRef) return <span className={cn('font-mono', className)}>{shortRef}</span>;

  const copy = async (which: 'ref' | 'id') => {
    try {
      await navigator.clipboard.writeText(which === 'ref' ? shortRef : fullId);
      setCopied(which);
      window.setTimeout(() => setCopied(null), 2000);
    } catch {
      /* clipboard blocked: the ID is shown, selectable */
    }
  };

  return (
    <>
      <button
        ref={btn}
        type="button"
        title={fullId}
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={`${shortRef}: show the full ID`}
        onClick={() => setOpen((v) => !v)}
        className={cn(
          'font-mono underline decoration-dotted decoration-slate-400 underline-offset-2 hover:text-[#1764e0] dark:hover:text-blue-400 rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#1764e0]',
          className,
        )}
      >
        {shortRef}
      </button>
      {open && pos && createPortal(
        <span
          ref={panel}
          id={panelId}
          role="group"
          aria-label="Full ID"
          style={{ top: pos.top, left: pos.left }}
          className="fixed z-[60] block w-[min(18rem,calc(100vw-2rem))] rounded-lg border border-slate-200 bg-white p-2.5 text-left font-sans shadow-lg dark:border-slate-700 dark:bg-slate-900"
        >
          <span className="block text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Full ID</span>
          <span className="mt-0.5 block select-all break-all font-mono text-[11px] text-slate-800 dark:text-slate-100" data-testid="ref-full-id">{fullId}</span>
          <span className="mt-2 flex flex-wrap gap-1.5">
            {(['ref', 'id'] as const).map((which) => (
              <button
                key={which}
                type="button"
                onClick={() => void copy(which)}
                className="inline-flex items-center gap-1.5 rounded-md bg-slate-100 px-2 py-1 text-[11px] font-semibold text-slate-800 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
              >
                {copied === which ? <Check className="h-3 w-3 text-emerald-600" strokeWidth={3} aria-hidden="true" /> : <Copy className="h-3 w-3" strokeWidth={2} aria-hidden="true" />}
                {copied === which ? 'Copied' : which === 'ref' ? 'Copy reference' : 'Copy full ID'}
              </button>
            ))}
          </span>
        </span>,
        document.body,
      )}
    </>
  );
}
