import { MARKETING_WORDING } from '@profjero/shared';
import { cn } from '../../lib/utils';

/**
 * The offers box at checkout. It always starts unticked; the wording is
 * exactly what the server saves with the consent.
 *
 * `ownNumberFor` (guest data checkout only): when ticked, ask whether the
 * number the bundle goes to is the buyer's own. Only a "Yes" puts that
 * number on the list; otherwise only the email (if given) is used.
 */
export function OffersOptIn({
  checked,
  onChange,
  ownNumberFor,
  ownNumber,
  onOwnNumber,
  className,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  ownNumberFor?: string | null;
  ownNumber?: boolean | null;
  onOwnNumber?: (v: boolean) => void;
  className?: string;
}) {
  return (
    <div className={cn('rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-800/40 p-3.5', className)}>
      <label className="flex items-start gap-3 cursor-pointer">
        <input
          type="checkbox"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          className="mt-0.5 h-4 w-4 rounded border-slate-300 text-brand-600 focus:ring-brand-500 dark:border-slate-600 dark:bg-slate-900"
          data-testid="offers-optin"
        />
        <span className="text-xs leading-relaxed text-slate-700 dark:text-slate-200">{MARKETING_WORDING}</span>
      </label>
      {checked && ownNumberFor && onOwnNumber && (
        <fieldset className="mt-3 ml-7">
          <legend className="text-xs font-semibold text-slate-700 dark:text-slate-200">Is {ownNumberFor} your own number?</legend>
          <div className="mt-2 flex gap-2">
            {([['Yes', true], ['No', false]] as const).map(([label, v]) => (
              <label
                key={label}
                className={cn(
                  'inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-semibold cursor-pointer',
                  ownNumber === v
                    ? 'border-brand-600 bg-brand-50 text-brand-700 dark:border-brand-400 dark:bg-brand-500/10 dark:text-brand-200'
                    : 'border-slate-200 bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200',
                )}
              >
                <input type="radio" name="offers-own-number" className="sr-only" checked={ownNumber === v} onChange={() => onOwnNumber(v)} />
                {label}
              </label>
            ))}
          </div>
          <p className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400">
            {ownNumber === false ? 'We’ll only use your email for offers, never this number.' : 'We only send offers to your own number.'}
          </p>
        </fieldset>
      )}
    </div>
  );
}

/** The `marketing` part of a checkout request. */
export function offersPayload(optIn: boolean, ownNumber?: boolean | null) {
  return { marketing: { optIn, ...(optIn && ownNumber !== undefined ? { ownNumber: ownNumber === true } : {}) } };
}
