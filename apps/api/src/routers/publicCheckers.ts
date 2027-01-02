import { prepareOrderMarketing } from '../services/buyers';
import { Hono, type Context } from 'hono';
import { gatewayStatusOf } from '../providers/paystackClient';
import { HTTPException } from 'hono/http-exception';
import { CheckerAccessInputSchema, CreateCheckerOrderInputSchema, FindCheckerInputSchema, maskPhone, parseOrderRef } from '@profjero/shared';
import { resolveOrderId } from '../services/orderRefs';
import { customerAppBaseUrl } from '../lib/origins';
import { publicMemo } from '../lib/publicMemo';
import { durableLimit, memoryLimit } from '../lib/rateLimit';
import { isValidNormalizedPhone, normalizePhone } from '../lib/phone';
import {
  CHECKER_ORDER_RE,
  getCheckerCatalog,
  getCheckerOrder,
  listCheckerOrdersForPhone,
  readCheckerPins,
  refreshCheckerOrder,
  resendChecker,
  startCheckerCheckout,
  toCustomerCheckerOrder,
  verifyCheckerAccess,
  findCheckerWithPhone,
} from '../services/checkerOrders';
import { getSettings } from '../services/settings';
import { parseBody, requireIdempotencyKey, scopedId } from './customer/helpers';
import type { AuthVariables, Env } from '../types/env';

/**
 * Results checkers without an account (/public/checkers/*).
 *
 * The order ID alone shows the status, never the PIN. The PIN needs the
 * private key from the buyer's link (sent after # so it stays out of
 * server logs; posted in the body here). Wrong keys lock the order after
 * 10 tries, and every route is rate-limited by IP.
 */
const router = new Hono<{ Bindings: Env; Variables: AuthVariables }>();

function clientIp(c: Context): string {
  return c.req.header('CF-Connecting-IP') ?? c.req.header('X-Forwarded-For')?.split(',')[0]?.trim() ?? 'unknown';
}

router.use('/checkers/*', async (c, next) => {
  memoryLimit(`pubchk:${clientIp(c)}`, 120, 60);
  await next();
});

/** GET /public/checkers — exams, prices, stock, the results website. */
router.get('/checkers', async (c) => {
  const catalog = await publicMemo('checkers:catalog', 30_000, () => getCheckerCatalog(c.env));
  c.header('Cache-Control', 'public, max-age=30');
  return c.json(catalog);
});

/** POST /public/checkers/orders (Idempotency-Key) — guest checkout. */
router.post('/checkers/orders', async (c) => {
  const key = requireIdempotencyKey(c);
  const body = await parseBody(c, CreateCheckerOrderInputSchema);
  const orderId = await scopedId('pjk_', 'guest', key);
  if (!(await getCheckerOrder(c.env, orderId))) {
    await durableLimit(c.env, `chkorder:${clientIp(c)}`, 8, 600, 'checkout attempts');
    await durableLimit(c.env, `chkorder-to:${normalizePhone(body.phone)}`, 12, 3600, 'checkout attempts for this number');
  }
  const { payments } = await getSettings(c.env);
  const base = customerAppBaseUrl(c.req.header('Origin'), c.env.CUSTOMER_APP_URL);
  const r = await startCheckerCheckout(c.env, {
    orderId,
    projectId: 'guest',
    customerUid: '',
    guest: true,
    customerEmail: body.email ?? null,
    exam: body.exam,
    phone: body.phone,
    callbackUrl: base ? `${base}/checkers/orders/${orderId}` : undefined,
    channels: body.method ? [body.method] : undefined,
    serviceChargePercent: payments.serviceChargePercent,
    promoCode: body.promoCode,
    expectedPricePesewas: body.expectedPricePesewas,
    // The checker buyer's phone is their own contact.
    marketing: await prepareOrderMarketing(c.env, { source: 'checkout_checker', input: body.marketing, guestPhone: body.phone, guestEmail: body.email ?? null }),
  });
  c.header('Cache-Control', 'no-store');
  return c.json({ order: toCustomerCheckerOrder(r.order), checkoutUrl: r.checkoutUrl, accessCode: r.accessCode, accessKey: r.accessKey }, 201);
});

async function load(env: Env, id: string) {
  const order = CHECKER_ORDER_RE.test(id) ? await getCheckerOrder(env, id) : null;
  if (!order) throw new HTTPException(404, { message: 'Order not found. Check the order ID and try again.' });
  return order;
}

/** GET /public/checkers/orders/:id — status only (no PIN). */
router.get('/checkers/orders/:id', async (c) => {
  c.header('Cache-Control', 'no-store');
  return c.json({ order: toCustomerCheckerOrder(await load(c.env, c.req.param('id'))) });
});

/** POST /public/checkers/orders/:id/refresh — confirm payment, continue a stalled purchase. */
router.post('/checkers/orders/:id/refresh', async (c) => {
  const order = await load(c.env, c.req.param('id'));
  c.header('Cache-Control', 'no-store');
  if (order.orderStatus === 'delivered' || order.orderStatus === 'refunded' || order.orderStatus === 'cancelled') {
    return c.json({ order: toCustomerCheckerOrder(order) });
  }
  await durableLimit(c.env, `chkref:${order.id}`, 20, 60, 'status checks for this order');
  const fresh = await refreshCheckerOrder(c.env, order.id);
  return c.json({ order: toCustomerCheckerOrder(fresh), gatewayStatus: fresh.orderStatus === 'pending_payment' ? gatewayStatusOf(fresh.paymentReference) : null });
});

/** POST /public/checkers/orders/:id/pins { key } — the serial and PIN, with the private key. */
router.post('/checkers/orders/:id/pins', async (c) => {
  await durableLimit(c.env, `chkpin:${clientIp(c)}`, 30, 600, 'checker lookups');
  const { key } = await parseBody(c, CheckerAccessInputSchema);
  const order = await load(c.env, c.req.param('id'));
  await verifyCheckerAccess(c.env, order, key);
  c.header('Cache-Control', 'no-store');
  const pins = order.orderStatus === 'delivered' ? await readCheckerPins(c.env, order) : [];
  return c.json({ order: toCustomerCheckerOrder(order), pins });
});

/**
 * POST /public/checkers/orders/:id/resend — text the checker again to the
 * phone number used at purchase (only that number), once per 10 minutes.
 * The order ID is enough: the SMS can only go to the buyer's own phone.
 */
router.post('/checkers/orders/:id/resend', async (c) => {
  await durableLimit(c.env, `chkresend:${clientIp(c)}`, 6, 3600, 'resend requests');
  const order = await load(c.env, c.req.param('id'));
  const r = await resendChecker(c.env, order.id, 'buyer');
  return c.json({ sent: r.sent, nextAllowedAt: r.nextAllowedAt, to: `${order.phone.slice(0, 5)}•••${order.phone.slice(-3)}` });
});

/**
 * POST /public/checkers/find {orderId, phone} — "Find my checker" on a new
 * device: the order ID plus the phone it was bought for opens the serial
 * and PIN, and returns the private key for this device. Limited per visitor
 * and per order (wrong numbers lock the order like wrong links).
 */
router.post('/checkers/find', async (c) => {
  await durableLimit(c.env, `chkfind:${clientIp(c)}`, 10, 600, 'checker lookups');
  const { orderId: typed, phone } = await parseBody(c, FindCheckerInputSchema);
  // The long ID or the short reference (PJC-2612-0001). Either way the phone
  // number below must match, with the same attempt limits.
  const ref = parseOrderRef(typed);
  if (ref && !ref.startsWith('PJC-')) throw new HTTPException(400, { message: 'That reference isn\'t a results checker. Checker orders start with PJC-.' });
  const orderId = ref ? await resolveOrderId(c.env, 'checkerOrders', ref) : typed.toLowerCase();
  const order = orderId && CHECKER_ORDER_RE.test(orderId) ? await getCheckerOrder(c.env, orderId) : null;
  if (!order || order.paymentStatus !== 'paid') {
    throw new HTTPException(404, { message: 'No paid checker with that order reference. Check it on your text or receipt (it starts with PJC-).' });
  }
  await durableLimit(c.env, `chkfind-order:${order.id}`, 10, 3600, 'lookups for this order');
  const key = await findCheckerWithPhone(c.env, order, phone);
  c.header('Cache-Control', 'no-store');
  const pins = order.orderStatus === 'delivered' ? await readCheckerPins(c.env, order) : [];
  return c.json({ order: toCustomerCheckerOrder(order), pins, key });
});

/** GET /public/checkers/track?q=<order ID or phone> — status only. */
router.get('/checkers/track', async (c) => {
  const q = (c.req.query('q') ?? '').trim().toLowerCase();
  if (!q) throw new HTTPException(400, { message: 'Enter an order ID or a phone number.' });
  await durableLimit(c.env, `chktrack:${clientIp(c)}`, 30, 600, 'tracking lookups');
  c.header('Cache-Control', 'no-store');
  // A short reference is easy to guess: it only finds the order together with
  // its phone number, through Find my checker (which has attempt limits).
  if (parseOrderRef(q)) {
    throw new HTTPException(400, { message: 'To look up an order by its reference (PJC-…), use Find my checker with the phone number it was bought for.' });
  }
  if (q.startsWith('pjk_')) {
    const o = CHECKER_ORDER_RE.test(q) ? await getCheckerOrder(c.env, q) : null;
    return c.json({ orders: o && o.paymentStatus === 'paid' ? [publicTracked(o)] : [] });
  }
  const phone = normalizePhone(q);
  if (!phone.startsWith('233') || phone.length !== 12 || !isValidNormalizedPhone(phone)) {
    throw new HTTPException(400, { message: 'Enter a valid Ghana number (e.g. 024 123 4567) or an order ID.' });
  }
  return c.json({ orders: (await listCheckerOrdersForPhone(c.env, phone)).map(publicTracked) });
});

/** Status-only tracking shows the phone partly hidden (055****207). */
function publicTracked(o: Parameters<typeof toCustomerCheckerOrder>[0]) {
  const v = toCustomerCheckerOrder(o);
  return { ...v, phone: maskPhone(v.phone) };
}

export { router as publicCheckersRouter };
