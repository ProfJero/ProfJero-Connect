import { recordSubrequestLimitHit } from '../services/subrequestAlerts';
import { recordPaystackEvent, finishPaystackEvent } from '../services/paystackEvents';
import { Hono, type Context } from 'hono';
import {
  applyDeliveryStatusByProviderId,
  mapArkeselStatus,
} from '../services/deliveryStatus';
import {
  markPaymentFailed,
  markPaymentSuccessful,
} from '../services/payments';
import { verifyPaystackSignature } from '../providers/paystackClient';
import { syncProviderRegistration } from '../services/senderIds';
import { runProviderSendTest } from '../services/providerTest';
import { getPaymentByReference } from '../repositories/payments';
import { notifyProject } from '../services/notifications';
import { timingSafeEqual } from '../services/apiKeys';
import { EliteDataWebhookSchema } from '@profjero/shared';
import { confirmDataPayment, handleDataProviderWebhook, handleProviderWebhook, isDataOrderReference, markDataPaymentUnsuccessful } from '../services/dataOrders';
import { DATA_PROVIDERS } from '../providers/data';
import { confirmCheckerPayment, handleCheckerWebhookEvent, isCheckerOrderReference, markCheckerPaymentUnsuccessful, seenWebhookEvent } from '../services/checkerOrders';
import { noteWebhookReceived, supplierWebhookSecret } from '../services/vasSupplier';
import { constantTimeEqual, hmacSha256Hex } from '../providers/data/http';
import { currentBudget, withDeferredNotices } from '../lib/subrequests';
import { firestoreBatchWrite } from '../lib/firestore';
import type { Env } from '../types/env';

export const webhooksRouter = new Hono<{ Bindings: Env }>();

// =================================================================
// Arkesel — delivery status
// =================================================================

/**
 * Delivery receipts. The provider calls the callback URL we give it with
 * GET (…?sms_id=…&status=…) — and replaces any query string of ours — so
 * the shared secret travels in the PATH: /webhooks/arkesel/r/<secret>.
 * A receipt without a valid secret is refused and logged: it could
 * otherwise mark messages delivered or failed (charging or refunding units).
 */
webhooksRouter.on(['GET', 'POST'], '/arkesel/r/:token', async (c) => {
  const secret = c.env.ARKESEL_WEBHOOK_SECRET;
  if (!secret || !timingSafeEqual(c.req.param('token') ?? '', secret)) {
    console.warn(`[arkesel webhook] rejected ${c.req.method}: ${secret ? 'bad token' : 'ARKESEL_WEBHOOK_SECRET not set'}`);
    return c.json({ ok: false, reason: 'unauthorized' }, 401);
  }
  return handleArkeselReceipt(c);
});

/** Older callback form: the secret as ?token=. Refused (and logged) without it. */
webhooksRouter.on(['GET', 'POST'], '/arkesel', async (c) => {
  const secret = c.env.ARKESEL_WEBHOOK_SECRET;
  if (!secret || !timingSafeEqual(c.req.query('token') ?? '', secret)) {
    console.warn(`[arkesel webhook] rejected ${c.req.method} without a valid token (sms_id=${c.req.query('sms_id') ? 'present' : 'absent'})`);
    return c.json({ ok: false, reason: 'unauthorized' }, 401);
  }
  return handleArkeselReceipt(c);
});

async function handleArkeselReceipt(c: Context<{ Bindings: Env }>) {
  const smsId = c.req.query('sms_id');
  const rawStatus = c.req.query('status');

  let body: Record<string, unknown> | null = null;
  if (!smsId || !rawStatus) {
    body = await c.req.json().catch(() => null);
  }

  const messageId = smsId ?? (body?.sms_id as string | undefined) ?? null;
  const statusStr =
    rawStatus ?? (body?.status as string | undefined) ?? null;

  if (!messageId || !statusStr) {
    console.warn('[arkesel webhook] missing sms_id or status');
    return c.json({ ok: false, reason: 'missing_fields' }, 400);
  }

  const recordStatus = mapArkeselStatus(statusStr);

  try {
    const result = await applyDeliveryStatusByProviderId(
      c.env,
      messageId,
      recordStatus,
    );

    if (result.applied === 0) {
      console.warn(
        `[arkesel webhook] no record for providerMessageId=${messageId} status=${statusStr}`,
      );
      // Kept 30 days so admin can see delivery reports no message matched
      // (e.g. a send whose result couldn't be recorded). One write; rare.
      const now = new Date();
      await firestoreBatchWrite(c.env, [{ path: `smsOrphanReports/${encodeURIComponent(messageId.slice(0, 200))}`, fields: {
        providerMessageId: messageId.slice(0, 200),
        status: recordStatus,
        rawStatus: String(statusStr).slice(0, 40),
        receivedAt: now.toISOString(),
        expireAt: new Date(now.getTime() + 30 * 86_400_000).toISOString(),
      } }]).catch(() => undefined);
      return c.json({ ok: true, applied: 0 });
    }

    console.log(
      `[arkesel webhook] providerMessageId=${messageId} raw=${statusStr} → ${recordStatus}, ${result.transitions.filter((t) => t.changed).length} record(s) updated`,
    );

    return c.json({
      ok: true,
      applied: result.applied,
      transitions: result.transitions.map((t) => ({
        previous: t.previousStatus,
        next: t.newStatus,
        changed: t.changed,
      })),
    });
  } catch (err) {
    console.error('[arkesel webhook] handler error:', err);
    return c.json({ ok: false, reason: 'internal_error' }, 200);
  }
}

// =================================================================
// Arkesel — Sender ID review decision
// =================================================================

/**
 * The provider POSTs here when a reviewer approves or rejects a Sender ID.
 * The callback isn't signed, so it is only a prompt: the status is read
 * back from the provider's API before anything changes.
 */
webhooksRouter.post('/arkesel/sender-id', async (c) => {
  const secret = c.env.ARKESEL_WEBHOOK_SECRET;
  if (secret && !timingSafeEqual(c.req.query('token') ?? '', secret)) {
    return c.json({ ok: false, reason: 'unauthorized' }, 401);
  }
  const body = (await c.req.json().catch(() => null)) as { data?: { sender_id?: unknown } } | null;
  const value = typeof body?.data?.sender_id === 'string' ? body.data.sender_id.trim() : '';
  if (!value || value.length > 11) return c.json({ ok: false, reason: 'missing_sender_id' }, 400);
  try {
    const reg = await syncProviderRegistration(c.env, value);
    return c.json({ ok: true, status: reg?.status ?? null });
  } catch (err) {
    console.error('[arkesel sender-id webhook] failed:', err);
    return c.json({ ok: false, reason: 'internal_error' }, 200);
  }
});

// =================================================================
// Data provider — order status changes
// =================================================================

/**
 * The data provider POSTs here when an order's status changes. It doesn't
 * sign requests, so (1) a shared token in the URL must match
 * ELITEDATA_WEBHOOK_SECRET, and (2) the body is only a hint: the order is
 * re-checked against the provider's API before anything is refunded.
 * Always answers 200 once authenticated so the provider doesn't retry
 * forever over an order we don't know.
 */
/**
 * OrderMart and DataPlug order status events. Two locks: a secret in the
 * path (as with the SMS receipts) and the provider's HMAC signature over
 * the raw body, with replays older than 5 minutes refused. We answer at
 * once and apply the event in the background (providers want a reply
 * within 10 s); status polling is the fallback if anything is missed.
 */
webhooksRouter.post('/data/:provider/:token', async (c) => {
  const provider = c.req.param('provider');
  if (provider !== 'ordermart' && provider !== 'dataplug') return c.json({ ok: false, reason: 'not_found' }, 404);
  const expected = provider === 'ordermart' ? c.env.ORDERMART_WEBHOOK_TOKEN : c.env.DATAPLUG_WEBHOOK_TOKEN;
  if (!expected || !timingSafeEqual(c.req.param('token') ?? '', expected)) {
    console.warn(`[${provider} webhook] rejected: ${expected ? 'bad path token' : 'webhook token not set'}`);
    return c.json({ ok: false, reason: 'unauthorized' }, 401);
  }
  const raw = await c.req.text();
  const ev = await DATA_PROVIDERS[provider].verifyWebhook!(c.env, raw, c.req.raw.headers);
  if (typeof ev === 'string') {
    console.warn(`[${provider} webhook] rejected: ${ev}`);
    return c.json({ ok: false, reason: ev }, 401);
  }
  const work = handleDataProviderWebhook(c.env, provider, ev)
    .then((r) => console.log(`[${provider} webhook] ${ev.type} ${ev.eventId}: ${JSON.stringify(r)}`))
    .catch((err) => console.error(`[${provider} webhook] handler error:`, err));
  c.executionCtx.waitUntil(work);
  return c.json({ ok: true });
});

/**
 * iDataGH (results checkers, airtime). Two checks: the secret token in the
 * path, and X-Tera-Signature = HMAC-SHA256(raw body) with our webhook
 * secret. There is no timestamp, so replays are stopped by de-duplicating
 * (event + id + status) and by never acting on a final order. Updates only
 * confirm; nothing is bought or refunded from a webhook. Bodies are never
 * logged (an airtime number or a future field could be sensitive).
 */
webhooksRouter.post('/vas/idatagh/:token', async (c) => {
  const expected = c.env.IDATAGH_WEBHOOK_TOKEN;
  if (!expected || !timingSafeEqual(c.req.param('token') ?? '', expected)) {
    console.warn(`[idatagh webhook] rejected: ${expected ? 'bad path token' : 'webhook token not set'}`);
    return c.json({ ok: false, reason: 'unauthorized' }, 401);
  }
  const raw = await c.req.text();
  if (raw.length > 20_000) return c.json({ ok: false, reason: 'too_large' }, 413);
  const secret = await supplierWebhookSecret(c.env);
  const signature = (c.req.header('x-tera-signature') ?? '').trim().toLowerCase();
  if (!secret || !signature || !constantTimeEqual(signature, await hmacSha256Hex(secret, raw))) {
    console.warn(`[idatagh webhook] rejected: ${!secret ? 'no signing secret stored' : !signature ? 'missing signature' : 'bad signature'}`);
    return c.json({ ok: false, reason: 'bad_signature' }, 401);
  }
  let ev: Record<string, unknown>;
  try {
    const v = JSON.parse(raw);
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object');
    ev = v as Record<string, unknown>;
  } catch {
    return c.json({ ok: false, reason: 'invalid_json' }, 400);
  }
  const event = String(ev.event ?? '').slice(0, 60);
  const work = (async () => {
    await noteWebhookReceived(c.env);
    if (event.startsWith('airtime.')) {
      // Airtime arrives in Phase 3; acknowledge so iDataGH doesn't see errors.
      console.log(`[idatagh webhook] ${event} (airtime not handled yet)`);
      return;
    }
    const id = String(ev.order_id ?? '');
    const status = String(ev.status ?? '').toLowerCase().slice(0, 30);
    if (!id || !status) return;
    if (await seenWebhookEvent(c.env, `${event}|${id}|${status}`)) {
      console.log(`[idatagh webhook] ${event} ${id}: repeat, ignored`);
      return;
    }
    const r = await handleCheckerWebhookEvent(c.env, { orderId: id, status });
    console.log(`[idatagh webhook] ${event} ${id}: ${r.matched ? `checker order ${r.orderId}` : 'no matching checker'}`);
  })().catch((err) => console.error('[idatagh webhook] handler error:', err instanceof Error ? err.message : 'error'));
  c.executionCtx.waitUntil(work);
  return c.json({ ok: true });
});

webhooksRouter.post('/elitedata', async (c) => {
  const secret = c.env.ELITEDATA_WEBHOOK_SECRET;
  if (!secret) return c.json({ ok: false, reason: 'not_configured' }, 503);
  if (!timingSafeEqual(c.req.query('token') ?? '', secret)) {
    console.warn('[elitedata webhook] rejected: bad or missing token');
    return c.json({ ok: false, reason: 'unauthorized' }, 401);
  }
  const raw = await c.req.text();
  if (raw.length > 20_000) return c.json({ ok: false, reason: 'too_large' }, 413);
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return c.json({ ok: false, reason: 'invalid_json' }, 400);
  }
  const parsed = EliteDataWebhookSchema.safeParse(json);
  if (!parsed.success) return c.json({ ok: false, reason: 'invalid_body' }, 400);
  try {
    const result = await handleProviderWebhook(c.env, parsed.data);
    console.log(`[elitedata webhook] order=${parsed.data.orderId ?? '?'} ref=${parsed.data.apiReference ?? '?'} status=${parsed.data.status ?? '?'} → ${result.matched ? result.orderStatus : 'no match'}`);
    return c.json({ ok: true, ...result });
  } catch (err) {
    console.error('[elitedata webhook] handler error:', err);
    return c.json({ ok: false, reason: 'internal_error' }, 200);
  }
});

// =================================================================
// Paystack — payment events
// =================================================================

/**
 * Paystack POSTs here with a JSON body signed by HMAC-SHA512 using the
 * secret key. We MUST read the raw body BEFORE parsing to verify the
 * signature.
 *
 * Events we handle:
 *   charge.success  → credit the wallet
 *   charge.failed   → mark payment failed
 *
 * Any other event returns 200 with an "ignored" reason.
 *
 * Missing Paystack secret key → 503. Paystack will retry, which is
 * fine — this is a misconfiguration the operator needs to fix.
 */
webhooksRouter.post('/paystack', async (c) => {
  const started = Date.now();
  if (!c.env.PAYSTACK_SECRET_KEY) {
    console.error('[paystack webhook] PAYSTACK_SECRET_KEY not configured');
    return c.json({ ok: false, reason: 'not_configured' }, 503);
  }

  const signature = c.req.header('x-paystack-signature');
  if (!signature) {
    console.warn('[paystack webhook] missing x-paystack-signature header');
    return c.json({ ok: false, reason: 'missing_signature' }, 401);
  }

  // Read raw body BEFORE any JSON parsing so the HMAC matches.
  const rawBody = await c.req.text();

  const signatureValid = await verifyPaystackSignature(
    rawBody,
    signature,
    c.env.PAYSTACK_SECRET_KEY,
  );
  if (!signatureValid) {
    console.warn('[paystack webhook] invalid signature');
    return c.json({ ok: false, reason: 'invalid_signature' }, 401);
  }

  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(rawBody) as Record<string, unknown>;
  } catch {
    return c.json({ ok: false, reason: 'invalid_json' }, 400);
  }

  const event = String(payload.event ?? '');
  const data = (payload.data ?? {}) as Record<string, unknown>;
  const reference = data.reference ? String(data.reference) : null;

  if (!reference) {
    console.warn(`[paystack webhook] event=${event} missing reference`);
    return c.json({ ok: false, reason: 'missing_reference' }, 400);
  }

  console.log(`[paystack webhook] event=${event} reference=${reference}`);
  // Answer Paystack at once: record the event (one write), reply 200, and
  // process it after the reply. If processing doesn't finish, the
  // every-minute job picks the recorded event up. Processing is safe to
  // repeat: an order is claimed for delivery once, a wallet credited once.
  let eventId: string | null = null;
  try {
    eventId = await recordPaystackEvent(c.env, event, reference, rawBody);
  } catch (err) {
    // Couldn't record it: process now and let Paystack retry if that fails too.
    console.error('[paystack webhook] could not record the event, processing inline:', err);
    const res = await processPaystackEvent(c.env, event, data, reference, payload);
    return c.json(res.body, res.ok ? 200 : 500);
  }
  const id = eventId;
  const repliedMs = Date.now() - started;
  let outcome = 'ok';
  c.executionCtx.waitUntil(
    processPaystackEvent(c.env, event, data, reference, payload)
      .then((res) => { if (!res.ok) outcome = String(res.body.reason ?? 'failed'); return finishPaystackEvent(c.env, id, res); })
      .catch((err) => { outcome = 'error'; console.error('[paystack webhook] background processing failed:', err); })
      .finally(async () => {
        // The reply has gone, so the request-limit check after it can't see this work: check here.
        const b = currentBudget();
        if (b?.hitLimit) await recordSubrequestLimitHit(c.env, b).catch(() => {});
        // One line per webhook (no extra requests): reply time, total time, and requests used by the whole run.
        console.log(`[paystack webhook] done reference=${reference} replied_ms=${repliedMs} total_ms=${Date.now() - started} requests=${b?.count ?? '?'}/${b?.limit ?? '?'} outcome=${outcome}`);
      }),
  );
  return c.json({ ok: true, reference, queued: true });
});

/** Outcome of handling one Paystack event (logged and stored on the event record). */
interface PaystackOutcome { ok: boolean; body: Record<string, unknown> }

/** Handle one verified Paystack event; admin alerts are queued for the next minute. */
export function processPaystackEvent(env: Env, event: string, data: Record<string, unknown>, reference: string, payload: Record<string, unknown>): Promise<PaystackOutcome> {
  return withDeferredNotices(async () => {
    const res = await handlePaystackEvent({ env, json: (body: Record<string, unknown>, status?: number) => ({ body, status: status ?? 200 }) }, event, data, reference, payload);
    return { ok: res.status < 400 && res.body.reason !== 'internal_error', body: res.body };
  });
}

/** The minimal context the handler needs (so it can also run from the cron). */
interface HandlerCtx {
  env: Env;
  json: (body: Record<string, unknown>, status?: number) => { body: Record<string, unknown>; status: number };
}

async function handlePaystackEvent(c: HandlerCtx, event: string, data: Record<string, unknown>, reference: string, payload: Record<string, unknown>): Promise<{ body: Record<string, unknown>; status: number }> {
  try {
    // Results checker orders (pjk_): buy and deliver once paid.
    if (isCheckerOrderReference(reference)) {
      if (event === 'charge.success') {
        const order = await confirmCheckerPayment(c.env, reference, { amountPesewas: Number(data.amount), currency: String(data.currency ?? 'GHS') }, 'paystack-webhook');
        return c.json({ ok: true, reference, orderStatus: order.orderStatus });
      }
      if (event === 'charge.failed') {
        await markCheckerPaymentUnsuccessful(c.env, reference, 'failed');
        return c.json({ ok: true, reference, status: 'failed' });
      }
      return c.json({ ok: true, reference, ignored: event });
    }

    // Data bundle orders carry their own reference prefix.
    if (isDataOrderReference(reference)) {
      if (event === 'charge.success') {
        const order = await confirmDataPayment(c.env, reference, {
          amountPesewas: Number(data.amount),
          currency: String(data.currency ?? 'GHS'),
        });
        return c.json({ ok: true, reference, orderStatus: order.orderStatus });
      }
      if (event === 'charge.failed') {
        await markDataPaymentUnsuccessful(c.env, reference, 'failed');
        return c.json({ ok: true, reference, status: 'failed' });
      }
      return c.json({ ok: true, reference, ignored: event });
    }

    if (event === 'charge.success') {
      // The signature proves the gateway sent this, but we still check it
      // is the charge we asked for: same amount and currency. A mismatch is
      // never credited — it's held for an operator to look at.
      const payment = await getPaymentByReference(c.env, reference);
      if (payment && !payment.walletCreditedAt) {
        const paidAmount = Number(data.amount);
        const paidCurrency = String(data.currency ?? payment.currency).toUpperCase();
        const expected = payment.chargePesewas ?? payment.amountPesewas;
        if (paidAmount !== expected || paidCurrency !== payment.currency) {
          console.error(
            `[paystack webhook] amount mismatch for ${reference}: expected ${expected} ${payment.currency}, got ${data.amount} ${data.currency}`,
          );
          await markPaymentFailed(
            c.env,
            reference,
            `Amount mismatch: expected ${expected} ${payment.currency}, gateway reported ${data.amount} ${data.currency}. Not credited — needs review.`,
            payload,
          );
          return c.json({ ok: false, reference, reason: 'amount_mismatch' });
        }
      }
      const result = await markPaymentSuccessful(c.env, reference, payload);
      return c.json({
        ok: true,
        reference,
        walletCredited: result.walletCredited,
        status: result.payment.status,
      });
    }

    if (event === 'charge.failed') {
      const reason =
        (data.gateway_response as string | undefined) ??
        (data.status as string | undefined) ??
        'Paystack reported failure';
      const failed = await markPaymentFailed(
        c.env,
        reference,
        reason,
        payload,
      );
      if (failed.status === 'failed') {
        await notifyProject(c.env, {
          projectId: failed.projectId,
          id: `payment_failed__${reference}`,
          type: 'payment',
          severity: 'error',
          title: 'Payment failed',
          body: `Your payment of GH₵${(failed.amountPesewas / 100).toFixed(2)} (reference ${reference}) did not go through. No units were added. You can try again from Add Funds.`,
          link: '/wallet/add-funds',
        });
      }
      return c.json({
        ok: true,
        reference,
        status: failed.status,
      });
    }

    return c.json({ ok: true, reference, ignored: event });
  } catch (err) {
    console.error('[paystack webhook] handler error:', err);
    // Return 200 anyway — Paystack retrying won't fix our internal errors,
    // and we've already logged. Ops can trigger a manual verify.
    return c.json({ ok: false, reason: 'internal_error' }, 200);
  }
}
// =================================================================
// One-off diagnostics: only while the DIAG_TOKEN secret exists (it is
// set for a single operator-approved test and deleted straight after).
// =================================================================
webhooksRouter.post('/diag/provider-test', async (c) => {
  const token = c.env.DIAG_TOKEN;
  if (!token || token.length < 32 || !timingSafeEqual(c.req.header('X-Diag-Token') ?? '', token)) {
    return c.json({ ok: false, reason: 'not_found' }, 404);
  }
  const body = (await c.req.json().catch(() => null)) as { senderId?: string; recipient?: string; message?: string } | null;
  if (!body?.senderId || !body.recipient || !body.message) return c.json({ ok: false, reason: 'bad_request' }, 400);
  console.log(`[diag] provider test from ${body.senderId}`);
  return c.json(await runProviderSendTest(c.env, { senderId: body.senderId, recipient: body.recipient, message: body.message }));
});
webhooksRouter.get('/diag/data-activity', async (c) => {
  const token = c.env.DIAG_TOKEN;
  if (!token || token.length < 32 || !timingSafeEqual(c.req.header('X-Diag-Token') ?? '', token)) {
    return c.json({ ok: false, reason: 'not_found' }, 404);
  }
  const { providerActivity } = await import('../services/dataProviderActivity');
  const hours = Math.min(Math.max(Number(c.req.query('hours') ?? 26) || 26, 1), 168);
  return c.json(await providerActivity(c.env, hours));
});
