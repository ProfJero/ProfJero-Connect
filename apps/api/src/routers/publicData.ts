import { prepareOrderMarketing } from '../services/buyers';
import { deliveryEstimate, type DeliveryEstimate } from '../services/deliveryEstimate';
import { maskPhone, parseOrderRef } from '@profjero/shared';
import { resolveOrderId } from '../services/orderRefs';
import { publicMemo } from '../lib/publicMemo';
import { gatewayStatusOf } from '../providers/paystackClient';
import { checkNumberForNetwork, NUMBER_ALREADY_WAITING_MESSAGE, waitingOrderFor } from '../services/numberCheck';
import { getBundle } from '../repositories/dataBundles';
import { Hono, type Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { BUSINESS_DEFAULTS, tidyAddress, waDigits, GuestDataOrderInputSchema, canonicalNetwork, resolveServiceBadges, publicTheme, ThemeIdSchema, type BusinessDetails, type DataOrder, type TrackedDataOrder } from '@profjero/shared';
import { customerAppBaseUrl } from '../lib/origins';
import { durableLimit, memoryLimit } from '../lib/rateLimit';
import { isValidNormalizedPhone, normalizePhone } from '../lib/phone';
import { detectGhanaNetwork } from '@profjero/shared/networks';
import { getCustomerCatalog } from '../services/dataService';
import { GUEST_PROJECT_ID, refreshDataOrder, startDataCheckout, toCustomerOrder } from '../services/dataOrders';
import { dataNightNotice, dataSalesStatus } from '../services/dataProviderGuard';
import { getOrder, listOrdersForRecipient } from '../repositories/dataOrders';
import { getSettings } from '../services/settings';
import { liveFor } from '../services/announcements';
import { firestoreCount } from '../lib/firestore';
import { z } from 'zod';
import { checkerPrices, livePromotions, quoteCheckout } from '../services/promotions';
import { priceCustomTopup } from '../services/topups';
import { parseBody, requireIdempotencyKey, scopedId } from './customer/helpers';
import type { AuthVariables, Env } from '../types/env';
import { complaintView, createComplaint, replyComplaint } from './complaintRoutes';

/**
 * Data bundles without an account (/public/data/*): browse, buy, follow
 * an order, and track orders by order ID or phone number.
 *
 * Nothing here needs a login, so every route is rate-limited by client IP
 * and nothing returned includes costs, emails, payment or provider details.
 */
const router = new Hono<{ Bindings: Env; Variables: AuthVariables }>();

const ORDER_ID_RE = /^pjd_[a-f0-9]{24}$/;

function clientIp(c: Context): string {
  return c.req.header('CF-Connecting-IP') ?? c.req.header('X-Forwarded-For')?.split(',')[0]?.trim() ?? 'unknown';
}

// Cheap per-isolate cap on every public data call.
router.use('*', async (c, next) => {
  memoryLimit(`pubdata:${clientIp(c)}`, 120, 60);
  await next();
});

/**
 * GET /public/business — who runs the platform (Terms, Privacy, footer).
 * Settings → General, with the built-in details as fallbacks. Public data
 * only; cached briefly by browsers and the edge.
 */
router.get('/business', async (c) => {
  const g = await publicMemo('settings:general', 30_000, async () => (await getSettings(c.env)).general);
  // Saved values are placed mid-sentence; a trailing full stop would double up.
  const t = (v: string | null | undefined) => (v ?? '').trim().replace(/[.\s]+$/, '') || null;
  const b: BusinessDetails = {
    legalName: t(g.legalName) || BUSINESS_DEFAULTS.legalName,
    tradingName: t(g.platformName) || BUSINESS_DEFAULTS.tradingName,
    address: (g.address ? tidyAddress(g.address) : '') || BUSINESS_DEFAULTS.address,
    phone: t(g.supportPhone) || BUSINESS_DEFAULTS.phone,
    email: t(g.supportEmail) || BUSINESS_DEFAULTS.email,
    registrationNumber: t(g.registrationNumber),
  };
  b.whatsapp = waDigits(t(g.whatsappNumber) || b.phone) || null;
  b.whatsappChannel = g.whatsappChannelUrl ?? null;
  c.header('Cache-Control', 'public, max-age=300');
  return c.json({ business: b });
});

let homeStatsCache: { value: { smsDelivered: number; bundlesDelivered: number }; expires: number } | null = null;

/** Real totals, counted on the server and cached for an hour. */
async function homeStats(env: Env) {
  if (homeStatsCache && homeStatsCache.expires > Date.now()) return homeStatsCache.value;
  const [smsDelivered, bundlesDelivered] = await Promise.all([
    firestoreCount(env, 'smsRecords', [{ field: 'status', op: 'EQUAL', value: 'delivered' }]),
    firestoreCount(env, 'dataOrders', [{ field: 'orderStatus', op: 'EQUAL', value: 'delivered' }]),
  ]);
  homeStatsCache = { value: { smsDelivered, bundlesDelivered }, expires: Date.now() + 3_600_000 };
  return homeStatsCache.value;
}

/**
 * GET /public/home — the home page's optional extras, all set in admin →
 * Settings → General: the WhatsApp link, the stats strip (only when turned
 * on) and real testimonials (empty = section hidden).
 */
/** Service badges ("New", "Soon"…) from admin → Settings → Services, resolved for today. */
async function serviceBadges(env: Env) {
  return resolveServiceBadges(await publicMemo('settings:services', 60_000, async () => (await getSettings(env)).services));
}

/**
 * GET /public/announcements — banners, pop-ups and "new version" prompts live
 * now on the customer site. From the shared settings cache: no database read
 * per page view.
 */
const PromoCheckSchema = z.object({
  code: z.string().trim().min(1).max(24),
  service: z.enum(['data', 'checkers', 'sms']),
  bundleId: z.string().max(100).optional(),
  exam: z.enum(['bece', 'wassce']).optional(),
  packageId: z.string().max(100).optional(),
  units: z.number().int().positive().max(10_000_000).optional(),
  amountGhs: z.number().positive().max(10_000_000).optional(),
  phone: z.string().max(20).optional(),
});

/**
 * GET /public/promotions — live sale offers (no codes, no limits), for showing
 * crossed-out prices. Shared settings cache: no database read.
 */
router.get('/promotions', async (c) => {
  const live = await livePromotions(c.env);
  c.header('Cache-Control', 'public, max-age=60');
  return c.json({
    sales: live
      .filter((p) => p.kind === 'sale')
      .map((p) => ({ id: p.id, name: p.name, badge: p.badge, discountType: p.discountType, value: p.value, service: p.service, networks: p.networks, bundleIds: p.bundleIds, minPurchaseGhs: p.minPurchaseGhs, endsAt: p.endsAt, newCustomersOnly: p.newCustomersOnly })),
    codesAvailable: live.some((p) => p.kind === 'code'),
  });
});

/**
 * POST /public/promotions/check — what a code does to one item, before paying.
 * Rate-limited per visitor so codes can't be guessed. Limits per customer are
 * checked again at checkout.
 */
router.post('/promotions/check', async (c) => {
  await durableLimit(c.env, `promocheck:${clientIp(c)}`, 20, 600, 'code checks');
  const body = PromoCheckSchema.parse(await c.req.json().catch(() => ({})));
  let pricePesewas: number;
  let units: number | undefined;
  let network: string | undefined;
  let costGhs: number | null = null;
  if (body.service === 'data') {
    const b = body.bundleId ? await getBundle(c.env, body.bundleId) : null;
    if (!b || !b.active || !b.availableToCustomers) throw new HTTPException(404, { message: 'That bundle is not available right now.' });
    pricePesewas = Math.round(b.sellPriceGhs * 100);
    network = b.network;
    costGhs = b.providerCostGhs;
  } else if (body.service === 'checkers') {
    const item = (await checkerPrices(c.env)).find((x) => x.exam === body.exam);
    if (!item) throw new HTTPException(404, { message: 'That checker is not on sale right now.' });
    pricePesewas = Math.round(item.priceGhs * 100);
    costGhs = item.costGhs;
  } else if (body.packageId) {
    const { getPackageById } = await import('../repositories/pricing');
    const pkg = await getPackageById(c.env, body.packageId);
    if (!pkg || !pkg.active || pkg.service !== 'sms') throw new HTTPException(404, { message: 'That package is not available.' });
    pricePesewas = Math.round(pkg.priceGhs * 100);
    units = pkg.units;
  } else {
    const q = await priceCustomTopup(c.env, { units: body.units, amountGhs: body.amountGhs });
    pricePesewas = q.amountPesewas;
    units = q.units;
  }
  const phone = body.phone ? normalizePhone(body.phone) : null;
  const quote = await quoteCheckout(
    c.env,
    { service: body.service, pricePesewas, units, network, bundleId: body.bundleId },
    { guest: true, phone, projectId: GUEST_PROJECT_ID },
    { code: body.code, costGhs },
  );
  c.header('Cache-Control', 'no-store');
  const applied = quote.effect && quote.effect.code === body.code.toUpperCase() ? quote.effect : null;
  return c.json({
    valid: !!applied,
    message: applied ? null : quote.codeError ?? "That code isn't valid.",
    fullPriceGhs: pricePesewas / 100,
    priceGhs: (applied ?? quote.effect)?.pricePesewas !== undefined ? (applied ?? quote.effect)!.pricePesewas / 100 : pricePesewas / 100,
    discountGhs: applied ? applied.discountPesewas / 100 : 0,
    bonusUnits: applied ? applied.bonusUnits : 0,
    name: applied?.name ?? null,
  });
});

router.get('/announcements', async (c) => {
  c.header('Cache-Control', 'public, max-age=60');
  return c.json({ announcements: await publicMemo('announcements:customer', 30_000, () => liveFor(c.env, 'customer')) });
});

/**
 * GET /public/theme — the seasonal theme showing now (null: none). From the
 * shared settings cache: no database read. ?preview=<theme> returns that theme
 * whatever the schedule, for the admin preview; it only affects whoever opens it.
 */
router.get('/theme', async (c) => {
  const preview = ThemeIdSchema.safeParse(c.req.query('preview'));
  const appearance = await publicMemo('settings:appearance', 30_000, async () => (await getSettings(c.env)).appearance);
  const theme = publicTheme(appearance, new Date(), preview.success ? preview.data : null);
  c.header('Cache-Control', preview.success ? 'no-store' : 'public, max-age=300');
  return c.json({ theme });
});

/** GET /public/services — the badge to show next to each service (null: none). */
router.get('/services', async (c) => {
  c.header('Cache-Control', 'public, max-age=60');
  return c.json({ badges: await serviceBadges(c.env) });
});

router.get('/home', async (c) => {
  const g = await publicMemo('settings:general', 30_000, async () => (await getSettings(c.env)).general);
  let stats: { smsDelivered: number; bundlesDelivered: number } | null = null;
  if (g.homeShowStats) {
    try {
      stats = await homeStats(c.env);
    } catch (err) {
      console.error('[public/home] stats failed:', err instanceof Error ? err.message : err);
    }
  }
  const wa = waDigits(g.whatsappNumber || g.supportPhone || BUSINESS_DEFAULTS.phone);
  c.header('Cache-Control', 'public, max-age=300');
  return c.json({
    whatsapp: wa || null,
    whatsappChannel: g.whatsappChannelUrl ?? null,
    stats,
    testimonials: g.homeTestimonials ?? [],
    badges: await serviceBadges(c.env),
  });
});

/** GET /public/data/bundles — what can be bought right now. */
router.get('/data/bundles', async (c) => {
  // Short: a pause or a bundle switched off shows within 15 seconds.
  const [bundles, sales, nightNotice] = await publicMemo('data:bundles', 15_000, () => Promise.all([getCustomerCatalog(c.env), dataSalesStatus(c.env), dataNightNotice(c.env)]));
  const networks = [...new Set(bundles.map((b) => canonicalNetwork(b.network) ?? b.network))];
  c.header('Cache-Control', 'public, max-age=30');
  return c.json({
    bundles: bundles.map((b) => ({ ...b, networkKey: canonicalNetwork(b.network) ?? b.network })),
    networks,
    checkoutEnabled: !sales.paused,
    checkoutMessage: sales.message,
    nightNotice,
  });
});

/**
 * POST /public/data/check-number { recipientNumber, bundleId }
 * Before paying: can this number receive this bundle? MTN only delivers to
 * numbers it has approved. Answers are cached; a failed check returns
 * "not_checked" and never blocks the purchase. No provider details.
 */
router.post('/data/check-number', async (c) => {
  const body = (await c.req.json().catch(() => null)) as { recipientNumber?: unknown; bundleId?: unknown } | null;
  const phone = typeof body?.recipientNumber === 'string' ? body.recipientNumber.slice(0, 20) : '';
  const bundleId = typeof body?.bundleId === 'string' ? body.bundleId.slice(0, 100) : '';
  if (!phone || !bundleId) throw new HTTPException(400, { message: 'recipientNumber and bundleId are required.' });
  await durableLimit(c.env, `numcheck:${clientIp(c)}`, 40, 600, 'number checks');
  const bundle = await getBundle(c.env, bundleId);
  if (!bundle || !bundle.active || !bundle.availableToCustomers) throw new HTTPException(404, { message: 'That bundle is not available right now.' });
  const r = await checkNumberForNetwork(c.env, phone, bundle.network, { trigger: 'number-check' });
  c.header('Cache-Control', 'no-store');
  // Hold until approved: one waiting order per number.
  const waits = r.status === 'not_approved' && (r.policy === 'hold_until_approved' || r.policy === 'dataplug_verification');
  if (waits && (await waitingOrderFor(c.env, normalizePhone(phone)))) {
    return c.json({ status: r.status, canBuy: false, needsConfirm: false, hold: false, verify: false, message: r.policy === 'dataplug_verification' ? NUMBER_ALREADY_WAITING_MESSAGE : 'An order for this number is already waiting for MTN\'s approval. We\'ll send it as soon as the number is approved, so there\'s no need to buy again.' });
  }
  return c.json({
    status: r.status, canBuy: r.canBuy, needsConfirm: r.needsConfirm,
    hold: r.status === 'not_approved' && r.policy === 'hold_until_approved',
    verify: r.status === 'not_approved' && r.policy === 'dataplug_verification',
    message: r.message,
  });
});

/**
 * POST /public/data/check-mtn-number { phone }
 * "Check my number": has MTN approved this number for data bundles? No
 * purchase, no provider names. 5 checks per visitor every 10 minutes;
 * answers are cached (10 minutes for "not yet", 30 days for "approved").
 */
router.post('/data/check-mtn-number', async (c) => {
  const body = (await c.req.json().catch(() => null)) as { phone?: unknown } | null;
  const raw = typeof body?.phone === 'string' ? body.phone.slice(0, 20) : '';
  if (!raw) throw new HTTPException(400, { message: 'Enter an MTN number, e.g. 024 123 4567.' });
  c.header('Cache-Control', 'no-store');
  const phone = normalizePhone(raw);
  if (!phone.startsWith('233') || phone.length !== 12 || !isValidNormalizedPhone(phone)) {
    return c.json({ status: 'invalid', message: 'Enter a valid Ghana mobile number, e.g. 024 123 4567.' });
  }
  const network = detectGhanaNetwork(`0${phone.slice(3)}`);
  if (network !== 'MTN') {
    return c.json({ status: 'not_mtn', message: 'This doesn\'t look like an MTN number. Only MTN numbers need approval: Telecel and AirtelTigo numbers can receive bundles straight away.' });
  }
  await durableLimit(c.env, `mtncheck:${clientIp(c)}`, 5, 600, 'number checks');
  const r = await checkNumberForNetwork(c.env, phone, 'MTN', { trigger: 'check-my-number' });
  const waiting = r.status === 'not_approved' ? await waitingOrderFor(c.env, phone) : null;
  const message = r.status === 'approved'
    ? 'Approved. This number can receive MTN data bundles.'
    : r.status === 'not_approved'
      ? waiting
        ? 'Not approved yet. An order for this number is already waiting: we\'ll send it as soon as MTN approves the number.'
        : r.policy === 'dataplug_verification'
          ? 'Not verified yet. MTN verifies numbers in batches, so it can take several weeks. You can still buy now: the order is delivered once MTN verifies the number, or you get a full refund if it can\'t be delivered.'
          : r.policy === 'hold_until_approved'
          ? 'Not approved yet. This is common with new SIMs. You can still buy now: we\'ll hold the order and send it as soon as MTN approves the number, or refund you in full.'
          : r.policy === 'allow_with_warning'
            ? 'Not approved yet. This is common with new SIMs. You can still buy, but delivery may fail; you\'d be refunded in full automatically.'
            : 'Not approved yet. This is common with new SIMs. Please try again later, or use another MTN number.'
      : 'We couldn\'t check this number right now. Please try again in a few minutes.';
  return c.json({ status: r.status === 'not_needed' ? 'not_checked' : r.status, message, checkedAt: r.checkedAt });
});

/**
 * POST /public/data/orders  (Idempotency-Key required)
 * Starts a guest checkout; returns the order, `checkoutUrl` and `accessCode`.
 */
router.post('/data/orders', async (c) => {
  const key = requireIdempotencyKey(c);
  const body = await parseBody(c, GuestDataOrderInputSchema);
  const { payments } = await getSettings(c.env);
  const sales = await dataSalesStatus(c.env);
  if (sales.paused) throw new HTTPException(503, { message: sales.message ?? 'Data purchases are temporarily paused.' });
  const orderId = await scopedId('pjd_', GUEST_PROJECT_ID, key);
  if (!(await getOrder(c.env, orderId))) {
    const ip = clientIp(c);
    await durableLimit(c.env, `guestorder:${ip}`, 8, 600, 'checkout attempts');
    const recipient = normalizePhone(body.recipientNumber);
    await durableLimit(c.env, `guestorder-to:${recipient}`, 12, 3600, 'checkout attempts for this number');
  }
  const base = customerAppBaseUrl(c.req.header('Origin'), c.env.CUSTOMER_APP_URL);
  const { order, checkoutUrl, accessCode } = await startDataCheckout(c.env, {
    orderId,
    projectId: GUEST_PROJECT_ID,
    customerUid: '',
    customerEmail: body.email ?? null,
    guest: true,
    bundleId: body.bundleId,
    recipientNumber: body.recipientNumber,
    callbackUrl: base ? `${base}/data/complete` : undefined,
    channels: body.method ? [body.method] : undefined,
    serviceChargePercent: payments.serviceChargePercent,
    acceptDeliveryRisk: body.acceptDeliveryRisk,
    promoCode: body.promoCode,
    expectedPricePesewas: body.expectedPricePesewas,
    // The recipient number is listed only if the buyer ticked the box AND said it is their own.
    marketing: await prepareOrderMarketing(c.env, {
      source: 'checkout_data',
      input: body.marketing,
      guestPhone: body.marketing?.optIn && body.marketing.ownNumber === true ? body.recipientNumber : null,
      guestEmail: body.email ?? null,
    }),
  });
  return c.json({ order: toCustomerOrder(order), checkoutUrl, accessCode }, 201);
});

async function loadById(env: Env, id: string): Promise<DataOrder> {
  if (!ORDER_ID_RE.test(id)) throw new HTTPException(404, { message: 'Order not found. Check the order ID and try again.' });
  const order = await getOrder(env, id);
  if (!order) throw new HTTPException(404, { message: 'Order not found. Check the order ID and try again.' });
  return order;
}

/** GET /public/data/orders/:id — anyone holding the (unguessable) order ID. */
router.get('/data/orders/:id', async (c) => {
  return c.json({ order: toCustomerOrder(await loadById(c.env, c.req.param('id'))) });
});

/**
 * "Report a problem" for guests. Needs the long private order ID (from the
 * order link or receipt); a short reference never opens a report.
 */
router.get('/data/orders/:id/complaint', async (c) => c.json(await complaintView(c.env, await loadById(c.env, c.req.param('id')))));
router.post('/data/orders/:id/complaint', async (c) => {
  const order = await loadById(c.env, c.req.param('id'));
  return c.json(await createComplaint(c.env, order, await c.req.json().catch(() => null), 'guest'), 201);
});
router.post('/data/orders/:id/complaint/reply', async (c) => c.json(await replyComplaint(c.env, await loadById(c.env, c.req.param('id')), await c.req.json().catch(() => null))));

/** POST /public/data/orders/:id/refresh — confirm payment / check delivery. */
router.post('/data/orders/:id/refresh', async (c) => {
  const order = await loadById(c.env, c.req.param('id'));
  if (order.orderStatus === 'delivered' || order.orderStatus === 'refunded') {
    return c.json({ order: toCustomerOrder(order) });
  }
  await durableLimit(c.env, `dataref:${order.id}`, 20, 60, 'status checks for this order');
  const fresh = await refreshDataOrder(c.env, order.id);
  return c.json({ order: toCustomerOrder(fresh), gatewayStatus: fresh.orderStatus === 'pending_payment' ? gatewayStatusOf(fresh.paymentReference ?? fresh.id) : null });
});

function toTracked(o: DataOrder): TrackedDataOrder {
  return {
    id: o.id,
    ref: o.ref ?? null,
    bundleLabel: o.bundleLabel,
    network: o.network,
    size: o.size,
    // Public tracking: the number partly hidden (055****207).
    recipientNumber: maskPhone(o.recipientNumber),
    orderStatus: o.orderStatus,
    paymentStatus: o.paymentStatus,
    createdAt: o.createdAt,
    completedAt: o.completedAt,
  };
}

/**
 * GET /public/data/delivery-estimates — how long data is taking right now,
 * per network, in our own wording. Shared by all visitors for a minute.
 */
router.get('/data/delivery-estimates', async (c) => {
  const estimates = await publicMemo('data:estimates', 60_000, async () => {
    const out: Record<string, DeliveryEstimate | null> = {};
    for (const n of ['MTN', 'Telecel', 'AirtelTigo']) out[n] = await deliveryEstimate(c.env, n).catch(() => null);
    return out;
  });
  c.header('Cache-Control', 'public, max-age=60');
  return c.json({ estimates });
});

/**
 * GET /public/data/track?q=<order ID or phone number>
 * An order ID returns that order; a phone number returns the latest paid
 * orders sent to it (unpaid checkouts are left out).
 */
router.get('/data/track', async (c) => {
  const q = (c.req.query('q') ?? '').trim();
  if (!q) throw new HTTPException(400, { message: 'Enter an order ID or a phone number.' });
  await durableLimit(c.env, `track:${clientIp(c)}`, 30, 600, 'tracking lookups');

  // A short reference (PJD-2612-0001) is easy to guess, so it only finds an
  // order together with the phone number it was for. A wrong number and an
  // unknown reference look the same.
  const ref = parseOrderRef(q);
  if (ref) {
    if (!ref.startsWith('PJD-')) throw new HTTPException(400, { message: 'That reference isn\'t a data order. Data orders start with PJD-.' });
    const phoneIn = normalizePhone((c.req.query('phone') ?? '').trim());
    if (!phoneIn.startsWith('233') || phoneIn.length !== 12 || !isValidNormalizedPhone(phoneIn)) {
      throw new HTTPException(400, { message: 'Enter the phone number the order was for, too.' });
    }
    const id = await resolveOrderId(c.env, 'dataOrders', ref);
    const order = id ? await getOrder(c.env, id) : null;
    return c.json({ orders: order && order.recipientNumber === phoneIn && order.paymentStatus === 'paid' ? [toTracked(order)] : [] });
  }
  if (q.toLowerCase().startsWith('pjd_')) {
    const order = await getOrder(c.env, ORDER_ID_RE.test(q.toLowerCase()) ? q.toLowerCase() : '');
    return c.json({ orders: order ? [toTracked(order)] : [] });
  }
  const phone = normalizePhone(q);
  if (!phone.startsWith('233') || phone.length !== 12 || !isValidNormalizedPhone(phone)) {
    throw new HTTPException(400, { message: 'Enter a valid Ghana number (e.g. 024 123 4567) or your order reference (e.g. PJD-2612-0001).' });
  }
  const orders = (await listOrdersForRecipient(c.env, phone, 20))
    .filter((o) => o.paymentStatus === 'paid')
    .slice(0, 10);
  return c.json({ orders: orders.map(toTracked) });
});

export { router as publicDataRouter };
