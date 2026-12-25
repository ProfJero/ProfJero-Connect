import { useState } from "react";
import { X } from "lucide-react";
import { useBusiness } from "../lib/business";
import { cn } from "../lib/utils";

/**
 * "Follow our WhatsApp Channel" (Settings → General → WhatsApp Channel link).
 * Hidden everywhere when the setting is empty. Opens in a new tab; never a pop-up.
 */

const HIDE_KEY = "pjc.waChannel.hiddenUntil";
const FOLLOWED_KEY = "pjc.waChannel.followed";
/** A closed dashboard card comes back after this long. */
const CHANNEL_CARD_SNOOZE_MS = 30 * 24 * 3600_000;

function useWhatsAppChannel(): string | null {
  return useBusiness().whatsappChannel ?? null;
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* private mode: the card just shows again next time */
  }
}

function cardHidden(): boolean {
  if (read(FOLLOWED_KEY) === "1") return true;
  const until = Number(read(HIDE_KEY) ?? 0);
  return Number.isFinite(until) && until > Date.now();
}

function WaIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      className={className}
      fill="currentColor"
    >
      <path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm5.1 13.9c-.2.6-1.2 1.2-1.7 1.2-.5.1-1 .2-3.2-.7-2.7-1.1-4.4-3.9-4.5-4.1-.1-.2-1.1-1.4-1.1-2.7s.7-1.9.9-2.2c.2-.3.5-.3.7-.3h.5c.2 0 .4 0 .6.5l.8 2c.1.2.1.3 0 .5l-.4.5-.3.4c-.1.1-.2.3 0 .5.2.3.7 1.2 1.6 1.9 1.1 1 2 1.3 2.3 1.4.3.1.4.1.6-.1l.8-1c.2-.2.4-.2.6-.1l1.9.9c.3.1.5.2.5.3.1.1.1.6-.1 1.1Z" />
    </svg>
  );
}

/** Dashboard card. Closing it hides it for 30 days; following hides it for good (this browser). */
export function WhatsAppChannelCard() {
  const url = useWhatsAppChannel();
  const [hidden, setHidden] = useState(cardHidden);
  if (!url || hidden) return null;
  return (
    <section
      aria-label="Follow our WhatsApp Channel"
      className="relative flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-4 rounded-2xl border border-emerald-200 dark:border-emerald-500/30 bg-gradient-to-br from-emerald-50 to-green-50 dark:from-emerald-500/10 dark:to-emerald-500/5 p-4 pr-12"
    >
      <div className="flex items-center gap-4 min-w-0 flex-1">
        <span className="w-11 h-11 rounded-xl bg-emerald-600 text-white grid place-items-center shrink-0">
          <WaIcon className="w-6 h-6" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-bold text-slate-900 dark:text-white">
            Get deals and updates first
          </h2>
          <p className="text-xs text-emerald-900 dark:text-emerald-200 mt-0.5">
            Follow ProfJero Connect on WhatsApp: price drops, new bundles and
            service notices.
          </p>
        </div>
      </div>
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        onClick={() => {
          write(FOLLOWED_KEY, "1");
          setHidden(true);
        }}
        className="self-start sm:self-auto inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold px-4 py-2.5 whitespace-nowrap"
      >
        <WaIcon className="w-4 h-4" />
        Follow on WhatsApp
      </a>
      <button
        type="button"
        aria-label="Hide for now"
        onClick={() => {
          write(HIDE_KEY, String(Date.now() + CHANNEL_CARD_SNOOZE_MS));
          setHidden(true);
        }}
        className="absolute top-2.5 right-2.5 p-1.5 rounded-lg text-emerald-800 dark:text-emerald-200 hover:bg-emerald-100 dark:hover:bg-emerald-500/20"
      >
        <X className="w-4 h-4" />
      </button>
    </section>
  );
}

/** A quiet row for receipts and order pages. Show it only once the payment is confirmed. */
export function WhatsAppChannelRow({ className }: { className?: string }) {
  const url = useWhatsAppChannel();
  if (!url) return null;
  return (
    <div
      className={cn(
        "mt-5 pt-4 border-t border-dashed border-slate-200 dark:border-slate-700 flex flex-wrap items-center justify-between gap-2",
        className,
      )}
    >
      <p className="text-xs text-slate-600 dark:text-slate-300">
        Get deals and updates first.
      </p>
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 dark:border-emerald-500/40 bg-white dark:bg-slate-900 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-500/10 text-xs font-bold px-3.5 py-2"
      >
        <WaIcon className="w-4 h-4" />
        Follow our WhatsApp Channel
      </a>
    </div>
  );
}
