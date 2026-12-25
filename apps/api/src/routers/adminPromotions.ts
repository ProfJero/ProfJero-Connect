import { Hono } from 'hono';
import { z } from 'zod';
import { PromotionInputSchema } from '@profjero/shared';
import { requireRole } from '../middleware/roles';
import { publicMemo } from '../lib/publicMemo';
import { createPromotion, endPromotion, listPromotions, promoMargins, promoReport, updatePromotion } from '../services/promotions';
import type { AuthVariables, Env } from '../types/env';

/**
 * Admin → Promotions. Mounted at /admin/promotions. Money roles see them
 * (with profit); super admins and admins create, edit or end them.
 */
export const adminPromotionsRouter = new Hono<{ Bindings: Env; Variables: AuthVariables }>();

const EDITORS = ['super_admin', 'admin'] as const;
const MONEY = ['super_admin', 'admin', 'finance'] as const;

adminPromotionsRouter.get('/', requireRole(...MONEY), async (c) => {
  return c.json({ promotions: await listPromotions(c.env) });
});

/** The margin table for a draft: every item it covers, its promo price and profit. */
const MarginDraftSchema = z.object({
  discountType: z.enum(['percent', 'fixed', 'bonus_units']),
  value: z.number().positive().max(100_000),
  service: z.enum(['all', 'data', 'checkers', 'sms']),
  networks: z.array(z.string().max(20)).max(3).default([]),
  bundleIds: z.array(z.string().max(100)).max(100).default([]),
  minPurchaseGhs: z.number().min(0).max(100_000).default(0),
});
adminPromotionsRouter.post('/margins', requireRole(...MONEY), async (c) => {
  const draft = MarginDraftSchema.parse(await c.req.json().catch(() => ({})));
  return c.json({ rows: await promoMargins(c.env, draft) });
});

adminPromotionsRouter.get('/:id/report', requireRole(...MONEY), async (c) => {
  const id = c.req.param('id');
  // Shared for 5 minutes: reading every order that used a promo isn't free.
  return c.json({ report: await publicMemo(`promo-report:${id}`, 300_000, () => promoReport(c.env, id)) });
});

adminPromotionsRouter.post('/', requireRole(...EDITORS), async (c) => {
  const p = await createPromotion(c.env, await c.req.json().catch(() => ({})), `admin:${c.get('admin').uid}`);
  return c.json({ promotion: p }, 201);
});

adminPromotionsRouter.put('/:id', requireRole(...EDITORS), async (c) => {
  return c.json({ promotion: await updatePromotion(c.env, c.req.param('id'), await c.req.json().catch(() => ({})), `admin:${c.get('admin').uid}`) });
});

adminPromotionsRouter.post('/:id/end', requireRole(...EDITORS), async (c) => {
  return c.json({ promotion: await endPromotion(c.env, c.req.param('id'), `admin:${c.get('admin').uid}`) });
});

export { PromotionInputSchema };
