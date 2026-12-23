/**
 * Encryption for results-checker PINs (and the iDataGH webhook secret),
 * using AES-256-GCM with a fresh random IV per value.
 *
 * The key is derived from the CHECKER_PIN_KEY Worker secret, separately
 * for each purpose, so a PIN key can't decrypt the webhook secret or the
 * other way round. Each value is also bound to where it belongs (the
 * "context", e.g. the order line), so a ciphertext copied to another
 * record won't decrypt.
 *
 * `keyId` is a short fingerprint of the key (not the key): it lets the
 * recovery tool find values written with a key that is no longer set.
 */
import type { Env } from '../types/env';

export type CryptoPurpose = 'checker-pin' | 'provider-secret';

export interface Sealed {
  ct: string;
  iv: string;
  keyId: string;
}

export class PinKeyMissingError extends Error {
  constructor() {
    super('CHECKER_PIN_KEY is not set: results checkers cannot be stored or shown.');
    this.name = 'PinKeyMissingError';
  }
}

const enc = new TextEncoder();
const dec = new TextDecoder();

function b64(bytes: ArrayBuffer | Uint8Array): string {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (const b of u) s += String.fromCharCode(b);
  return btoa(s);
}
function unb64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
async function sha256(s: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)));
}
export async function sha256Hex(s: string): Promise<string> {
  return [...(await sha256(s))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function secretOf(env: Env): string {
  const k = env.CHECKER_PIN_KEY?.trim();
  if (!k || k.length < 16) throw new PinKeyMissingError();
  return k;
}

export function pinKeyConfigured(env: Env): boolean {
  const k = env.CHECKER_PIN_KEY?.trim();
  return !!k && k.length >= 16;
}

const keyCache = new Map<string, CryptoKey>();
async function keyFor(env: Env, purpose: CryptoPurpose): Promise<CryptoKey> {
  const secret = secretOf(env);
  const cacheKey = `${purpose}:${await sha256Hex(secret)}`;
  const hit = keyCache.get(cacheKey);
  if (hit) return hit;
  const raw = await sha256(`profjero|${purpose}|${secret}`);
  const key = await crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  keyCache.set(cacheKey, key);
  return key;
}

/** Fingerprint of the current key (safe to store and show). */
export async function currentKeyId(env: Env): Promise<string> {
  return (await sha256Hex(`profjero|key-id|${secretOf(env)}`)).slice(0, 12);
}

export async function seal(env: Env, purpose: CryptoPurpose, context: string, plaintext: string): Promise<Sealed> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: enc.encode(context) },
    await keyFor(env, purpose),
    enc.encode(plaintext),
  );
  return { ct: b64(ct), iv: b64(iv), keyId: await currentKeyId(env) };
}

export class SealedValueUnreadableError extends Error {
  constructor(readonly keyId: string) {
    super('This value was stored with a different key and cannot be read.');
    this.name = 'SealedValueUnreadableError';
  }
}

export async function open(env: Env, purpose: CryptoPurpose, context: string, sealed: Sealed): Promise<string> {
  if (sealed.keyId !== (await currentKeyId(env))) throw new SealedValueUnreadableError(sealed.keyId);
  try {
    const pt = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: unb64(sealed.iv), additionalData: enc.encode(context) },
      await keyFor(env, purpose),
      unb64(sealed.ct),
    );
    return dec.decode(pt);
  } catch {
    throw new SealedValueUnreadableError(sealed.keyId);
  }
}

/** A random URL-safe token (guest access keys, webhook path tokens). */
export function randomToken(bytes = 24): string {
  return b64(crypto.getRandomValues(new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
