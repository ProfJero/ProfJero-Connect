import type { NotificationSettings } from '@profjero/shared';
import { getSettings } from './settings';
import { emailTransport, sendEmail } from './mailer';
import { composeEmail } from './emailTemplate';
import type { Env } from '../types/env';

/**
 * Operator emails (Settings → Notifications). Best-effort: never throws,
 * so a customer action can't fail because an admin email didn't send.
 * Gated by the per-event toggle and requires RESEND_API_KEY + EMAIL_FROM.
 */
export async function notifyAdmins(
  env: Env,
  event: keyof Pick<
    NotificationSettings,
    'emailOnSenderIdRequest' | 'emailOnNewCustomer' | 'emailOnPaymentReceived' | 'emailOnProviderLowBalance' | 'emailOnIncidents' | 'emailOnDataOrderHeld'
  >,
  subject: string,
  text: string,
): Promise<void> {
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
  try {
    if (env.SMS_PROVIDER !== 'arkesel' || !env.ARKESEL_API_KEY) return;
    const { notifications } = await getSettings(env);
    if (!notifications.adminAlertPhone || !notifications.adminAlertSenderId) return;
    const { createArkeselSmsProvider } = await import('../providers/arkeselSms');
    const provider = createArkeselSmsProvider(env, env.DEFAULT_SMS_PROVIDER_ID ?? 'sms_gw_01');
    await provider.send({ recipients: [notifications.adminAlertPhone], message: text.slice(0, 300), senderId: notifications.adminAlertSenderId });
  } catch (err) {
    console.error('[adminNotify] SMS alert failed:', err);
  }
}
