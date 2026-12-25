import { Hono } from 'hono';
import { AnnouncementInputSchema } from '@profjero/shared';
import { requireRole } from '../middleware/roles';
import { parseBody } from './customer/helpers';
import { createAnnouncement, endAnnouncement, listAnnouncements, liveFor, updateAnnouncement } from '../services/announcements';
import type { AuthVariables, Env } from '../types/env';

/**
 * Admin → Announcements. Mounted at /admin/announcements.
 * Every signed-in admin sees the live ones for the admin site; only super
 * admins and admins create, edit or end them.
 */
export const adminAnnouncementsRouter = new Hono<{ Bindings: Env; Variables: AuthVariables }>();

const EDITORS = ['super_admin', 'admin'] as const;

/** GET /admin/announcements/active — what to show in the admin site now (shared cache, no database read). */
adminAnnouncementsRouter.get('/active', async (c) => {
  c.header('Cache-Control', 'private, max-age=60');
  return c.json({ announcements: await liveFor(c.env, 'admin') });
});

/** GET /admin/announcements — every announcement with its status (history). */
adminAnnouncementsRouter.get('/', async (c) => {
  c.header('Cache-Control', 'private, no-store');
  return c.json({ announcements: await listAnnouncements(c.env) });
});

adminAnnouncementsRouter.post('/', requireRole(...EDITORS), async (c) => {
  const input = await parseBody(c, AnnouncementInputSchema);
  const a = await createAnnouncement(c.env, input, `admin:${c.get('admin').uid}`);
  return c.json({ announcement: a }, 201);
});

adminAnnouncementsRouter.put('/:id', requireRole(...EDITORS), async (c) => {
  const input = await parseBody(c, AnnouncementInputSchema);
  return c.json({ announcement: await updateAnnouncement(c.env, c.req.param('id'), input, `admin:${c.get('admin').uid}`) });
});

adminAnnouncementsRouter.post('/:id/end', requireRole(...EDITORS), async (c) => {
  return c.json({ announcement: await endAnnouncement(c.env, c.req.param('id'), `admin:${c.get('admin').uid}`) });
});
