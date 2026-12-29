import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { PushDeviceInputSchema, PushDeviceUpdateSchema, pushKindsForRole, type AdminPushState } from '@profjero/shared';
import { requireRole } from '../middleware/roles';
import { listMyDevices, pushConfigured, removeDevice, saveDevice, sendTestPush, updateDeviceKinds } from '../services/adminPush';
import type { AuthVariables, Env } from '../types/env';

/** Admin → Settings → Notifications → "Push to this device". Each admin manages only their own devices. */
export const adminPushRouter = new Hono<{ Bindings: Env; Variables: AuthVariables }>();

adminPushRouter.use('*', requireRole('super_admin', 'admin', 'finance'));

async function body<T>(c: { req: { json: () => Promise<unknown> } }, schema: { safeParse: (v: unknown) => { success: true; data: T } | { success: false } }): Promise<T> {
  const raw = await c.req.json().catch(() => null);
  const r = schema.safeParse(raw);
  if (!r.success) throw new HTTPException(400, { message: 'Invalid request.' });
  return r.data;
}

adminPushRouter.get('/', async (c) => {
  const admin = c.get('admin');
  const state: AdminPushState = {
    publicKey: pushConfigured(c.env) ? c.env.VAPID_PUBLIC_KEY! : null,
    allowedKinds: pushKindsForRole(admin.role),
    devices: await listMyDevices(c.env, admin.uid, c.req.query('endpoint') ?? null),
  };
  return c.json(state);
});

adminPushRouter.post('/devices', async (c) => {
  if (!pushConfigured(c.env)) throw new HTTPException(409, { message: 'Push notifications are not set up yet: the VAPID keys are missing on the API Worker.' });
  const admin = c.get('admin');
  const input = await body(c, PushDeviceInputSchema);
  const existing = await listMyDevices(c.env, admin.uid);
  if (existing.length >= 10 && !existing.some((d) => d.label === input.label)) throw new HTTPException(409, { message: 'You already have 10 devices. Remove one first.' });
  return c.json({ device: await saveDevice(c.env, admin.uid, admin.role, input) }, 201);
});

adminPushRouter.patch('/devices/:id', async (c) => {
  const admin = c.get('admin');
  const { kinds } = await body(c, PushDeviceUpdateSchema);
  const device = await updateDeviceKinds(c.env, admin.uid, admin.role, c.req.param('id'), kinds);
  if (!device) throw new HTTPException(404, { message: 'Device not found.' });
  return c.json({ device });
});

adminPushRouter.delete('/devices/:id', async (c) => {
  const admin = c.get('admin');
  if (!(await removeDevice(c.env, admin.uid, c.req.param('id')))) throw new HTTPException(404, { message: 'Device not found.' });
  return c.json({ ok: true });
});

adminPushRouter.post('/test', async (c) => {
  if (!pushConfigured(c.env)) throw new HTTPException(409, { message: 'Push notifications are not set up yet.' });
  const r = await sendTestPush(c.env, c.get('admin').uid);
  if (r.sent === 0 && r.failed === 0 && r.removed === 0) throw new HTTPException(409, { message: 'No device has push turned on yet.' });
  return c.json(r);
});
