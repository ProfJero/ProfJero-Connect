import { resolveOrderId } from '../services/orderRefs';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { CHECKER_EXAM_NAMES, CHECKER_EXAMS, type CheckerOrder } from '@profjero/shared';
import { requireRole } from '../middleware/roles';
import { pinKeyConfigured } from '../lib/pinCrypto';
import { idataghConfigured } from '../providers/vas/idatagh';
import {
  adminRetryChecker,
  getCheckerOrder,
  listRecentCheckerOrders,
  markCheckerRefundedManually,
  pinKeyHealth,
  recoverCheckerPins,
  refundCheckerOrder,
  resendChecker,
  revealCheckerPins,
} from '../services/checkerOrders';
import { getSettings } from '../services/settings';
import {
  getSupplierState,
  refreshSupplierBalance,
  registerSupplierWebhook,
  resumeSupplier,
  supplierCheckerInfo,
  supplierWebhookStatus,
} from '../services/vasSupplier';
import type { AuthVariables, Env } from '../types/env';

/**
 * Admin → Checkers. PINs are never in these replies except /reveal
 * (super admin and admin only; the audit middleware records who revealed
 * which order and when, never the PIN itself).
 */
const router = new Hono<{ Bindings: Env; Variables: AuthVariables }>();
const READERS = requireRole('super_admin', 'admin', 'finance', 'support', 'viewer');
const OPERATORS = requireRole('super_admin', 'admin');
const MONEY = requireRole('super_admin', 'admin', 'finance');

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** What we keep from one sale: price + service charge − gateway fee − supplier cost. */
function profitOf(o: Pick<CheckerOrder, 'chargePesewas' | 'costGhs' | 'lines'>, gatewayFeePercent: number): { gatewayFeeGhs: number; profitGhs: number | null } {
  const charge = o.chargePesewas / 100;
  const fee = round2((charge * gatewayFeePercent) / 100);
  const bought = o.lines.filter((l) => l.status === 'bought');
  if (bought.length === 0) return { gatewayFeeGhs: fee, profitGhs: null };
  return { gatewayFeeGhs: fee, profitGhs: round2(charge - fee - o.costGhs) };
}

function adminView(o: CheckerOrder, gatewayFeePercent: number) {
  const { gatewayFeeGhs, profitGhs } = profitOf(o, gatewayFeePercent);
  return {
    ...o,
    customerPaidGhs: o.chargePesewas / 100,
    priceGhs: o.amountPesewas / 100,
    gatewayFeeGhs,
    profitGhs: o.orderStatus === 'delivered' ? profitGhs : null,
    // Lines without anything secret (no PINs are stored on the order anyway).
    lines: o.lines.map((l) => ({ n: l.n, status: l.status, providerOrderId: l.providerOrderId, costGhs: l.costGhs, pinStored: l.pinStored, lastError: l.lastError })),
  };
}

/** GET /admin/checkers — products, supplier stock and balance, setup checks, order counts. */
router.get('/', READERS, async (c) => {
  const [{ checkers, payments }, info, state, webhook, keyHealth, recent] = await Promise.all([
    getSettings(c.env),
    supplierCheckerInfo(c.env),
    getSupplierState(c.env),
    supplierWebhookStatus(c.env),
    pinKeyHealth(c.env).catch(() => ({ keySet: pinKeyConfigured(c.env), keyId: null, sampled: 0, unreadable: 0 })),
    listRecentCheckerOrders(c.env, 300),
  ]);
  const fee = payments.gatewayFeePercent;
  const service = payments.serviceChargePercent;
  const products = CHECKER_EXAMS.map((exam) => {
    const p = checkers.products[exam];
    const s = info.items.find((i) => i.exam === exam) ?? null;
    const charge = p.priceGhs !== null ? round2(p.priceGhs * (1 + service / 100)) : null;
    const profit = charge !== null && s?.costGhs != null ? round2(charge - (charge * fee) / 100 - s.costGhs) : null;
    return {
      exam,
      name: CHECKER_EXAM_NAMES[exam],
      enabled: p.enabled,
      priceGhs: p.priceGhs,
      costGhs: s?.costGhs ?? null,
      inStock: s?.inStock ?? null,
      website: s?.website ?? null,
      profitGhs: profit,
      belowCost: p.priceGhs !== null && s?.costGhs != null && (profit ?? 0) <= 0,
    };
  });
  const delivered = recent.filter((o) => o.orderStatus === 'delivered');
  return c.json({
    products,
    settings: checkers,
    supplier: {
      configured: idataghConfigured(c.env),
      paused: state.paused,
      pauseReason: state.pauseReason,
      balanceGhs: info.balance ?? state.cachedBalance,
      balanceAt: info.balance !== null ? info.fetchedAt : state.balanceAt,
      infoError: info.error,
      lowBalance: checkers.lowBalanceGhs !== null && (info.balance ?? state.cachedBalance ?? Infinity) < checkers.lowBalanceGhs,
    },
    setup: { pinKey: keyHealth, webhook },
    counts: {
      held: recent.filter((o) => o.orderStatus === 'on_hold').length,
      review: recent.filter((o) => o.orderStatus === 'needs_attention').length,
      refundsFailed: recent.filter((o) => o.refundError && o.orderStatus !== 'refunded').length,
      delivered: delivered.length,
    },
  });
});

/** GET /admin/checkers/orders?status= — newest first (latest 300). */
router.get('/orders', READERS, async (c) => {
  const status = c.req.query('status') ?? '';
  const { payments } = await getSettings(c.env);
  // One order by short reference (PJC-2612-0001) or long ID, however old.
  const lookup = (c.req.query('q') ?? '').trim();
  if (lookup) {
    const id = await resolveOrderId(c.env, 'checkerOrders', lookup);
    const o = id ? await getCheckerOrder(c.env, id) : null;
    return c.json({ orders: o ? [adminView(o, payments.gatewayFeePercent)] : [] });
  }
  let orders = await listRecentCheckerOrders(c.env, 300);
  if (status === 'refunds') orders = orders.filter((o) => o.refundError && o.orderStatus !== 'refunded');
  else if (status === 'sms') orders = orders.filter((o) => o.smsFailed);
  else if (status === 'paid') orders = orders.filter((o) => o.paymentStatus === 'paid');
  else if (status) orders = orders.filter((o) => o.orderStatus === status);
  return c.json({ orders: orders.map((o) => adminView(o, payments.gatewayFeePercent)) });
});

async function own(env: Env, id: string) {
  const o = await getCheckerOrder(env, id);
  if (!o) throw new HTTPException(404, { message: 'Order not found.' });
  return o;
}

router.get('/orders/:id', READERS, async (c) => {
  const { payments } = await getSettings(c.env);
  return c.json({ order: adminView(await own(c.env, c.req.param('id')), payments.gatewayFeePercent) });
});

router.post('/orders/:id/retry', OPERATORS, async (c) => {
  const { payments } = await getSettings(c.env);
  const o = await adminRetryChecker(c.env, c.req.param('id'), c.get('admin').email);
  return c.json({ order: adminView(o, payments.gatewayFeePercent) });
});

router.post('/orders/:id/refund', MONEY, async (c) => {
  const { payments } = await getSettings(c.env);
  const o = await refundCheckerOrder(c.env, c.req.param('id'), c.get('admin').email, { reason: 'Refunded by an admin.' });
  return c.json({ order: adminView(o, payments.gatewayFeePercent) });
});

router.post('/orders/:id/mark-refunded', MONEY, async (c) => {
  const body = z.object({ note: z.string().trim().min(3).max(300) }).safeParse(await c.req.json().catch(() => null));
  if (!body.success) throw new HTTPException(400, { message: 'Add a short note (how and when you refunded).' });
  const { payments } = await getSettings(c.env);
  const o = await markCheckerRefundedManually(c.env, c.req.param('id'), body.data.note, c.get('admin').email);
  return c.json({ order: adminView(o, payments.gatewayFeePercent) });
});

/** Send the checker again to the buyer's phone, without showing it here. */
router.post('/orders/:id/resend', requireRole('super_admin', 'admin', 'support'), async (c) => {
  const r = await resendChecker(c.env, c.req.param('id'), c.get('admin').email);
  return c.json(r);
});

/** The serial and PIN. Super admin and admin only; recorded in the audit log. */
router.post('/orders/:id/reveal', OPERATORS, async (c) => {
  const pins = await revealCheckerPins(c.env, c.req.param('id'));
  c.header('Cache-Control', 'no-store');
  return c.json({ pins });
});

router.post('/supplier/resume', OPERATORS, async (c) => c.json({ state: await resumeSupplier(c.env, c.get('admin').email) }));

router.post('/supplier/refresh', READERS, async (c) => {
  const [info, balance] = await Promise.all([supplierCheckerInfo(c.env, { fresh: true }), refreshSupplierBalance(c.env, 'admin')]);
  return c.json({ info, balance });
});

router.get('/webhook', READERS, async (c) => c.json(await supplierWebhookStatus(c.env)));

/** Register (or re-register) our webhook with iDataGH; its secret is stored encrypted, never shown. */
router.post('/webhook/register', OPERATORS, async (c) => {
  try {
    return c.json(await registerSupplierWebhook(c.env, c.get('admin').email));
  } catch (err) {
    throw new HTTPException(502, { message: `iDataGH didn't accept the webhook: ${(err instanceof Error ? err.message : String(err)).slice(0, 160)}` });
  }
});

/** Recovery: fetch PINs stored with an old key again from iDataGH and store them with the current key. */
router.post('/recovery/pins', OPERATORS, async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { cursor?: unknown };
  return c.json(await recoverCheckerPins(c.env, typeof body.cursor === 'string' && body.cursor ? body.cursor : null));
});

export { router as adminCheckersRouter };
