import { ProviderHttpError } from './types';

export interface HttpReply {
  status: number;
  json: Record<string, unknown> | null;
  text: string;
  headers: Headers;
}

/**
 * One JSON request. Returns any HTTP reply (2xx or not) for the adapter to
 * classify; throws ProviderHttpError(null) only when no reply arrived
 * (network error, timeout), which callers must treat as "unknown outcome".
 */
export async function jsonRequest(
  url: string,
  init: { method: 'GET' | 'POST' | 'PUT'; headers: Record<string, string>; body?: unknown; timeoutMs?: number },
): Promise<HttpReply> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: init.method,
      headers: { Accept: 'application/json', ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...init.headers },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(init.timeoutMs ?? 25_000),
    });
  } catch (err) {
    throw new ProviderHttpError(null, `No reply: ${err instanceof Error ? err.message : String(err)}`.slice(0, 200));
  }
  let text = '';
  try {
    text = await res.text();
  } catch (err) {
    throw new ProviderHttpError(res.status, `Reply cut off: ${err instanceof Error ? err.message : String(err)}`.slice(0, 200));
  }
  let json: Record<string, unknown> | null = null;
  if (text) {
    try {
      const v = JSON.parse(text);
      if (v && typeof v === 'object' && !Array.isArray(v)) json = v as Record<string, unknown>;
    } catch {
      /* not JSON */
    }
  }
  return { status: res.status, json, text, headers: res.headers };
}

/** "4.50" | 4.5 → 4.5; anything else → null. */
export function money(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

export function str(v: unknown): string | null {
  return typeof v === 'string' && v !== '' ? v : typeof v === 'number' ? String(v) : null;
}

/** 233241234567 → 0241234567 */
export function localPhone(normalized: string): string {
  return normalized.startsWith('233') ? `0${normalized.slice(3)}` : normalized;
}

/** Any Ghana format → 0XXXXXXXXX (for matching provider records). */
export function sameLocal(v: unknown): string | null {
  const s = typeof v === 'string' ? v.replace(/\D/g, '') : '';
  if (s.startsWith('233') && s.length === 12) return `0${s.slice(3)}`;
  if (s.length === 10 && s.startsWith('0')) return s;
  if (s.length === 9) return `0${s}`;
  return null;
}

function hex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message)));
}

export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Webhook timestamps more than 5 minutes from now are refused (replays). */
export const WEBHOOK_MAX_AGE_S = 300;

export function freshTimestamp(t: string | null | undefined, nowMs = Date.now()): boolean {
  const n = Number(t);
  return Number.isFinite(n) && n > 0 && Math.abs(nowMs / 1000 - n) <= WEBHOOK_MAX_AGE_S;
}

/** "1GB" | "1.5 GB" | "500MB" → GB, or null. */
export function sizeToGb(size: string): number | null {
  const m = /^\s*(\d+(?:\.\d+)?)\s*(GB|MB|TB)?\s*$/i.exec(size.replace(/^(MTN|TELECEL|AIRTELTIGO|AT)\s*/i, ''));
  if (!m) return null;
  const n = Number(m[1]);
  const unit = (m[2] ?? 'GB').toUpperCase();
  return unit === 'MB' ? Math.round((n / 1000) * 1000) / 1000 : unit === 'TB' ? n * 1000 : n;
}
