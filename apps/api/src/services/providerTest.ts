import { matchContentRules } from '@profjero/shared';
import { normalizePhone } from '../lib/phone';
import { logProviderRequest } from './providerRequests';
import { getSettings } from './settings';
import type { Env } from '../types/env';

/**
 * Send one message straight to the SMS provider and return exactly what it
 * answered, plus its record for the Sender ID. Used to tell apart our own
 * content rules from the provider's filter. Not billed to any wallet (it
 * uses provider credit) and never retried.
 */
export async function runProviderSendTest(env: Env, args: { senderId: string; recipient: string; message: string }) {
  if (!env.ARKESEL_API_KEY) throw new Error('The SMS provider key is not configured.');
  const settings = await getSettings(env);
  const ourRules = matchContentRules(args.message, settings.sms.contentRules);
  const recipient = normalizePhone(args.recipient);
  const started = Date.now();
  const res = await fetch('https://sms.arkesel.com/api/v2/sms/send', {
    method: 'POST',
    headers: { 'api-key': env.ARKESEL_API_KEY, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ sender: args.senderId, message: args.message, recipients: [recipient] }),
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    /* keep raw text */
  }
  await logProviderRequest(env, {
    providerId: env.DEFAULT_SMS_PROVIDER_ID ?? 'sms_gw_01',
    operation: 'send_sms',
    status: res.ok ? 'success' : 'error',
    httpStatus: res.status,
    durationMs: Date.now() - started,
    summary: `provider test · 1 recipient · ${args.senderId}`,
    error: res.ok ? null : text.slice(0, 300),
  });

  // The provider's record for this Sender ID (approval, organisation type, whitelist).
  let senderIdRecord: unknown = null;
  try {
    const s = await fetch(`https://sms.arkesel.com/api/v3/sender-ids/${encodeURIComponent(args.senderId)}/status`, {
      headers: { 'api-key': env.ARKESEL_API_KEY, Accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    });
    const st = await s.text();
    try {
      senderIdRecord = { httpStatus: s.status, body: JSON.parse(st) };
    } catch {
      senderIdRecord = { httpStatus: s.status, body: st.slice(0, 500) };
    }
  } catch (err) {
    senderIdRecord = { error: err instanceof Error ? err.message : String(err) };
  }

  return {
    sentAt: new Date().toISOString(),
    request: { sender: args.senderId, recipient, characters: args.message.length },
    profjeroRules: ourRules.length ? ourRules : 'no ProfJero rule matched',
    provider: { httpStatus: res.status, body },
    senderIdRecord,
  };
}
