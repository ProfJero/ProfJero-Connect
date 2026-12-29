/**
 * Admin push notifications suite: the encryption (RFC 8291 test vector and
 * an independent decrypt), the VAPID signature, who may use it, devices,
 * which alerts push, privacy of the text, gone devices, queued pushes on
 * tight request budgets, and the email-failing hook.
 *
 *   npm run test:push --workspace=@profjero/api
 */
import assert from 'node:assert/strict';
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from 'node:crypto';
import { createHarness, finish, section, step } from './harness';
import { clearPublicMemo } from '../src/lib/publicMemo';
import { b64urlDecode, b64urlEncode, encryptPushPayload } from '../src/lib/webPush';
import { notifyAdmins, flushAdminOutbox } from '../src/services/adminNotify';
import { scrubPushText } from '../src/services/adminPush';
import { runCounted, withDeferredNotices } from '../src/lib/subrequests';

const b64u = (b: Uint8Array) => Buffer.from(b).toString('base64url');
const vapid = createECDH('prime256v1');
vapid.generateKeys();
const priv = Buffer.alloc(32);
Buffer.from(vapid.getPrivateKey()).copy(priv, 32 - vapid.getPrivateKey().length);

const h = await createHarness({ VAPID_PUBLIC_KEY: b64u(vapid.getPublicKey()), VAPID_PRIVATE_KEY: b64u(priv) });
const { cloud, call } = h;
await h.seedAdmin('root', 'super_admin');
await h.seedAdmin('fin', 'finance');
await h.seedAdmin('help', 'support');
await h.seedAdmin('viewer', 'viewer');
const root = await h.token('root', 'root@ops.example');
const fin = await h.token('fin', 'fin@ops.example');
const help = await h.token('help', 'help@ops.example');
const viewer = await h.token('viewer', 'viewer@ops.example');
h.reset();

let n = 0;
function newDevice() {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = randomBytes(16);
  const endpoint = `https://fcm.googleapis.com/fcm/send/device-${++n}`;
  return { ecdh, auth, endpoint, subscription: { endpoint, keys: { p256dh: b64u(ecdh.getPublicKey()), auth: b64u(auth) } } };
}
type Device = ReturnType<typeof newDevice>;

/** Decrypt with Node's own crypto: an implementation independent of ours. */
function decrypt(dev: Device, body: Uint8Array): { title: string; body: string; url: string; tag: string } {
  const buf = Buffer.from(body);
  const salt = buf.subarray(0, 16);
  assert.equal(buf.readUInt32BE(16), 4096, 'record size');
  const idlen = buf[20];
  const asPub = buf.subarray(21, 21 + idlen);
  const ct = buf.subarray(21 + idlen);
  const secret = dev.ecdh.computeSecret(asPub);
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), dev.ecdh.getPublicKey(), asPub]);
  const ikm = Buffer.from(hkdfSync('sha256', secret, dev.auth, info, 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const d = createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(ct.subarray(ct.length - 16));
  const pt = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  assert.equal(pt[pt.length - 1], 2, 'last-record delimiter');
  return JSON.parse(pt.subarray(0, pt.length - 1).toString('utf8'));
}

const sentTo = (dev: Device) => cloud.push.sent.filter((s) => s.endpoint === dev.endpoint);
const reset = () => { cloud.push.sent.length = 0; clearPublicMemo(); };

async function subscribe(token: string, dev: Device, extra: Record<string, unknown> = {}) {
  return call('POST', '/admin/push/devices', { token, body: { subscription: dev.subscription, label: 'Chrome on Android', ...extra } });
}

// =====================================================================
section('Encryption and signature');
// =====================================================================

await step('encryption matches the RFC 8291 test vector byte for byte', async () => {
  const out = await encryptPushPayload(
    { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' },
    new TextEncoder().encode('When I grow up, I want to be a watermelon'),
    {
      salt: b64urlDecode('DGv6ra1nlYgDCS1FRnbzlw'),
      senderPrivate: b64urlDecode('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw'),
      senderPublic: b64urlDecode('BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8'),
    },
  );
  assert.equal(
    b64urlEncode(out),
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
  );
});

// =====================================================================
section('Who can use it, and devices');
// =====================================================================

const rootDev = newDevice();
const rootDev2 = newDevice();
const finDev = newDevice();

await step('support and viewer cannot; finance only gets money alerts; no login → 401', async () => {
  assert.equal((await call('GET', '/admin/push', { token: help })).status, 403);
  assert.equal((await call('GET', '/admin/push', { token: viewer })).status, 403);
  assert.equal((await call('GET', '/admin/push', {})).status, 401);
  const f = await call('GET', '/admin/push', { token: fin });
  assert.deepEqual(f.body.allowedKinds, ['lowBalance', 'refundFailed', 'recovered']);
  const r = await call('GET', '/admin/push', { token: root });
  assert.equal(r.body.publicKey, b64u(vapid.getPublicKey()));
  assert.equal(r.body.allowedKinds.length, 9);
});

await step('turning on a device saves it once; bad subscriptions are refused; finance cannot pick other kinds', async () => {
  assert.equal((await subscribe(root, rootDev)).status, 201);
  assert.equal((await subscribe(root, rootDev)).status, 201, 'same browser again replaces it');
  assert.equal((await subscribe(root, rootDev2, { label: 'Edge on Windows' })).status, 201);
  const bad = await call('POST', '/admin/push/devices', { token: root, body: { subscription: { endpoint: 'http://fcm.googleapis.com/x', keys: rootDev.subscription.keys } } });
  assert.equal(bad.status, 400);
  const f = await subscribe(fin, finDev, { kinds: ['lowBalance', 'heldOrders', 'incidents'] });
  assert.equal(f.status, 201);
  assert.deepEqual(f.body.device.kinds, ['lowBalance']);
  const mine = await call('GET', `/admin/push?endpoint=${encodeURIComponent(rootDev.endpoint)}`, { token: root });
  assert.equal(mine.body.devices.length, 2);
  assert.equal(mine.body.devices.find((d: { thisDevice: boolean }) => d.thisDevice).label, 'Chrome on Android');
  assert.ok(!JSON.stringify(mine.body).includes(rootDev.subscription.keys.auth), 'keys never sent back');
  assert.equal(cloud.list('adminPushDevices').length, 3);
  const audit = JSON.stringify(cloud.list('auditLogs'));
  assert.ok(!audit.includes(rootDev.endpoint) && !audit.includes(rootDev.subscription.keys.p256dh), 'the audit log hides the address and keys');
});

await step('"Send a test notification" reaches only my devices, decrypts correctly, and is signed for the push service', async () => {
  reset();
  const r = await call('POST', '/admin/push/test', { token: root });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.sent, 2);
  assert.equal(sentTo(finDev).length, 0);
  const [s] = sentTo(rootDev);
  assert.equal(decrypt(rootDev, s.body).title, 'ProfJero Connect: test notification');
  assert.equal(s.headers['content-encoding'], 'aes128gcm');
  assert.ok(Number(s.headers.ttl) > 0);
  const m = /^vapid t=([^,]+), k=(.+)$/.exec(s.headers.authorization)!;
  assert.ok(m, s.headers.authorization);
  assert.equal(m[2], b64u(vapid.getPublicKey()));
  const [hd, cl, sig] = m[1].split('.');
  const claims = JSON.parse(Buffer.from(cl, 'base64url').toString());
  assert.equal(claims.aud, 'https://fcm.googleapis.com');
  assert.ok(claims.exp > Date.now() / 1000 && claims.exp <= Date.now() / 1000 + 24 * 3600);
  assert.match(claims.sub, /^(https:|mailto:)/);
  const pub = vapid.getPublicKey();
  const key = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33)) }, format: 'jwk' });
  assert.ok(verify('sha256', Buffer.from(`${hd}.${cl}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')), 'valid ES256 signature');
});

await step('another admin cannot change or remove my device', async () => {
  const id = (await call('GET', '/admin/push', { token: root })).body.devices[0].id;
  assert.equal((await call('DELETE', `/admin/push/devices/${id}`, { token: fin })).status, 404);
  assert.equal((await call('PATCH', `/admin/push/devices/${id}`, { token: fin, body: { kinds: [] } })).status, 404);
});

// =====================================================================
section('Alerts that push');
// =====================================================================

await step('a low-balance alert pushes to every device that wants it, opening the provider page; text is scrubbed', async () => {
  reset();
  await notifyAdmins(h.env, 'emailOnProviderLowBalance', 'OrderMart balance is low: GH₵42.00',
    'OrderMart has GH₵42.00, below your alert level of GH₵50.00. Last order for 024 123 4567 (buyer@example.com).\n\nTop up soon.');
  for (const d of [rootDev, rootDev2, finDev]) {
    assert.equal(sentTo(d).length, 1, d.endpoint);
    const p = decrypt(d, sentTo(d)[0].body);
    assert.equal(p.title, 'OrderMart balance is low: GH₵42.00');
    assert.equal(p.url, '/providers');
    assert.ok(!/4567|buyer@example\.com/.test(p.body), p.body);
    assert.match(p.body, /024\*\*\*\*567/);
    assert.ok(!/Top up soon/.test(p.body), 'only the first paragraph');
  }
});

await step('a failed refund pushes as "Failed refunds" with the refunds link; a held order does not reach finance', async () => {
  reset();
  await notifyAdmins(h.env, 'emailOnIncidents', 'Refund failed: GH₵4.70 for 024 123 4567', 'The payment gateway refused the refund for data order pjd_x.', { push: 'refundFailed' });
  const p = decrypt(rootDev, sentTo(rootDev)[0].body);
  assert.equal(p.url, '/providers/data/orders?filter=refunds');
  assert.ok(!p.title.includes('4567'));
  assert.equal(sentTo(finDev).length, 0, 'this finance device only ticked low balances');
  reset();
  await notifyAdmins(h.env, 'emailOnDataOrderHeld', 'Data order on hold: MTN 1GB', 'Paid but not sent yet.');
  assert.equal(sentTo(rootDev).length, 1);
  assert.equal(sentTo(finDev).length, 0, 'finance does not get held orders');
});

await step('unticking a kind stops it on that device only; emails that are not alerts never push', async () => {
  const devs = (await call('GET', '/admin/push', { token: root })).body.devices;
  const two = devs.find((d: { label: string }) => d.label === 'Edge on Windows');
  const r = await call('PATCH', `/admin/push/devices/${two.id}`, { token: root, body: { kinds: ['lowBalance'] } });
  assert.deepEqual(r.body.device.kinds, ['lowBalance']);
  reset();
  await notifyAdmins(h.env, 'emailOnIncidents', 'Database use at 72%', 'Approaching the free daily quota.');
  assert.deepEqual([sentTo(rootDev).length, sentTo(rootDev2).length], [1, 0]);
  reset();
  await notifyAdmins(h.env, 'emailOnNewCustomer', 'New customer', 'Someone signed up.');
  assert.equal(cloud.push.sent.length, 0);
});

await step('the same alert in a burst pushes once per 10 minutes', async () => {
  reset();
  await notifyAdmins(h.env, 'emailOnIncidents', 'DataPlug requests stopped', 'It refused 3 orders in a row.');
  await notifyAdmins(h.env, 'emailOnIncidents', 'DataPlug requests stopped', 'It refused 3 orders in a row.');
  assert.equal(sentTo(rootDev).length, 1);
});

await step('a device the push service reports gone (410) is removed; other failures are kept and noted', async () => {
  const gone = newDevice();
  const flaky = newDevice();
  await subscribe(root, gone, { label: 'Old phone' });
  await subscribe(root, flaky, { label: 'Tablet' });
  cloud.push.status.set(gone.endpoint, 410);
  cloud.push.status.set(flaky.endpoint, 500);
  reset();
  await notifyAdmins(h.env, 'emailOnIncidents', 'EliteDataGH requests stopped', 'Refused.');
  const ids = cloud.list('adminPushDevices').map((d) => d.data.endpoint);
  assert.ok(!ids.includes(gone.endpoint), 'removed');
  assert.ok(ids.includes(flaky.endpoint), 'kept');
  assert.match(String(cloud.list('adminPushDevices').find((d) => d.data.endpoint === flaky.endpoint)!.data.lastError), /^500/);
  assert.equal(sentTo(rootDev).length, 1, 'the others still got it');
});

await step('a removed or disabled admin stops getting pushes', async () => {
  await h.seedAdmin('fin', 'finance', 'disabled');
  reset();
  await notifyAdmins(h.env, 'emailOnProviderLowBalance', 'DataPlug balance is low: GH₵10.00', 'Below GH₵50.');
  assert.equal(sentTo(finDev).length, 0);
  assert.equal(sentTo(rootDev).length, 1);
  await h.seedAdmin('fin', 'finance');
});

await step('on a tight request budget (webhooks, payment confirmation) one queued write carries the email and the push; the job sends both', async () => {
  reset();
  const emails = cloud.emails.length;
  const writesBefore = cloud.list('adminOutbox').length;
  let used = 0;
  await runCounted('test', 50, async (b) => {
    await withDeferredNotices(() => notifyAdmins(h.env, 'emailOnDataOrderHeld', 'Data order on hold: MTN 2GB', 'Paid but not sent yet.'));
    used = b.count;
  });
  assert.equal(cloud.list('adminOutbox').length, writesBefore + 1, 'one queued write');
  assert.ok(used <= 2, `the tight run spent ${used} requests on the alert`);
  assert.equal(cloud.push.sent.length, 0, 'nothing sent from the tight run');
  assert.equal(await flushAdminOutbox(h.env), 1);
  assert.equal(sentTo(rootDev).length, 1);
  assert.equal(decrypt(rootDev, sentTo(rootDev)[0].body).url, '/providers/data/orders?filter=on_hold');
  assert.equal(cloud.emails.length >= emails, true);
  assert.equal(cloud.list('adminOutbox').length, writesBefore);
});

await step('three failed emails in a row push "Outgoing email is failing" once', async () => {
  const { sendEmail } = await import('../src/services/mailer');
  const real = globalThis.fetch;
  globalThis.fetch = (async (u: RequestInfo | URL, init?: RequestInit) => {
    const url = String(u instanceof Request ? u.url : u);
    if (url === 'https://api.resend.com/emails') return new Response('{"message":"domain not verified"}', { status: 403 });
    return real(u, init);
  }) as typeof fetch;
  reset();
  try {
    for (let i = 0; i < 4; i++) await sendEmail(h.env, { to: ['ops@profjero.example'], subject: 'x', text: 'y' });
  } finally {
    globalThis.fetch = real;
  }
  const pushes = sentTo(rootDev).map((s) => decrypt(rootDev, s.body));
  assert.equal(pushes.filter((p) => p.title === 'Outgoing email is failing').length, 1);
  assert.equal(pushes[0].url, '/settings?tab=notifications');
});

await step('nothing that reaches a lock screen carries a full phone number, an email or a PIN', async () => {
  const s = scrubPushText('PIN 123456789012 for 0551365207 and +233 24 123 4567 sent to a.b@example.com', 200);
  assert.ok(!/123456789012|1365207|1234567|example\.com/.test(s), s);
  assert.match(s, /055\*\*\*\*207/);
  assert.match(s, /024\*\*\*\*567/);
});

await step('removing a device', async () => {
  const id = (await call('GET', `/admin/push?endpoint=${encodeURIComponent(rootDev2.endpoint)}`, { token: root })).body.devices.find((d: { thisDevice: boolean }) => d.thisDevice).id;
  assert.equal((await call('DELETE', `/admin/push/devices/${id}`, { token: root })).status, 200);
  assert.ok(!cloud.list('adminPushDevices').some((d) => d.data.endpoint === rootDev2.endpoint));
});

finish('Push notifications');
