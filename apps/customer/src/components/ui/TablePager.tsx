import { ChevronLeft, ChevronRight, Loader2 } from 'lucide-react';
import { useId } from 'react';
import { PAGE_SIZES, type PagerState, type PageSize } from '../../lib/usePaged';

/** "Rows per page" + "Showing 1–25 of 312" + page buttons, under any table. */
export function TablePager({ pager, label = 'rows', className = '' }: { pager: PagerState; label?: string; className?: string }) {
  const id = useId();
  const { page, pageCount, from, to, total, totalIsPartial, pageSize, loadingMore } = pager;
  if (total === 0 && !totalIsPartial) return null;

  const pages: number[] = [];
  let start = Math.max(1, page - 2);
  const end = Math.min(pageCount, start + 4);
  start = Math.max(1, end - 4);
  for (let i = start; i <= end; i++) pages.push(i);
  const btn = 'min-w-[2rem] h-8 px-2 rounded-md text-xs font-semibold border border-slate-300 dark:border-slate-600 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed';

  return (
    <nav aria-label={`Pages of ${label}`} className={`flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 sm:px-5 py-3 border-t border-slate-100 dark:border-slate-800 text-xs text-slate-700 dark:text-slate-300 ${className}`}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <label htmlFor={id} className="whitespace-nowrap">Rows per page</label>
        <select
          id={id}
          value={pageSize}
          onChange={(e) => pager.setPageSize(Number(e.target.value) as PageSize)}
          className="h-8 rounded-md border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-2 text-xs font-semibold text-slate-900 dark:text-slate-100"
        >
          {PAGE_SIZES.map((s) => (
            <option key={s} value={s}>{s === 0 ? 'All' : s}</option>
          ))}
        </select>
        <span aria-live="polite" className="whitespace-nowrap">
          Showing <strong className="text-slate-900 dark:text-white tabular-nums">{from}–{to}</strong> of{' '}
          <strong className="text-slate-900 dark:text-white tabular-nums">{total.toLocaleString('en-US')}{totalIsPartial ? '+' : ''}</strong> {label}
        </span>
        {loadingMore && <Loader2 className="w-3.5 h-3.5 animate-spin text-slate-500" aria-label="Loading more" />}
      </div>
      {pageCount > 1 && (
        <div className="flex items-center gap-1">
          <button type="button" className={btn} onClick={() => pager.setPage(page - 1)} disabled={page <= 1} aria-label="Previous page">
            <ChevronLeft className="w-3.5 h-3.5 mx-auto" aria-hidden />
          </button>
          {start > 1 && (
            <>
              <button type="button" className={btn} onClick={() => pager.setPage(1)}>1</button>
              {start > 2 && <span className="px-1 text-slate-500" aria-hidden>…</span>}
            </>
          )}
          {pages.map((n) => (
            <button
              key={n}
              type="button"
              onClick={() => pager.setPage(n)}
              aria-current={n === page ? 'page' : undefined}
              aria-label={`Page ${n}`}
              className={n === page ? 'min-w-[2rem] h-8 px-2 rounded-md text-xs font-bold bg-blue-700 text-white border border-blue-700' : btn}
            >
              {n}
            </button>
          ))}
          {end < pageCount && !totalIsPartial && (
            <>
              {end < pageCount - 1 && <span className="px-1 text-slate-500" aria-hidden>…</span>}
              <button type="button" className={btn} onClick={() => pager.setPage(pageCount)}>{pageCount}</button>
            </>
          )}
          <button type="button" className={btn} onClick={() => pager.setPage(page + 1)} disabled={page >= pageCount} aria-label="Next page">
            <ChevronRight className="w-3.5 h-3.5 mx-auto" aria-hidden />
          </button>
        </div>
      )}
    </nav>
  );
}
