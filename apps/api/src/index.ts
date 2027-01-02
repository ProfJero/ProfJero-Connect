import { clearPublicMemo } from './lib/publicMemo';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import type { AuthVariables, Env } from './types/env';
import { errorHandler } from './middleware/errors';
import { healthRouter } from './routers/health';
import { adminRouter } from './routers/admin';
import { v1Router, v1PublicRouter } from './routers/v1';
import { webhooksRouter } from './routers/webhooks';
import { parseLimit, runCounted } from './lib/subrequests';
import { recordSubrequestLimitHit } from './services/subrequestAlerts';
import { handleScheduled } from './services/cron';
import { customerRouter } from './routers/customer';
import { isAllowedOrigin } from './lib/origins';
import { recordRequest } from './lib/monitor';
import { monitorPublicRouter } from './routers/monitorPublic';
import { publicDataRouter } from './routers/publicData';
import { publicMarketingRouter } from './routers/publicMarketing';
import { publicCheckersRouter } from './routers/publicCheckers';
import { hqRouter } from './routers/hq';

import { getUsageMode, quotaExhaustedNow } from './lib/usage';
import { temporarilyUnavailable } from './middleware/errors';
const app = new Hono<{ Bindings: Env; Variables: AuthVariables }>();

// ---- CORS ----
// Origins live in lib/origins.ts (shared with the customer payment flow).

app.use(
  '*',
  cors({
    origin: (origin, c) => {
      if (!origin) return null;
      return isAllowedOrigin(origin, (c.env as Env | undefined)?.ENVIRONMENT) ? origin : null;
    },
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key'],
    credentials: false,
    maxAge: 86400,
  }),
);

// ---- Request ID ----
app.use('*', async (c, next) => {
  c.set('requestId', crypto.randomUUID());
  await next();
});

// Any write (admin change, order, webhook) may change public prices or
// whether data sales are open: drop this isolate's short public cache.
app.use('*', async (c, next) => {
  await next();
  if (c.req.method !== 'GET' && c.req.method !== 'HEAD' && c.req.method !== 'OPTIONS') clearPublicMemo();
});

// ---- Monitoring: every request's route, status and latency ----
app.use('*', async (c, next) => {
  if (c.req.method === 'OPTIONS') return next();
  const started = Date.now();
  await next();
  recordRequest(c, Date.now() - started);
});

// ---- Free database quota used up: answer at once, without touching Firestore ----
app.use('*', async (c, next) => {
  // /hq answers from its saved copy (or "try later") itself.
  if (c.req.method === 'OPTIONS' || c.req.path === '/health' || c.req.path.startsWith('/hq/')) return next();
  await getUsageMode(c.env).catch(() => null);
  if (quotaExhaustedNow()) return temporarilyUnavailable(c);
  return next();
});

app.onError(errorHandler);

// Public v1 routes first (they skip requireApiKey).
app.route('/v1', v1PublicRouter);
app.route('/v1', v1Router);
app.route('/admin', adminRouter);
app.route('/customer', customerRouter);
app.route('/webhooks', webhooksRouter);

app.route('/monitor', monitorPublicRouter);
app.route('/public', publicDataRouter);
app.route('/public', publicCheckersRouter);
app.route('/public', publicMarketingRouter);
app.route('/hq', hqRouter);
app.route('/', healthRouter);

// ---- Default export ----
// The Worker serves HTTP via `fetch` and runs scheduled jobs via `scheduled`.
export default {
  // Each request and each cron firing gets its own outside-request budget
  // (Workers Free: 50). See lib/subrequests.ts.
  fetch: (req: Request, env: Env, ctx: ExecutionContext) => {
    const url = new URL(req.url);
    // Webhook paths carry secret tokens: never put them in a log or status record.
    const label = url.pathname.startsWith('/webhooks/') ? url.pathname.split('/').map((seg, i) => (i > 3 ? '…' : seg)).join('/') : url.pathname;
    return runCounted(`${req.method} ${label}`, parseLimit(env.SUBREQUEST_LIMIT), async (budget) => {
      const res = await app.fetch(req, env, ctx);
      if (budget.hitLimit) await recordSubrequestLimitHit(env, budget);
      if (env.ENVIRONMENT !== 'production') {
        // Measured in tests: worst-case requests per customer path.
        const out = new Response(res.body, res);
        out.headers.set('x-subrequests', String(budget.count));
        // Tests read the final count once work after the reply has finished.
        (globalThis as { __pjLastBudget?: unknown }).__pjLastBudget = budget;
        return out;
      }
      return res;
    });
  },
  scheduled: (controller: ScheduledController, env: Env, ctx: ExecutionContext) =>
    runCounted(`cron ${controller.cron}`, parseLimit(env.SUBREQUEST_LIMIT), async (budget) => {
      try {
        return await handleScheduled(controller, env);
      } finally {
        clearPublicMemo(); // jobs can pause data sales or change bundles
        if (budget.hitLimit) await recordSubrequestLimitHit(env, budget);
        else if (budget.count > 30) console.log(`[subrequests] cron ${controller.cron} used ${budget.count} of ${budget.limit}`);
        void ctx;
      }
    }),
} satisfies ExportedHandler<Env>;