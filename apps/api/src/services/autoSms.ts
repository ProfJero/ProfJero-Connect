import type { Env } from '../types/env';
import { firestoreGetDoc, firestoreUpdateDoc } from '../lib/firestore';
import { withReserve } from '../lib/subrequests';
import { getSmsProvider } from '../providers';

/**
 * Automatic texts the platform sends on its own (checker PINs, MTN
 * verification, admin alerts…). The SMS provider's content filter publishes
 * no list, but it has refused ordinary messages containing these words, so
 * automatic templates are written without them, and a test checks them all.
 */
const RISKY: Array<[RegExp, string]> = [
  [/\bdata\b/i, 'data'],
  [/\bmoney\b/i, 'money'],
  [/\brefund/i, 'refund'],
  [/\b\d+(?:\.\d+)?\s?(?:GB|MB)\b/i, 'bundle size (e.g. 1GB)'],
  // Refused live on 29 Dec 2026 ("Your bundle (order …) is on its way"); a similar text without the word passed.
  [/\bbundles?\b/i, 'bundle'],
];

/** The filter-prone words in a text (empty when it looks safe). */
export function smsWordingRisks(text: string): string[] {
  return RISKY.filter(([re]) => re.test(text)).map(([, w]) => w);
}

/**
 * Make a text with variable parts (reasons, provider names, bundle labels)
 * safe to send: swaps filter-prone words for plain ones. Used for admin
 * alert texts, whose details come from provider errors we don't control.
 */
export function smsSafe(text: string): string {
  return text
    .replace(/\b\d+(?:\.\d+)?\s?(?:GB|MB)\b/gi, '')
    .replace(/\bdata\s+(provider|order)/gi, '$1')
    .replace(/\bdata\b/gi, '')
    .replace(/\bbundles?\b/gi, 'order')
    .replace(/\bmoney\b/gi, 'payment')
    .replace(/\brefunded\b/gi, 'returned')
    .replace(/\brefunds?\b/gi, 'return')
    .replace(/\brefunding\b/gi, 'returning')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/ ([,.])/g, '$1');
}

/** Which automatic text it was, for the admin alert. */
export type AutoSmsTemplate =
  | 'checker_pin'
  | 'checker_returned'
  | 'mtn_verification'
  | 'mtn_approved'
  | 'mtn_not_approved'
  | 'admin_alert';

export const AUTO_SMS_LABELS: Record<AutoSmsTemplate, string> = {
  checker_pin: 'Results checker PIN',
  checker_returned: 'Results checker payment returned',
  mtn_verification: 'Number sent for MTN verification',
  mtn_approved: 'MTN approved the number',
  mtn_not_approved: 'MTN did not approve the number',
  admin_alert: 'Admin alert text',
};

const CONTENT_REFUSAL = /prohibited content|content filter|prohibited/i;

export interface AutoSmsResult {
  ok: boolean;
  error: string | null;
  /** Refused by the content filter: sending the same text again won't help. */
  refused: boolean;
}

// ── Customer templates (kept here so one test checks every one) ──────────

export function checkerPinSms(o: { examName: string; serial: string; pin: string; site: string; orderId: string }): string {
  return `ProfJero Connect: your ${o.examName} results checker. Serial: ${o.serial} Code: ${o.pin} Check results at ${o.site} Order ${o.orderId}`;
}

export function checkerReturnedSms(o: { examName: string; orderId: string; amount: string }): string {
  // "GHS", not "GH₵": the ₵ sign switches the text to Unicode, which costs 2-3 times the units.
  const amount = o.amount.replace(/GH₵\s?/g, 'GHS ');
  return `ProfJero Connect: we couldn't get your ${o.examName} results checker (order ${o.orderId}), so your payment of ${amount} has been returned to you in full. Sorry for the trouble.`;
}

export function mtnApprovedSms(orderId: string): string {
  return `ProfJero Connect: MTN has approved this number. Your order ${orderId} is on its way.`;
}

export function mtnNotApprovedSms(orderId: string): string {
  return `ProfJero Connect: MTN didn't approve this number in time, so your payment for order ${orderId} has been returned to you in full.`;
}

/**
 * Send one automatic text. Never throws. A refusal by the provider's content
 * filter is recorded for the admin bell (systemStatus/smsContent), so an
 * automatic text can't stop arriving without anyone noticing.
 */
export async function sendAutoSms(
  env: Env,
  opts: { to: string; message: string; senderId: string; template: AutoSmsTemplate },
): Promise<AutoSmsResult> {
  let error: string | null = null;
  let ok = false;
  try {
    const res = await withReserve(() => getSmsProvider(env).send({ recipients: [opts.to], message: opts.message, senderId: opts.senderId }));
    const r = res.results[0];
    ok = r?.status === 'submitted';
    if (!ok) error = (r?.error ?? 'Not accepted').slice(0, 200);
  } catch (err) {
    error = (err instanceof Error ? err.message : 'SMS failed').slice(0, 200);
  }
  const refused = !ok && !!error && CONTENT_REFUSAL.test(error);
  if (refused) await recordContentRefusal(env, opts.template, error!);
  if (!ok) console.error(`[auto sms] ${opts.template} not sent: ${error}`);
  return { ok, error, refused };
}

export interface SmsContentStatus {
  lastAt: string | null;
  lastTemplate: AutoSmsTemplate | null;
  lastError: string | null;
  count24h: number;
  windowStart: string | null;
}

async function recordContentRefusal(env: Env, template: AutoSmsTemplate, error: string): Promise<void> {
  let pushNow = false;
  await withReserve(async () => {
    const cur = await getSmsContentStatus(env).catch(() => null);
    const now = new Date().toISOString();
    const fresh = !cur?.windowStart || Date.now() - Date.parse(cur.windowStart) > 24 * 3600_000;
    pushNow = !cur?.lastAt || Date.now() - Date.parse(cur.lastAt) > 6 * 3600_000;
    await firestoreUpdateDoc(env, 'systemStatus', 'smsContent', {
      lastAt: now,
      lastTemplate: template,
      lastError: error.slice(0, 200),
      count24h: fresh ? 1 : (cur?.count24h ?? 0) + 1,
      windowStart: fresh ? now : cur!.windowStart,
    });
  }).catch((err) => console.error('[auto sms] could not record the content refusal:', err instanceof Error ? err.message : err));
  // Show it in the bell straight away (alerts imports this file, hence the late import).
  const { resetAlertsCache } = await import('./alerts');
  resetAlertsCache();
  // A refusal after a quiet spell (6 hours) is pushed; repeats only show in the bell.
  if (pushNow) {
    const { pushToAdmins } = await import('./adminPush');
    await pushToAdmins(env, 'textRefused', { title: 'Automatic text refused by the SMS filter', body: `"${AUTO_SMS_LABELS[template]}" wasn't sent: the provider's content filter refused it. Open Alerts for the details.` });
  }
}

export async function getSmsContentStatus(env: Env): Promise<SmsContentStatus> {
  const d = (await firestoreGetDoc(env, 'systemStatus', 'smsContent'))?.data ?? {};
  return {
    lastAt: (d.lastAt as string) ?? null,
    lastTemplate: (d.lastTemplate as AutoSmsTemplate) ?? null,
    lastError: (d.lastError as string) ?? null,
    count24h: Number(d.count24h ?? 0),
    windowStart: (d.windowStart as string) ?? null,
  };
}
