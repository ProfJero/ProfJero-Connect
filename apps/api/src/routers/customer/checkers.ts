import { prepareOrderMarketing } from '../../services/buyers';
import { Hono } from 'hono';
import { gatewayStatusOf } from '../../providers/paystackClient';
import { HTTPException } from 'hono/http-exception';
import { CreateCheckerOrderInputSchema } from '@profjero/shared';
import { customerAppBaseUrl } from '../../lib/origins';
import { durableLimit } from '../../lib/rateLimit';
import {
  CHECKER_ORDER_RE,
  getCheckerOrder,
  listCheckerOrdersForProject,
  readCheckerPins,
  refreshCheckerOrder,
  resendChecker,
  startCheckerCheckout,
  toCustomerCheckerOrder,
} from '../../services/checkerOrders';
import { getSettings } from '../../services/settings';
import { parseBody, requireIdempotencyKey, scopedId } from './helpers';
import type { AuthVariables, Env } from '../../types/env';

/**
 * Results checkers for signed-in customers. Their own orders show the
 * serial and PIN once bought (no link key needed: ownership is the account).
 */
const router = new Hono<{ Bindings: Env; Variables: AuthVariables }>();

router.post('/checkers/orders', async (c) => {
  const customer = c.get('customer')!;
  const projectId = c.get('projectId')!;
  const key = requireIdempotencyKey(c);
  const body = await parseBody(c, CreateCheckerOrderInputSchema);
  const orderId = await scopedId('pjk_', projectId, key);
  if (!(await getCheckerOrder(c.env, orderId))) await durableLimit(c.env, `chkorder:${projectId}`, 10, 600, 'checkout attempts');
  const { payments } = await getSettings(c.env);
  const base = customerAppBaseUrl(c.req.header('Origin'), c.env.CUSTOMER_APP_URL);
  const r = await startCheckerCheckout(c.env, {
    orderId,
    projectId,
    customerUid: customer.uid,
    guest: false,
    customerEmail: body.email ?? customer.email ?? null,
    exam: body.exam,
    phone: body.phone,
    // Back inside the signed-in dashboard after paying.
    callbackUrl: base ? `${base}/services/checkers/orders/${orderId}` : undefined,
    channels: body.method ? [body.method] : undefined,
    serviceChargePercent: payments.serviceChargePercent,
    promoCode: body.promoCode,
    expectedPricePesewas: body.expectedPricePesewas,
    marketing: await prepareOrderMarketing(c.env, {
      source: 'checkout_checker',
      input: body.marketing,
      member: { projectId, name: customer.organisationName ?? customer.displayName ?? null, phone: customer.phone ?? null, email: customer.email ?? null },
    }),
  });
  c.header('Cache-Control', 'no-store');
  return c.json({ order: toCustomerCheckerOrder(r.order), checkoutUrl: r.checkoutUrl, accessCode: r.accessCode, accessKey: r.accessKey }, 201);
});

router.get('/checkers/orders', async (c) => {
  const orders = await listCheckerOrdersForProject(c.env, c.get('projectId')!);
  return c.json({ orders: orders.filter((o) => o.paymentStatus !== 'pending' || Date.now() - Date.parse(o.createdAt) < 3600_000).map(toCustomerCheckerOrder) });
});

async function loadOwn(env: Env, projectId: string, id: string) {
  const order = CHECKER_ORDER_RE.test(id) ? await getCheckerOrder(env, id) : null;
  if (!order || order.projectId !== projectId) throw new HTTPException(404, { message: 'Order not found.' });
  return order;
}

/** GET /customer/checkers/orders/:id — with the serial and PIN once bought. */
router.get('/checkers/orders/:id', async (c) => {
  const order = await loadOwn(c.env, c.get('projectId')!, c.req.param('id'));
  await durableLimit(c.env, `chkview:${c.get('projectId')}`, 60, 600, 'checker lookups');
  c.header('Cache-Control', 'no-store');
  return c.json({ order: toCustomerCheckerOrder(order), pins: order.orderStatus === 'delivered' ? await readCheckerPins(c.env, order) : [] });
});

router.post('/checkers/orders/:id/refresh', async (c) => {
  const order = await loadOwn(c.env, c.get('projectId')!, c.req.param('id'));
  c.header('Cache-Control', 'no-store');
  if (['delivered', 'refunded', 'cancelled'].includes(order.orderStatus)) return c.json({ order: toCustomerCheckerOrder(order) });
  await durableLimit(c.env, `chkref:${order.id}`, 20, 60, 'status checks for this order');
  const fresh = await refreshCheckerOrder(c.env, order.id);
  return c.json({ order: toCustomerCheckerOrder(fresh), gatewayStatus: fresh.orderStatus === 'pending_payment' ? gatewayStatusOf(fresh.paymentReference) : null });
});

router.post('/checkers/orders/:id/resend', async (c) => {
  const order = await loadOwn(c.env, c.get('projectId')!, c.req.param('id'));
  const r = await resendChecker(c.env, order.id, 'customer');
  return c.json({ sent: r.sent, nextAllowedAt: r.nextAllowedAt });
});

export { router as customerCheckersRouter };
