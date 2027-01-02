import { Hono } from 'hono';
import { StopOffersInputSchema } from '@profjero/shared';
import { durableLimit } from '../lib/rateLimit';
import { parseBody } from './customer/helpers';
import { optOutContact } from '../services/buyers';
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
