import { firestoreGetDoc, firestoreQuery, firestoreUpdateDoc } from '../lib/firestore';
import { lookupAuthUserByUid, setAuthEmailVerified } from '../lib/firebase';
import { DomainError } from '../lib/domainError';
import type { Env } from '../types/env';

/**
 * Keep our stored email in step with Firebase Auth. When someone changes
 * their sign-in email (and confirms it), the ID token carries the new
 * address while our records still hold the old one. At the next signed-in
 * request we copy it over: the customer or admin record, and the account's
 * contact email if it was the same old address. Past payment receipts keep
 * the email used at the time.
 *
 * Returns the email to use for this request.
 */
export function syncEmailFromToken(
  c: { env: Env; executionCtx: { waitUntil(p: Promise<unknown>): void } },
  kind: 'customers' | 'admins',
  uid: string,
  stored: string | null | undefined,
  token: { email: string | null; emailVerified: boolean },
  projectId?: string | null,
): string {
  const old = (stored ?? '').trim();
  const fresh = (token.email ?? '').trim();
  if (!fresh || !token.emailVerified || fresh.toLowerCase() === old.toLowerCase()) return old || fresh;
  const work = (async () => {
    const now = new Date().toISOString();
    await firestoreUpdateDoc(c.env, kind, uid, { email: fresh, emailVerified: true, emailSyncedAt: now, previousEmail: old || null, updatedAt: now });
    if (kind === 'customers' && projectId) {
      const project = await firestoreGetDoc(c.env, 'projects', projectId);
      const contact = String(project?.data.contactEmail ?? '');
      if (project && (!contact || contact.toLowerCase() === old.toLowerCase())) {
        await firestoreUpdateDoc(c.env, 'projects', projectId, { contactEmail: fresh, updatedAt: now });
      }
    }
    console.log(`[email sync] ${kind}/${uid} email updated from the sign-in token`);
  })().catch((err) => console.error('[email sync] failed:', err instanceof Error ? err.message : err));
  try {
    c.executionCtx.waitUntil(work);
  } catch {
    /* no execution context (tests): the promise still runs */
  }
  return fresh;
}

/**
 * Operator action: confirm an account owner's current sign-in email in
 * Firebase Auth and copy it into our records straight away (customer
 * record, and the account contact email if it was the old address).
 * Recorded in the audit log by the admin router's audit middleware.
 */
export async function markOwnerEmailVerified(env: Env, projectId: string): Promise<{ uid: string; email: string; previousEmail: string | null; alreadyVerified: boolean }> {
  const owners = await firestoreQuery(env, 'customers', [{ field: 'projectId', op: 'EQUAL', value: projectId }], { limit: 5 });
  if (owners.length === 0) throw new DomainError('This account has no owner sign-in.', 404);
  const owner = owners[0];
  const auth = await lookupAuthUserByUid(env, owner.id);
  if (!auth?.email) throw new DomainError('The owner has no sign-in email in Firebase.', 409);
  if (!auth.emailVerified) await setAuthEmailVerified(env, owner.id);
  const old = String(owner.data.email ?? '');
  const now = new Date().toISOString();
  const changed = old.toLowerCase() !== auth.email.toLowerCase();
  await firestoreUpdateDoc(env, 'customers', owner.id, {
    email: auth.email,
    emailVerified: true,
    updatedAt: now,
    ...(changed ? { previousEmail: old || null, emailSyncedAt: now } : {}),
  });
  if (changed) {
    const project = await firestoreGetDoc(env, 'projects', projectId);
    const contact = String(project?.data.contactEmail ?? '');
    if (project && (!contact || contact.toLowerCase() === old.toLowerCase())) {
      await firestoreUpdateDoc(env, 'projects', projectId, { contactEmail: auth.email, updatedAt: now });
    }
  }
  return { uid: owner.id, email: auth.email, previousEmail: changed ? old || null : null, alreadyVerified: auth.emailVerified };
}
