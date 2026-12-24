import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { DomainError } from '../lib/domainError';
import { recordServerError } from '../lib/monitor';
import { MissingIndexError } from '../lib/firestore';
import { isQuotaExhausted, quotaResetAt, shareQuotaExhausted } from '../lib/usage';

/** The free daily database quota is used up: a calm message, never an error dump. */
export function temporarilyUnavailable(c: Context): Response {
  const resetAt = quotaResetAt();
  c.header('Retry-After', String(Math.max(60, Math.round((Date.parse(resetAt) - Date.now()) / 1000))));
  return c.json(
    { error: { code: 'temporarily_unavailable', message: 'Temporarily unavailable, back shortly.', requestId: c.get('requestId') ?? '', retryAt: resetAt } },
    503,
  );
}

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    requestId: string;
  };
}

export function errorHandler(err: Error, c: Context): Response {
  const requestId = c.get('requestId') ?? crypto.randomUUID();

  // Explicit HTTP errors (thrown by routers with HTTPException) — pass through.
  if (err instanceof HTTPException) {
    // Rate limits attach Retry-After on err.res; keep it.
    if (err.status >= 500) recordServerError(c, err);
    const retryAfter = err.res?.headers.get('Retry-After');
    if (retryAfter) c.header('Retry-After', retryAfter);
    return c.json<ApiErrorBody>(
      {
        error: {
          code: `http_${err.status}`,
          message: err.message,
          requestId,
        },
      },
      err.status,
    );
  }

  // Domain errors carry their own intended HTTP status. Used by services so
  // they don't have to import HTTP-specific types.
  if (err instanceof DomainError) {
    return c.json<ApiErrorBody>(
      {
        error: {
          code: err.code ?? `http_${err.status}`,
          message: err.message,
          requestId,
        },
      },
      err.status as 400 | 401 | 402 | 403 | 404 | 409 | 429 | 500,
    );
  }

  // Firestore's free daily quota is used up: tell every server (KV) and answer calmly.
  if (isQuotaExhausted(err)) {
    console.error(`[${requestId}] Firestore quota exhausted until ${quotaResetAt()}`);
    try {
      c.executionCtx.waitUntil(shareQuotaExhausted(c.env).catch(() => {}));
    } catch {
      void shareQuotaExhausted(c.env).catch(() => {});
    }
    return temporarilyUnavailable(c);
  }

  // A database index isn't deployed: say so plainly (the operator sees the
  // fix in Monitoring); never show the raw database error to users.
  if (err instanceof MissingIndexError) {
    console.error(`[${requestId}] ${err.message} ${err.createLink ?? ''}`);
    recordServerError(c, err);
    return c.json<ApiErrorBody>(
      { error: { code: 'index_missing', message: 'This list is being set up and will be available shortly. Please try again later.', requestId } },
      503,
    );
  }

  console.error(`[${requestId}]`, err);
  recordServerError(c, err);
  return c.json<ApiErrorBody>(
    {
      error: {
        code: 'internal_error',
        message: 'Something went wrong.',
        requestId,
      },
    },
    500,
  );
}