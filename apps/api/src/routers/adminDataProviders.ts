import { deliveryEstimate, fetchProgress, leadProvider, type DeliveryEstimate, type ProgressSnapshot } from '../services/deliveryEstimate';
import { getTrialCounts } from '../services/dataOrders';
import { deliveredThisWeek, weekOf } from '../services/dataRouting';
import { Hono } from 'hono';
import { feesFor } from '../services/dataCost';
import { effectiveCost, getObservedCharges } from '../services/routingPerformance';
import { HTTPException } from 'hono/http-exception';
import { DATA_PROVIDER_IDS, DATA_PROVIDER_NAMES, DataProviderIdSchema, dataProfit, type DataProviderId } from '@profjero/shared';
import { requireRole } from '../middleware/roles';
import { DATA_PROVIDERS } from '../providers/data';
import { firestoreQuery } from '../lib/firestore';
import { listAllBundles } from '../repositories/dataBundles';
import { getOrder } from '../repositories/dataOrders';
import { getSettings } from '../services/settings';
import { getProviderGuardState, pauseProvider, providerCallsThisMinute, resumeProvider } from '../services/dataProviderGuard';
import {
  chooseProviders,
  clearRoutingMemo,
  getMappingOverrides,
  getProviderPackages,
  listAttemptsForOrder,
  listProviderRefundsDue,
  markProviderRefundSettled,
  refreshProviderBalance,
  resolvePackage,
  setMappingOverride,
  syncProviderPrices,
} from '../services/dataRouting';
import { resetAlertsCache } from '../services/alerts';
import { adminNumberCheck } from '../services/numberCheck';
import { listLongVerificationWaits, listVerifyNumbers, markVerifyNumbersSent } from '../services/mtnVerification';
import { checkProviderWebhook, webhookSetup } from '../services/webhookCheck';
import { getProviderPerformance, refreshProviderPerformance, shadowReport } from '../services/routingPerformance';
import type { AuthVariables, Env } from '../types/env';

/**
 * Admin → Data providers: status, balances, priority, package mapping,
 * price comparison, provider refunds owed, and each order's attempts.
 * Mounted at /admin/providers/data/routing.
 */
export const adminDataProvidersRouter = new Hono<{ Bindings: Env; Variables: AuthVariables }>();

const READERS = requireRole('super_admin', 'admin', 'finance', 'support', 'viewer');
const OPERATORS = requireRole('super_admin', 'admin');

function providerParam(raw: string | undefined): DataProviderId {
  const p = DataProviderIdSchema.safeParse(raw);
  if (!p.success) throw new HTTPException(404, { message: 'Unknown provider.' });
  return p.data;
}

function actorOf(c: { get(k: 'admin'): { email?: string | null; uid: string } }): string {
  const a = c.get('admin');
  return `admin:${a.email ?? a.uid}`;
}

/**
 * What the stored API key looks like, without revealing it: length, last 4
 * characters, and signs of a bad paste (spaces, line breaks, a "Bearer" prefix).
 */
export function keyFingerprint(raw: string | undefined | null): { length: number; last4: string; spaces: boolean; lineBreak: boolean; bearerPrefix: boolean } | null {
  if (!raw) return null;
  return {
    length: raw.length,
    last4: raw.trim().length >= 12 ? raw.trim().slice(-4) : '',
    spaces: /^\s|\s$| /.test(raw.replace(/[\r\n]/g, '')),
    lineBreak: /[\r\n]/.test(raw),
    bearerPrefix: /^\s*bearer\b/i.test(raw),
  };
}

async function overview(env: Env) {
  const { dataRouting } = await getSettings(env);
  const dayAgo = new Date(Date.now() - 86400_000).toISOString();
  const attempts = await firestoreQuery(env, 'dataOrderAttempts', [{ field: 'sentAt', op: 'GREATER_THAN_OR_EQUAL', value: dayAgo }], { limit: 1000 }).catch(() => []);
  const perf = await getProviderPerformance(env).catch(() => ({ rows: [], computedAt: null, windowDays: null }));
  const trialCounts = await getTrialCounts(env).catch(() => null);
  // DataPlug's weekly discount target (information only: routing ignores it).
  const dpWeek = await deliveredThisWeek(env, 'dataplug').catch(() => null);
  const providers = await Promise.all(DATA_PROVIDER_IDS.map(async (id) => {
    const a = DATA_PROVIDERS[id];
    const [guard, pk, minute] = await Promise.all([getProviderGuardState(env, id), getProviderPackages(env, id), providerCallsThisMinute(env, id)]);
    const mine = attempts.filter((d) => d.data.provider === id);
    const done = mine.filter((d) => ['delivered', 'failed'].includes(String(d.data.status)));
    const deliveredDocs = done.filter((d) => d.data.status === 'delivered');
    const minutes = deliveredDocs
      .map((d) => (Date.parse(String(d.data.deliveredAt)) - Date.parse(String(d.data.sentAt))) / 60_000)
      .filter((m) => Number.isFinite(m) && m >= 0)
      .sort((x, y) => x - y);
    const q = (p: number) => (minutes.length ? Math.round(minutes[Math.min(minutes.length - 1, Math.floor(p * minutes.length))] * 10) / 10 : null);
    const cfg = dataRouting.providers[id];
    return {
      id,
      name: DATA_PROVIDER_NAMES[id],
      configured: a.configured(env),
      testMode: a.testMode(env),
      caps: a.caps,
      enabled: cfg.enabled,
      priority: dataRouting.priority.indexOf(id),
      lowBalanceGhs: cfg.lowBalanceGhs,
      maxPerMinute: cfg.maxPerMinute,
      usedThisMinute: minute,
      guard,
      balance: guard.cachedBalance,
      balanceAt: guard.balanceAt,
      lowBalance: guard.cachedBalance !== null && cfg.lowBalanceGhs !== null && guard.cachedBalance < cfg.lowBalanceGhs,
      packages: pk.packages.length,
      packagesSyncedAt: pk.syncedAt,
      last24h: {
        orders: mine.length,
        delivered: deliveredDocs.length,
        failed: done.length - deliveredDocs.length,
        successRate: done.length ? Math.round((deliveredDocs.length / done.length) * 1000) / 10 : null,
        typicalMinutes: q(0.5),
        p90Minutes: q(0.9),
      },
      // Longer delivery record (all networks), from the smart-routing statistics.
      record: (() => {
        const rows = perf.rows.filter((r) => r.provider === id);
        const delivered = rows.reduce((n, r) => n + r.delivered, 0);
        const failed = rows.reduce((n, r) => n + r.failed, 0);
        const meds = rows.filter((r) => r.medianMinutes !== null && r.delivered > 0);
        const typical = meds.length ? Math.round((meds.reduce((n, r) => n + r.medianMinutes! * r.delivered, 0) / meds.reduce((n, r) => n + r.delivered, 0)) * 10) / 10 : null;
        return { windowDays: perf.windowDays, computedAt: perf.computedAt, delivered, failed, successRate: delivered + failed ? Math.round((delivered / (delivered + failed)) * 1000) / 10 : null, typicalMinutes: typical };
      })(),
      // Trial attempts for numbers waiting for MTN approval (DataPlug first; EliteDataGH only while DataPlug is paused).
      trials: id === 'dataplug' || id === 'elitedata'
        ? { hour: trialCounts?.[id].hour ?? 0, day: trialCounts?.[id].day ?? 0, maxPerHour: dataRouting.trialMaxPerHour, maxPerDay: dataRouting.trialMaxPerDay }
        : null,
      weeklyTarget: id === 'dataplug' ? { delivered: dpWeek, target: 10_000, weekStart: weekOf() } : null,
      keyInfo: id === 'elitedata' ? { ...keyFingerprint(env.ELITEDATA_API_KEY), baseHost: (() => { try { return new URL(env.ELITEDATA_BASE_URL ?? 'https://elitedatagh.com').host; } catch { return 'invalid address'; } })() } : null,
      status: !a.configured(env) ? 'no_key' : guard.open ? 'circuit_open' : !cfg.enabled ? 'off' : 'active',
    };
  }));
  return { routing: dataRouting, providers };
}

adminDataProvidersRouter.get('/providers', READERS, async (c) => c.json(await overview(c.env)));

adminDataProvidersRouter.post('/providers/:id/resume', OPERATORS, async (c) => {
  const id = providerParam(c.req.param('id'));
  await resumeProvider(c.env, actorOf(c), id);
  resetAlertsCache();
  return c.json(await overview(c.env));
});

adminDataProvidersRouter.post('/providers/:id/pause', OPERATORS, async (c) => {
  const id = providerParam(c.req.param('id'));
  await pauseProvider(c.env, `Paused by ${actorOf(c).replace(/^admin:/, '')}.`, id);
  resetAlertsCache();
  return c.json(await overview(c.env));
});

adminDataProvidersRouter.post('/providers/:id/balance', OPERATORS, async (c) => {
  const id = providerParam(c.req.param('id'));
  if (!DATA_PROVIDERS[id].configured(c.env)) throw new HTTPException(409, { message: `${DATA_PROVIDER_NAMES[id]} has no API key configured.` });
  // Allowed while paused: a balance read checks the API key without ordering anything (rate-limited and logged).
  try {
    const bal = await refreshProviderBalance(c.env, id, { readOnlyWhilePaused: true });
    if (bal === null) throw new HTTPException(429, { message: 'Request limit reached for this minute. Try again shortly.' });
  } catch (err) {
    if (err instanceof HTTPException) throw err;
    throw new HTTPException(502, { message: `${DATA_PROVIDER_NAMES[id]}: ${err instanceof Error ? err.message : String(err)}` });
  }
  resetAlertsCache();
  return c.json(await overview(c.env));
});

adminDataProvidersRouter.post('/providers/:id/sync', OPERATORS, async (c) => {
  const id = providerParam(c.req.param('id'));
  const r = await syncProviderPrices(c.env, { force: true, only: id });
  if (r[id]?.startsWith('error')) throw new HTTPException(502, { message: `${DATA_PROVIDER_NAMES[id]}: ${r[id]}` });
  return c.json({ result: r[id], ...(await overview(c.env)) });
});

/**
 * Bundles × providers: each provider's package and cost, our price, profit
 * after fees, and which provider the router would pick right now.
 */
adminDataProvidersRouter.get('/comparison', READERS, async (c) => {
  const settings = await getSettings(c.env);
  const s = settings.dataRouting;
  const bundles = await listAllBundles(c.env);
  const charges = await getObservedCharges(c.env).catch(() => new Map());
  const packages = Object.fromEntries(await Promise.all(DATA_PROVIDER_IDS.map(async (id) => [id, (await getProviderPackages(c.env, id)).packages] as const)));
  const rows = await Promise.all(bundles.map(async (b) => {
    const overrides = await getMappingOverrides(c.env, b.id);
    const providers = DATA_PROVIDER_IDS.map((id) => {
      const pkg = resolvePackage(b, id, packages[id], overrides[id], s);
      // Recent actual charges for this package when there are any, else the list price.
      const cost = pkg ? effectiveCost(charges, id, pkg.code, pkg.costGhs) : null;
      const profit = pkg && cost ? dataProfit({ priceGhs: b.sellPriceGhs, providerCostGhs: cost.costGhs, fees: feesFor(settings, id) }).profitGhs : null;
      return {
        provider: id, packageCode: pkg?.code ?? null, source: pkg?.source ?? null, override: overrides[id] ?? null,
        costGhs: cost?.costGhs ?? null, listCostGhs: pkg?.costGhs ?? null, costSource: cost?.source ?? null, costSamples: cost?.samples ?? 0,
        profitGhs: profit, atOrAbovePrice: cost ? cost.costGhs >= b.sellPriceGhs : false,
      };
    });
    // Which provider would take an order for this bundle now (no order history).
    const fake = { id: 'preview', bundleId: b.id, providerCostGhs: b.providerCostGhs, sellPriceGhs: b.sellPriceGhs, providersTried: [] } as unknown as Parameters<typeof chooseProviders>[1];
    const plan = await chooseProviders(c.env, fake).catch(() => null);
    return {
      bundleId: b.id, label: b.label, network: b.network, size: b.size, sellPriceGhs: b.sellPriceGhs,
      onSale: b.availableToCustomers && b.active, providers, routerChoice: plan?.decision.chosen ?? null,
      routerReasons: plan?.decision.candidates.map((x) => ({ provider: x.provider, eligible: x.eligible, reason: x.reason })) ?? [],
    };
  }));
  const choices = Object.fromEntries(DATA_PROVIDER_IDS.map((id) => [id, packages[id].map((p) => ({ code: p.code, network: p.network, sizeGb: p.sizeGb, sizeText: p.sizeText, costGhs: p.costGhs }))]));
  return c.json({ mode: s.mode, rows, packages: choices });
});

/** Set or clear a bundle → provider package mapping ('none' excludes the provider for that bundle). */
adminDataProvidersRouter.put('/mapping', OPERATORS, async (c) => {
  const body = (await c.req.json().catch(() => null)) as { bundleId?: unknown; provider?: unknown; code?: unknown } | null;
  const bundleId = typeof body?.bundleId === 'string' && /^[A-Za-z0-9_.:-]{1,100}$/.test(body.bundleId) ? body.bundleId : null;
  const provider = providerParam(typeof body?.provider === 'string' ? body.provider : undefined);
  const code = body?.code === null || body?.code === '' ? null : typeof body?.code === 'string' ? body.code.slice(0, 120) : undefined;
  if (!bundleId || code === undefined) throw new HTTPException(400, { message: 'bundleId and code (a package code, "none", or null for automatic) are required.' });
  if (code && code !== 'none') {
    const { packages } = await getProviderPackages(c.env, provider);
    if (!packages.some((p) => p.code === code)) throw new HTTPException(400, { message: `${DATA_PROVIDER_NAMES[provider]} has no package "${code}". Sync its prices first.` });
  }
  await setMappingOverride(c.env, bundleId, provider, code, actorOf(c));
  clearRoutingMemo();
  return c.json({ ok: true });
});

/**
 * POST /check-number { phone } — support tool: can this MTN number receive
 * data? Asks OrderMart's number check (free, nothing ordered); bypasses
 * the cache so the answer is current. Also says why a check can't run.
 */
adminDataProvidersRouter.post('/check-number', requireRole('super_admin', 'admin', 'support'), async (c) => {
  const body = (await c.req.json().catch(() => null)) as { phone?: unknown } | null;
  const phone = typeof body?.phone === 'string' ? body.phone.slice(0, 20) : '';
  if (!phone) throw new HTTPException(400, { message: 'Enter a phone number.' });
  return c.json(await adminNumberCheck(c.env, phone));
});

/** GET /performance?days= — delivery record per provider and network, and the smart-routing shadow comparison. */
adminDataProvidersRouter.get('/performance', READERS, async (c) => {
  const days = Math.min(Math.max(Number(c.req.query('days')) || 7, 1), 60);
  const [perf, shadow, { dataRouting }] = await Promise.all([getProviderPerformance(c.env), shadowReport(c.env, days), getSettings(c.env)]);
  return c.json({
    performance: perf.rows,
    computedAt: perf.computedAt,
    windowDays: perf.windowDays,
    shadow: { days, ...shadow },
    mode: dataRouting.mode,
    smartShadow: dataRouting.smartShadow,
    weights: {
      failurePenaltyGhs: dataRouting.smartFailurePenaltyGhs,
      minutePenaltyGhs: dataRouting.smartMinutePenaltyGhs,
      minSamples: dataRouting.smartMinSamples,
      windowDays: dataRouting.smartWindowDays,
    },
  });
});

/** POST /performance/refresh — recompute now instead of waiting for the 15-minute job. */
adminDataProvidersRouter.post('/performance/refresh', OPERATORS, async (c) => {
  const rows = await refreshProviderPerformance(c.env);
  return c.json({ performance: rows });
});

/** GET /webhooks — the exact webhook address each provider must call (operators only: it contains the path token). */
adminDataProvidersRouter.get('/webhooks', OPERATORS, (c) => c.json({ webhooks: webhookSetup(c.env) }));

/** POST /webhooks/:provider/check — read the provider's registered webhook with our key and compare. No secrets returned. */
adminDataProvidersRouter.post('/webhooks/:provider/check', OPERATORS, async (c) => {
  const p = c.req.param('provider');
  if (p !== 'ordermart' && p !== 'dataplug') throw new HTTPException(404, { message: 'Unknown provider.' });
  return c.json(await checkProviderWebhook(c.env, p));
});

adminDataProvidersRouter.get('/refunds-due', requireRole('super_admin', 'admin', 'finance', 'support', 'viewer'), async (c) => {
  const { dataRouting } = await getSettings(c.env);
  const due = await listProviderRefundsDue(c.env);
  const cut = Date.now() - dataRouting.providerRefundAlertHours * 3600_000;
  return c.json({
    alertHours: dataRouting.providerRefundAlertHours,
    attempts: due.map((a) => ({ ...a, providerName: DATA_PROVIDER_NAMES[a.provider], owedGhs: a.chargedGhs ?? a.expectedCostGhs ?? 0, overdue: Date.parse(a.failedAt ?? a.sentAt) <= cut })),
  });
});

adminDataProvidersRouter.post('/refunds-due/:attemptId/settle', requireRole('super_admin', 'admin', 'finance'), async (c) => {
  const id = c.req.param('attemptId') ?? '';
  if (!/^pjd_[a-f0-9]{8,40}_\d{1,3}$/.test(id)) throw new HTTPException(400, { message: 'Invalid attempt.' });
  const body = (await c.req.json().catch(() => null)) as { note?: unknown } | null;
  const note = typeof body?.note === 'string' ? body.note.trim() : '';
  if (note.length < 3) throw new HTTPException(400, { message: 'Add a note (e.g. "OrderMart refunded to wallet on 23 Dec").' });
  await markProviderRefundSettled(c.env, id, note.slice(0, 200), actorOf(c));
  return c.json({ ok: true });
});

/**
 * Numbers awaiting MTN verification: refused by DataPlug (NUMBER_BLOCKED) or
 * held "waiting" / "unverified". For "Copy numbers" → email DataPlug support.
 */
adminDataProvidersRouter.get('/verification', READERS, async (c) => {
  const days = Math.min(90, Math.max(1, Number(c.req.query('days')) || 30));
  const { dataRouting } = await getSettings(c.env);
  const [numbers, long] = await Promise.all([
    listVerifyNumbers(c.env, days),
    listLongVerificationWaits(c.env, dataRouting.verificationAlertDays ?? 14).catch(() => []),
  ]);
  return c.json({
    days,
    alertDays: dataRouting.verificationAlertDays ?? 14,
    numbers,
    longWaits: long.map((o) => ({ orderId: o.id, phone: o.recipientNumber, bundleLabel: o.bundleLabel, since: o.mtnVerification?.since ?? null })),
  });
});

adminDataProvidersRouter.post('/verification/mark-sent', OPERATORS, async (c) => {
  const body = (await c.req.json().catch(() => null)) as { phones?: unknown } | null;
  const phones = Array.isArray(body?.phones) ? body!.phones.filter((p): p is string => typeof p === 'string' && /^233\d{9}$/.test(p)) : [];
  if (phones.length === 0) throw new HTTPException(400, { message: 'No numbers to mark.' });
  const marked = await markVerifyNumbersSent(c.env, phones, actorOf(c));
  return c.json({ marked });
});

/** One order's routing decision, provider attempts and history (admin timeline). */
/**
 * GET /admin/providers/data/routing/delivery-progress — DataPlug's own progress
 * answers (its message in full), and what customers are shown for each network.
 */
adminDataProvidersRouter.get('/delivery-progress', READERS, async (c) => {
  const configured = Boolean(c.env.DATAPLUG_PROGRESS_KEY);
  const feeds: ProgressSnapshot[] = [];
  if (configured) {
    for (const n of ['mtn', 'mtn_express', 'telecel', 'airteltigo']) {
      const s = await fetchProgress(c.env, n);
      if (s) feeds.push(s);
    }
  }
  const shown: Record<string, DeliveryEstimate | null> = {};
  for (const n of ['MTN', 'Telecel', 'AirtelTigo']) shown[n] = await deliveryEstimate(c.env, n).catch(() => null);
  return c.json({ configured, lead: await leadProvider(c.env), feeds, shown });
});

adminDataProvidersRouter.get('/orders/:orderId', READERS, async (c) => {
  const id = c.req.param('orderId') ?? '';
  if (!/^pjd_[a-f0-9]{8,40}$/.test(id)) throw new HTTPException(400, { message: 'Invalid order id.' });
  const order = await getOrder(c.env, id);
  if (!order) throw new HTTPException(404, { message: 'Order not found.' });
  const [attempts, events] = await Promise.all([
    listAttemptsForOrder(c.env, id),
    firestoreQuery(c.env, 'dataOrderEvents', [{ field: 'orderId', op: 'EQUAL', value: id }], { limit: 100 }),
  ]);
  return c.json({
    orderId: id,
    provider: order.provider ?? 'elitedata',
    routing: order.routing ?? null,
    attempts: attempts.map((a) => ({ ...a, providerName: DATA_PROVIDER_NAMES[a.provider] })),
    events: events.map((e) => e.data).sort((a, b) => String(a.at).localeCompare(String(b.at))),
  });
});
