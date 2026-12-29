import { pushKindsForRole, type AdminPushDevice, type AdminRole, type PushDeviceInput, type PushKind } from '@profjero/shared';
import { firestoreCreateDoc, firestoreDeleteDoc, firestoreQuery, firestoreUpdateDoc } from '../lib/firestore';
import { clearPublicMemo, publicMemo } from '../lib/publicMemo';
import { deferringNotices, subrequestsLeft } from '../lib/subrequests';
import { sendWebPush } from '../lib/webPush';
import { sha256Hex } from '../lib/pinCrypto';
import type { Env } from '../types/env';

/**
 * Admin push notifications (Web Push). Devices live in adminPushDevices;
 * pushes ride on the alert checks that already run, so nothing new is
 * scheduled. Never carries a full phone number, an email address or a PIN.
 */

const COLLECTION = 'adminPushDevices';
const MAX_DEVICES_PER_PUSH = 10;
const DEVICES_MEMO = 'push:devices';
const ADMINS_MEMO = 'push:admins';
const MEMO_MS = 10 * 60_000;

export const PUSH_LINKS: Record<PushKind, string> = {
  lowBalance: '/providers',
  refundFailed: '/providers/data/orders?filter=refunds',
  stuckOrders: '/providers/data/orders?filter=review',
  heldOrders: '/providers/data/orders?filter=on_hold',
  requestLimit: '/settings?tab=system',
  emailFailing: '/settings?tab=notifications',
  textRefused: '/alerts',
  incidents: '/alerts',
  recovered: '/alerts',
};

export interface PushMessage {
  title: string;
  body: string;
  /** Admin path to open on tap; defaults per kind. */
  link?: string;
}

interface DeviceDoc {
  id: string;
  uid: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  kinds: PushKind[];
  label: string;
  createdAt: string;
  lastOkAt: string | null;
  lastError: string | null;
}

export function pushConfigured(env: Env): boolean {
  return Boolean(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY);
}

/** Remove what a lock screen must never show: phone numbers, emails, long numbers (PINs, serials). */
export function scrubPushText(s: string, max: number): string {
  const out = s
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[email]')
    .replace(/(?:\+?233|\b0)[\s-]?(\d{2})[\s-]?\d{3}[\s-]?(\d)(\d{3})\b/g, (_m, a: string, _b: string, last: string) => `0${a}****${last}`)
    .replace(/\b\d{8,}\b/g, '…')
    .replace(/\s+/g, ' ')
    .trim();
  return out.length > max ? `${out.slice(0, max - 1).trimEnd()}…` : out;
}

async function deviceId(endpoint: string): Promise<string> {
  return (await sha256Hex(endpoint)).slice(0, 32);
}

function parseDevice(id: string, d: Record<string, unknown>): DeviceDoc {
  return {
    id,
    uid: String(d.uid ?? ''),
    endpoint: String(d.endpoint ?? ''),
    p256dh: String(d.p256dh ?? ''),
    auth: String(d.auth ?? ''),
    kinds: Array.isArray(d.kinds) ? (d.kinds as PushKind[]) : [],
    label: String(d.label ?? 'Device'),
    createdAt: String(d.createdAt ?? ''),
    lastOkAt: (d.lastOkAt as string) ?? null,
    lastError: (d.lastError as string) ?? null,
  };
}

async function allDevices(env: Env): Promise<DeviceDoc[]> {
  return publicMemo(DEVICES_MEMO, MEMO_MS, async () =>
    (await firestoreQuery(env, COLLECTION, [], { limit: 50 })).map((d) => parseDevice(d.id, d.data)));
}

/** Active admins and their roles: a removed or demoted admin stops getting pushes. */
async function activeAdmins(env: Env): Promise<Map<string, AdminRole>> {
  return publicMemo(ADMINS_MEMO, MEMO_MS, async () => {
    const docs = await firestoreQuery(env, 'admins', [], { limit: 50 });
    return new Map(docs.filter((d) => (d.data.status ?? 'active') === 'active').map((d) => [d.id, d.data.role as AdminRole]));
  });
}

function forget() {
  clearPublicMemo(DEVICES_MEMO);
}

export function toPublicDevice(d: DeviceDoc, endpoint?: string | null): AdminPushDevice {
  return { id: d.id, label: d.label, kinds: d.kinds, createdAt: d.createdAt, lastOkAt: d.lastOkAt, lastError: d.lastError, thisDevice: endpoint ? d.endpoint === endpoint : undefined };
}

export async function listMyDevices(env: Env, uid: string, endpoint?: string | null): Promise<AdminPushDevice[]> {
  const docs = await firestoreQuery(env, COLLECTION, [{ field: 'uid', op: 'EQUAL', value: uid }], { limit: 20 });
  return docs.map((d) => toPublicDevice(parseDevice(d.id, d.data), endpoint));
}

export async function saveDevice(env: Env, uid: string, role: AdminRole, input: PushDeviceInput): Promise<AdminPushDevice> {
  const allowed = pushKindsForRole(role);
  const kinds = (input.kinds ?? allowed).filter((k) => allowed.includes(k));
  const id = await deviceId(input.subscription.endpoint);
  const now = new Date().toISOString();
  const doc: Omit<DeviceDoc, 'id'> = {
    uid,
    endpoint: input.subscription.endpoint,
    p256dh: input.subscription.keys.p256dh,
    auth: input.subscription.keys.auth,
    kinds,
    label: input.label?.trim() || 'Device',
    createdAt: now,
    lastOkAt: null,
    lastError: null,
  };
  // Same browser again (or a renewed subscription): replace it, possibly from another admin on a shared computer.
  await firestoreDeleteDoc(env, COLLECTION, id).catch(() => undefined);
  await firestoreCreateDoc(env, COLLECTION, doc, { docId: id });
  forget();
  return toPublicDevice({ id, ...doc }, input.subscription.endpoint);
}

async function ownDevice(env: Env, uid: string, id: string): Promise<DeviceDoc | null> {
  const docs = await firestoreQuery(env, COLLECTION, [{ field: 'uid', op: 'EQUAL', value: uid }], { limit: 20 });
  const hit = docs.find((d) => d.id === id);
  return hit ? parseDevice(hit.id, hit.data) : null;
}

export async function updateDeviceKinds(env: Env, uid: string, role: AdminRole, id: string, kinds: PushKind[]): Promise<AdminPushDevice | null> {
  const d = await ownDevice(env, uid, id);
  if (!d) return null;
  const allowed = pushKindsForRole(role);
  const next = [...new Set(kinds)].filter((k) => allowed.includes(k));
  await firestoreUpdateDoc(env, COLLECTION, id, { kinds: next });
  forget();
  return toPublicDevice({ ...d, kinds: next });
}

export async function removeDevice(env: Env, uid: string, id: string): Promise<boolean> {
  const d = await ownDevice(env, uid, id);
  if (!d) return false;
  await firestoreDeleteDoc(env, COLLECTION, id);
  forget();
  return true;
}

function payloadFor(kind: PushKind | 'test', msg: PushMessage) {
  return {
    title: scrubPushText(msg.title, 90),
    body: scrubPushText(msg.body, 180),
    url: msg.link ?? (kind === 'test' ? '/settings?tab=notifications' : PUSH_LINKS[kind]),
    tag: kind,
  };
}

async function deliver(env: Env, devices: DeviceDoc[], kind: PushKind | 'test', msg: PushMessage): Promise<{ sent: number; failed: number; removed: number }> {
  const out = { sent: 0, failed: 0, removed: 0 };
  const vapid = { publicKey: env.VAPID_PUBLIC_KEY!, privateKey: env.VAPID_PRIVATE_KEY!, subject: env.VAPID_SUBJECT || 'https://profjeroconnect.pages.dev' };
  const payload = payloadFor(kind, msg);
  for (const d of devices.slice(0, MAX_DEVICES_PER_PUSH)) {
    if (subrequestsLeft() < 3) break;
    const r = await sendWebPush({ endpoint: d.endpoint, keys: { p256dh: d.p256dh, auth: d.auth } }, payload, vapid, { topic: kind, urgency: kind === 'recovered' ? 'normal' : 'high' });
    if (r.ok) {
      out.sent++;
      // At most one "last worked" write per device per day.
      if (!d.lastOkAt || Date.now() - Date.parse(d.lastOkAt) > 24 * 3600_000 || d.lastError) {
        await firestoreUpdateDoc(env, COLLECTION, d.id, { lastOkAt: new Date().toISOString(), lastError: null }).catch(() => undefined);
        forget();
      }
    } else if (r.gone) {
      out.removed++;
      await firestoreDeleteDoc(env, COLLECTION, d.id).catch(() => undefined);
      forget();
    } else {
      out.failed++;
      console.error(`[push] ${d.id.slice(0, 8)} failed: ${r.status ?? 'network'} ${r.error}`);
      await firestoreUpdateDoc(env, COLLECTION, d.id, { lastError: `${r.status ?? 'network'}: ${r.error}`.slice(0, 160) }).catch(() => undefined);
      forget();
    }
  }
  return out;
}

/** The devices that want this kind, of admins who are still active and allowed it. */
async function devicesFor(env: Env, kind: PushKind): Promise<DeviceDoc[]> {
  const devices = (await allDevices(env)).filter((d) => d.kinds.includes(kind));
  if (devices.length === 0) return [];
  const admins = await activeAdmins(env);
  return devices.filter((d) => {
    const role = admins.get(d.uid);
    return role !== undefined && pushKindsForRole(role).includes(kind);
  });
}

// Bursts of the same alert (several orders at once) become one push per 10 minutes per isolate.
const recent = new Map<string, number>();

/** Send now. Callers on tight request budgets use pushToAdmins, which queues instead. */
export async function deliverPush(env: Env, kind: PushKind, msg: PushMessage): Promise<number> {
  if (!pushConfigured(env)) return 0;
  const key = `${kind}:${msg.title}`;
  const last = recent.get(key);
  if (last && Date.now() - last < 10 * 60_000) return 0;
  recent.set(key, Date.now());
  try {
    const devices = await devicesFor(env, kind);
    if (devices.length === 0) return 0;
    return (await deliver(env, devices, kind, msg)).sent;
  } catch (err) {
    console.error('[push] failed:', err instanceof Error ? err.message : err);
    return 0;
  }
}

/** Requests a push costs when sent now: the two (cached) lists and one per device. */
export const PUSH_SEND_REQUESTS = MAX_DEVICES_PER_PUSH + 4;

/** Push an alert: sent now when the run can afford it, otherwise queued for the next job run (one write). */
export async function pushToAdmins(env: Env, kind: PushKind, msg: PushMessage): Promise<void> {
  if (!pushConfigured(env)) return;
  if (deferringNotices() || subrequestsLeft() < PUSH_SEND_REQUESTS + 4) {
    if (subrequestsLeft() < 2) return;
    await firestoreCreateDoc(env, 'adminOutbox', { kind: 'push', pushKind: kind, subject: msg.title, text: msg.body, link: msg.link ?? null, createdAt: new Date().toISOString() })
      .catch((err) => console.error('[push] could not queue:', err instanceof Error ? err.message : err));
    return;
  }
  await deliverPush(env, kind, msg);
}

/** "Send a test notification" for one admin's own devices. */
export async function sendTestPush(env: Env, uid: string): Promise<{ sent: number; failed: number; removed: number }> {
  const docs = await firestoreQuery(env, COLLECTION, [{ field: 'uid', op: 'EQUAL', value: uid }], { limit: 20 });
  return deliver(env, docs.map((d) => parseDevice(d.id, d.data)), 'test', {
    title: 'ProfJero Connect: test notification',
    body: 'Push notifications work on this device. Problems that need you will appear like this.',
  });
}

/** The email's first paragraph, for the push body. */
export function pushBodyFrom(text: string): string {
  return text.split(/\n{2,}/).map((p) => p.trim()).find(Boolean) ?? '';
}
