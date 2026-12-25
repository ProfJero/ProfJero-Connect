import { useBusiness } from '../../lib/business';
import { cn } from '../../lib/utils';

/**
 * Public footer: business details (Settings → General) and the legal
 * links. Terms and Privacy are plain pages, so they're normal links.
 */
export function SiteFooter({ className }: { className?: string }) {
  const b = useBusiness();
  const name = b.legalName === b.tradingName ? b.legalName : `${b.legalName} (trading as ${b.tradingName})`;
  return (
    <footer className={cn('border-t border-slate-200/80 dark:border-slate-800 text-[11px] text-slate-600 dark:text-slate-400', className)}>
      <div className="max-w-6xl mx-auto px-4 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <p className="leading-relaxed">
          © {new Date().getFullYear()} {name} · {b.address}
          {b.registrationNumber && <> · Reg. no. {b.registrationNumber}</>}
        </p>
        <nav aria-label="Legal" className="flex flex-wrap gap-x-4 gap-y-1 font-semibold">
          <a href="/pricing" className="hover:text-[#1764e0] dark:hover:text-blue-400">Pricing</a>
          <a href="/about" className="hover:text-[#1764e0] dark:hover:text-blue-400">About us</a>
          <a href="/terms" className="hover:text-[#1764e0] dark:hover:text-blue-400">Terms</a>
          <a href="/privacy" className="hover:text-[#1764e0] dark:hover:text-blue-400">Privacy</a>
          <a href={`mailto:${b.email}`} className="hover:text-[#1764e0] dark:hover:text-blue-400">{b.email}</a>
          <a href={`tel:${b.phone.replace(/\s+/g, '')}`} className="hover:text-[#1764e0] dark:hover:text-blue-400">{b.phone}</a>
          {b.whatsappChannel && (
            <a href={b.whatsappChannel} target="_blank" rel="noopener noreferrer" className="text-emerald-700 dark:text-emerald-400 hover:underline">WhatsApp Channel</a>
          )}
        </nav>
      </div>
    </footer>
  );
}
