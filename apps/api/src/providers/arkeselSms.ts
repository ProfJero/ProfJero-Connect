import type { Env } from '../types/env';
import type { SendResult, SmsProvider } from './sms';
import { normalizePhone } from '../lib/phone';
import { logProviderRequest } from '../services/providerRequests';
import { notifyAdmins } from '../services/adminNotify';

const ARKESEL_SEND_URL = 'https://sms.arkesel.com/api/v2/sms/send';

interface ArkeselResponseBody {
  status?: string;
  message?: string;
  /** [{ recipient, id }, …] and possibly { "invalid numbers": [...] }. */
  data?: Array<{ id?: string; recipient?: string; 'invalid numbers'?: string[] } | string>;
}

/**
 * The provider's refusal in words a customer (and an operator) can act on.
 * Account problems (balance, inactive gateway, key) are ours, not the
 * customer's, so they read as a temporary service problem.
 */
export function describeSendRefusal(status: number, apiMessage: string): string {
  const m = apiMessage.toLowerCase();
  // The provider's own content filter: ProfJero's rules had already let it through.
  if (/prohibit|spam|content|forbidden word/.test(m) && !/sender/.test(m)) {
    return `Refused by SMS provider — its content filter rejected the wording: "${apiMessage}". ProfJero's own content rules allowed this message.`;
  }
  if (/sender/.test(m)) return `Refused by SMS provider — Sender ID not approved by the networks yet (provider: ${apiMessage})`;
  if (status === 402 || /balance|coverage/.test(m)) return `Refused by SMS provider — service temporarily unavailable (balance or coverage) (provider: ${apiMessage})`;
  if (status === 401 || status === 403 || /gateway|key|unauthori/.test(m)) return `Refused by SMS provider — service temporarily unavailable (account problem) (provider: ${apiMessage})`;
  return `Refused by SMS provider (${status}): ${apiMessage}`;
}

export function createArkeselSmsProvider(
  env: Env,
  providerId: string,
): SmsProvider {
  return {
    async send({ recipients, message, senderId }) {
      const started = Date.now();
      const summary = `${recipients.length} recipient${recipients.length === 1 ? '' : 's'}`;

      if (!senderId) {
        await logProviderRequest(env, {
          providerId,
          operation: 'send_sms',
          status: 'error',
          httpStatus: null,
          durationMs: 0,
          summary,
          error: 'Missing sender ID',
        });
        return {
          results: recipients.map<SendResult>((r) => ({
            recipient: r,
            status: 'failed',
            providerMessageId: null,
            error: 'Sender ID is required by Arkesel',
          })),
        };
      }

      const normalized = recipients.map(normalizePhone);
      const payload: Record<string, unknown> = {
        sender: senderId,
        message,
        recipients: normalized,
      };
      if (env.ARKESEL_SANDBOX === 'true') payload.sandbox = true;
      if (env.ARKESEL_WEBHOOK_URL) payload.callback_url = deliveryCallbackUrl(env);

      let res: Response;
      try {
        res = await fetch(ARKESEL_SEND_URL, {
          method: 'POST',
          headers: {
            'api-key': env.ARKESEL_API_KEY!,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(payload),
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Network error';
        await logProviderRequest(env, {
          providerId,
          operation: 'send_sms',
          status: 'error',
          httpStatus: null,
          durationMs: Date.now() - started,
          summary,
          error: msg,
        });
        return {
          results: recipients.map<SendResult>((r) => ({
            recipient: r,
            status: 'unknown',
            providerMessageId: null,
            error: `Arkesel network error: ${msg}`,
          })),
        };
      }

      const text = await res.text();
      let body: ArkeselResponseBody | null = null;
      try {
        body = text ? (JSON.parse(text) as ArkeselResponseBody) : null;
      } catch {
        body = null;
      }

      if (!res.ok) {
        const apiMessage =
          body?.message ?? body?.status ?? `HTTP ${res.status}`;
        const err = describeSendRefusal(res.status, apiMessage);
        console.error(`[arkesel send] HTTP ${res.status} sender=${senderId}: ${apiMessage}`);
        if (res.status === 401 || res.status === 402 || res.status === 403) {
          await notifyAdmins(env, 'emailOnProviderLowBalance', `SMS provider refused messages (HTTP ${res.status})`,
            `The SMS provider refused a send: "${apiMessage}". Customers can't send until this is fixed (top up the SMS balance, or check the API key / gateway in the provider dashboard).`);
        }
        await logProviderRequest(env, {
          providerId,
          operation: 'send_sms',
          status: 'error',
          httpStatus: res.status,
          durationMs: Date.now() - started,
          summary,
          error: err,
        });
        // 4xx = the provider rejected the request (bad sender, auth,
        // validation): nothing was sent, so units can be returned.
        // 5xx = the provider failed somewhere in its stack, possibly after
        // accepting the messages (gateway timeouts are the classic case).
        // Treat as unknown so units stay reserved until reconciliation
        // confirms one way or the other (state.md §7: timeouts → unknown).
        const ambiguous = res.status >= 500;
        return {
          results: recipients.map<SendResult>((r) => ({
            recipient: r,
            status: ambiguous ? 'unknown' : 'failed',
            providerMessageId: null,
            error: err,
          })),
        };
      }

      // A 2xx that still says "error" is a refusal too.
      if (body?.status && body.status.toLowerCase() === 'error') {
        const err = describeSendRefusal(res.status, body.message ?? 'error');
        console.error(`[arkesel send] ${res.status} status=error sender=${senderId}: ${body.message}`);
        await logProviderRequest(env, { providerId, operation: 'send_sms', status: 'error', httpStatus: res.status, durationMs: Date.now() - started, summary, error: err });
        return { results: recipients.map<SendResult>((r) => ({ recipient: r, status: 'failed', providerMessageId: null, error: err })) };
      }

      const data = Array.isArray(body?.data) ? body.data : [];
      await logProviderRequest(env, {
        providerId,
        operation: 'send_sms',
        status: 'success',
        httpStatus: res.status,
        durationMs: Date.now() - started,
        summary,
        error: null,
      });

      // Match ids by recipient (the list can also hold an "invalid numbers"
      // entry, so positions don't line up); fall back to position.
      const invalid = new Set<string>();
      const byRecipient = new Map<string, string[]>();
      const ordered: Array<string | null> = [];
      for (const entry of data) {
        if (typeof entry === 'string') {
          ordered.push(entry);
          continue;
        }
        if (!entry || typeof entry !== 'object') continue;
        const bad = entry['invalid numbers'];
        if (Array.isArray(bad)) {
          for (const n of bad) invalid.add(normalizePhone(String(n)));
          continue;
        }
        const id = entry.id ? String(entry.id) : null;
        ordered.push(id);
        if (entry.recipient && id) {
          const key = normalizePhone(String(entry.recipient));
          byRecipient.set(key, [...(byRecipient.get(key) ?? []), id]);
        }
      }

      return {
        results: recipients.map<SendResult>((original, i) => {
          const key = normalized[i];
          if (invalid.has(key)) {
            return { recipient: original, status: 'failed', providerMessageId: null, error: 'Invalid phone number (refused by the provider)' };
          }
          const queue = byRecipient.get(key);
          const id = queue?.length ? queue.shift()! : byRecipient.size === 0 ? (ordered[i] ?? null) : null;
          return {
            recipient: original,
            status: 'submitted',
            providerMessageId: id,
            error: null,
          };
        }),
      };
    },
  };
}
/**
 * The delivery-receipt callback URL. The provider replaces any query string
 * with its own (?sms_id=…&status=…), so the shared secret goes in the path.
 */
export function deliveryCallbackUrl(env: Env): string {
  const base = env.ARKESEL_WEBHOOK_URL!.replace(/\?.*$/, '').replace(/\/+$/, '');
  if (!env.ARKESEL_WEBHOOK_SECRET) {
    console.warn('[arkesel] ARKESEL_WEBHOOK_SECRET is not set: delivery receipts will be refused.');
    return base;
  }
  return `${base}/r/${encodeURIComponent(env.ARKESEL_WEBHOOK_SECRET)}`;
}
