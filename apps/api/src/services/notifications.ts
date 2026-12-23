import {
  firestoreCreateDoc,
  firestoreQuery,
  firestoreUpdateDoc,
  type FirestoreDoc,
} from '../lib/firestore';
import { composeEmail } from './emailTemplate';
import { emailTransport, sendEmail } from './mailer';
import type { Env } from '../types/env';
import type {
  CustomerNotification,
  NotificationSeverity,
  NotificationType,
} from '@profjero/shared';

/**
 * Customer notifications (CP7).
 *
 * In-app: one doc per event in `notifications`, scoped by projectId — the
 * same tenant key every other customer collection uses.
 *
 * Email: optional, via Resend, for the events a customer must not miss
 * (payment receipt, Sender ID decision, low balance). Skipped silently
 * when RESEND_API_KEY is unset or the customer turned email off.
 *
 * Every notify call is best-effort: callers are money/SMS flows that must
 * never fail because a notification couldn't be written. Errors are
 * logged and swallowed here, not at each call site.
 */

const COLLECTION = 'notifications';

export interface NotifyArgs {
  projectId: string;
  /**
   * Deterministic ID for event-driven notifications (e.g.
   * "payment__pj_abc"). A second notify with the same ID is a no-op and
   * sends no second email — that's what makes webhook replays safe.
   * Omit for notifications that may legitimately repeat.
   */
  id?: string;
  type: NotificationType;
  severity: NotificationSeverity;
  title: string;
  body: string;
  link?: string | null;
  /** Also email the account owner (subject = title). */
  email?: boolean;
}

export function parseNotification(doc: FirestoreDoc): CustomerNotification {
  const d = doc.data;
  return {
    id: doc.id,
    projectId: String(d.projectId),
    type: d.type as NotificationType,
    severity: (d.severity as NotificationSeverity) ?? 'info',
    title: String(d.title ?? ''),
    body: String(d.body ?? ''),
    link: (d.link as string | null) ?? null,
    readAt: (d.readAt as string | null) ?? null,
    createdAt: String(d.createdAt),
  };
}

export async function notifyProject(env: Env, args: NotifyArgs): Promise<void> {
  try {
    const now = new Date().toISOString();
    const data = {
      projectId: args.projectId,
      type: args.type,
      severity: args.severity,
      title: args.title,
      body: args.body,
      link: args.link ?? null,
      readAt: null,
      createdAt: now,
    };

    try {
      await firestoreCreateDoc(
        env,
        COLLECTION,
        data,
        args.id ? { docId: args.id } : {},
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (args.id && (msg.includes('409') || msg.includes('ALREADY_EXISTS'))) {
        return; // Already notified for this event.
      }
      throw err;
    }

    if (args.email) {
      await emailProjectOwner(env, args);
    }
  } catch (err) {
    console.error('[notifications] notifyProject failed:', err);
  }
}

// ─────────────────────────────────────────────────────────────────────
// Queries used by /customer/notifications
// ─────────────────────────────────────────────────────────────────────

/** Newest first. Single-field filter → no composite index needed. */
export async function listNotificationsForProject(
  env: Env,
  projectId: string,
): Promise<CustomerNotification[]> {
  const docs = await firestoreQuery(env, COLLECTION, [
    { field: 'projectId', op: 'EQUAL', value: projectId },
  ]);
  return docs
    .map(parseNotification)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function markNotificationUnread(env: Env, id: string): Promise<void> {
  await firestoreUpdateDoc(env, COLLECTION, id, { readAt: null });
}

export async function markNotificationRead(
  env: Env,
  id: string,
): Promise<void> {
  await firestoreUpdateDoc(env, COLLECTION, id, {
    readAt: new Date().toISOString(),
  });
}

// ─────────────────────────────────────────────────────────────────────
// Email
// ─────────────────────────────────────────────────────────────────────

async function emailProjectOwner(env: Env, args: NotifyArgs): Promise<void> {
  if (emailTransport(env) === 'none') return;

  const owners = await firestoreQuery(env, 'customers', [
    { field: 'projectId', op: 'EQUAL', value: args.projectId },
  ]);
  const owner = owners[0];
  if (!owner) return; // Admin-managed project: no customer to email.
  if (owner.data.emailNotifications === false) return;
  const to = owner.data.email;
  if (typeof to !== 'string' || !to.includes('@')) return;

  const appUrl = env.CUSTOMER_APP_URL?.replace(/\/+$/, '') ?? null;
  const href = appUrl && args.link ? `${appUrl}${args.link}` : appUrl;
  const name =
    typeof owner.data.displayName === 'string' ? owner.data.displayName : '';

  await sendEmail(env, {
    to: [to],
    subject: args.title,
    ...composeEmail({
      name,
      heading: args.title,
      paragraphs: [args.body],
      action: href ? { label: 'Open ProfJero Connect', href } : null,
      footer: 'You received this because you have a ProfJero Connect account. You can turn off email notifications in Settings → Notifications.',
    }),
  });
}

/**
 * Email one address directly (guest data orders: no account to notify).
 * Best-effort, never throws.
 */
export async function emailAddress(
  env: Env,
  args: { to: string; title: string; body: string; link?: string | null },
): Promise<void> {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(args.to)) return;
  const appUrl = env.CUSTOMER_APP_URL?.replace(/\/+$/, '') ?? null;
  const href = appUrl && args.link ? `${appUrl}${args.link}` : appUrl;
  await sendEmail(env, {
    to: [args.to],
    subject: args.title,
    ...composeEmail({
      heading: args.title,
      paragraphs: [args.body],
      action: href ? { label: 'View your order', href } : null,
      footer: 'You received this because this email address was given when buying a data bundle on ProfJero Connect.',
    }),
  });
}
