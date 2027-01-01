import { getSubrequestStatus } from './subrequestAlerts';
import { getSmsContentStatus, AUTO_SMS_LABELS } from './autoSms';
import { getPromoLossStatus } from './promotions';
import { DATA_PROVIDER_NAMES, eidsToConfirm } from '@profjero/shared';
import { listProviderRefundsDue } from './dataRouting';
import { listRefundsNeedingAction } from '../repositories/dataOrders';
import { detectIncidents } from './monitoring';
import type { AdminAlert } from '@profjero/shared';
import { firestoreQuery } from '../lib/firestore';
import { listLongVerificationWaits } from './mtnVerification';
import { lowUsageMode } from '../lib/usage';
import { sharedMemo } from '../lib/sharedCache';
import { getUsageSummary } from './usageGuard';
import { listPendingAssignments, listSenderIds } from '../repositories/senderIds';
import { listAllWallets } from '../repositories/wallets';
import { listProjects } from '../repositories/projects';
import { listProviderRecords } from '../repositories/providers';
import { getSettings } from './settings';
import { getJobRuns } from './systemStatus';
import { getEmailHealth } from './mailer';
import { getProviderGuardState } from './dataProviderGuard';
import { getSupplierState } from './vasSupplier';
import type { Env } from '../types/env';

/**
 * The admin bell. Alerts are computed from live data on each request
 * rather than stored, so they can't go stale or disagree with the pages
 * they link to: an alert disappears as soon as its cause is fixed.
 * "Unread" compares the newest underlying event with the admin's
 * alertsSeenAt.
 */
/**
 * The bell is polled by every open admin tab and each computation reads
 * several whole collections, so the result is shared for 30 s per isolate
 * (only "unread" depends on the admin, and it is applied after).
 */
const ALERTS_TTL_MS = 30_000;
let alertsCache: { at: number; alerts: Array<Omit<AdminAlert, 'unread'>> } | null = null;

/** For tests and after actions that clear an alert. */
export function resetAlertsCache(): void {
  alertsCache = null;
  sharedDropped = Date.now();
}

/** For tests: forget this server's copy only (as on another server), keeping the shared one. */
export function resetAlertsMemoryForTests(): void {
  alertsCache = null;
  alertsBuiltAt = 0;
}

/**
 * Read state is per admin: `reads` maps an alert id to the newest event the
 * admin had seen when they marked it read. If the problem gets worse (a newer
 * event), it shows as unread again. `seenAt` is the older "seen everything
 * up to" time, used when an alert has no entry of its own.
 */
export async function computeAlerts(env: Env, seenAt: string | null, reads: Record<string, string> = {}): Promise<AdminAlert[]> {
  if (!alertsCache || Date.now() - alertsCache.at > ALERTS_TTL_MS) {
    alertsCache = await sharedAlerts(env);
  }
  const rank = { error: 0, warning: 1, info: 2 } as const;
  return alertsCache.alerts
    .map((a) => {
      const readUpTo = reads[a.id] ?? seenAt;
      // A value of "unread" means the admin marked it unread on purpose.
      const unread = reads[a.id] === 'unread' || !readUpTo || a.latestAt > readUpTo;
      return { ...a, unread, ongoing: a.severity === 'error' };
    })
    .sort((a, b) => rank[a.severity] - rank[b.severity] || b.latestAt.localeCompare(a.latestAt));
}

/** The bell's alerts with the time they were worked out (for the HQ summary: no read state). */
export async function getAlertsSnapshot(env: Env, maxAgeMs = 60 * 60_000): Promise<{ at: string; alerts: Array<Omit<AdminAlert, 'unread'>> }> {
  // The bell's shared copy is good enough for a summary while under an hour old.
  if (alertsCache && alertsBuiltAt && Date.now() - alertsBuiltAt < maxAgeMs) {
    return { at: new Date(alertsBuiltAt).toISOString(), alerts: alertsCache.alerts };
  }
  try {
    const hit = env.CACHE ? ((await env.CACHE.get(SHARED_KEY, 'json')) as { at: number; alerts: Array<Omit<AdminAlert, 'unread'>> } | null) : null;
    if (hit && Date.now() - hit.at < maxAgeMs && !(sharedDropped && hit.at <= sharedDropped)) {
      return { at: new Date(hit.at).toISOString(), alerts: hit.alerts };
    }
  } catch (err) {
    console.error('[alerts] shared cache read failed:', err);
  }
  if (!alertsCache || Date.now() - alertsCache.at > ALERTS_TTL_MS) {
    alertsCache = await sharedAlerts(env);
  }
  return { at: new Date(alertsBuiltAt || alertsCache.at).toISOString(), alerts: alertsCache.alerts };
}

/**
 * The last saved copy of the bell's alerts (this server's memory, else the
 * shared KV copy), at most an hour old, without ever building it. null when
 * there is none. Used where building them would cost too many requests.
 */
export async function getSavedAlerts(env: Env, maxAgeMs = 60 * 60_000): Promise<{ at: string; alerts: Array<Omit<AdminAlert, 'unread'>> } | null> {
  const builtAt = alertsBuiltAt || alertsCache?.at || 0;
  // resetAlertsCache clears this copy itself, so it needs no drop check.
  if (alertsCache && builtAt && Date.now() - builtAt < maxAgeMs) {
    return { at: new Date(builtAt).toISOString(), alerts: alertsCache.alerts };
  }
  try {
    const hit = env.CACHE ? ((await env.CACHE.get(SHARED_KEY, 'json')) as { at: number; alerts: Array<Omit<AdminAlert, 'unread'>> } | null) : null;
    if (hit && Date.now() - hit.at < maxAgeMs && !(sharedDropped && hit.at <= sharedDropped)) {
      return { at: new Date(hit.at).toISOString(), alerts: hit.alerts };
    }
  } catch (err) {
    console.error('[alerts] shared cache read failed:', err);
  }
  return null;
}

/**
 * Building the bell reads several whole collections (wallets, projects,
 * payments), so one copy is shared by every server through KV for 10 minutes
 * (15 in low-usage mode; at most ~150 KV writes a day). Admin actions that clear an alert call
 * resetAlertsCache, which also drops the shared copy.
 */
const SHARED_KEY = 'alerts:v1';
async function sharedAlerts(env: Env): Promise<{ at: number; alerts: Array<Omit<AdminAlert, 'unread'>> }> {
  const maxAge = ((await lowUsageMode(env).catch(() => false)) ? 15 : 10) * 60_000;
  try {
    const hit = env.CACHE ? ((await env.CACHE.get(SHARED_KEY, 'json')) as { at: number; alerts: Array<Omit<AdminAlert, 'unread'>> } | null) : null;
    if (hit && Date.now() - hit.at < maxAge && !(sharedDropped && hit.at <= sharedDropped)) { alertsBuiltAt = hit.at; return { at: Date.now(), alerts: hit.alerts }; }
  } catch (err) {
    console.error('[alerts] shared cache read failed:', err);
  }
  const fresh = { at: Date.now(), alerts: await buildAlerts(env) };
  alertsBuiltAt = fresh.at;
  try {
    await env.CACHE?.put(SHARED_KEY, JSON.stringify(fresh), { expirationTtl: 3600 });
  } catch (err) {
    console.error('[alerts] shared cache write failed:', err);
  }
  return fresh;
}
/** Set when this server dropped the cache: a shared copy older than this is ignored here. */
let sharedDropped = 0;
/** When the alerts in use were worked out (a shared copy keeps its own time). */
let alertsBuiltAt = 0;

/**
 * The inputs that read whole collections (every wallet and project, every
 * failed payment, the week's sign-ups) change slowly: built at most every
 * 30 minutes and shared by all servers.
 */
async function slowAlertInputs(env: Env, weekAgo: string) {
  return sharedMemo(env, 'alerts:slow', 30 * 60_000, async () => {
    const [wallets, projects, failed, customers] = await Promise.all([
      listAllWallets(env),
      listProjects(env, {}),
      firestoreQuery(env, 'payments', [{ field: 'status', op: 'EQUAL', value: 'failed' }]),
      firestoreQuery(env, 'customers', [{ field: 'createdAt', op: 'GREATER_THAN_OR_EQUAL', value: weekAgo }]),
    ]);
    return {
      names: Object.fromEntries(projects.map((p) => [p.id, p.name])) as Record<string, string>,
      lowWallets: wallets
        .filter((w) => w.lowBalanceThreshold !== null && w.availableUnits < w.lowBalanceThreshold)
        .map((w) => ({ projectId: w.projectId, availableUnits: w.availableUnits, updatedAt: w.updatedAt })),
      failedPayments: failed.filter((d) => String(d.data.createdAt) >= weekAgo).map((d) => ({ createdAt: String(d.data.createdAt) })),
      newCustomers: customers.map((d) => ({ name: String(d.data.organisationName ?? d.data.email), createdAt: String(d.data.createdAt) })),
    };
  });
}

async function buildAlerts(env: Env): Promise<Array<Omit<AdminAlert, 'unread'>>> {
  const weekAgo = new Date(Date.now() - 7 * 86400_000).toISOString();
  const [settings, pendingAssign, pendingValues, slow, providers, unknownRecords, jobs, reviewOrders, heldOrders, emailHealth, pendingPayments, dataGuard, failedRefunds] =
    await Promise.all([
      getSettings(env),
      listPendingAssignments(env),
      listSenderIds(env, 'pending'),
      slowAlertInputs(env, weekAgo),
      listProviderRecords(env),
      firestoreQuery(env, 'smsRecords', [{ field: 'status', op: 'EQUAL', value: 'unknown' }]),
      getJobRuns(env),
      firestoreQuery(env, 'dataOrders', [{ field: 'needsReview', op: 'EQUAL', value: true }], { limit: 50 }),
      firestoreQuery(env, 'dataOrders', [{ field: 'orderStatus', op: 'EQUAL', value: 'on_hold' }], { limit: 50 }),
      getEmailHealth(env),
      firestoreQuery(env, 'payments', [{ field: 'status', op: 'EQUAL', value: 'pending' }]),
      getProviderGuardState(env),
      listRefundsNeedingAction(env, 50),
    ]);
  const [otherGuards, providerRefundsDue, longWaits, complaints] = await Promise.all([
    Promise.all((['ordermart', 'dataplug'] as const).map(async (id) => ({ id, g: await getProviderGuardState(env, id) }))),
    listProviderRefundsDue(env).catch(() => []),
    listLongVerificationWaits(env, settings.dataRouting.verificationAlertDays ?? 14).catch(() => []),
    import('./complaints').then((m) => m.complaintAlertCounts(env, settings.dataRouting.complaintAlertHours ?? 48)).catch(() => null),
  ]);
  // Results checkers: paid but not delivered, needing a person, failed refunds; the supplier's state.
  const [checkersHeld, checkersReview, supplier, checkersSmsFailed] = await Promise.all([
    firestoreQuery(env, 'checkerOrders', [{ field: 'orderStatus', op: 'EQUAL', value: 'on_hold' }], { limit: 50 }).catch(() => []),
    firestoreQuery(env, 'checkerOrders', [{ field: 'orderStatus', op: 'EQUAL', value: 'needs_attention' }], { limit: 50 }).catch(() => []),
    getSupplierState(env).catch(() => null),
    firestoreQuery(env, 'checkerOrders', [{ field: 'smsFailed', op: 'EQUAL', value: true }], { limit: 50 }).catch(() => []),
  ]);

  const names = new Map(Object.entries(slow.names));
  const alerts: Array<Omit<AdminAlert, 'unread'>> = [];
  const newest = (dates: string[]) => dates.reduce((a, b) => (b > a ? b : a), '');
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

  // Sender ID requests awaiting a decision (value-level or assignment-level).
  const requests = new Map<string, string>();
  for (const a of pendingAssign) requests.set(`${a.projectId}:${a.senderId}`, a.requestedAt);
  for (const v of pendingValues) {
    if (v.requestedByProjectId) requests.set(`${v.requestedByProjectId}:${v.value}`, v.requestedAt);
  }
  if (requests.size > 0) {
    const sample = [...requests.keys()].slice(0, 3).map((k) => {
      const [pid, value] = k.split(':');
      return `${value} (${names.get(pid) ?? 'unknown'})`;
    });
    alerts.push({
      id: 'sender_id_requests',
      type: 'sender_id_requests',
      severity: 'warning',
      title: `${plural(requests.size, 'Sender ID request')} held for review`,
      body: `${sample.join(', ')}${requests.size > 3 ? '…' : ''}. The automatic check held these back — review and approve or reject.`,
      link: '/sender-ids',
      count: requests.size,
      latestAt: newest([...requests.values()]),
    });
  }

  const low = slow.lowWallets;
  if (low.length > 0) {
    alerts.push({
      id: 'low_balance_wallets',
      type: 'low_balance_wallets',
      severity: 'warning',
      title: `${plural(low.length, 'project')} below low-balance threshold`,
      body: low.slice(0, 3).map((w) => `${names.get(w.projectId) ?? w.projectId}: ${w.availableUnits.toLocaleString('en-US')} units`).join(', '),
      link: '/wallets',
      count: low.length,
      latestAt: newest(low.map((w) => w.updatedAt)),
    });
  }

  for (const p of providers) {
    if (p.status === 'error') {
      alerts.push({
        id: `provider_error_${p.id}`,
        type: 'provider_error',
        severity: 'error',
        title: `Provider ${p.id} is in an error state`,
        body: 'Check its recent requests and credentials.',
        link: `/providers/${p.id}`,
        count: 1,
        latestAt: p.updatedAt,
      });
    }
    const limit = settings.notifications.providerLowBalanceCredits;
    if (limit !== null && p.credits !== null && p.credits < limit) {
      alerts.push({
        id: `provider_balance_${p.id}`,
        type: 'provider_balance',
        severity: 'error',
        title: `Provider ${p.id} credits are low`,
        body: `${p.credits.toLocaleString('en-US')} credits left (alert level ${limit.toLocaleString('en-US')}). Top up with the provider to avoid failed sends.`,
        link: `/providers/${p.id}`,
        count: 1,
        latestAt: p.balanceCheckedAt ?? p.updatedAt,
      });
    }
  }

  const recentFailed = slow.failedPayments;
  if (recentFailed.length > 0) {
    alerts.push({
      id: 'failed_payments',
      type: 'failed_payments',
      severity: 'warning',
      title: `${plural(recentFailed.length, 'failed payment')} in the last 7 days`,
      body: 'Review whether customers need help completing payment.',
      link: '/payments',
      count: recentFailed.length,
      latestAt: newest(recentFailed.map((d) => d.createdAt)),
    });
  }

  // Data provider requests stopped by the circuit breaker (or by hand).
  // A customer is owed money the gateway would not pay back: stays until refunded or marked refunded.
  if (failedRefunds.length > 0) {
    const total = failedRefunds.reduce((n, o) => n + (o.amountPesewas ?? Math.round(o.sellPriceGhs * 100)), 0) / 100;
    const first = failedRefunds[0];
    alerts.push({
      id: 'data_refunds_failed',
      type: 'data_refunds_failed',
      severity: 'error',
      title: `${plural(failedRefunds.length, 'refund')} need${failedRefunds.length === 1 ? 's' : ''} action (GH₵${total.toFixed(2)})`,
      body: `The payment gateway refused ${failedRefunds.length === 1 ? 'a refund' : 'these refunds'}${first.refundError ? ` ("${first.refundError}")` : ''}. Refund again once the gateway balance covers it, or mark refunded if you paid the customer another way.`,
      link: '/providers/data/orders?filter=refunds',
      count: failedRefunds.length,
      latestAt: newest(failedRefunds.map((o) => o.updatedAt)),
    });
  }

  // "Report a problem" complaints needing our team, or with no answer for too long.
  if (complaints && (complaints.needsTeam > 0 || complaints.overdue > 0)) {
    const n = Math.max(complaints.needsTeam, complaints.overdue);
    const parts = [
      complaints.needsTeam ? `${plural(complaints.needsTeam, 'complaint')} to handle (no provider API, or the customer replied)` : null,
      complaints.overdue ? `${plural(complaints.overdue, 'complaint')} with no answer for ${settings.dataRouting.complaintAlertHours ?? 48} hours` : null,
    ].filter(Boolean);
    alerts.push({
      id: 'data_complaints',
      type: 'data_complaints',
      severity: complaints.overdue ? 'error' : 'warning',
      title: `${plural(n, 'customer complaint')} need${n === 1 ? 's' : ''} attention`,
      body: `${parts.join('; ')}. Open Data orders → Complaints.`,
      link: '/providers/data/complaints',
      count: n,
      latestAt: complaints.latestAt ?? new Date().toISOString(),
    });
  }

  if (dataGuard.open) {
    alerts.push({
      id: 'data_provider_paused',
      type: 'data_provider_paused',
      severity: 'error',
      title: settings.dataRouting.mode === 'legacy' ? 'Data provider requests are stopped' : 'EliteDataGH requests are stopped',
      body: settings.dataRouting.mode === 'legacy'
        ? `${dataGuard.openReason ?? 'Stopped.'} New data purchases are paused and nothing is sent to the provider. Fix the provider problem, then click "Resume provider" in Data Orders.`
        : `${dataGuard.openReason ?? 'Stopped.'} Nothing is sent to EliteDataGH; orders go to the other enabled providers. Fix the problem, then click Resume on its card in Data providers.`,
      link: settings.dataRouting.mode === 'legacy' ? '/providers/data/orders' : '/providers/data',
      count: 1,
      latestAt: dataGuard.openedAt ?? new Date().toISOString(),
    });
  }

  // Marked delivered on the customer's word, then the provider reported a failure or refund.
  const disputed = await firestoreQuery(env, 'dataOrders', [{ field: 'deliveryDisputeOpen', op: 'EQUAL', value: true }], { limit: 20 }).catch(() => []);
  if (disputed.length) {
    alerts.push({
      id: 'data_delivery_disputed',
      type: 'data_delivery_disputed',
      severity: 'error',
      title: `${disputed.length} order${disputed.length === 1 ? '' : 's'} marked delivered, but the provider reports failure`,
      body: 'These were marked delivered on the customer\'s word. The provider now reports a failure or refund. Check with the customer; refund from the payment gateway if the bundle didn\'t arrive, then click "Checked" on the order.',
      link: '/providers/data/orders?filter=disputed',
      count: disputed.length,
      latestAt: disputed.map((d) => String((d.data.manualDeliveryDisputed as { at?: string } | null)?.at ?? '')).sort().at(-1) || new Date().toISOString(),
    });
  }

  // OrderMart / DataPlug: circuit open, wallet low.
  for (const { id, g } of [...otherGuards, { id: 'elitedata' as const, g: dataGuard }]) {
    if (!settings.dataRouting.providers[id].enabled && !(id === 'elitedata' && settings.dataRouting.mode === 'legacy')) continue;
    const name = DATA_PROVIDER_NAMES[id];
    if (g.open && id !== 'elitedata') {
      alerts.push({
        id: `data_provider_paused_${id}`,
        type: 'data_provider_paused',
        severity: 'error',
        title: `${name} requests are stopped`,
        body: `${g.openReason ?? 'Stopped.'} Orders go to the other enabled providers. Fix the problem, then click Resume in Data providers.`,
        link: '/providers/data',
        count: 1,
        latestAt: g.openedAt ?? new Date().toISOString(),
      });
    }
    const low = settings.dataRouting.providers[id].lowBalanceGhs;
    if (g.cachedBalance !== null && low !== null && g.cachedBalance < low) {
      alerts.push({
        id: `data_provider_low_${id}`,
        type: 'data_provider_low',
        severity: 'warning',
        title: `${name} wallet is low (GH₵${g.cachedBalance.toFixed(2)})`,
        body: `Below your alert level of GH₵${low.toFixed(2)}. Orders that don't fit go to the next provider or wait on hold. Top up, then refresh the balance.`,
        link: '/providers/data',
        count: 1,
        latestAt: g.balanceAt ?? new Date().toISOString(),
      });
    }
  }

  // Failed provider orders whose cost the provider hasn't refunded to our wallet yet.
  const overdueCut = Date.now() - settings.dataRouting.providerRefundAlertHours * 3600_000;
  const overdue = providerRefundsDue.filter((a) => Date.parse(a.failedAt ?? a.sentAt) <= overdueCut);
  if (overdue.length > 0) {
    const total = overdue.reduce((n, a) => n + (a.chargedGhs ?? a.expectedCostGhs ?? 0), 0);
    alerts.push({
      id: 'data_provider_refunds_due',
      type: 'data_provider_refunds_due',
      severity: 'error',
      title: `Providers owe us GH₵${total.toFixed(2)} for ${plural(overdue.length, 'failed order')}`,
      body: `Not refunded to our provider wallet after ${settings.dataRouting.providerRefundAlertHours} hours. Ask the provider, or mark them settled in Data providers → Provider refunds due.`,
      link: '/providers/data?tab=refunds',
      count: overdue.length,
      latestAt: newest(overdue.map((a) => a.failedAt ?? a.sentAt)),
    });
  }

  // A request or job that reached Cloudflare's per-run request limit (Workers Free: 50).
  const sub = await getSubrequestStatus(env).catch(() => null);
  if (sub?.lastHitAt && Date.now() - Date.parse(sub.lastHitAt) < 24 * 3600_000) {
    alerts.push({
      id: 'subrequest_limit',
      type: 'subrequest_limit',
      severity: 'error',
      title: 'A job or request reached the per-run request limit',
      body: `Latest: "${sub.lastLabel}" stopped at ${sub.lastCount} requests (${new Date(sub.lastHitAt).toUTCString()}). Work stopped at a safe point and continues on the next run; if this repeats, the plan's limit of 50 requests per run is too small for it. Clears 24 hours after the last time.`,
      link: '/settings?tab=system',
      count: 1,
      latestAt: sub.lastHitAt,
    });
  }

  // An automatic text (checker PIN, MTN verification, admin alert…) refused by the SMS provider's content filter.
  const refused = await getSmsContentStatus(env).catch(() => null);
  if (refused?.lastAt && Date.now() - Date.parse(refused.lastAt) < 24 * 3600_000) {
    const what = refused.lastTemplate ? AUTO_SMS_LABELS[refused.lastTemplate] : 'An automatic text';
    alerts.push({
      id: 'sms_content_refused',
      type: 'sms_content_refused',
      severity: 'error',
      title: `Automatic text refused by the SMS provider's content filter`,
      body: `${what} was not delivered (${new Date(refused.lastAt).toUTCString()}): "${refused.lastError ?? 'prohibited content'}". ${refused.count24h > 1 ? `${refused.count24h} refusals in the last 24 hours. ` : ''}Customers still see what they need on screen and by email; the wording needs changing. Clears 24 hours after the last refusal.`,
      link: '/settings?tab=system',
      count: Math.max(1, refused.count24h),
      latestAt: refused.lastAt,
    });
  }

  // A promotion that would sell below cost was skipped at checkout (prices or costs changed).
  const loss = await getPromoLossStatus(env).catch(() => null);
  if (loss?.lastAt && Date.now() - Date.parse(loss.lastAt) < 24 * 3600_000) {
    alerts.push({
      id: 'promo_loss',
      type: 'promo_loss',
      severity: 'warning',
      title: `Promotion "${loss.name}" was not applied: it would lose money`,
      body: `On a ${loss.service} sale of GH₵${(loss.priceGhs ?? 0).toFixed(2)} it would make GH₵${(loss.profitGhs ?? 0).toFixed(2)}, so the customer paid the normal price. Prices or costs changed: edit the promotion, or tick "Allow loss-leader". Clears 24 hours after the last time.`,
      link: '/promotions',
      count: 1,
      latestAt: loss.lastAt,
    });
  }

  // Eid dates follow the moon sighting, so admin confirms each one; remind 3 weeks ahead.
  for (const e of eidsToConfirm(settings.appearance)) {
    const name = e.id === 'eid_fitr' ? 'Eid al-Fitr' : 'Eid al-Adha';
    const when = new Date(`${e.expected}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
    alerts.push({
      id: `theme_eid_${e.id}_${e.year}`,
      type: 'theme_eid',
      severity: 'info',
      title: `Confirm the ${name} ${e.year} date`,
      body: `${name} is expected around ${when}. Its theme shows only once you confirm the date in Settings → Appearance.`,
      link: '/settings?tab=appearance',
      count: 1,
      latestAt: new Date(Date.parse(e.expected) - 21 * 86400_000).toISOString(),
    });
  }

  // Outgoing email must never fail silently: receipts, alerts and invites depend on it.
  if (emailHealth.failing) {
    const via = emailHealth.transport === 'gmail' ? 'Gmail' : emailHealth.transport === 'resend' ? 'Resend' : 'no email service';
    const why = emailHealth.problem
      ?? (emailHealth.consecutiveFailures >= 3
        ? `The last ${emailHealth.consecutiveFailures} emails failed.`
        : 'An email failed in the last hour.');
    alerts.push({
      id: 'email_failing',
      type: 'email_failing',
      severity: 'error',
      title: 'Outgoing email is failing',
      body: `${why}${emailHealth.lastError ? ` Last error (${via}): ${emailHealth.lastError.slice(0, 160)}` : ''} Customers are not getting receipts and you are not getting alert emails. Fix it in Settings → System → Email, then send a test email.`,
      link: '/settings?tab=system',
      count: Math.max(1, emailHealth.consecutiveFailures),
      latestAt: emailHealth.lastErrorAt ?? new Date().toISOString(),
    });
  }

  const dayAgo = new Date(Date.now() - 86400_000).toISOString();
  const stalePending = pendingPayments.filter((d) => String(d.data.createdAt) < dayAgo);
  if (stalePending.length > 0) {
    alerts.push({
      id: 'payments_pending',
      type: 'payments_pending',
      severity: 'warning',
      title: `${plural(stalePending.length, 'top-up')} pending for over 24 hours`,
      body: 'Re-check them with Paystack (paid ones are credited) or close them as expired. The 6-hourly job does this automatically.',
      link: '/payments?status=pending',
      count: stalePending.length,
      latestAt: newest(stalePending.map((d) => String(d.data.createdAt))),
    });
  }

  if (heldOrders.length > 0) {
    const soonest = heldOrders.map((d) => String(d.data.holdUntil ?? '')).filter(Boolean).sort()[0];
    alerts.push({
      id: 'data_orders_held',
      type: 'data_orders_held',
      severity: 'error',
      title: `${plural(heldOrders.length, 'paid data order')} on hold — not delivered yet`,
      body: `Top up the data provider if needed, then retry them; unrefunded orders are refunded automatically${soonest ? ` (next at ${new Date(soonest).toUTCString()})` : ''}.`,
      link: '/providers/data/orders?filter=on_hold',
      count: heldOrders.length,
      latestAt: newest(heldOrders.map((d) => String(d.data.heldAt ?? d.data.updatedAt))),
    });
  }

  if (longWaits.length > 0) {
    const days = settings.dataRouting.verificationAlertDays ?? 14;
    alerts.push({
      id: 'data_verification_long',
      type: 'data_verification_long',
      severity: 'warning',
      title: `${plural(longWaits.length, 'paid data order')} waiting for MTN verification over ${days} days`,
      body: 'DataPlug still holds them, so they are not refunded on our own timer. Send the numbers to DataPlug support from the verification list.',
      link: '/providers/data?tab=verification',
      count: longWaits.length,
      latestAt: newest(longWaits.map((o) => o.mtnVerification?.since ?? o.updatedAt)),
    });
  }

  const stuckCutoff = new Date(Date.now() - 60 * 60_000).toISOString();
  const refundIds = new Set(failedRefunds.map((o) => o.id));
  const otherReview = reviewOrders.filter((d) => !refundIds.has(d.id));
  if (otherReview.length > 0) {
    alerts.push({
      id: 'data_orders_review',
      type: 'data_orders_review',
      severity: 'error',
      title: `${plural(otherReview.length, 'paid data order')} need${otherReview.length === 1 ? 's' : ''} attention`,
      body: 'The customer paid but delivery or the refund is unconfirmed. Check the provider, then retry, mark delivered or refund.',
      link: '/providers/data/orders?review=1',
      count: otherReview.length,
      latestAt: newest(otherReview.map((d) => String(d.data.updatedAt))),
    });
  }

  const stuck = unknownRecords.filter((d) => String(d.data.updatedAt) < stuckCutoff);
  if (stuck.length > 0) {
    alerts.push({
      id: 'stuck_messages',
      type: 'stuck_messages',
      severity: 'error',
      title: `${plural(stuck.length, 'message')} stuck in "unknown" for over an hour`,
      body: 'Units stay reserved until these resolve. Run reconciliation from Settings → System.',
      link: '/settings?tab=system',
      count: stuck.length,
      latestAt: newest(stuck.map((d) => String(d.data.updatedAt))),
    });
  }

  const newCustomers = slow.newCustomers;
  if (newCustomers.length > 0) {
    alerts.push({
      id: 'new_customers',
      type: 'new_customers',
      severity: 'info',
      title: `${plural(newCustomers.length, 'new customer')} this week`,
      body: newCustomers.slice(0, 3).map((d) => d.name).join(', '),
      link: '/projects',
      count: newCustomers.length,
      latestAt: newest(newCustomers.map((d) => d.createdAt)),
    });
  }

  // Production runs reconciliation every 15 minutes.
  if (env.ENVIRONMENT === 'production') {
    const last = jobs.reconciliation?.lastRunAt ?? null;
    if (!last || Date.now() - new Date(last).getTime() > 45 * 60_000) {
      alerts.push({
        id: 'cron_stale',
        type: 'cron_stale',
        severity: 'error',
        title: 'Background reconciliation has not run recently',
        body: last ? `Last run ${last}. Check the Worker's cron triggers.` : 'No run recorded yet.',
        link: '/settings?tab=system',
        count: 1,
        latestAt: last ?? new Date().toISOString(),
      });
    }
    // The dispatcher (every 5 minutes) sends scheduled campaigns and resumes deliveries.
    const lastDispatch = jobs.dispatcher?.lastRunAt ?? null;
    if (!lastDispatch || Date.now() - new Date(lastDispatch).getTime() > 15 * 60_000) {
      alerts.push({
        id: 'cron_stale_dispatcher',
        type: 'cron_stale',
        severity: 'error',
        title: 'Scheduled sending has stopped',
        body: lastDispatch
          ? `The dispatcher (every 5 minutes) last ran ${lastDispatch}. Scheduled campaigns and large sends are waiting. Check the Worker's "*/5 * * * *" cron trigger.`
          : 'The dispatcher has not run yet. Add the "*/5 * * * *" cron trigger and redeploy.',
        link: '/monitoring',
        count: 1,
        latestAt: lastDispatch ?? new Date().toISOString(),
      });
    }
  }

  // Live incidents from Monitoring (last 15 minutes).
  for (const i of await detectIncidents(env).catch(() => [])) {
    alerts.push({
      id: i.type,
      type: i.type,
      severity: i.severity,
      title: i.title,
      body: i.body,
      link: '/monitoring',
      count: 1,
      latestAt: i.latestAt,
    });
  }

  // ── Results checkers ──
  const chkRefundFailed = [...checkersHeld, ...checkersReview].filter((d) => d.data.refundError);
  const chkHeld = checkersHeld.filter((d) => !d.data.refundError);
  const chkReview = checkersReview.filter((d) => !d.data.refundError);
  if (chkRefundFailed.length > 0) {
    const total = chkRefundFailed.reduce((n, d) => n + Number(d.data.chargePesewas ?? 0), 0) / 100;
    alerts.push({
      id: 'checker_refunds_failed',
      type: 'checker_refunds_failed',
      severity: 'error',
      title: `${plural(chkRefundFailed.length, 'checker refund')} need${chkRefundFailed.length === 1 ? 's' : ''} action (GH₵${total.toFixed(2)})`,
      body: `The payment gateway refused ${chkRefundFailed.length === 1 ? 'a refund' : 'these refunds'}${chkRefundFailed[0].data.refundError ? ` ("${String(chkRefundFailed[0].data.refundError).slice(0, 120)}")` : ''}. Refund again, or mark refunded if you paid the customer another way.`,
      link: '/checkers?filter=refunds',
      count: chkRefundFailed.length,
      latestAt: newest(chkRefundFailed.map((d) => String(d.data.updatedAt))),
    });
  }
  if (checkersSmsFailed.length > 0) {
    alerts.push({
      id: 'checker_sms_failed',
      type: 'checker_sms_failed',
      severity: 'warning',
      title: `${plural(checkersSmsFailed.length, 'checker text')} not sent`,
      body: `The buyer${checkersSmsFailed.length === 1 ? '' : 's'} can still see the serial and PIN on the order page. Last error: "${String(checkersSmsFailed[0].data.smsError ?? 'unknown').slice(0, 120)}". Check the checker Sender ID, then use Resend SMS on the order.`,
      link: '/checkers?filter=sms',
      count: checkersSmsFailed.length,
      latestAt: newest(checkersSmsFailed.map((d) => String(d.data.updatedAt))),
    });
  }
  if (chkHeld.length > 0) {
    const soonest = chkHeld.map((d) => String(d.data.holdUntil ?? '')).filter(Boolean).sort()[0];
    alerts.push({
      id: 'checker_orders_held',
      type: 'checker_orders_held',
      severity: 'error',
      title: `${plural(chkHeld.length, 'paid results checker')} on hold`,
      body: `iDataGH couldn't sell ${chkHeld.length === 1 ? 'it' : 'them'} yet (${String(chkHeld[0].data.holdReason ?? 'unavailable').slice(0, 100)}). Retried every few minutes; refunded automatically${soonest ? ` from ${new Date(soonest).toUTCString()}` : ''}.`,
      link: '/checkers?filter=on_hold',
      count: chkHeld.length,
      latestAt: newest(chkHeld.map((d) => String(d.data.heldAt ?? d.data.updatedAt))),
    });
  }
  if (chkReview.length > 0) {
    alerts.push({
      id: 'checker_orders_review',
      type: 'checker_orders_review',
      severity: 'error',
      title: `${plural(chkReview.length, 'results checker order')} need${chkReview.length === 1 ? 's' : ''} attention`,
      body: 'Paid, but the purchase outcome or the amount needs a person. Retry (never charges twice) or refund.',
      link: '/checkers?filter=needs_attention',
      count: chkReview.length,
      latestAt: newest(chkReview.map((d) => String(d.data.updatedAt))),
    });
  }
  if (supplier?.paused) {
    alerts.push({
      id: 'checker_supplier_paused',
      type: 'checker_supplier_low',
      severity: 'error',
      title: 'iDataGH requests are stopped',
      body: `${supplier.pauseReason ?? 'Stopped.'} Checker purchases are on hold. Fix the API key, then click Resume in Checkers.`,
      link: '/providers/checkers',
      count: 1,
      latestAt: supplier.pausedAt ?? new Date().toISOString(),
    });
  }
  const chkLow = settings.checkers.lowBalanceGhs;
  if (supplier && supplier.cachedBalance !== null && chkLow !== null && supplier.cachedBalance < chkLow && Object.values(settings.checkers.products).some((p) => p.enabled)) {
    alerts.push({
      id: 'checker_supplier_low',
      type: 'checker_supplier_low',
      severity: 'warning',
      title: `iDataGH wallet is low (GH₵${supplier.cachedBalance.toFixed(2)})`,
      body: `Below your alert level of GH₵${chkLow.toFixed(2)}. Checker orders go on hold when it runs out. Top up iDataGH.`,
      link: '/providers/checkers',
      count: 1,
      latestAt: supplier.balanceAt ?? new Date().toISOString(),
    });
  }

  // Free Firestore quota (counted by the API; see lib/usage.ts).
  const usage = await getUsageSummary(env).catch(() => null);
  if (usage && (usage.exhausted || usage.share >= 0.7)) {
    const p = Math.round(usage.share * 100);
    alerts.push({
      id: 'database_usage',
      type: 'database_usage',
      severity: usage.share >= 0.85 || usage.exhausted ? 'error' : 'warning',
      title: usage.exhausted
        ? 'Database quota used up for today'
        : usage.low ? `Database use at ${p}%: low-usage mode is on` : `Database use at ${p}% of the free daily quota`,
      body: `${usage.reads.toLocaleString('en-US')} of ${usage.quota.reads.toLocaleString('en-US')} reads and ${usage.writes.toLocaleString('en-US')} of ${usage.quota.writes.toLocaleString('en-US')} writes today. ${usage.low ? 'Price syncs and dashboard rebuilds are paused; payments and deliveries keep running. ' : ''}Resets at ${usage.resetAt.slice(11, 16)} UTC.`,
      link: '/settings?tab=system',
      count: 1,
      latestAt: usage.day,
    });
  }
  return alerts;
}
