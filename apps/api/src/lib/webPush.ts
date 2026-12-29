/**
 * Standard Web Push, with the runtime's own WebCrypto (no package):
 * - payload encryption: RFC 8291 (aes128gcm, RFC 8188 record)
 * - sender identity: VAPID, RFC 8292 (an ES256-signed JWT)
 *
 * Keys: VAPID_PUBLIC_KEY is the 65-byte uncompressed P-256 point and
 * VAPID_PRIVATE_KEY the 32-byte private scalar, both base64url (the format
 * `npx web-push generate-vapid-keys` prints).
 */

const enc = new TextEncoder();

export function b64urlDecode(s: string): Uint8Array {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function b64urlEncode(bytes: Uint8Array | ArrayBuffer): string {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = '';
  for (let i = 0; i < u.length; i++) bin += String.fromCharCode(u[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, bytes: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, bytes * 8));
}

/** A P-256 private key as JWK, from the raw scalar and the uncompressed public point. */
function privateJwk(d: Uint8Array, publicPoint: Uint8Array): JsonWebKey {
  if (publicPoint.length !== 65 || publicPoint[0] !== 4) throw new Error('public key must be a 65-byte uncompressed P-256 point');
  if (d.length !== 32) throw new Error('private key must be 32 bytes');
  return { kty: 'EC', crv: 'P-256', d: b64urlEncode(d), x: b64urlEncode(publicPoint.slice(1, 33)), y: b64urlEncode(publicPoint.slice(33, 65)), ext: true };
}

export interface PushKeys {
  /** The browser subscription's p256dh key (base64url). */
  p256dh: string;
  /** The browser subscription's auth secret (base64url). */
  auth: string;
}

/**
 * Encrypt a payload for one subscription (RFC 8291). `fixed` is only for
 * the RFC's test vector: production uses a fresh key pair and salt each time.
 */
export async function encryptPushPayload(
  keys: PushKeys,
  plaintext: Uint8Array,
  fixed?: { salt: Uint8Array; senderPrivate: Uint8Array; senderPublic: Uint8Array },
): Promise<Uint8Array> {
  const uaPublic = b64urlDecode(keys.p256dh);
  const authSecret = b64urlDecode(keys.auth);
  if (uaPublic.length !== 65) throw new Error('bad p256dh key');
  if (authSecret.length !== 16) throw new Error('bad auth secret');
  const salt = fixed?.salt ?? crypto.getRandomValues(new Uint8Array(16));

  let senderPrivate: CryptoKey;
  let senderPublic: Uint8Array;
  if (fixed) {
    senderPrivate = await crypto.subtle.importKey('jwk', privateJwk(fixed.senderPrivate, fixed.senderPublic), { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
    senderPublic = fixed.senderPublic;
  } else {
    const pair = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
    senderPrivate = pair.privateKey;
    senderPublic = new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer);
  }
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdhSecret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey } as unknown as Parameters<SubtleCrypto['deriveBits']>[0], senderPrivate, 256));

  const keyInfo = concat(enc.encode('WebPush: info\0'), uaPublic, senderPublic);
  const ikm = await hkdf(authSecret, ecdhSecret, keyInfo, 32);
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);

  // One record: the plaintext, then the last-record delimiter 0x02.
  const padded = concat(plaintext, new Uint8Array([2]));
  const aes = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aes, padded));

  const rs = new Uint8Array(4);
  new DataView(rs.buffer).setUint32(0, 4096);
  return concat(salt, rs, new Uint8Array([senderPublic.length]), senderPublic, cipher);
}

/** The VAPID Authorization header for one push service origin (RFC 8292). */
export async function vapidAuthorization(endpoint: string, publicKey: string, privateKey: string, subject: string, now = Date.now()): Promise<string> {
  const aud = new URL(endpoint).origin;
  const header = b64urlEncode(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64urlEncode(enc.encode(JSON.stringify({ aud, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject })));
  const unsigned = `${header}.${claims}`;
  const pub = b64urlDecode(publicKey);
  const key = await crypto.subtle.importKey('jwk', privateJwk(b64urlDecode(privateKey), pub), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  // WebCrypto's ECDSA signature is already JWS's raw r||s.
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(unsigned));
  return `vapid t=${unsigned}.${b64urlEncode(sig)}, k=${publicKey}`;
}

export interface PushSubscriptionInfo {
  endpoint: string;
  keys: PushKeys;
}

export type PushSendResult = { ok: true; status: number } | { ok: false; status: number | null; gone: boolean; error: string };

/** Send one notification. `gone`: the subscription no longer exists (remove it). */
export async function sendWebPush(
  sub: PushSubscriptionInfo,
  payload: unknown,
  vapid: { publicKey: string; privateKey: string; subject: string },
  opts: { ttlSeconds?: number; urgency?: 'normal' | 'high'; topic?: string } = {},
): Promise<PushSendResult> {
  try {
    const body = await encryptPushPayload(sub.keys, enc.encode(JSON.stringify(payload)));
    const headers: Record<string, string> = {
      Authorization: await vapidAuthorization(sub.endpoint, vapid.publicKey, vapid.privateKey, vapid.subject),
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: String(opts.ttlSeconds ?? 12 * 3600),
      Urgency: opts.urgency ?? 'high',
    };
    // A newer push with the same topic replaces an undelivered older one.
    if (opts.topic) headers.Topic = opts.topic.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32);
    const res = await fetch(sub.endpoint, { method: 'POST', headers, body, signal: AbortSignal.timeout(8000) });
    if (res.status >= 200 && res.status < 300) return { ok: true, status: res.status };
    const text = (await res.text().catch(() => '')).slice(0, 160);
    return { ok: false, status: res.status, gone: res.status === 404 || res.status === 410, error: text || `HTTP ${res.status}` };
  } catch (err) {
    return { ok: false, status: null, gone: false, error: err instanceof Error ? err.message : String(err) };
  }
}
