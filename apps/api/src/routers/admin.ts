import { sharedMemo } from '../lib/sharedCache';
import { Hono } from 'hono';
import { getProfitReport } from '../services/profitReport';
import { requireRole } from '../middleware/roles';
import { AdminHealthResponseSchema, AdminMeResponseSchema } from '@profjero/shared';
import { requireAuth } from '../middleware/auth';
import { adminProjectsRouter } from './adminProjects';
import { adminWalletsRouter } from './adminWallets';
import type { AuthVariables, Env } from '../types/env';
import { adminSmsLogsRouter } from './adminSmsLogs';
import { adminDashboardRouter } from './adminDashboard';
import { adminSenderIdsRouter } from './adminSenderIds';
import { adminPricingRouter } from './adminPricing';
import { adminPaymentsRouter } from './adminPayments';
import { adminProvidersRouter } from './adminProviders';
import { adminPlatformRouter } from './adminPlatform';
import { adminCheckersRouter } from './adminCheckers';
import { auditMiddleware } from '../services/audit';

export const adminRouter = new Hono<{
  Bindings: Env;
  Variables: AuthVariables;
}>();

adminRouter.use('*', requireAuth);
// After auth so the actor is known; records successful mutations.
adminRouter.use('*', auditMiddleware);

adminRouter.get('/me', (c) => {
  const admin = c.get('admin');
  return c.json(AdminMeResponseSchema.parse(admin));
});

adminRouter.get('/health', (c) => {
  const admin = c.get('admin');
  return c.json(
    AdminHealthResponseSchema.parse({
      ok: true,
      adminUid: admin.uid,
      adminRole: admin.role,
      time: new Date().toISOString(),
    }),
  );
});

adminRouter.route('/projects', adminProjectsRouter);
adminRouter.route('/wallets', adminWalletsRouter);
adminRouter.route('/sms', adminSmsLogsRouter);
adminRouter.route('/dashboard', adminDashboardRouter);
adminRouter.route('/sender-ids', adminSenderIdsRouter);
adminRouter.route('/pricing', adminPricingRouter);
adminRouter.route('/payments', adminPaymentsRouter);
adminRouter.route('/providers', adminProvidersRouter);
adminRouter.route('/checkers', adminCheckersRouter);
// --- GET /admin/reports/profit?days= — SMS and data profit, separately and combined ---
adminRouter.get('/reports/profit', requireRole('super_admin', 'admin', 'finance'), async (c) => {
  const raw = Number(c.req.query('days') ?? 30);
  const days = [1, 7, 30, 90, 180, 365].includes(raw) ? raw : 30;
  // Reads every order in the period: shared by all admins and servers for 5 minutes (15 in low-usage mode).
  return c.json(await sharedMemo(c.env, `profit:${days}`, 5 * 60_000, () => getProfitReport(c.env, days)));
});

adminRouter.route('/', adminPlatformRouter);