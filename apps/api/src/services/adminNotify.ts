import type { NotificationSettings, PushKind } from '@profjero/shared';
import { deliverPush, pushBodyFrom, pushConfigured, PUSH_SEND_REQUESTS } from './adminPush';
import { getSettings } from './settings';
import { emailTransport, sendEmail } from './mailer';
import { composeEmail } from './emailTemplate';
import { firestoreCreateDoc, firestoreDeleteDoc, firestoreQuery } from '../lib/firestore';
import { deferringNotices, subrequestsLeft } from '../lib/subrequests';
import type { Env } from '../types/env';

type AdminEmailEvent = 'emailOnSenderIdRequest' | 'emailOnNewCustomer' | 'emailOnPaymentReceived' | 'emailOnProviderLowBalance' | 'emailOnIncidents' | 'emailOnDataOrderHeld';

/** Queue an admin alert for the minute job (one write instead of an email per address, plus SMS). */
async function queueAdminNotice(env: Env, notice: { kind: 'email'; event: AdminEmailEvent; subject: string; text: string; email: boolean; pushKind: PushKind | null; link: string | null } | { kind: 'sms'; text: string }): Promise<void> {
  try {
    await firestoreCreateDoc(env, 'adminOutbox', { ...notice, createdAt: new Date().toISOString() });
  } catch (err) {
    console.error('[adminNotify] could not queue alert:', err instanceof Error ? err.message : err);
  }
}

/**
 * Minute job: send queued admin alerts. Each is removed before it is sent
 * (an alert is never sent twice); stops while requests are still left.
 */
export async function flushAdminOutbox(env: Env): Promise<number> {
  if (subrequestsLeft() < 10) return 0;
  const docs = await firestoreQuery(env, 'adminOutbox', [], { limit: 5 }).catch(() => []);
  const { notifications } = docs.length ? await getSettings(env) : { notifications: null };
  let sent = 0;
  for (const d of docs) {
    const pushKind = (d.data.pushKind as PushKind | undefined) ?? null;
    const wantsEmail = d.data.kind === 'email' && d.data.email !== false;
    const need = d.data.kind === 'sms' ? 4 : (wantsEmail ? 2 + (notifications?.adminAlertEmails.length ?? 1) : 1) + (pushKind ? PUSH_SEND_REQUESTS : 0);
    if (subrequestsLeft() < need + 2) break;
    await firestoreDeleteDoc(env, 'adminOutbox', d.id).catch(() => undefined);
    const subject = String(d.data.subject ?? '');
    const text = String(d.data.text ?? '');
    if (d.data.kind === 'sms') await sendAdminSms(env, text);
    else if (wantsEmail) await sendAdminEmails(env, d.data.event as AdminEmailEvent, subject, text);
    if (pushKind) await deliverPush(env, pushKind, { title: subject, body: d.data.kind === 'push' ? text : pushBodyFrom(text), link: (d.data.link as string) || undefined });
    sent++;
  }
  return sent;
}

/**
 * Operator emails (Settings → Notifications). Best-effort: never throws,
 * so a customer action can't fail because an admin email didn't send.
 * Gated by the per-event toggle and requires RESEND_API_KEY + EMAIL_FROM.
 */
/** Which push an admin email also sends (null: email only). Callers can name a more specific kind. */
const PUSH_FOR_EVENT: Record<AdminEmailEvent, PushKind | null> = {
  emailOnProviderLowBalance: 'lowBalance',
  emailOnDataOrderHeld: 'heldOrders',
  emailOnIncidents: 'incidents',
  emailOnSenderIdRequest: null,
  emailOnNewCustomer: null,
  emailOnPaymentReceived: null,
};

export async function notifyAdmins(
  env: Env,
  event: keyof Pick<NotificationSettings, AdminEmailEvent>,
  subject: string,
  text: string,
  opts: { push?: PushKind | null; link?: string } = {},
): Promise<void> {
  const pushKind = pushConfigured(env) ? (opts.push === undefined ? PUSH_FOR_EVENT[event] : opts.push) : null;
  if (deferringNotices()) {
    let email = false;
    if (emailTransport(env) !== 'none') {
      const { notifications } = await getSettings(env);
      email = notifications[event] && notifications.adminAlertEmails.length > 0;
    }
    // One queued write carries both the email and the push.
    if (!email && !pushKind) return;
    return queueAdminNotice(env, { kind: 'email', event, subject, text, email, pushKind, link: opts.link ?? null });
  }
  await sendAdminEmails(env, event, subject, text);
  if (!pushKind) return;
  if (subrequestsLeft() >= PUSH_SEND_REQUESTS + 4) await deliverPush(env, pushKind, { title: subject, body: pushBodyFrom(text), link: opts.link });
  else await queueAdminNotice(env, { kind: 'email', event, subject, text, email: false, pushKind, link: opts.link ?? null });
}

async function sendAdminEmails(env: Env, event: AdminEmailEvent, subject: string, text: string): Promise<void> {
  try {
    if (emailTransport(env) === 'none') return;
    const { notifications } = await getSettings(env);
    if (!notifications[event] || notifications.adminAlertEmails.length === 0) return;
    const adminUrl = env.ADMIN_APP_URL?.replace(/\/+$/, '') ?? null;
    const content = composeEmail({
      heading: subject,
      paragraphs: text.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean),
      action: adminUrl ? { label: 'Open the admin dashboard', href: adminUrl } : null,
      footer: 'You received this operator alert because your address is listed in ProfJero Connect admin → Settings → Notifications.',
    });
    // One message per admin: recipients don't see each other's addresses.
    for (const to of [...new Set(notifications.adminAlertEmails)]) {
      await sendEmail(env, { to: [to], subject: `Admin alert: ${subject}`, ...content });
    }
  } catch (err) {
    console.error('[adminNotify] failed:', err);
  }
}

/**
 * Optional SMS alert to the operator (Settings → Notifications: alert phone
 * + Sender ID), sent straight through our SMS provider. Best-effort.
 */
export async function notifyAdminsBySms(env: Env, text: string): Promise<void> {
  if (deferringNotices()) {
    if (env.SMS_PROVIDER !== 'arkesel' || !env.ARKESEL_API_KEY) return;
    const { notifications } = await getSettings(env);
    if (!notifications.adminAlertPhone || !notifications.adminAlertSenderId) return;
    return queueAdminNotice(env, { kind: 'sms', text });
  }
  return sendAdminSms(env, text);
}

async function sendAdminSms(env: Env, text: string): Promise<void> {
  try {
    if (env.SMS_PROVIDER !== 'arkesel' || !env.ARKESEL_API_KEY) return;
    const { notifications } = await getSettings(env);
    if (!notifications.adminAlertPhone || !notifications.adminAlertSenderId) return;
    // Details come from provider errors we don't control: swap filter-prone words first.
    const { sendAutoSms, smsSafe } = await import('./autoSms');
    await sendAutoSms(env, { to: notifications.adminAlertPhone, message: smsSafe(text).slice(0, 300), senderId: notifications.adminAlertSenderId, template: 'admin_alert' });
  } catch (err) {
    console.error('[adminNotify] SMS alert failed:', err);
  }
}
