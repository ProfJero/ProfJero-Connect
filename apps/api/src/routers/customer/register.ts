import { listNewMember } from '../../services/buyers';
import { linkGuestCheckerOrders } from '../../services/checkerOrders';
import { linkGuestDataOrders } from '../../services/dataOrders';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { RegisterCustomerRequestSchema } from '@profjero/shared';
import { verifyFirebaseIdToken } from '../../lib/firebase';
import { isDisposableEmail } from '@profjero/shared';
import { setCustomerClaim } from '../../lib/firebase';
import { createCustomerAndProject } from '../../services/customerService';
import { getSettings } from '../../services/settings';
import { notifyAdmins } from '../../services/adminNotify';
import { durableLimit } from '../../lib/rateLimit';
import { firestoreGetDoc } from '../../lib/firestore';
import type { AuthVariables, Env } from '../../types/env';

const router = new Hono<{ Bindings: Env; Variables: AuthVariables }>();

/**
 * POST /customer/register
 *
 * Called immediately after Firebase client-side signup. Cannot use
 * customerAuth (the doc doesn't exist yet); verifies the ID token directly.
 *
 * Ordering (important — prevents the deadlock where the claim exists but
 * the doc doesn't):
 *   1. Verify ID token → uid, email
 *   2. Create project + wallet + ledger + customer doc (idempotent)
 *   3. Set custom claim customer: true
 *   4. Return { customer, project, wallet, starterUnitsGranted, isNew }
 *
 * Client behavior after a 2xx:
 *   - Call user.getIdToken(true) to force-refresh the token with the
 *     new claim. Without this, the very next request will 403 with
 *     not_a_customer because the token in memory predates the claim.
 *   - Redirect to /dashboard.
 */
router.post('/register', async (c) => {
  const header = c.req.header('Authorization');
  if (!header?.startsWith('Bearer ')) {
    throw new HTTPException(401, { message: 'Missing bearer token.' });
  }
  const token = header.slice('Bearer '.length).trim();
  if (!token) {
    throw new HTTPException(401, { message: 'Empty bearer token.' });
  }

  let verified;
  try {
    verified = await verifyFirebaseIdToken(token, c.env);
  } catch (err) {
    console.error('ID token verification failed:', err);
    throw new HTTPException(401, { message: 'Invalid or expired token.' });
  }

  const body = await c.req.json().catch(() => null);
  const parsed = RegisterCustomerRequestSchema.safeParse(body);
  if (!parsed.success) {
    throw new HTTPException(400, {
      message: `Validation failed — ${parsed.error.issues[0]?.message ?? 'invalid body'}`,
    });
  }

  // Admin and customer are separate surfaces: an operator's Firebase
  // account can't also become a tenant.
  if (await firestoreGetDoc(c.env, 'admins', verified.uid)) {
    throw new HTTPException(403, { message: 'This account is an administrator account and cannot register as a customer.' });
  }

  const settings = await getSettings(c.env);
  const existing = await firestoreGetDoc(c.env, 'customers', verified.uid);
  if (!existing) {
    if (!settings.security.customerSignupsEnabled) {
      c.set('onboarding', true);
      return c.json(
        { error: { code: 'signups_closed', message: 'New sign-ups are paused right now. Please try again later.', requestId: c.get('requestId') } },
        403,
      );
    }
    // One real, verified email per account: no free credit for throwaway
    // or unconfirmed addresses.
    if (verified.email && isDisposableEmail(verified.email)) {
      return c.json(
        { error: { code: 'disposable_email', message: 'Temporary email addresses can’t be used. Please sign up with your work or personal email.', requestId: c.get('requestId') } },
        400,
      );
    }
    if (!verified.emailVerified) {
      c.set('onboarding', true);
      return c.json(
        { error: { code: 'email_not_verified', message: 'Please confirm your email address first — open the link we sent to your inbox.', requestId: c.get('requestId') } },
        403,
      );
    }
    // Account creation is cheap to abuse; cap it per network address.
    const ip = c.req.header('CF-Connecting-IP') ?? 'unknown';
    await durableLimit(c.env, `register:${ip}`, 10, 3600, 'sign-ups from this network');
  }

  const result = await createCustomerAndProject(c.env, {
    uid: verified.uid,
    email: verified.email ?? '',
    displayName: parsed.data.displayName,
    organisationName: parsed.data.organisationName,
    phone: parsed.data.phone,
    starterUnits: settings.sms.starterUnits,
    lowBalanceThreshold: settings.sms.defaultLowBalanceThreshold,
  });

  if (result.isNew) {
    // Members are always on the customer list; offers stay off until they say yes.
    await listNewMember(c.env, { projectId: result.projectId, name: parsed.data.organisationName ?? parsed.data.displayName ?? null, phone: parsed.data.phone ?? null, email: verified.email ?? null });
  }
  if (result.isNew && verified.email) {
    // Guest checkers and data bundles paid with this (now verified) email join the account.
    for (const [what, link] of [['checker', linkGuestCheckerOrders], ['data', linkGuestDataOrders]] as const) {
      try {
        const linked = await link(c.env, verified.email, result.projectId, verified.uid);
        if (linked) console.log(`[register] linked ${linked} guest ${what} order(s) to ${result.projectId}`);
      } catch (err) {
        console.error(`linking guest ${what} orders failed:`, err);
      }
    }
  }

  if (result.isNew) {
    await notifyAdmins(
      c.env,
      'emailOnNewCustomer',
      `New customer: ${result.projectName}`,
      `${result.customer.displayName} (${result.customer.email}) signed up as "${result.projectName}". Project ID: ${result.projectId}.`,
    );
  }

  // Set the claim AFTER the doc exists. Self-healing: if this call fails,
  // the next call to /customer/register will see the existing doc and
  // re-attempt the claim without touching the ledger.
  if (result.isNew || !verified.customer) {
    try {
      await setCustomerClaim(c.env, verified.uid);
    } catch (err) {
      console.error('setCustomUserClaims failed:', err);
      // Do not throw — the doc is created; the client will get a working
      // session on the next register call or /customer/me refresh.
    }
  }

  const status = result.isNew ? 201 : 200;
  return c.json(
    {
      customer: result.customer,
      project: {
        id: result.projectId,
        name: result.projectName,
        origin: 'customer' as const,
      },
      wallet: result.wallet,
      starterUnitsGranted: result.starterUnitsGranted,
      isNew: result.isNew,
    },
    status,
  );
});

export { router as customerRegisterRouter };