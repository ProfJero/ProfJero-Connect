import { firestoreGetDoc, firestoreUpdateDoc } from '../lib/firestore';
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
