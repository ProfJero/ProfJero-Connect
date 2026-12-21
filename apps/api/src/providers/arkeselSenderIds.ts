import type { ProviderRegistrationStatus } from '@profjero/shared';
import { logProviderRequest } from '../services/providerRequests';
import type { Env } from '../types/env';

/**
 * Sender ID registration with our SMS provider (its API v3).
 *
 * The provider now reviews every Sender ID and refuses to send from a
 * name it hasn't approved. These calls register a name (description,
 * organisation, a callback for the decision) and read its review status.
 */

const BASE = 'https://sms.arkesel.com/api/v3/sender-ids';

export interface ProviderSenderIdState {
  status: ProviderRegistrationStatus;
  message: string | null;
  comment: string | null;
  submittedAt: string | null;
  reviewedAt: string | null;
  /** The provider's own status word, unchanged. */
  raw?: string | null;
}

/**
 * The provider's status words → ours. Seen: "approved", "pending",
 * "rejected", "block". Synonyms are accepted so a renamed word doesn't
 * leave an approved name stuck "in review"; anything unknown is logged.
 */
export function mapProviderVerificationStatus(raw: string | null | undefined): ProviderRegistrationStatus {
  const v = (raw ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (['approved', 'approve', 'verified', 'active', 'accepted', 'success', 'successful', 'enabled', 'live', 'completed'].includes(v)) return 'approved';
  if (['rejected', 'reject', 'declined', 'denied', 'disapproved', 'failed', 'cancelled', 'canceled'].includes(v)) return 'rejected';
  if (['block', 'blocked', 'blacklisted', 'banned', 'suspended', 'disabled'].includes(v)) return 'block';
  if (!['pending', 'in_review', 'under_review', 'review', 'submitted', 'processing', 'awaiting_approval', 'new', ''].includes(v)) {
    console.warn(`[sender-id] unrecognised provider status "${raw}" — treated as pending`);
  }
  return 'pending';
}

interface StatusBody {
  status?: string;
  message?: string;
  error_code?: string;
  data?: {
    sender_id?: string;
    verification_status?: string;
    verification_message?: string | null;
    comment?: string | null;
    submitted_at?: string | null;
    reviewed_at?: string | null;
  };
}

function toState(body: StatusBody | null): ProviderSenderIdState {
  const raw = body?.data?.verification_status ?? null;
  return {
    status: mapProviderVerificationStatus(raw),
    raw,
    message: body?.data?.verification_message ?? body?.message ?? null,
    comment: body?.data?.comment ?? null,
    submittedAt: body?.data?.submitted_at ?? null,
    reviewedAt: body?.data?.reviewed_at ?? null,
  };
}

async function call(
  env: Env,
  providerId: string,
  operation: 'sender_id_register' | 'sender_id_status',
  url: string,
  init: RequestInit,
  summary: string,
): Promise<{ status: number; body: StatusBody | null }> {
  const started = Date.now();
  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      headers: { 'api-key': env.ARKESEL_API_KEY!, 'Content-Type': 'application/json', Accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Network error';
    await logProviderRequest(env, { providerId, operation, status: 'error', httpStatus: null, durationMs: Date.now() - started, summary, error: msg });
    throw new Error(`Provider unreachable: ${msg}`);
  }
  const text = await res.text();
  let body: StatusBody | null = null;
  try {
    body = text ? (JSON.parse(text) as StatusBody) : null;
  } catch {
    body = null;
  }
  await logProviderRequest(env, {
    providerId,
    operation,
    status: res.ok ? 'success' : 'error',
    httpStatus: res.status,
    durationMs: Date.now() - started,
    summary,
    error: res.ok ? null : (body?.message ?? `HTTP ${res.status}`).slice(0, 300),
  });
  return { status: res.status, body };
}

/**
 * Register a Sender ID (or get the existing registration — the provider
 * returns it instead of creating a second one).
 */
export async function registerProviderSenderId(
  env: Env,
  providerId: string,
  args: { senderId: string; description: string; organisationName: string | null; callbackUrl: string | null },
): Promise<ProviderSenderIdState> {
  const body: Record<string, unknown> = {
    sender_id: args.senderId,
    description: senderIdDescription(args.description, args.organisationName),
    organization_type: args.organisationName ? 'Company' : 'Personal',
  };
  if (args.organisationName) body.organization_name = args.organisationName.slice(0, 191);
  if (args.callbackUrl) body.callback_url = args.callbackUrl;
  const r = await call(env, providerId, 'sender_id_register', `${BASE}/registrations`, { method: 'POST', body: JSON.stringify(body) }, args.senderId);
  if (r.status === 200 || r.status === 201) return toState(r.body);
  const message = r.body?.message ?? `HTTP ${r.status}`;
  if (r.status === 422 && r.body?.error_code === 'SENDER_ID_REGISTER_ON_PORTAL') {
    return { status: 'portal', message, comment: null, submittedAt: null, reviewedAt: null };
  }
  if (r.status === 422) {
    // Refused: previously rejected, reserved name, or a field rule.
    return { status: 'rejected', message, comment: null, submittedAt: null, reviewedAt: null };
  }
  return { status: 'error', message, comment: null, submittedAt: null, reviewedAt: null };
}

/** Review status of a registered Sender ID; null when the provider doesn't know it (404). */
export async function getProviderSenderIdStatus(env: Env, providerId: string, senderId: string): Promise<ProviderSenderIdState | null> {
  const r = await call(env, providerId, 'sender_id_status', `${BASE}/${encodeURIComponent(senderId)}/status`, { method: 'GET' }, senderId);
  if (r.status === 200) return toState(r.body);
  if (r.status === 404) return null;
  return { status: 'error', message: r.body?.message ?? `HTTP ${r.status}`, comment: null, submittedAt: null, reviewedAt: null };
}

/** The provider wants 50–900 characters saying what the Sender ID is for. */
export function senderIdDescription(description: string | null | undefined, organisationName: string | null): string {
  let d = (description ?? '').trim();
  if (d.length < 50) {
    const who = organisationName ? `${organisationName}` : 'our customer';
    d = `${d ? `${d} ` : ''}Transactional and notification SMS sent by ${who} to their own customers through ProfJero Connect.`.trim();
  }
  return d.slice(0, 900);
}
