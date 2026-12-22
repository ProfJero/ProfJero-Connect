import { MailWarning } from 'lucide-react';
import { cn } from '../../lib/utils';

/**
 * Shown wherever we email a link. New senders often land in Spam or Gmail's
 * Promotions tab, and many people don't think to look there.
 */
export function SpamHint({ className }: { className?: string }) {
  return (
    <div className={cn('flex gap-2.5 text-left rounded-xl border border-amber-200 dark:border-amber-500/30 bg-amber-50 dark:bg-amber-500/10 p-3 text-xs leading-relaxed text-amber-900 dark:text-amber-100', className)}>
      <MailWarning className="w-4 h-4 mt-0.5 shrink-0 text-amber-700 dark:text-amber-300" strokeWidth={2} aria-hidden="true" />
      <p>
        <strong className="font-semibold">Not in your inbox?</strong> Check your <strong className="font-semibold">Spam</strong> or{' '}
        <strong className="font-semibold">Junk</strong> folder, and the <strong className="font-semibold">Promotions</strong> tab in Gmail.
        If it's there, mark it <em>Not spam</em> so our emails reach your inbox next time. It can take a few minutes to arrive.
      </p>
    </div>
  );
}
