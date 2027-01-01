import { Hono, type Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { ComplaintNoteInputSchema, ComplaintOutcomeInputSchema, ComplaintReplyInputSchema } from '@profjero/shared';
import { DomainError } from '../lib/domainError';
import { firestoreBatchGet } from '../lib/firestore';
import { requireRole } from '../middleware/roles';
import { parseOrderDoc } from '../repositories/dataOrders';
import { addComplaintNote, getComplaint, listComplaints, refreshComplaint, replyToComplaint, setComplaintOutcome, toAdminComplaint, type StoredComplaint } from '../services/complaints';
import type { AuthVariables, Env } from '../types/env';

/** Admin → Data orders → Complaints ("Report a problem"). Mounted at /admin/providers/data/complaints. */
export const adminComplaintsRouter = new Hono<{ Bindings: Env; Variables: AuthVariables }>();

const READERS = requireRole('super_admin', 'admin', 'finance', 'support');
const OPERATORS = requireRole('super_admin', 'admin', 'support');
const ORDER_ID_RE = /^pjd_[a-f0-9]{24}$/;

type C = Context<{ Bindings: Env; Variables: AuthVariables }>;
const actorOf = (c: C) => `admin:${c.get('admin').email ?? c.get('admin').uid}`;

function idOf(c: C): string {
  const id = c.req.param('orderId') ?? '';
  if (!ORDER_ID_RE.test(id)) throw new HTTPException(404, { message: 'Complaint not found.' });
  return id;
}

async function body<T>(c: C, schema: { safeParse: (v: unknown) => { success: true; data: T } | { success: false; error: { issues: Array<{ message: string }> } } }): Promise<T> {
  const r = schema.safeParse(await c.req.json().catch(() => null));
  if (!r.success) throw new HTTPException(400, { message: r.error.issues[0]?.message ?? 'Check the form and try again.' });
  return r.data;
}

async function one(c: C, fn: () => Promise<StoredComplaint>) {
  try {
    const cpl = await fn();
    return c.json({ complaint: await toAdminComplaint(c.env, cpl) });
  } catch (err) {
    if (err instanceof DomainError) throw new HTTPException(err.status as 400, { message: err.message });
    throw err;
  }
}

adminComplaintsRouter.get('/', READERS, async (c) => {
  const f = c.req.query('filter');
  const filter = f === 'needs_team' || f === 'resolved' || f === 'all' ? f : 'open';
  const list = await listComplaints(c.env, filter);
  // One batched read for the orders behind the list.
  const docs = list.length ? await firestoreBatchGet(c.env, 'dataOrders', list.map((x) => x.orderId)) : [];
  const orders = new Map(docs.map((d) => [d.id, parseOrderDoc(d.id, d.data)]));
  const complaints = await Promise.all(list.map((x) => toAdminComplaint(c.env, x, orders.get(x.orderId) ?? null)));
  return c.json({ complaints });
});

adminComplaintsRouter.get('/:orderId', READERS, (c) =>
  one(c, async () => {
    const cpl = await getComplaint(c.env, idOf(c));
    if (!cpl) throw new DomainError('Complaint not found.', 404);
    return cpl;
  }),
);

adminComplaintsRouter.post('/:orderId/refresh', OPERATORS, (c) => one(c, () => refreshComplaint(c.env, idOf(c))));

adminComplaintsRouter.post('/:orderId/note', OPERATORS, async (c) => {
  const { note } = await body(c, ComplaintNoteInputSchema);
  return one(c, () => addComplaintNote(c.env, idOf(c), note, actorOf(c)));
});

/** Reply to the customer, or answer DataPlug's question on their behalf. */
adminComplaintsRouter.post('/:orderId/reply', OPERATORS, async (c) => {
  const { message } = await body(c, ComplaintReplyInputSchema);
  return one(c, () => replyToComplaint(c.env, idOf(c), message, 'team', actorOf(c)));
});

/** Record the outcome by hand (EliteDataGH, or reports handled outside the provider's API). */
adminComplaintsRouter.post('/:orderId/outcome', requireRole('super_admin', 'admin'), async (c) => {
  const { outcome, note } = await body(c, ComplaintOutcomeInputSchema);
  return one(c, () => setComplaintOutcome(c.env, idOf(c), outcome, note, actorOf(c)));
});
