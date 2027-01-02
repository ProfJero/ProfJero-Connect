import { adminCustomersRouter } from './adminCustomers';
import { sharedMemo } from '../lib/sharedCache';
import { Hono } from 'hono';
import { currentYear, getProfitReport, getYearProfitReport } from '../services/profitReport';
import { getAnnualReport, reportYears } from '../services/annualReport';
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
import { adminAnnouncementsRouter } from './adminAnnouncements';
import { adminPromotionsRouter } from './adminPromotions';
import { adminCheckersRouter } from './adminCheckers';
import { adminPushRouter } from './adminPush';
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
adminRouter.route('/push', adminPushRouter);
// --- GET /admin/reports/profit?days= — SMS and data profit, separately and combined ---
// ?year=YYYY: that calendar year by month (closed months stored once, the current month live).
adminRouter.get('/reports/profit', requireRole('super_admin', 'admin', 'finance'), async (c) => {
  const year = parseYear(c.req.query('year'));
  if (year) {
    // The current month is read live: shared by all admins and servers for 5 minutes.
    const { storedMonths: _s, liveFrom: _l, ...report } = await sharedMemo(c.env, `profitYear:${year}`, 5 * 60_000, () => getYearProfitReport(c.env, year));
    void _s; void _l;
    return c.json(report);
  }
  const raw = Number(c.req.query('days') ?? 30);
  const days = [1, 7, 30, 90, 180, 365].includes(raw) ? raw : 30;
  // Reads every order in the period: shared by all admins and servers for 5 minutes (15 in low-usage mode).
  return c.json(await sharedMemo(c.env, `profit:${days}`, 5 * 60_000, () => getProfitReport(c.env, days)));
});

// --- GET /admin/reports/years — the years with any activity, newest first (for year pickers) ---
adminRouter.get('/reports/years', async (c) => c.json({ years: await reportYears(c.env), current: currentYear() }));

// --- GET /admin/reports/annual?year=YYYY[&refresh=1] — the annual report (refresh: work closed months out again) ---
adminRouter.get('/reports/annual', requireRole('super_admin', 'admin', 'finance'), async (c) => {
  const year = parseYear(c.req.query('year')) ?? currentYear();
  const force = c.req.query('refresh') === '1' && ['super_admin', 'admin'].includes(c.get('admin').role);
  c.header('Cache-Control', 'private, no-store');
  return c.json(force ? await getAnnualReport(c.env, year, { force }) : await sharedMemo(c.env, `annual:${year}`, 5 * 60_000, () => getAnnualReport(c.env, year)));
});

function parseYear(raw: string | undefined): number | null {
  const y = Number(raw);
  return Number.isInteger(y) && y >= 2020 && y <= currentYear() ? y : null;
}

adminRouter.route('/announcements', adminAnnouncementsRouter);
adminRouter.route('/promotions', adminPromotionsRouter);
adminRouter.route('/customers', adminCustomersRouter);
adminRouter.route('/', adminPlatformRouter);