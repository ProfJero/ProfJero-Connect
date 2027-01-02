import { prepareOrderMarketing } from '../../services/buyers';
import { Hono } from 'hono';
import { gatewayStatusOf } from '../../providers/paystackClient';
import { HTTPException } from 'hono/http-exception';
import { CreateDataOrderInputSchema, canonicalNetwork } from '@profjero/shared';
import { customerAppBaseUrl } from '../../lib/origins';
import { durableLimit } from '../../lib/rateLimit';
import { getCustomerCatalog } from '../../services/dataService';
import { refreshDataOrder, startDataCheckout, toCustomerOrder } from '../../services/dataOrders';
import { dataNightNotice, dataSalesStatus } from '../../services/dataProviderGuard';
import { getOrder, listOrdersForProject } from '../../repositories/dataOrders';
import { getSettings } from '../../services/settings';
import { parseBody, parseLimit, requireIdempotencyKey, scopedId } from './helpers';
import type { AuthVariables, Env } from '../../types/env';
import { complaintView, createComplaint, replyComplaint } from '../complaintRoutes';

/**
 * Data bundles for customers: catalogue, checkout and order tracking.
 * Payment is taken per order at checkout (not from the SMS wallet).
 */
const router = new Hono<{ Bindings: Env; Variables: AuthVariables }>();

/** GET /customer/data/bundles — what can be bought right now. */
router.get('/data/bundles', async (c) => {
  const [bundles, sales, nightNotice] = await Promise.all([getCustomerCatalog(c.env), dataSalesStatus(c.env), dataNightNotice(c.env)]);
  const networks = [...new Set(bundles.map((b) => canonicalNetwork(b.network) ?? b.network))];
  return c.json({
    bundles: bundles.map((b) => ({ ...b, networkKey: canonicalNetwork(b.network) ?? b.network })),
    networks,
    checkoutEnabled: !sales.paused,
    checkoutMessage: sales.message,
    nightNotice,
  });
});

/**
 * POST /customer/data/orders  (Idempotency-Key required)
 * Starts checkout for one bundle to one number; returns `checkoutUrl`.
 */
router.post('/data/orders', async (c) => {
  const customer = c.get('customer')!;
  const projectId = c.get('projectId')!;
  const key = requireIdempotencyKey(c);
  const body = await parseBody(c, CreateDataOrderInputSchema);

  const { payments } = await getSettings(c.env);
  const sales = await dataSalesStatus(c.env);
  if (sales.paused) throw new HTTPException(503, { message: sales.message ?? 'Data purchases are temporarily paused.' });
  const orderId = await scopedId('pjd_', projectId, key);
  if (!(await getOrder(c.env, orderId))) {
    await durableLimit(c.env, `dataorder:${projectId}`, 10, 60, 'checkout attempts');
  }
  const base = customerAppBaseUrl(c.req.header('Origin'), c.env.CUSTOMER_APP_URL);
  const { order, checkoutUrl, accessCode } = await startDataCheckout(c.env, {
    orderId,
    projectId,
    customerUid: customer.uid,
    customerEmail: customer.email,
    bundleId: body.bundleId,
    recipientNumber: body.recipientNumber,
    callbackUrl: base ? `${base}/services/data/complete` : undefined,
    channels: body.method ? [body.method] : undefined,
    serviceChargePercent: payments.serviceChargePercent,
    acceptDeliveryRisk: body.acceptDeliveryRisk,
    promoCode: body.promoCode,
    expectedPricePesewas: body.expectedPricePesewas,
    marketing: await prepareOrderMarketing(c.env, {
      source: 'checkout_data',
      input: body.marketing,
      member: { projectId, name: customer.organisationName ?? customer.displayName ?? null, phone: customer.phone ?? null, email: customer.email ?? null },
    }),
  });
  return c.json({ order: toCustomerOrder(order), checkoutUrl, accessCode }, 201);
});

/** GET /customer/data/orders?limit=&before= — newest first. */
router.get('/data/orders', async (c) => {
  const { orders, nextCursor } = await listOrdersForProject(c.env, c.get('projectId')!, {
    limit: parseLimit(c.req.query('limit')),
    before: c.req.query('before') || undefined,
  });
  return c.json({ orders: orders.map(toCustomerOrder), nextCursor });
});

async function loadOwn(c: { env: Env; get: (k: 'projectId') => string | undefined }, id: string) {
  if (!/^pjd_[a-f0-9]{24}$/.test(id)) throw new HTTPException(404, { message: 'Order not found.' });
  const order = await getOrder(c.env, id);
  if (!order || order.projectId !== c.get('projectId')) throw new HTTPException(404, { message: 'Order not found.' });
  return order;
}

router.get('/data/orders/:id', async (c) => {
  return c.json({ order: toCustomerOrder(await loadOwn(c, c.req.param('id'))) });
});

/**
 * POST /customer/data/orders/:id/refresh — the return page and the order
 * page call this to confirm payment / check delivery. Rate-limited per order.
 */
router.post('/data/orders/:id/refresh', async (c) => {
  const order = await loadOwn(c, c.req.param('id'));
  if (order.orderStatus === 'delivered' || order.orderStatus === 'refunded') {
    return c.json({ order: toCustomerOrder(order) });
  }
  await durableLimit(c.env, `dataref:${order.id}`, 20, 60, 'status checks for this order');
  const fresh = await refreshDataOrder(c.env, order.id);
  return c.json({ order: toCustomerOrder(fresh), gatewayStatus: fresh.orderStatus === 'pending_payment' ? gatewayStatusOf(fresh.paymentReference ?? fresh.id) : null });
});

/** "Report a problem" on a delivered order. */
router.get('/data/orders/:id/complaint', async (c) => c.json(await complaintView(c.env, await loadOwn(c, c.req.param('id')))));
router.post('/data/orders/:id/complaint', async (c) => {
  const order = await loadOwn(c, c.req.param('id'));
  return c.json(await createComplaint(c.env, order, await c.req.json().catch(() => null), `customer:${c.get('customer')?.uid ?? 'unknown'}`), 201);
});
router.post('/data/orders/:id/complaint/reply', async (c) => c.json(await replyComplaint(c.env, await loadOwn(c, c.req.param('id')), await c.req.json().catch(() => null))));

export { router as customerDataRouter };
