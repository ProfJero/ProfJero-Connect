import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { AlertTriangle, Info, Megaphone, RefreshCw, X } from 'lucide-react';
import { closeLabel, pickAnnouncements, type PublicAnnouncement } from '@profjero/shared';
import { isActive, onResume } from '../lib/activity';

/** When this copy of the app was loaded: "new version" prompts only reach pages opened before they start. */
const LOADED_AT = Date.now();
const REFRESH_MS = 10 * 60_000;
const POPUP_DELAY_MS = 1500;

function store(a: PublicAnnouncement, prefix: string): Storage | null {
  try {
    return a.frequency === 'once' && a.kind !== 'update' && a.level !== 'urgent' ? localStorage : sessionStorage;
  } catch {
    void prefix;
    return null;
  }
}
const keyOf = (a: PublicAnnouncement, prefix: string) => `${prefix}.ann.${a.id}.${a.rev}`;

const LEVEL = {
  info: { card: 'border-l-blue-600', icon: 'bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-200', Icon: Info, pill: 'bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-100' },
  warning: { card: 'border-l-amber-500', icon: 'bg-amber-50 text-amber-800 dark:bg-amber-950 dark:text-amber-200', Icon: AlertTriangle, pill: 'bg-amber-100 text-amber-900 dark:bg-amber-900 dark:text-amber-50' },
  urgent: { card: 'border-l-red-600', icon: 'bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-200', Icon: AlertTriangle, pill: 'bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-50' },
} as const;

function ActionLink({ a, className, onClick }: { a: PublicAnnouncement; className: string; onClick?: () => void }) {
  if (!a.buttonText || !a.buttonUrl) return null;
  const external = /^https:/i.test(a.buttonUrl);
  return (
    <a href={a.buttonUrl} className={className} onClick={onClick} {...(external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>
      {a.buttonText}
    </a>
  );
}

/**
 * Banners, one pop-up per visit and "new version" prompts scheduled in
 * admin → Announcements. One small request on load and every 10 minutes
 * while someone is using the page (none while idle or hidden); the server
 * answers from its shared cache, never a database read per view.
 */
export function Announcements({ load, signedIn, prefix }: { load: () => Promise<PublicAnnouncement[]>; signedIn: boolean; prefix: string }) {
  const [live, setLive] = useState<PublicAnnouncement[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [popupOpen, setPopupOpen] = useState<PublicAnnouncement | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const lastLoad = useRef(0);
  const { pathname } = useLocation();

  const refresh = useCallback(async () => {
    if (Date.now() - lastLoad.current < 60_000) return;
    lastLoad.current = Date.now();
    try {
      const next = await load();
      setNow(Date.now());
      setLive(next);
    } catch {
      /* offline or unavailable: keep what we have */
    }
  }, [load]);

  useEffect(() => {
    const first = window.setTimeout(() => void refresh(), 800);
    const id = window.setInterval(() => {
      if (isActive()) void refresh();
      setNow(Date.now()); // re-check "open long enough" for version prompts
    }, 60_000);
    const slow = window.setInterval(() => {
      if (isActive()) {
        lastLoad.current = 0;
        void refresh();
      }
    }, REFRESH_MS);
    const off = onResume(() => void refresh());
    return () => {
      window.clearTimeout(first);
      window.clearInterval(id);
      window.clearInterval(slow);
      off();
    };
  }, [refresh]);

  const isDismissed = useCallback(
    (a: PublicAnnouncement) => {
      try {
        return store(a, prefix)?.getItem(keyOf(a, prefix)) === '1';
      } catch {
        return false;
      }
    },
    [prefix],
  );
  const dismiss = (a: PublicAnnouncement) => {
    try {
      store(a, prefix)?.setItem(keyOf(a, prefix), '1');
    } catch {
      /* private mode: hidden until reload */
    }
    setLive((l) => [...l]);
  };
  let popupShown = false;
  try {
    popupShown = sessionStorage.getItem(`${prefix}.ann.popupShown`) === '1';
  } catch {
    /* ignore */
  }

  const { banners, popup, update } = pickAnnouncements(live, {
    signedIn,
    path: pathname,
    loadedAt: LOADED_AT,
    now,
    dismissed: isDismissed,
    popupShownThisVisit: popupShown || popupOpen !== null,
  });

  // Open the pop-up shortly after the page settles (never on checkout pages; see pickAnnouncements).
  useEffect(() => {
    if (!popup || popupOpen) return;
    const t = window.setTimeout(() => {
      try {
        sessionStorage.setItem(`${prefix}.ann.popupShown`, '1');
      } catch {
        /* ignore */
      }
      setPopupOpen(popup);
    }, POPUP_DELAY_MS);
    return () => window.clearTimeout(t);
  }, [popup, popupOpen, prefix]);

  useEffect(() => {
    const d = dialogRef.current;
    if (popupOpen && d && !d.open) {
      if (typeof d.showModal === 'function') d.showModal();
      else d.setAttribute('open', '');
    }
  }, [popupOpen]);

  const closePopup = () => {
    if (popupOpen) dismiss(popupOpen);
    dialogRef.current?.close();
    setPopupOpen(null);
  };

  return (
    <>
      {/* Banners float over the page as cards (bottom of the screen on phones,
          top-right on larger screens), so nothing on the page moves. */}
      {banners.length > 0 && (
        <div className="fixed z-[57] left-3 right-3 bottom-3 sm:left-auto sm:right-5 sm:bottom-auto sm:top-[84px] sm:w-[380px] flex flex-col gap-2 pointer-events-none" style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
          {banners.map((a) => {
            const L = LEVEL[a.level];
            return (
              <div
                key={a.id}
                role="region"
                aria-label={`Announcement: ${a.title}`}
                data-announcement={a.level}
                className={`pointer-events-auto flex items-start gap-3 rounded-2xl border border-slate-200 dark:border-slate-700 border-l-4 ${L.card} bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 p-3.5 shadow-[0_18px_40px_-18px_rgba(11,23,48,.45)]`}
              >
                <span className={`w-8 h-8 rounded-lg grid place-items-center shrink-0 ${L.icon}`}>
                  <L.Icon className="w-4 h-4" aria-hidden />
                </span>
                <div className="flex-1 min-w-0 text-sm">
                  <p className="font-bold leading-snug">{a.title}</p>
                  {a.message && <p className="mt-0.5 text-slate-700 dark:text-slate-300 leading-snug">{a.message}</p>}
                  {(a.buttonUrl || (a.closeText && a.level !== 'urgent')) && (
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1">
                      <ActionLink a={a} className="font-semibold text-[#1453c4] dark:text-blue-300 underline underline-offset-2" />
                      {a.closeText && a.level !== 'urgent' && (
                        <button type="button" onClick={() => dismiss(a)} className="font-semibold text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white">
                          {closeLabel(a)}
                        </button>
                      )}
                    </div>
                  )}
                </div>
                {a.level !== 'urgent' && (
                  <button type="button" onClick={() => dismiss(a)} className="p-1.5 -m-1 rounded-lg text-slate-500 hover:text-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 dark:hover:text-white shrink-0" aria-label={`Dismiss "${a.title}"`}>
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {popupOpen && (
        <dialog
          ref={dialogRef}
          aria-labelledby="ann-popup-title"
          aria-describedby={popupOpen.message ? 'ann-popup-body' : undefined}
          onCancel={(e) => {
            e.preventDefault();
            closePopup();
          }}
          className="fixed inset-0 m-auto w-[min(26rem,calc(100%-2rem))] max-h-[calc(100dvh-10rem)] overflow-y-auto rounded-2xl bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 p-6 shadow-2xl backdrop:bg-slate-950/55 backdrop:backdrop-blur-[2px]"
        >
          <button type="button" onClick={closePopup} aria-label={`Close "${popupOpen.title}"`} className="absolute top-3 right-3 p-1.5 rounded-lg text-slate-500 hover:text-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 dark:hover:text-white">
            <X className="w-4 h-4" aria-hidden />
          </button>
          <span className={`inline-flex items-center gap-1 text-xs font-bold px-2 py-0.5 rounded-full ${LEVEL[popupOpen.level].pill}`}>
            <Megaphone className="w-3 h-3" aria-hidden /> {popupOpen.level === 'urgent' ? 'Important' : popupOpen.level === 'warning' ? 'Notice' : 'New'}
          </span>
          <h2 id="ann-popup-title" className="mt-2 text-lg font-bold">{popupOpen.title}</h2>
          {popupOpen.message && <p id="ann-popup-body" className="mt-1.5 text-sm text-slate-700 dark:text-slate-300">{popupOpen.message}</p>}
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <button type="button" onClick={closePopup} className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-600 text-sm font-semibold hover:bg-slate-50 dark:hover:bg-slate-800">
              {closeLabel(popupOpen)}
            </button>
            <ActionLink a={popupOpen} onClick={closePopup} className="px-4 py-2 rounded-lg bg-[#1764e0] hover:bg-[#1257c7] text-white text-sm font-semibold" />
          </div>
        </dialog>
      )}

      {update && (
        <div role="status" aria-live="polite" className="fixed z-[60] bottom-4 left-4 right-4 sm:left-auto sm:right-6 sm:bottom-6 sm:w-[380px]">
          <div className="rounded-2xl bg-slate-900 text-white shadow-2xl border border-slate-700 p-4">
            <div className="flex items-start gap-3">
              <span className="w-9 h-9 rounded-xl bg-[#1a6cf0] flex items-center justify-center shrink-0">
                <RefreshCw className="w-4 h-4" aria-hidden />
              </span>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-bold">{update.title}</p>
                {update.message && <p className="text-xs text-slate-300 mt-0.5">{update.message}</p>}
              </div>
            </div>
            <div className="mt-3 flex gap-2">
              <button type="button" onClick={() => window.location.reload()} className="flex-1 inline-flex items-center justify-center gap-1.5 bg-white text-slate-900 hover:bg-blue-50 text-xs font-bold py-2 rounded-lg">
                <RefreshCw className="w-3.5 h-3.5" aria-hidden /> {update.buttonText || 'Refresh now'}
              </button>
              <button type="button" onClick={() => dismiss(update)} className="px-4 text-xs font-semibold text-slate-300 hover:text-white">
                {closeLabel(update)}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
