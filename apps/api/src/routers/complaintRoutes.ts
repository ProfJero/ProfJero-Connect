import { HTTPException } from 'hono/http-exception';
import { ComplaintReplyInputSchema, CreateComplaintInputSchema, type DataOrder } from '@profjero/shared';
import { DomainError } from '../lib/domainError';
import { durableLimit } from '../lib/rateLimit';
import { complaintViewFor, openComplaint, replyToComplaint } from '../services/complaints';
import type { Env } from '../types/env';

/**
 * "Report a problem" for one order, shared by the signed-in routes
 * (/customer/data/orders/:id/complaint) and the guest routes
 * (/public/data/orders/:id/complaint, which need the long private order ID).
 */
async function guard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof DomainError) throw new HTTPException(err.status as 400, { message: err.message });
    throw err;
  }
}

function bodyOf<T>(schema: { safeParse: (v: unknown) => { success: true; data: T } | { success: false; error: { issues: Array<{ message: string }> } } }, raw: unknown): T {
  const r = schema.safeParse(raw);
  if (!r.success) throw new HTTPException(400, { message: r.error.issues[0]?.message ?? 'Check the form and try again.' });
  return r.data;
}

export function complaintView(env: Env, order: DataOrder) {
  return guard(() => complaintViewFor(env, order));
}

export async function createComplaint(env: Env, order: DataOrder, raw: unknown, by: string) {
  const input = bodyOf(CreateComplaintInputSchema, raw);
  await durableLimit(env, `complaint:${order.id}`, 5, 3600, 'reports for this order');
  return guard(async () => {
    await openComplaint(env, order, input, by);
    return complaintViewFor(env, order);
  });
}

export async function replyComplaint(env: Env, order: DataOrder, raw: unknown) {
  const { message } = bodyOf(ComplaintReplyInputSchema, raw);
  await durableLimit(env, `complaint-reply:${order.id}`, 10, 3600, 'replies on this report');
  return guard(async () => {
    await replyToComplaint(env, order.id, message, 'you', 'customer');
    return complaintViewFor(env, order);
  });
}
