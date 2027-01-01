import { emailSubrequestHits } from './subrequestAlerts';
import { reconcileUnknownRecords } from './reconciliation';
import { flushJobBatch, recordJobRun, startJobBatch } from './systemStatus';
import { refreshProviderBalances } from './providerBalance';
import { resumeStalledBatches } from './sms';
import { flushMetrics } from '../lib/monitor';
import { checkIncidents } from './monitoring';
import { dispatchDueCampaigns } from './campaigns';
import { firestoreQuery, MissingIndexError } from '../lib/firestore';

/** Short, readable job error for Settings → System and Monitoring. */
export function jobErrorSummary(err: unknown): string {
  if (err instanceof MissingIndexError) {
    return `Database index missing (${err.collection}). Fix: cd firebase && npx firebase deploy --only firestore:indexes`;
  }
  const m = err instanceof Error ? err.message : String(err);
  const firestore = m.match(/^Firestore \w+ failed \((\d+)\)/);
  if (firestore) return `Database error (HTTP ${firestore[1]}). ${m.replace(/\s+/g, ' ').slice(0, 160)}`;
  return m.replace(/\s+/g, ' ').slice(0, 300);
}
import type { Env } from '../types/env';

/**
 * Scheduled handler entry point. Cloudflare invokes this on each cron
 * expression configured in wrangler.toml. We route based on the expression.
 */
export { runReconciliation, runBalanceRefresh, runDispatcher, runDeliveryPoll, runPaymentExpiry };

export async function handleScheduled(
  controller: ScheduledController,
  env: Env,
): Promise<void> {
  const cron = controller.cron;

  console.log(`[cron] trigger fired: ${cron} at ${new Date().toISOString()}`);

  // Every 5 minutes (was every minute; the free Firestore quota is 50K reads a day).
  // '* * * * *' is still accepted so an older schedule keeps working during a deploy.
  if (cron === '*/5 * * * *' || cron === '* * * * *') {
    const minute = new Date(controller.scheduledTime || Date.now()).getUTCMinutes();
    if (cron === '* * * * *' && minute % 5 !== 0) return;
    await runFiveMinuteJobs(env, minute);
    return;
  }

  if (cron !== '*/5 * * * *' && cron !== '* * * * *') {
    const usage = await import('../lib/usage');
    await usage.getUsageMode(env).catch(() => null);
    if (usage.quotaExhaustedNow()) {
      console.log(`[cron] Firestore quota used up: skipped ${cron}`);
      return;
    }
  }

  if (cron === '*/15 * * * *') {
    if (!(await runUsageCheck(env))) return;
    startJobBatch();
    try {
      await runReconciliation(env);
      // Paid orders with the provider: ask for their status (only orders still in progress).
      await runDataOrderReconciliation(env);
      // One-off, read-only incident report (1 Jan 2027): runs once, then a KV flag stops it.
      await import('./incidentReport').then((m) => m.runIncidentReportOnce(env)).catch((err) => console.error('[incident] report failed:', err instanceof Error ? err.message : err));
    } finally {
      await flushJobBatch(env);
      await flushMetrics(env);
    }
    return;
  }

  if (cron === '0 4 * * *') {
    await runProviderRequestCleanup(env);
    await runMonitorEventCleanup(env);
    // Once a day: these read every data order and attempt of the last 30 days.
    await runProviderPerformance(env);
    try {
      const { emailLongVerificationWaits } = await import('./mtnVerification');
      const n = await emailLongVerificationWaits(env);
      if (n) console.log(`[cron] ${n} order(s) newly waiting for MTN verification past the alert age`);
    } catch (err) {
      console.error('[cron] verification-wait email failed:', jobErrorSummary(err));
    }
    return;
  }

  if (cron === '0 */6 * * *') {
    // Payment expiry first: it matters more, and the sync can't starve it.
    await runPaymentExpiry(env);
    await runDataBundleSync(env);
    return;
  }

  console.warn(`[cron] no handler for expression: ${cron}`);
}

/**
 * Every 5 minutes: the work that keeps payments and deliveries moving, then
 * one rotating job (12 slots an hour), each in its own run so one busy job
 * can't use up another's 50 outside requests.
 */
export async function runFiveMinuteJobs(env: Env, minute: number): Promise<void> {
  const { lowUsageMode } = await import('./usageGuard');
  const usage = await import('../lib/usage');
  // Quota used up: nothing can be read or written until the reset, so don't try.
  await usage.getUsageMode(env).catch(() => null);
  if (usage.quotaExhaustedNow()) {
    console.log(`[cron] Firestore quota used up until ${usage.quotaResetAt()}: skipped this run`);
    return;
  }
  const low = await lowUsageMode(env);
  startJobBatch();
  try {
    await fiveMinuteWork(env, minute, low);
  } finally {
    await flushJobBatch(env);
    await flushMetrics(env);
  }
}

/** Firestore usage (one read): the 70 % alert, low-usage mode on or off. Every 15 minutes. */
async function runUsageCheck(env: Env): Promise<boolean> {
  const { checkUsage } = await import('./usageGuard');
  const usage = await import('../lib/usage');
  try {
    await checkUsage(env);
  } catch (err) {
    if (usage.isQuotaExhausted(err)) {
      await usage.shareQuotaExhausted(env);
      console.error('[cron] Firestore quota used up: skipped this run');
      return false;
    }
    console.error('[cron] usage check failed:', jobErrorSummary(err));
  }
  return true;
}

async function fiveMinuteWork(env: Env, minute: number, low: boolean): Promise<void> {
  // Paid data orders first: they're waiting on a provider attempt.
  await runDataHandoffs(env);
  await runDispatcher(env);
  await runCheckerQueue(env);
  await runQuarterHourSlot(env, Math.floor(minute / 5) % 12, { low });
  // Every 10 minutes, after the slot's job: data orders waiting for MTN's approval.
  // It stops itself to keep the run at or under 35 requests (1 read when none wait).
  if (Math.floor(minute / 5) % 2 === 1) await runApprovalWaits(env);
  try {
    const { flushAdminOutbox } = await import('./adminNotify');
    await flushAdminOutbox(env);
  } catch (err) {
    console.error('[cron] admin alert queue failed:', jobErrorSummary(err));
  }
  try {
    const { processStrandedPaystackEvents } = await import('./paystackEvents');
    await processStrandedPaystackEvents(env);
  } catch (err) {
    console.error('[cron] stranded Paystack events failed:', jobErrorSummary(err));
  }
}

/**
 * The rest of the quarter-hourly work, one job per minute after the
 * quarter hour. Each cron firing is its own invocation with its own
 * subrequest allowance, so one busy job can no longer use up the allowance
 * and make every job after it fail (as happened when they all ran in the
 * quarter-hour invocation: from the provider sync on, every database call failed).
 */
export async function runQuarterHourSlot(env: Env, slot: number, opts: { low?: boolean } = {}): Promise<void> {
  // Low-usage mode (85 % of the free quota): skip the non-essential jobs.
  const skip = (what: string) => console.log(`[cron] low-usage mode: skipped ${what}`);
  switch (slot % 12) {
    // Data providers: one price/balance sync per run (oldest first): each provider about hourly.
    case 0: case 4: case 8:
      if (opts.low) skip('provider price sync'); else await runDataProviderSync(env);
      break;
    // SMS delivery checks: small batches; the 15-minute run checks more.
    case 1: case 5: case 9:
      await runDeliveryPoll(env, DELIVERY_POLL_BATCH, slot === 1);
      break;
    // Sender IDs, plus one data provider's balance (hourly each, even while paused or in low-usage mode: a balance read places no order).
    case 2: await runSenderIdRegistrations(env); await runDataBalanceCheck(env, 'ordermart'); break;
    case 10: await runSenderIdRegistrations(env); await runDataBalanceCheck(env, 'dataplug'); break;
    case 3:
      if (opts.low) skip('provider refund checks'); else await runProviderRefundChecks(env);
      break;
    case 6: await runBalanceRefresh(env); await runSupplierBalance(env); break;
    case 7: {
      await checkIncidents(env);
      // "Report a problem" complaints: provider answers, retries, the no-answer alert (1 read when none are open).
      try {
        const { runComplaintChecks } = await import('./complaints');
        const r = await runComplaintChecks(env);
        if (r.open) console.log(`[cron] complaints: open=${r.open} checked=${r.checked} alerted=${r.alerted}`);
      } catch (err) {
        console.error('[cron] complaint checks failed:', jobErrorSummary(err));
      }
      // Orders marked delivered on the customer's word: ask the provider until it confirms (or alert on a failure).
      try {
        const { checkManualDeliveries } = await import('./dataOrders');
        const n = await checkManualDeliveries(env);
        if (n) console.log(`[cron] checked ${n} manually delivered order(s) with the provider`);
      } catch (err) {
        console.error('[cron] manual delivery check failed:', jobErrorSummary(err));
      }
      break;
    }
    // Provider statistics (smart routing) now run once a day at 04:00: they read every order of the last 30 days.
    case 11: {
      // Held data orders, hourly: retry ones whose provider is back, refund ones past the hold window.
      try {
        const { processHeldOrders } = await import('./dataOrders');
        const h = await processHeldOrders(env);
        if (h.held || h.retried || h.refunded) console.log(`[cron] held orders: held=${h.held} retried=${h.retried} delivered=${h.delivered} refunded=${h.refunded}`);
      } catch (err) {
        console.error('[cron] held orders failed:', jobErrorSummary(err));
      }
      try {
        // "Sent for MTN verification" texts that couldn't go out at the time (1 read when none).
        const { sendPendingVerifySms } = await import('./mtnVerification');
        const n = await sendPendingVerifySms(env);
        if (n) console.log(`[cron] sent ${n} MTN verification text(s)`);
      } catch (err) {
        console.error('[cron] verification texts failed:', jobErrorSummary(err));
      }
      await emailSubrequestHits(env).catch((err) => console.error('[cron] request-limit alert email failed:', jobErrorSummary(err), err));
      break;
    }
  }
}

/** One data provider's wallet balance and its low-balance alert. Skipped without an API key. */
async function runDataBalanceCheck(env: Env, id: 'ordermart' | 'dataplug'): Promise<void> {
  try {
    const { DATA_PROVIDERS } = await import('../providers/data');
    if (!DATA_PROVIDERS[id].configured(env)) return;
    const { refreshProviderBalance } = await import('./dataRouting');
    const bal = await refreshProviderBalance(env, id, { readOnlyWhilePaused: true, trigger: 'cron:balance' });
    if (bal !== null) console.log(`[cron] ${id} balance: GH₵${bal.toFixed(2)}`);
  } catch (err) {
    console.error(`[cron] ${id} balance check failed:`, jobErrorSummary(err));
  }
}

/** Data orders waiting for MTN's approval: recheck, send once approved, refund after the window. 1 read when none wait. */
async function runApprovalWaits(env: Env): Promise<void> {
  try {
    const { processApprovalWaits } = await import('./dataOrders');
    const r = await processApprovalWaits(env);
    if (r.waiting) console.log(`[cron] approval waits: waiting=${r.waiting} checked=${r.checked} sent=${r.sent} refunded=${r.refunded}`);
  } catch (err) {
    console.error('[cron] approval waits failed:', jobErrorSummary(err));
  }
}

/** Records checked per run. The check also stops cleanly at the per-run request limit. */
const DELIVERY_POLL_BATCH = 8;

/**
 * Every minute: continue SMS deliveries whose background worker stopped,
 * and send scheduled campaigns that are due.
 *
 * Read cost when idle: `dispatchDueCampaigns` filters `nextRunAt` server-side
 * (0 reads when nothing is due). `resumeStalledBatches` should do the same —
 * see note below.
 */
async function runDispatcher(env: Env): Promise<void> {
  const started = Date.now();
  try {
    const { resumed } = await resumeStalledBatches(env);
    const { dispatched, failed } = await dispatchDueCampaigns(env);
    await recordJobRun(env, 'dispatcher', {
      lastRunAt: new Date().toISOString(),
      ok: failed === 0,
      summary: `resumedBatches=${resumed} campaignsSent=${dispatched} campaignsFailed=${failed}`,
      durationMs: Date.now() - started,
    });
  } catch (err) {
    console.error('[cron] dispatcher failed:', jobErrorSummary(err), err);
    await recordJobRun(env, 'dispatcher', { lastRunAt: new Date().toISOString(), ok: false, summary: jobErrorSummary(err), durationMs: Date.now() - started });
  }
}

/** Paid results checkers still to buy: retry, continue, or refund at the end of the hold. */
async function runCheckerQueue(env: Env): Promise<void> {
  const started = Date.now();
  try {
    const { processCheckerQueue } = await import('./checkerOrders');
    const r = await processCheckerQueue(env);
    await recordJobRun(env, 'checkerOrders', { lastRunAt: new Date().toISOString(), ok: true, summary: `checked=${r.checked} delivered=${r.delivered} refunded=${r.refunded} review=${r.review}`, durationMs: Date.now() - started });
  } catch (err) {
    console.error('[cron] checker queue failed:', jobErrorSummary(err));
    await recordJobRun(env, 'checkerOrders', { lastRunAt: new Date().toISOString(), ok: false, summary: jobErrorSummary(err), durationMs: Date.now() - started });
  }
}

/** iDataGH wallet balance (and the low-balance alert), every 15 minutes. */
async function runSupplierBalance(env: Env): Promise<void> {
  try {
    const { refreshSupplierBalance } = await import('./vasSupplier');
    await refreshSupplierBalance(env, 'cron');
  } catch (err) {
    console.error('[cron] iDataGH balance failed:', jobErrorSummary(err));
  }
}

async function runBalanceRefresh(env: Env): Promise<void> {
  const started = Date.now();
  try {
    const summary = await refreshProviderBalances(env);
    await recordJobRun(env, 'balanceRefresh', { lastRunAt: new Date().toISOString(), ok: true, summary, durationMs: Date.now() - started });
  } catch (err) {
    console.error('[cron] balance refresh failed:', jobErrorSummary(err), err);
    await recordJobRun(env, 'balanceRefresh', { lastRunAt: new Date().toISOString(), ok: false, summary: jobErrorSummary(err), durationMs: Date.now() - started });
  }
}

async function runReconciliation(env: Env): Promise<void> {
  const started = Date.now();
  try {
    const result = await reconcileUnknownRecords(env, {
      olderThanMinutes: 30,
      limit: 200,
      dryRun: false,
    });

    const summary = `scanned=${result.scanned} confirmed=${result.confirmed} released=${result.released} keptUnknown=${result.keptUnknown} errors=${result.errors}`;
    console.log(`[cron] reconciliation: ${summary}`);
    await recordJobRun(env, 'reconciliation', { lastRunAt: new Date().toISOString(), ok: result.errors === 0, summary, durationMs: Date.now() - started });
  } catch (err) {
    console.error('[cron] reconciliation failed:', jobErrorSummary(err), err);
    await recordJobRun(env, 'reconciliation', { lastRunAt: new Date().toISOString(), ok: false, summary: jobErrorSummary(err), durationMs: Date.now() - started });
  }
}

async function runProviderRequestCleanup(env: Env): Promise<void> {
  try {
    const { firestoreListDocs, firestoreBatchWrite } = await import(
      '../lib/firestore'
    );
    // Deleted in one batched write: one delete each used up the run's 50 requests.
    const toDelete: string[] = [];

    const { docs } = await firestoreListDocs(env, 'providerRequests', {
      pageSize: 500,
    });

    const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
    let deleted = 0;
    let skipped = 0;

    for (const doc of docs) {
      const expiresAt = doc.data.expiresAt;
      if (typeof expiresAt === 'string') {
        if (new Date(expiresAt).getTime() < Date.now()) {
          toDelete.push(doc.id);
          deleted += 1;
        } else {
          skipped += 1;
        }
        continue;
      }

      // Older docs without expiresAt — fall back to createdAt.
      const createdAt = doc.data.createdAt;
      if (
        typeof createdAt === 'string' &&
        new Date(createdAt).getTime() < cutoff
      ) {
        toDelete.push(doc.id);
        deleted += 1;
      } else {
        skipped += 1;
      }
    }

    await firestoreBatchWrite(env, toDelete.map((id) => ({ deletePath: `providerRequests/${id}` })));
    console.log(
      `[cron] provider cleanup: deleted=${deleted} skipped=${skipped}`,
    );
    await recordJobRun(env, 'providerCleanup', { lastRunAt: new Date().toISOString(), ok: true, summary: `deleted=${deleted} skipped=${skipped}`, durationMs: 0 });
  } catch (err) {
    console.error('[cron] provider cleanup failed:', jobErrorSummary(err), err);
    await recordJobRun(env, 'providerCleanup', { lastRunAt: new Date().toISOString(), ok: false, summary: jobErrorSummary(err), durationMs: 0 });
  }
}

/**
 * Purge `monitorEvents` older than 7 days.
 *
 * Replaces Firestore TTL, which is a Blaze-plan-only feature. Deletes
 * count against the Spark free tier's 20,000/day budget; typical event
 * volume is a few hundred per week, so this uses well under 5% of it.
 *
 * Note: Firestore REST has no delete-by-query. We page the oldest docs,
 * delete up to 500, and stop. Runs daily, so backlog drains over days
 * if the event rate ever exceeds 500/day.
 *
 * Single-field range + order on `createdAt` uses Firestore's automatic
 * single-field index — no composite index required.
 *
 * Deliberately NOT recorded in `recordJobRun` — that store is for jobs
 * the admin Monitoring page surfaces, and this one is invisible.
 */
async function runMonitorEventCleanup(env: Env): Promise<void> {
  try {
    const cutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const docs = await firestoreQuery(
      env,
      'monitorEvents',
      [{ field: 'createdAt', op: 'LESS_THAN', value: cutoff }],
      {
        orderBy: { field: 'createdAt', direction: 'ASCENDING' },
        limit: 500,
      },
    );

    const { firestoreBatchWrite } = await import('../lib/firestore');
    await firestoreBatchWrite(env, docs.map((d) => ({ deletePath: `monitorEvents/${d.id}` })));
    const deleted = docs.length;
    // Unmatched SMS delivery reports are kept 30 days.
    const orphans = await firestoreQuery(env, 'smsOrphanReports', [{ field: 'expireAt', op: 'LESS_THAN', value: new Date().toISOString() }], { limit: 300 });
    await firestoreBatchWrite(env, orphans.map((d) => ({ deletePath: `smsOrphanReports/${d.id}` })));

    console.log(`[cron] monitor event cleanup: deleted=${deleted}`);
  } catch (err) {
    console.error('[cron] monitor event cleanup failed:', jobErrorSummary(err), err);
  }
}

/**
 * Every 6 hours: pull the current bundle catalog from EliteData.
 *
 * Idempotent. New bundles default to hidden (admin curates);
 * existing bundles keep their `availableToCustomers` flag; bundles
 * EliteData no longer offers are marked inactive.
 *
 * Read cost: one provider HTTP call + a `dataBundles` query. The
 * collection is small (dozens of docs), so the Firestore reads are
 * negligible against the free-tier budget.
 */
async function runDataBundleSync(env: Env): Promise<void> {
  const started = Date.now();
  try {
    const { syncBundlesFromProvider } = await import('./dataService');
    const summary = await syncBundlesFromProvider(env);
    console.log(
      `[cron] data bundle sync: total=${summary.total} created=${summary.created} updated=${summary.updated} deactivated=${summary.deactivated}`,
    );
    await recordJobRun(env, 'dataBundleSync', {
      lastRunAt: new Date().toISOString(),
      ok: true,
      summary: `total=${summary.total} created=${summary.created} updated=${summary.updated}`,
      durationMs: Date.now() - started,
    });
  } catch (err) {
    console.error('[cron] data bundle sync failed:', jobErrorSummary(err), err);
    await recordJobRun(env, 'dataBundleSync', {
      lastRunAt: new Date().toISOString(),
      ok: false,
      summary: jobErrorSummary(err),
      durationMs: Date.now() - started,
    });
  }
}
/**
 * Every 15 minutes: ask the data provider about orders still processing.
 * Reads: one indexed query (0 docs when nothing is pending).
 */
/**
 * Every 6 hours: top-ups still pending after 24 hours are re-checked with
 * Paystack — credited if paid, otherwise closed as expired.
 */
async function runPaymentExpiry(env: Env): Promise<void> {
  const started = Date.now();
  try {
    const { expireStalePayments } = await import('./payments');
    const r = await expireStalePayments(env);
    await recordJobRun(env, 'paymentExpiry', {
      lastRunAt: new Date().toISOString(),
      ok: r.errors === 0,
      summary: `checked=${r.checked} credited=${r.credited} expired=${r.expired} failed=${r.failed} errors=${r.errors}`,
      durationMs: Date.now() - started,
    });
  } catch (err) {
    console.error('[cron] payment expiry failed:', jobErrorSummary(err), err);
    await recordJobRun(env, 'paymentExpiry', { lastRunAt: new Date().toISOString(), ok: false, summary: jobErrorSummary(err), durationMs: Date.now() - started });
  }
}

/** Every 30 min: settle messages that never got a delivery receipt. */
async function runDeliveryPoll(env: Env, limit = DELIVERY_POLL_BATCH, heartbeat = true): Promise<void> {
  const started = Date.now();
  try {
    const { pollPendingDeliveries } = await import('./deliveryPoll');
    const r = await pollPendingDeliveries(env, limit);
    // Small batches run most minutes: record the heartbeat when it did work or on its quarter-hour slot.
    if (!heartbeat && r.polled === 0) return;
    await recordJobRun(env, 'deliveryPoll', {
      lastRunAt: new Date().toISOString(),
      ok: true,
      summary: `polled=${r.polled} settled=${r.updated} stillPending=${r.stillPending} unknownToProvider=${r.unknownToProvider}`,
      durationMs: Date.now() - started,
    });
  } catch (err) {
    console.error('[cron] delivery poll failed:', jobErrorSummary(err), err);
    await recordJobRun(env, 'deliveryPoll', { lastRunAt: new Date().toISOString(), ok: false, summary: jobErrorSummary(err), durationMs: Date.now() - started });
  }
}

/** Every 15 min: follow Sender ID reviews at the SMS provider. */
async function runSenderIdRegistrations(env: Env): Promise<void> {
  const started = Date.now();
  try {
    const { refreshProviderRegistrations } = await import('./senderIds');
    const r = await refreshProviderRegistrations(env);
    await recordJobRun(env, 'senderIdRegistrations', {
      lastRunAt: new Date().toISOString(),
      ok: true,
      summary: `checked=${r.checked} approved=${r.approved} rejected=${r.rejected}`,
      durationMs: Date.now() - started,
    });
  } catch (err) {
    console.error('[cron] sender ID registrations failed:', jobErrorSummary(err), err);
    await recordJobRun(env, 'senderIdRegistrations', { lastRunAt: new Date().toISOString(), ok: false, summary: jobErrorSummary(err), durationMs: Date.now() - started });
  }
}

/**
 * Every 15 min: refresh OrderMart / DataPlug price lists and balances when
 * due, and chase failed provider orders they haven't refunded to us.
 */
async function runDataProviderSync(env: Env): Promise<void> {
  const started = Date.now();
  try {
    const { syncProviderPrices } = await import('./dataRouting');
    const sync = await syncProviderPrices(env, { maxProviders: 1, skipPriceAlerts: true });
    await recordJobRun(env, 'dataProviders', {
      lastRunAt: new Date().toISOString(),
      ok: !Object.values(sync).some((v) => v.startsWith('error')),
      summary: Object.entries(sync).map(([k, v]) => `${k}: ${v}`).join(' · ').slice(0, 300),
      durationMs: Date.now() - started,
    });
  } catch (err) {
    console.error('[cron] data provider sync failed:', jobErrorSummary(err), err);
    await recordJobRun(env, 'dataProviders', { lastRunAt: new Date().toISOString(), ok: false, summary: jobErrorSummary(err), durationMs: Date.now() - started });
  }
}

/** Every 15 min: chase failed provider orders not yet refunded to us, and price alerts. */
async function runProviderRefundChecks(env: Env): Promise<void> {
  try {
    const { checkProviderRefundsDue, checkPriceAlerts } = await import('./dataRouting');
    const due = await checkProviderRefundsDue(env);
    if (due.due) console.log(`[cron] provider refunds: due=${due.due} overdue=${due.overdue} settled=${due.settled}`);
    await checkPriceAlerts(env).catch((err) => console.error('[cron] price alerts failed:', jobErrorSummary(err)));
  } catch (err) {
    console.error('[cron] provider refund checks failed:', jobErrorSummary(err), err);
  }
}

/** Every 15 min: delivery records and actual charges used by smart routing. */
async function runProviderPerformance(env: Env): Promise<void> {
  const { refreshProviderPerformance, refreshObservedCharges } = await import('./routingPerformance');
  await refreshProviderPerformance(env).catch((err) => console.error('[cron] provider performance failed:', jobErrorSummary(err), err));
  await refreshObservedCharges(env).catch((err) => console.error('[cron] observed charges failed:', jobErrorSummary(err), err));
}

/** Orders a run handed over before trying the next provider (request limit). */
async function runDataHandoffs(env: Env): Promise<void> {
  try {
    const { continueHandedOffOrders } = await import('./dataOrders');
    const r = await continueHandedOffOrders(env);
    if (r.continued > 0) console.log(`[cron] continued ${r.continued} handed-over data order(s)`);
  } catch (err) {
    console.error('[cron] data order hand-over failed:', jobErrorSummary(err), err);
  }
}

async function runDataOrderReconciliation(env: Env): Promise<void> {
  const started = Date.now();
  try {
    const { reconcileDataOrders } = await import('./dataOrders');
    const r = await reconcileDataOrders(env);
    const h = { held: 0, retried: 0, delivered: 0, refunded: 0 };
    await recordJobRun(env, 'dataOrders', {
      lastRunAt: new Date().toISOString(),
      ok: true,
      summary: `checked=${r.checked} delivered=${r.delivered + h.delivered} onHold=${h.held} retried=${h.retried} refundedAfterHold=${h.refunded}`,
      durationMs: Date.now() - started,
    });
  } catch (err) {
    console.error('[cron] data order reconciliation failed:', jobErrorSummary(err), err);
    await recordJobRun(env, 'dataOrders', { lastRunAt: new Date().toISOString(), ok: false, summary: jobErrorSummary(err), durationMs: Date.now() - started });
  }
}
