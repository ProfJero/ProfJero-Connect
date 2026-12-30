import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Per-invocation subrequest budget.
 *
 * On the Workers Free plan each invocation (one HTTP request or one cron
 * firing) may make at most 50 outside requests: every Firestore call,
 * provider call, Paystack call and email counts. Past that, every further
 * fetch throws "Too many subrequests", usually halfway through some work.
 *
 * We count our own fetches and stop a few short of the limit with our own
 * error, so work stops at a clean point and the last few requests stay
 * available to record what happened (job status, the admin alert).
 * Set SUBREQUEST_LIMIT on the Worker (e.g. 10000 on Workers Paid) to raise it.
 */

export const FREE_PLAN_SUBREQUESTS = 50;
/** Requests kept back for bookkeeping after the work stops. */
const RESERVE = 5;

export interface Budget {
  label: string;
  limit: number;
  count: number;
  /** True once a fetch was refused (by us or by Cloudflare). */
  hitLimit: boolean;
  /** Bookkeeping may use the reserve. */
  reserve: boolean;
  /** Admin alert emails/SMS are queued for the minute job instead of sent (payment webhooks). */
  deferNotices?: boolean;
  /**
   * Read-only runs (the HQ summary): the same document or collection read
   * twice in this run is fetched once. Never set on runs that write.
   */
  readMemo?: Map<string, Promise<unknown>>;
  /** Tests only: what each request was for. */
  urls?: string[];
}

const als = new AsyncLocalStorage<Budget>();

export class SubrequestBudgetError extends Error {
  constructor(budget: Budget) {
    super(`Too many subrequests: stopped at ${budget.count} of ${budget.limit} for this run (${budget.label}).`);
    this.name = 'SubrequestBudgetError';
  }
}

export function isSubrequestLimitError(err: unknown): boolean {
  return err instanceof SubrequestBudgetError || /too many subrequests/i.test(err instanceof Error ? err.message : String(err));
}

type CountedFetch = typeof fetch & { __counted?: true };

/** Wraps whatever fetch is current (the real one, or a test double) once. */
function install(): void {
  const current = globalThis.fetch as CountedFetch;
  if (current.__counted) return;
  const wrapped = ((input: RequestInfo | URL, init?: RequestInit) => {
    const b = als.getStore();
    if (b) {
      const ceiling = b.reserve ? b.limit - 1 : b.limit - RESERVE;
      if (b.count >= ceiling) {
        b.hitLimit = true;
        return Promise.reject(new SubrequestBudgetError(b));
      }
      b.count++;
      if (b.urls) {
        const u = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        b.urls.push(`${init?.method ?? 'GET'} ${u.replace(/^https?:\/\//, '').replace(/\?.*$/, '').replace(/projects\/[^/]+\/databases\/\(default\)\/documents/, 'fs')}`);
      }
    }
    return current(input, init).catch((err: unknown) => {
      if (b && isSubrequestLimitError(err)) b.hitLimit = true;
      throw err;
    });
  }) as CountedFetch;
  wrapped.__counted = true;
  globalThis.fetch = wrapped;
}

export function parseLimit(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n >= 10 ? Math.floor(n) : FREE_PLAN_SUBREQUESTS;
}

/** Tests: every budget, to report worst-case requests per path. */
export const subrequestTrace: { enabled: boolean; runs: Budget[] } = { enabled: false, runs: [] };

/** Run one invocation's work with its own budget. */
export function runCounted<T>(label: string, limit: number, fn: (budget: Budget) => Promise<T>): Promise<T> {
  install();
  const budget: Budget = { label, limit, count: 0, hitLimit: false, reserve: false };
  if (subrequestTrace.enabled) { budget.urls = []; subrequestTrace.runs.push(budget); }
  return als.run(budget, () => fn(budget));
}

export function currentBudget(): Budget | undefined {
  return als.getStore();
}

/** Requests this invocation may still make for normal work (Infinity outside a counted run). */
export function subrequestsLeft(): number {
  const b = als.getStore();
  return b ? Math.max(0, b.limit - RESERVE - b.count) : Number.POSITIVE_INFINITY;
}

/** In a payment webhook: admin alerts are queued (one write) instead of sent here. */
export function deferringNotices(): boolean {
  return als.getStore()?.deferNotices === true;
}

/** Queue admin alerts raised inside fn for the minute job, to keep this run's requests low. */
export async function withDeferredNotices<T>(fn: () => Promise<T>): Promise<T> {
  const b = als.getStore();
  if (!b) return fn();
  const before = b.deferNotices;
  b.deferNotices = true;
  try {
    return await fn();
  } finally {
    b.deferNotices = before;
  }
}

/** Bookkeeping that may dip into the reserve (job status, the limit alert). */
export async function withReserve<T>(fn: () => Promise<T>): Promise<T> {
  const b = als.getStore();
  if (b) b.reserve = true;
  try {
    return await fn();
  } finally {
    if (b) b.reserve = false;
  }
}

/**
 * In a run with a read memo (see Budget.readMemo), share one fetch for the
 * same key; anywhere else, just run it.
 */
export function sharedRead<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const memo = als.getStore()?.readMemo;
  if (!memo) return fn();
  const hit = memo.get(key) as Promise<T> | undefined;
  if (hit) return hit;
  const p = fn();
  memo.set(key, p);
  p.catch(() => memo.delete(key));
  return p;
}

/** Switch the read memo on for the rest of this run (read-only routes only). */
export function shareReadsInThisRun(): void {
  const b = als.getStore();
  if (b && !b.readMemo) b.readMemo = new Map();
}
