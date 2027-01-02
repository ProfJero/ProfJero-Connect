import { Hono } from 'hono';
import { OrderOffersAnswerSchema, OrderOffersKindSchema, StopOffersInputSchema } from '@profjero/shared';
import { HTTPException } from 'hono/http-exception';
import { durableLimit } from '../lib/rateLimit';
import { parseBody } from './customer/helpers';
import { answerOrderOffers, optOutContact, orderOffersAsk } from '../services/buyers';
import type { Env } from '../types/env';

/**
 * POST /public/offers/stop — { contact: phone or email }.
 * The "Stop offers" link in every marketing text lands here. It opts the
 * contact out straight away, everywhere it is listed. The reply never says
 * whether the contact was on the list.
 */
const clientIp = (c: { req: { header: (n: string) => string | undefined } }) => c.req.header('CF-Connecting-IP') ?? 'unknown';

export const publicMarketingRouter = new Hono<{ Bindings: Env }>();

publicMarketingRouter.post('/offers/stop', async (c) => {
  await durableLimit(c.env, `stopoffers:${clientIp(c)}`, 20, 3600, 'requests');
  const { contact } = await parseBody(c, StopOffersInputSchema);
  const changed = await optOutContact(c.env, contact, 'stop_link');
  if (changed) console.log(`[offers] opt-out via stop link: ${changed} listing(s)`);
  c.header('Cache-Control', 'no-store');
  return c.json({ ok: true, message: "Done. You won't get offers from ProfJero Connect any more. Order updates and receipts still come as usual." });
});

/**
 * GET /public/offers/ask?kind=data|checker&order=<private order ID>
 * Whether a guest's order page may offer the one-tap "keep me posted".
 * Never for members, unpaid or failed orders, anyone who ticked the box,
 * answered already, opted in or out, or said no in the last 90 days.
 */
publicMarketingRouter.get('/offers/ask', async (c) => {
  const kind = OrderOffersKindSchema.safeParse(c.req.query('kind'));
  const order = c.req.query('order') ?? '';
  const prefix = kind.success && kind.data === 'data' ? 'pjd_' : 'pjk_';
  c.header('Cache-Control', 'no-store');
  if (!kind.success || !new RegExp(`^${prefix}[a-f0-9]{24}$`).test(order)) return c.json({ ask: false, ownNumberFor: null, hasEmail: false });
  return c.json(await orderOffersAsk(c.env, kind.data, order));
});

/** POST /public/offers/ask { kind, order, yes, ownNumber? } */
publicMarketingRouter.post('/offers/ask', async (c) => {
  await durableLimit(c.env, `offersask:${clientIp(c)}`, 20, 3600, 'requests');
  const body = await parseBody(c, OrderOffersAnswerSchema);
  if ((body.kind === 'data') !== body.order.startsWith('pjd_')) throw new HTTPException(400, { message: 'That order ID does not match.' });
  const r = await answerOrderOffers(c.env, { kind: body.kind, orderId: body.order, yes: body.yes, ownNumber: body.ownNumber });
  c.header('Cache-Control', 'no-store');
  return c.json(r);
});
