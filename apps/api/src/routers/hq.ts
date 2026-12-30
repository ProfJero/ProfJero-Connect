import { Hono } from 'hono';
import type { Env } from '../types/env';
import { shareReadsInThisRun } from '../lib/subrequests';
import { getHqPart, HQ_PARTS, HqRefused, HqTryLater, type HqPart } from '../services/hqSummary';

/**
 * GET /hq/summary?part=sales|status — read-only totals for ProfJero HQ.
 *
 * Only on the API's own address (the customer site doesn't forward /hq).
 * - No key set on the Worker, or one under 32 characters: the address is off (404).
 * - Missing or wrong key: 401, before anything is read.
 * - More than 10 wrong tries a minute from one connection: 429 (per server).
 * The key is compared as SHA-256 digests in constant time and never logged.
 */
export const hqRouter = new Hono<{ Bindings: Env }>();

const MIN_KEY = 32;
const FAIL_LIMIT = 10;
const FAIL_WINDOW_MS = 60_000;
const failures = new Map<string, number[]>();

/** For tests. */
export function resetHqFailures(): void {
  failures.clear();
}

async function digest(text: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

/** Same length always (32 bytes), every byte compared. */
async function sameKey(given: string, expected: string): Promise<boolean> {
  const [a, b] = await Promise.all([digest(given), digest(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

const noStore = { 'Cache-Control': 'no-store' };

hqRouter.use('*', async (c, next) => {
  const key = c.env.HQ_SUMMARY_KEY ?? '';
  if (key.length < MIN_KEY) return c.json({ error: 'not_found' }, 404, noStore);
  const ip = c.req.header('cf-connecting-ip') ?? 'unknown';
  const now = Date.now();
  const recent = (failures.get(ip) ?? []).filter((t) => now - t < FAIL_WINDOW_MS);
  if (recent.length >= FAIL_LIMIT) {
    failures.set(ip, recent);
    return c.json({ error: 'too_many_attempts' }, 429, { ...noStore, 'Retry-After': '60' });
  }
  const auth = c.req.header('authorization') ?? '';
  const m = /^Bearer\s+(\S+)$/i.exec(auth);
  if (!m || !(await sameKey(m[1], key))) {
    recent.push(now);
    failures.set(ip, recent);
    if (failures.size > 5000) failures.clear();
    return c.json({ error: 'unauthorized' }, 401, noStore);
  }
  return next();
});

hqRouter.get('/summary', async (c) => {
  const part = c.req.query('part') as HqPart | undefined;
  if (!part || !HQ_PARTS.includes(part)) return c.json({ error: 'part must be sales or status' }, 400, noStore);
  // Read-only: the alerts and wallet panels read some of the same documents once.
  shareReadsInThisRun();
  try {
    return c.json(await getHqPart(c.env, part), 200, noStore);
  } catch (err) {
    if (err instanceof HqTryLater) return c.json({ error: 'try_later', message: err.message }, 503, { ...noStore, 'Retry-After': '3600' });
    if (err instanceof HqRefused) return c.json({ error: 'refused' }, 500, noStore);
    console.error('[hq] summary failed:', err instanceof Error ? err.message : err);
    return c.json({ error: 'unavailable' }, 503, noStore);
  }
});

hqRouter.all('/summary', (c) => c.json({ error: 'method_not_allowed' }, 405, { ...noStore, Allow: 'GET' }));
hqRouter.all('*', (c) => c.json({ error: 'not_found' }, 404, noStore));
