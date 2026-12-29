import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

/** Rows per page choices. 0 means "All". */
export const PAGE_SIZES = [10, 25, 50, 100, 0] as const;
export type PageSize = (typeof PAGE_SIZES)[number];
/** "All" asks first when the table has (or might have) more rows than this. */
export const ALL_WARN_ROWS = 500;
/** "All" loads from the server in batches of this many. */
export const ALL_BATCH = 100;

const KEY = (id: string) => `pj.rows.${id}`;

function readSize(id: string, fallback: PageSize): PageSize {
  try {
    const v = Number(localStorage.getItem(KEY(id)));
    return (PAGE_SIZES as readonly number[]).includes(v) && localStorage.getItem(KEY(id)) !== null ? (v as PageSize) : fallback;
  } catch {
    return fallback;
  }
}

export interface PagedOptions {
  /** Change this when filters or search change: the table goes back to page 1. */
  /** A string or number: an object here would be "new" every render and reset the page in a loop. */
  resetKey?: string | number | null;
  /** The server has more rows than are loaded. */
  hasMore?: boolean;
  /** Load the next batch from the server (on demand). */
  loadMore?: () => Promise<unknown> | void;
  /** The full count, when the server knows it. */
  total?: number | null;
  defaultSize?: PageSize;
}

export interface PagerState {
  page: number;
  pageSize: PageSize;
  from: number;
  to: number;
  total: number;
  /** True when `total` is only what's loaded so far and more exist. */
  totalIsPartial: boolean;
  pageCount: number;
  loadingMore: boolean;
  setPage: (p: number) => void;
  setPageSize: (s: PageSize) => void;
}

/**
 * Pagination for any table. Rows already in the browser are sliced; when a
 * page needs rows that aren't loaded yet, the next batch is fetched then (and
 * only then). The rows-per-page choice is remembered per table.
 */
export function usePaged<T>(rows: T[], tableId: string, opts: PagedOptions = {}) {
  const { resetKey, hasMore = false, loadMore, total: knownTotal = null, defaultSize = 25 } = opts;
  const [pageSize, setSizeState] = useState<PageSize>(() => readSize(tableId, defaultSize));
  const [page, setPageState] = useState(1);
  const [loadingMore, setLoadingMore] = useState(false);
  const busy = useRef(false);
  // One automatic request per (rows loaded, rows needed): a failed batch is not retried in a loop.
  const asked = useRef<string | null>(null);

  // Back to page 1 when filters change.
  const [seenKey, setSeenKey] = useState(resetKey);
  if (seenKey !== resetKey) {
    setSeenKey(resetKey);
    setPageState(1);
  }

  const size = pageSize === 0 ? Number.POSITIVE_INFINITY : pageSize;
  const totalIsPartial = hasMore && knownTotal === null;
  const total = knownTotal ?? rows.length;
  const pageCount = pageSize === 0 ? 1 : Math.max(1, Math.ceil((hasMore && knownTotal === null ? rows.length + 1 : total) / pageSize));
  const safePage = Math.min(page, pageCount);
  const need = pageSize === 0 ? Number.POSITIVE_INFINITY : safePage * pageSize;

  const fetchMore = useCallback(async () => {
    if (busy.current || !loadMore) return;
    busy.current = true;
    setLoadingMore(true);
    try {
      await loadMore();
    } finally {
      busy.current = false;
      setLoadingMore(false);
    }
  }, [loadMore]);

  // On demand: fetch only when the page being shown needs rows not loaded yet.
  useEffect(() => {
    const ask = `${rows.length}:${need}`;
    if (hasMore && rows.length < need && !busy.current && asked.current !== ask) {
      asked.current = ask;
      void fetchMore();
    }
  }, [hasMore, rows.length, need, fetchMore]);

  const pageRows = useMemo(() => (pageSize === 0 ? rows : rows.slice((safePage - 1) * size, safePage * size)), [rows, pageSize, safePage, size]);

  const setPageSize = (s: PageSize) => {
    if (s === 0 && hasMore) {
      const n = knownTotal;
      const big = n === null || n > ALL_WARN_ROWS;
      if (big && !window.confirm(`Show every row? ${n === null ? 'This table may be large.' : `That's ${n.toLocaleString('en-US')} rows.`} They load in batches of ${ALL_BATCH}, which takes longer and uses more of the daily database allowance.`)) return;
    }
    setSizeState(s);
    setPageState(1);
    try {
      localStorage.setItem(KEY(tableId), String(s));
    } catch {
      /* private mode */
    }
  };

  const pager: PagerState = {
    page: safePage,
    pageSize,
    from: rows.length === 0 ? 0 : pageSize === 0 ? 1 : (safePage - 1) * pageSize + 1,
    to: pageSize === 0 ? rows.length : Math.min(safePage * pageSize, rows.length),
    total,
    totalIsPartial,
    pageCount,
    loadingMore,
    setPage: (p) => setPageState(Math.max(1, Math.min(p, pageCount))),
    setPageSize,
  };
  return { pageRows, pager };
}
