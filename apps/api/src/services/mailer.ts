import { smtpSend } from '../lib/smtp';
import { cleanSubject, composeEmail } from './emailTemplate';
import { firestoreGetDoc, firestoreUpdateDoc, runTransaction } from '../lib/firestore';
import { pushToAdmins } from './adminPush';
import type { Env } from '../types/env';

/**
 * Every email the platform sends goes through here.
 *
 *  1. Gmail (preferred while there is no custom domain): set GMAIL_USER
 *     (e.g. profjero.org@gmail.com) and GMAIL_APP_PASSWORD (a Google
 *     "app password"). Mail goes out from that Gmail account over
 *     smtp.gmail.com:465 and shows in its Sent folder. Gmail allows about
 *     500 messages a day.
 *  2. Resend: RESEND_API_KEY + EMAIL_FROM ("Name <you@your-domain>").
 *     Needs a domain verified in Resend — a Gmail address can't be used.
 *
 * Never throws: an email that can't be sent must not break a payment,
 * order or send. The latest outcome is kept in systemStatus/email so
 * admin → Settings → System shows whether email is working.
 */

export interface EmailMessage {
  to: string[];
  subject: string;
  text: string;
  html?: string;
}

export type EmailResult = { ok: true; via: 'gmail' | 'resend' } | { ok: false; via: 'gmail' | 'resend' | 'none'; error: string };

const FROM_FORMAT = /^(?:[^<>]+<[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+>|[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+)$/;

export function emailTransport(env: Env): 'gmail' | 'resend' | 'none' {
  if (env.GMAIL_USER && env.GMAIL_APP_PASSWORD) return 'gmail';
  if (env.RESEND_API_KEY && env.EMAIL_FROM) return 'resend';
  return 'none';
}

/** Plain-language status for admin → System (no secrets). */
export function emailConfigSummary(env: Env): { transport: 'gmail' | 'resend' | 'none'; from: string | null; problem: string | null } {
  const t = emailTransport(env);
  if (t === 'gmail') return { transport: t, from: env.GMAIL_USER!, problem: null };
  if (t === 'resend') {
    const from = env.EMAIL_FROM!.trim();
    return {
      transport: t,
      from,
      problem: FROM_FORMAT.test(from)
        ? /@(gmail|yahoo|outlook|hotmail)\./i.test(from) ? 'Resend cannot send from a free-mail address; use Gmail sending or a domain you own.' : null
        : 'EMAIL_FROM is not a valid address (use "Name <you@your-domain>").',
    };
  }
  return { transport: 'none', from: null, problem: 'No email service is configured.' };
}

/** When this isolate last wrote a success (successes need no read, and not every one needs a write). */
let lastOkWrite = 0;

async function record(env: Env, r: EmailResult): Promise<void> {
  const now = new Date().toISOString();
  if (r.ok) {
    // A success only resets the counter: one plain write, at most every 10
    // minutes per isolate (each request counts toward the per-run limit).
    if (Date.now() - lastOkWrite < 10 * 60_000) return;
    lastOkWrite = Date.now();
    await firestoreUpdateDoc(env, 'systemStatus', 'email', { lastOkAt: now, lastVia: r.via, consecutiveFailures: 0 }).catch(() => { lastOkWrite = 0; });
    return;
  }
  lastOkWrite = 0;
  let failures = 0;
  try {
    // Transaction so concurrent sends count failures correctly.
    await runTransaction(env, async (txn) => {
      const doc = await txn.get('systemStatus', 'email');
      const prev = Number(doc?.data.consecutiveFailures ?? 0);
      failures = prev + 1;
      const fields: Record<string, unknown> = { lastErrorAt: now, lastError: r.error.slice(0, 300), lastVia: r.via, consecutiveFailures: prev + 1 };
      txn.write({
        path: 'systemStatus/email',
        fields,
        updateFieldPaths: Object.keys(fields),
        ...(doc?.updateTime ? { precondition: { updateTime: doc.updateTime } } : {}),
      });
    }, { maxAttempts: 3 });
  } catch {
    // Fall back to a plain write; the alert also fires on any failure in the last hour.
    await firestoreUpdateDoc(env, 'systemStatus', 'email', { lastErrorAt: now, lastError: r.error.slice(0, 300), lastVia: r.via }).catch(() => undefined);
  }
  // Email can't report its own failure: push it, once, when the third in a row fails.
  if (failures === 3) {
    await pushToAdmins(env, 'emailFailing', {
      title: 'Outgoing email is failing',
      body: `The last 3 emails failed (${r.via}): ${r.error.slice(0, 100)}. Customers aren't getting receipts or alerts until it's fixed.`,
    });
  }
}

export interface EmailHealth {
  transport: 'gmail' | 'resend' | 'none';
  problem: string | null;
  lastOkAt: string | null;
  lastErrorAt: string | null;
  lastError: string | null;
  consecutiveFailures: number;
  /** True when admins must be told: 3+ failures in a row, any failure in the last hour, or a broken setup. */
  failing: boolean;
}

export async function getEmailHealth(env: Env): Promise<EmailHealth> {
  const cfg = emailConfigSummary(env);
  const doc = await firestoreGetDoc(env, 'systemStatus', 'email').catch(() => null);
  const d = doc?.data ?? {};
  const lastErrorAt = (d.lastErrorAt as string | undefined) ?? null;
  const lastOkAt = (d.lastOkAt as string | undefined) ?? null;
  const consecutiveFailures = Number(d.consecutiveFailures ?? 0);
  const recentError = lastErrorAt !== null && Date.now() - new Date(lastErrorAt).getTime() < 3600_000;
  return {
    transport: cfg.transport,
    problem: cfg.problem,
    lastOkAt,
    lastErrorAt,
    lastError: (d.lastError as string | undefined) ?? null,
    consecutiveFailures,
    failing: cfg.problem !== null || consecutiveFailures >= 3 || recentError,
  };
}

/** Replies go to the support address from Settings → General, when set. */
async function replyToAddress(env: Env): Promise<string | undefined> {
  try {
    const { getSettings } = await import('./settings');
    const email = (await getSettings(env)).general.supportEmail;
    return email && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email) ? email : undefined;
  } catch {
    return undefined;
  }
}

export async function sendEmail(env: Env, input: EmailMessage, opts: { fromName?: string } = {}): Promise<EmailResult> {
  const to = [...new Set(input.to.map((t) => t.trim()).filter(Boolean))];
  if (to.length === 0) return { ok: false, via: 'none', error: 'No recipients.' };
  // Every email carries a plain-text and an HTML version, and a plain subject.
  const msg: EmailMessage = {
    ...input,
    subject: cleanSubject(input.subject),
    html: input.html ?? composeEmail({ heading: cleanSubject(input.subject), paragraphs: input.text.split(/\n{2,}/), footer: 'Sent by ProfJero Connect.' }).html,
  };
  const replyTo = await replyToAddress(env);
  const transport = emailTransport(env);
  let result: EmailResult;
  try {
    if (transport === 'gmail') {
      const { connect } = await import('cloudflare:sockets');
      const socket = connect({ hostname: 'smtp.gmail.com', port: 465 }, { secureTransport: 'on', allowHalfOpen: false });
      try {
        await Promise.race([
          (async () => {
            await socket.opened;
            await smtpSend(socket, { user: env.GMAIL_USER!, pass: env.GMAIL_APP_PASSWORD!.replace(/\s+/g, ''), fromName: opts.fromName ?? 'ProfJero Connect', to, subject: msg.subject, text: msg.text, html: msg.html, replyTo });
          })(),
          new Promise((_, reject) => setTimeout(() => reject(new Error('Gmail did not answer within 20 s')), 20_000)),
        ]);
      } finally {
        await socket.close().catch(() => undefined);
      }
      result = { ok: true, via: 'gmail' };
    } else if (transport === 'resend') {
      const cfg = emailConfigSummary(env);
      if (cfg.problem) throw new Error(cfg.problem);
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: env.EMAIL_FROM!.trim(), to, subject: msg.subject, text: msg.text, html: msg.html, ...(replyTo ? { reply_to: replyTo } : {}) }),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) throw new Error(`Resend ${res.status}: ${(await res.text()).slice(0, 200)}`);
      result = { ok: true, via: 'resend' };
    } else {
      result = { ok: false, via: 'none', error: 'No email service is configured.' };
    }
  } catch (err) {
    result = { ok: false, via: transport, error: err instanceof Error ? err.message : String(err) };
  }
  if (!result.ok) console.error(`[email] not sent via ${result.via}: ${result.error}`);
  await record(env, result);
  return result;
}
