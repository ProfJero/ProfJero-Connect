import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import {
  InitiatePaymentInputSchema,
  InitiatePaymentResponseSchema,
  PaymentListResponseSchema,
  PaymentResponseSchema,
  PaymentStatusSchema,
  VerifyPaymentResponseSchema,
} from '@profjero/shared';
import { requireRole } from '../middleware/roles';
import { getPaymentByReference, listPayments } from '../repositories/payments';
import {
  initiatePayment,
  recheckPayment,
  resolvePaymentByAdmin,
  verifyAndSettlePayment,
  type ClosedPaymentStatus,
} from '../services/payments';
import { z } from 'zod';
import { DomainError } from '../lib/domainError';
import { getSettings } from '../services/settings';
import type { AuthVariables, Env } from '../types/env';

export const adminPaymentsRouter = new Hono<{
  Bindings: Env;
  Variables: AuthVariables;
}>();

function validationError(
  issues: { path: PropertyKey[]; message: string }[],
): never {
  const detail = issues
    .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
    .join('; ');
  throw new HTTPException(400, { message: `Validation failed — ${detail}` });
}

// --- GET /admin/payments ---
adminPaymentsRouter.get('/', async (c) => {
  const projectId = c.req.query('projectId');
  const statusParam = c.req.query('status');

  let status;
  if (statusParam) {
    const parsed = PaymentStatusSchema.safeParse(statusParam);
    if (!parsed.success) {
      throw new HTTPException(400, {
        message: `Invalid status: "${statusParam}"`,
      });
    }
    status = parsed.data;
  }

  const payments = await listPayments(c.env, { projectId, status });
  return c.json(
    PaymentListResponseSchema.parse({
      payments,
      count: payments.length,
    }),
  );
});

// --- GET /admin/payments/:reference ---
adminPaymentsRouter.get('/:reference', async (c) => {
  const reference = c.req.param('reference');
  const payment = await getPaymentByReference(c.env, reference);
  if (!payment) {
    throw new HTTPException(404, { message: 'Payment not found.' });
  }
  return c.json(PaymentResponseSchema.parse({ payment }));
});

// --- POST /admin/payments/initiate ---
adminPaymentsRouter.post(
  '/initiate',
  requireRole('super_admin', 'admin', 'finance'),
  async (c) => {
    const body = await c.req.json().catch(() => null);
    if (body === null) {
      throw new HTTPException(400, { message: 'Body must be valid JSON.' });
    }
    const parsed = InitiatePaymentInputSchema.safeParse(body);
    if (!parsed.success) validationError(parsed.error.issues);

    const admin = c.get('admin');

    try {
      const result = await initiatePayment(c.env, {
        projectId: parsed.data.projectId,
        customerEmail: parsed.data.customerEmail,
        packageId: parsed.data.packageId,
        units: parsed.data.units,
        amountPesewas: parsed.data.amountPesewas,
        callbackUrl: parsed.data.callbackUrl,
        createdBy: admin.uid,
        // Same as every customer purchase: added at the payment page only.
        serviceChargePercent: (await getSettings(c.env)).payments.serviceChargePercent,
      });

      return c.json(
        InitiatePaymentResponseSchema.parse({
          payment: result.payment,
          authorizationUrl: result.authorizationUrl,
        }),
        201,
      );
    } catch (err) {
      if (err instanceof DomainError) {
        throw new HTTPException(
          err.status as 400 | 401 | 402 | 403 | 404 | 409 | 500 | 502,
          { message: err.message },
        );
      }
      throw err;
    }
  },
);

// --- POST /admin/payments/:reference/verify ---
// Manually verify a payment against Paystack. Useful when a webhook was
// missed or the app is running locally without a public webhook URL.
adminPaymentsRouter.post(
  '/:reference/verify',
  requireRole('super_admin', 'admin', 'finance'),
  async (c) => {
    const reference = c.req.param('reference');
    try {
      const result = await verifyAndSettlePayment(c.env, reference);
      return c.json(
        VerifyPaymentResponseSchema.parse({
          payment: result.payment,
          walletCredited: result.walletCredited,
        }),
      );
    } catch (err) {
      if (err instanceof DomainError) {
        throw new HTTPException(
          err.status as 400 | 401 | 402 | 403 | 404 | 409 | 500 | 502,
          { message: err.message },
        );
      }
      throw err;
    }
  },
);
// --- Resolving stuck payments ---

const ResolveBodySchema = z.object({
  status: z.enum(['failed', 'expired', 'abandoned']),
  reason: z.string().trim().min(3, 'Give a short reason (3+ characters).').max(500),
});

const BulkBodySchema = z.object({
  action: z.enum(['recheck', 'failed', 'expired', 'abandoned']),
  references: z.array(z.string().min(1).max(100)).min(1).max(50),
  reason: z.string().trim().max(500).optional(),
});

function domainToHttp(err: unknown): never {
  if (err instanceof DomainError) {
    throw new HTTPException(err.status as 400 | 404 | 409 | 502, { message: err.message });
  }
  throw err;
}

// POST /admin/payments/:reference/recheck — ask Paystack; credit only if it confirms payment.
adminPaymentsRouter.post(
  '/:reference/recheck',
  requireRole('super_admin', 'admin', 'finance'),
  async (c) => {
    const admin = c.get('admin');
    try {
      const r = await recheckPayment(c.env, c.req.param('reference'), { actor: admin.email ?? admin.uid });
      return c.json({ payment: PaymentResponseSchema.shape.payment.parse(r.payment), outcome: r.outcome, gatewayStatus: r.gatewayStatus });
    } catch (err) {
      domainToHttp(err);
    }
  },
);

// POST /admin/payments/:reference/resolve — mark failed / expired / abandoned (never credits).
adminPaymentsRouter.post(
  '/:reference/resolve',
  requireRole('super_admin', 'admin', 'finance'),
  async (c) => {
    const parsed = ResolveBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) validationError(parsed.error.issues);
    const admin = c.get('admin');
    try {
      const payment = await resolvePaymentByAdmin(
        c.env,
        c.req.param('reference'),
        parsed.data.status,
        parsed.data.reason,
        admin.email ?? admin.uid,
      );
      return c.json({ payment: PaymentResponseSchema.shape.payment.parse(payment) });
    } catch (err) {
      domainToHttp(err);
    }
  },
);

// POST /admin/payments/bulk — the same actions for up to 50 payments.
adminPaymentsRouter.post(
  '/bulk',
  requireRole('super_admin', 'admin', 'finance'),
  async (c) => {
    const parsed = BulkBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) validationError(parsed.error.issues);
    const { action, references, reason } = parsed.data;
    if (action !== 'recheck' && (!reason || reason.length < 3)) {
      throw new HTTPException(400, { message: 'Give a short reason (3+ characters).' });
    }
    const admin = c.get('admin');
    const actor = admin.email ?? admin.uid;
    const results: Array<{ reference: string; ok: boolean; outcome?: string; status?: string; error?: string }> = [];
    for (const reference of [...new Set(references)]) {
      try {
        if (action === 'recheck') {
          const r = await recheckPayment(c.env, reference, { actor });
          results.push({ reference, ok: true, outcome: r.outcome, status: r.payment.status });
        } else {
          const p = await resolvePaymentByAdmin(c.env, reference, action as ClosedPaymentStatus, reason!, actor);
          results.push({ reference, ok: true, outcome: action, status: p.status });
        }
      } catch (err) {
        results.push({ reference, ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    }
    return c.json({ results, succeeded: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length });
  },
);
