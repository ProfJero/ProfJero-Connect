import type { DataProviderId } from '@profjero/shared';
import type { Env } from '../types/env';
import { DATA_PROVIDERS } from '../providers/data';
import { orderMartWebhookSettings } from '../providers/data/ordermart';
import { dataPlugWebhookSettings } from '../providers/data/dataplug';
import { logProviderCall } from './dataProviderGuard';

/**
 * Admin → Data providers → Webhooks: the exact address each provider must
 * call (for copying straight from admin, never through chat or email), and
 * a check of what the provider has registered, read with our live key.
 * Signing secrets are never returned; only whether they're set.
 */

const DEFAULT_API = 'https://profjero-sms-api-prod.amoakob947.workers.dev';

type Hooked = Extract<DataProviderId, 'ordermart' | 'dataplug'>;

function token(env: Env, p: Hooked): string | undefined {
  return p === 'ordermart' ? env.ORDERMART_WEBHOOK_TOKEN : env.DATAPLUG_WEBHOOK_TOKEN;
}
function secretSet(env: Env, p: Hooked): boolean {
  return Boolean(p === 'ordermart' ? env.ORDERMART_WEBHOOK_SECRET : env.DATAPLUG_WEBHOOK_SECRET);
}

export function expectedWebhookUrl(env: Env, p: Hooked): string | null {
  const t = token(env, p);
  return t ? `${(env.API_PUBLIC_URL ?? DEFAULT_API).replace(/\/+$/, '')}/webhooks/data/${p}/${t}` : null;
}

/** A registered URL with its secret part hidden except the last 4 characters. */
function maskUrl(u: string): string {
  return u.replace(/\/([A-Za-z0-9_-]{12,})$/, (_m, t: string) => `/${'•'.repeat(8)}${t.slice(-4)}`);
}

export interface WebhookSetup {
  provider: Hooked;
  expectedUrl: string | null;
  tokenSet: boolean;
  signingSecretSet: boolean;
}

export function webhookSetup(env: Env): WebhookSetup[] {
  return (['ordermart', 'dataplug'] as const).map((p) => ({ provider: p, expectedUrl: expectedWebhookUrl(env, p), tokenSet: Boolean(token(env, p)), signingSecretSet: secretSet(env, p) }));
}

export interface WebhookCheck {
  provider: Hooked;
  ok: boolean;
  keyMode: 'live' | 'test' | 'none';
  registered: boolean;
  active: boolean | null;
  events: string[];
  /** The provider's saved address with the secret part masked. */
  registeredUrlMasked: string | null;
  urlMatches: boolean | null;
  /** Where the saved address first differs (character position), when it doesn't match. */
  differsAtChar: number | null;
  signingSecretSet: boolean;
  problems: string[];
}

export async function checkProviderWebhook(env: Env, p: Hooked): Promise<WebhookCheck> {
  const a = DATA_PROVIDERS[p];
  const keyMode = !a.configured(env) ? 'none' : a.testMode(env) ? 'test' : 'live';
  const out: WebhookCheck = { provider: p, ok: false, keyMode, registered: false, active: null, events: [], registeredUrlMasked: null, urlMatches: null, differsAtChar: null, signingSecretSet: secretSet(env, p), problems: [] };
  if (keyMode === 'none') { out.problems.push('No API key is set on the API, so the provider can\'t be asked.'); return out; }
  const expected = expectedWebhookUrl(env, p);
  if (!expected) out.problems.push('The webhook token is not set on the API.');
  if (!out.signingSecretSet) out.problems.push('The signing secret is not set on the API: every update would be refused.');
  const t0 = Date.now();
  try {
    const w = p === 'ordermart' ? await orderMartWebhookSettings(env) : await dataPlugWebhookSettings(env);
    await logProviderCall(env, { provider: p, kind: 'balance', orderId: null, recipient: null, attempt: null, trigger: 'webhook-check', ms: Date.now() - t0, httpStatus: 200, outcome: 'ok', message: 'webhook settings read' });
    out.registered = Boolean(w.url);
    out.active = w.active;
    out.events = w.events;
    out.registeredUrlMasked = w.url ? maskUrl(w.url) : null;
    if (!w.url) out.problems.push('No webhook address is registered with the provider.');
    if (w.url && expected) {
      out.urlMatches = w.url === expected;
      if (!out.urlMatches) {
        let i = 0;
        while (i < w.url.length && i < expected.length && w.url[i] === expected[i]) i++;
        out.differsAtChar = i + 1;
        out.problems.push(w.url.startsWith(expected.slice(0, expected.lastIndexOf('/') + 1))
          ? 'The address is right up to the secret token, but the token is different. Copy the address from this page.'
          : 'The provider calls a different address. Copy the address from this page.');
      }
    }
    if (w.active === false) out.problems.push('The webhook is switched off at the provider.');
    if (p === 'ordermart' && w.events.length && !['order.delivered', 'order.failed', 'order.refunded'].every((e) => w.events.includes(e))) out.problems.push('Some order events are not selected at the provider.');
  } catch (err) {
    out.problems.push(`Couldn't read the provider's webhook settings: ${(err instanceof Error ? err.message : String(err)).slice(0, 160)}`);
  }
  out.ok = out.problems.length === 0;
  return out;
}
