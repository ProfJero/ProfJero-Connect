import { createECDH } from 'node:crypto';
/**
 * Local API for browser (Playwright) tests: the real Worker running on the
 * in-memory fake cloud, on http://localhost:8787. No credentials, no
 * network. State lives in memory and resets when the process restarts.
 *
 *   npm run dev:fake --workspace=@profjero/api
 *
 * Seeded: SMS pricing + packages, the SMS provider record, two admins
 * (root@ops.example = super_admin, viewer@ops.example = viewer), and one
 * customer with a pending Sender ID request (so the admin bell has work).
 *
 * Test-only endpoints (this file only — never part of the deployed Worker):
 *   GET  /__test/token?uid=&email=   mint a Firebase-style ID token
 *   GET  /__test/approve?value=      approve a Sender ID
 *   GET  /__test/pushes              endpoints the fake push service received
 *   GET  /__test/reset-limits        forget rate-limit counters (each browser test starts fresh)
 *   GET  /__test/paid                gateway marks pending payments paid
 *   GET  /__test/gateway?status=     gateway reports every unpaid payment with this status (e.g. ongoing)
 *   GET  /__test/stale-payment       a 3-day-old unpaid top-up (returns its reference)
 *   GET  /__test/email?failures=n    set the outgoing-email health record
 *   GET  /__test/notify?email=       three unread notifications for that customer's account
 *   GET  /__test/seed-year           sample sales over this year and last (yearly report screenshots)
 *   GET  /__test/mtn?number=&status=&policy=  MTN number approval (not_approved|approved) and checkout policy
 *   GET  /__test/awaiting?order=     mark an order paid and waiting for MTN's approval (trial rejected)
 *   GET  /__test/verifying?order=    mark an order paid, at DataPlug, waiting for MTN verification (also lists two numbers)
 *   GET  /__test/estimates?state=    live delivery estimates: live (DataPlug first, MTN 11–34 min, Telecel slow) or off (back as before)
 *   GET  /__test/stuck-sms?email=    a customer's (default Kofi's) send whose 4 results were lost ("unknown", no provider ID); returns its batch ID
 */
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { importPKCS8, SignJWT } from 'jose';
import worker from '../src/index';
import { approveSenderIdValue } from '../src/services/senderIds';
import { resetAlertsCache } from '../src/services/alerts';
import { resetSettingsCache } from '../src/services/settings';
import { resetMemoryLimits } from '../src/lib/rateLimit';
import { clearRoutingMemo, syncProviderPrices } from '../src/services/dataRouting';
import { clearPublicMemo } from '../src/lib/publicMemo';
import type { Env } from '../src/types/env';

const devVapid = (() => {
  const e = createECDH('prime256v1');
  e.generateKeys();
  const d = Buffer.alloc(32);
  Buffer.from(e.getPrivateKey()).copy(d, 32 - e.getPrivateKey().length);
  return { publicKey: Buffer.from(e.getPublicKey()).toString('base64url'), privateKey: d.toString('base64url') };
})();
import { createFakeCloud } from './fakeCloud';

const PORT = Number(process.env.PORT ?? 8787);
const PROJECT = 'test-project';
const KID = 'test-kid';

const dir = mkdtempSync(join(tmpdir(), 'pj-dev-'));
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=test', '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem')], { stdio: 'ignore' });
const keyPem = readFileSync(join(dir, 'key.pem'), 'utf8');
const certPem = readFileSync(join(dir, 'cert.pem'), 'utf8');
rmSync(dir, { recursive: true, force: true });

const cloud = createFakeCloud({ projectId: PROJECT, certPem, kid: KID });
globalThis.fetch = cloud.fetch;

const env: Env = {
  ENVIRONMENT: 'development',
  FIREBASE_PROJECT_ID: PROJECT,
  FIREBASE_CLIENT_EMAIL: 'svc@test.iam.gserviceaccount.com',
  FIREBASE_PRIVATE_KEY: keyPem,
  PAYSTACK_SECRET_KEY: 'sk_test_fake',
  ELITEDATA_API_KEY: 'ed_test',
  ORDERMART_API_KEY: 'omk_test_dev',
  ORDERMART_WEBHOOK_SECRET: 'whsec_dev',
  ORDERMART_WEBHOOK_TOKEN: 'omtok_dev_abcdefghijkl',
  DATAPLUG_API_KEY: 'dp_dev',
  DATAPLUG_PROGRESS_KEY: 'dpk_dev',
  // Throwaway push keys for this run (admin → Settings → Notifications → Push).
  VAPID_PUBLIC_KEY: devVapid.publicKey,
  VAPID_PRIVATE_KEY: devVapid.privateKey,
  IDATAGH_API_KEY: 'idg_dev',
  IDATAGH_WEBHOOK_TOKEN: 'igwh_dev_abcdefghijkl',
  CHECKER_PIN_KEY: 'dev-checker-pin-key-0123456789abcdef',
  RESEND_API_KEY: 're_test',
  EMAIL_FROM: 'ProfJero Connect <test@example.com>',
  CUSTOMER_APP_URL: 'http://localhost:5174',
};
const key = await importPKCS8(keyPem, 'RS256');
// Background work runs after the response, like Workers' waitUntil.
const ctx = {
  waitUntil(p: Promise<unknown>) {
    p.catch((err) => console.error('[background]', err));
  },
  passThroughOnException() {},
} as unknown as ExecutionContext;

/** Firebase-style ID token, carrying any custom claims the fake has set. */
async function mint(uid: string, email: string, verified = false, provider = 'password'): Promise<string> {
  const t = Math.floor(Date.now() / 1000);
  return new SignJWT({
    email,
    email_verified: verified,
    auth_time: t,
    user_id: uid,
    firebase: { identities: { email: [email] }, sign_in_provider: provider },
    ...(cloud.claims.get(uid) ?? {}),
  })
    .setProtectedHeader({ alg: 'RS256', kid: KID })
    .setIssuer(`https://securetoken.google.com/${PROJECT}`)
    .setAudience(PROJECT)
    .setSubject(uid)
    .setIssuedAt(t)
    .setExpirationTime(t + 3600)
    .sign(key);
}

async function call(method: string, path: string, token: string, body?: unknown, extraHeaders: Record<string, string> = {}) {
  const res = await worker.fetch(
    new Request(`http://localhost${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...extraHeaders },
      body: body === undefined ? undefined : JSON.stringify(body),
    }) as never,
    env,
    ctx,
  );
  if (res.status >= 300) throw new Error(`seed ${method} ${path} → ${res.status}: ${await res.text()}`);
  return res.json() as Promise<Record<string, any>>;
}

// ---------- seed ----------
const now = new Date().toISOString();
cloud.put('pricingSettings/sms', {
  service: 'sms', currency: 'GHS', unitPriceGhs: 0.04, minPurchaseUnits: 100, maxPurchaseUnits: 100000,
  active: true, updatedAt: now, updatedBy: 'seed',
});
for (const [id, name, units, price, order] of [
  ['p1', 'Starter', 500, 20, 10], ['p2', 'Basic', 1300, 50, 20], ['p3', 'Growth', 2750, 100, 30], ['p4', 'Business', 5700, 200, 40],
] as const) {
  cloud.put(`packages/${id}`, {
    service: 'sms', name, units, priceGhs: price, description: null, active: true, displayOrder: order,
    createdAt: now, updatedAt: now, createdBy: 'seed', updatedBy: 'seed',
  });
}
for (const [uid, role] of [['root', 'super_admin'], ['viewer', 'viewer']] as const) {
  const email = `${uid}@ops.example`;
  cloud.put(`admins/${uid}`, { email, displayName: uid === 'root' ? 'Root Admin' : 'View Only', role, status: 'active', createdAt: now });
  cloud.authUsers.set(email, { uid, disabled: false });
}
const rootToken = await mint('root', 'root@ops.example');
await call('POST', '/admin/providers/bootstrap', rootToken, {});
// Data bundles: pull the (fake) provider catalogue and put it on sale.
cloud.dataProvider.mode = 'delivered';
await call('POST', '/admin/providers/data/sync', rootToken, {});
for (const b of cloud.dataProvider.bundles) {
  await call('PUT', `/admin/providers/data/bundles/${b.bundleId}/availability`, rootToken, { available: true });
}

// A customer with a Sender ID held for review (starts with a protected
// brand) → the admin bell has an alert.
const seedTok = await mint('seedcust', 'kofi@example.com', true);
await call('POST', '/customer/register', seedTok, { displayName: 'Kofi Boateng', organisationName: 'Boateng Pharmacy', acceptedTerms: true });
await call('POST', '/customer/sender-ids', await mint('seedcust', 'kofi@example.com', true), {
  value: 'MTNBOATENG', purpose: 'Transactional & Alerts', description: 'We text patients when their prescriptions are ready for pickup at our pharmacy branches.',
});

// ---------- HTTP ----------
let signupIp = 0;
createServer(async (req, res) => {
  const url = new URL(req.url!, `http://localhost:${PORT}`);
  const cors = { 'access-control-allow-origin': '*' };
  try {
    if (url.pathname === '/__test/token') {
      const tok = await mint(
        url.searchParams.get('uid')!,
        url.searchParams.get('email')!,
        url.searchParams.get('verified') === '1',
        url.searchParams.get('provider') ?? 'password',
      );
      res.writeHead(200, { 'content-type': 'text/plain', ...cors }).end(tok);
      return;
    }
    if (url.pathname === '/__test/approve') {
      await approveSenderIdValue(env, url.searchParams.get('value')!, 'root');
      res.writeHead(200, cors).end('ok');
      return;
    }
    if (url.pathname === '/__test/mtn') {
      const n = url.searchParams.get('number') ?? '';
      const st = url.searchParams.get('status') === 'not_approved' ? 'not_approved' : 'approved';
      cloud.ordermart.approvals.set(n, st);
      cloud.put(`numberPrechecks/233${n.slice(1)}`, { status: 'expired', checkedAt: '2000-01-01T00:00:00.000Z' });
      const policy = url.searchParams.get('policy');
      if (policy) {
        const cur = (cloud.get('settings/dataRouting') ?? {}) as Record<string, unknown>;
        cloud.put('settings/dataRouting', { ...cur, mtnNotApprovedPolicy: policy });
        resetSettingsCache();
      }
      res.writeHead(200, cors).end('ok');
      return;
    }
    if (url.pathname === '/__test/estimates') {
      const on = url.searchParams.get('state') === 'live';
      const cur = (cloud.get('settings/dataRouting') ?? {}) as Record<string, unknown>;
      if (on) {
        cloud.put('__test/routingBeforeEstimates', { saved: JSON.stringify(cur) });
        const providers = (cur.providers ?? {}) as Record<string, Record<string, unknown>>;
        cloud.put('settings/dataRouting', { ...cur, mode: 'priority', priority: ['dataplug', 'ordermart', 'elitedata'], providers: { elitedata: { enabled: false, lowBalanceGhs: null, maxPerMinute: 20, ...(providers.elitedata ?? {}) }, ordermart: { enabled: false, lowBalanceGhs: 50, maxPerMinute: 300, ...(providers.ordermart ?? {}) }, dataplug: { lowBalanceGhs: 50, maxPerMinute: 50, ...(providers.dataplug ?? {}), enabled: true } } });
        resetSettingsCache();
        clearRoutingMemo();
        await syncProviderPrices(env, { force: true, only: 'dataplug', skipPriceAlerts: true }).catch(() => undefined);
        cloud.dataplug.progress = { telecel: { statusColor: 'amber', message: 'TELECEL SLOW TODAY', estimatedDelivery: { minMinutes: 40, maxMinutes: 90 } } };
      } else {
        const saved = cloud.get('__test/routingBeforeEstimates') as { saved?: string } | null;
        if (saved?.saved) cloud.put('settings/dataRouting', JSON.parse(saved.saved));
        cloud.dataplug.progress = {};
      }
      resetSettingsCache();
      clearRoutingMemo();
      clearPublicMemo();
      res.writeHead(200, cors).end('ok');
      return;
    }
    if (url.pathname === '/__test/verifying') {
      const id = url.searchParams.get('order') ?? '';
      const o = cloud.get(`dataOrders/${id}`);
      if (!o) { res.writeHead(404, cors).end('no order'); return; }
      const now = Date.now();
      const since = new Date(now - 3 * 86400_000).toISOString();
      cloud.put(`dataOrders/${id}`, {
        ...o,
        paymentStatus: 'paid',
        paymentConfirmedAt: since,
        orderStatus: 'processing',
        provider: 'dataplug',
        mtnVerification: { since, providerStatus: 'waiting', checkedAt: new Date(now - 60 * 60_000).toISOString(), alertedAt: null },
      });
      cloud.put(`approvalWaits/${o.recipientNumber}`, { orderId: id, phone: o.recipientNumber, since, kind: 'verification' });
      cloud.put(`mtnVerifyNumbers/${o.recipientNumber}`, { phone: o.recipientNumber, state: 'waiting', firstSeenAt: since, lastSeenAt: since, lastOrderId: id, orderCount: 1, waitingSince: since, sentToProviderAt: null, sentToProviderBy: null });
      cloud.put('mtnVerifyNumbers/233245550199', { phone: '233245550199', state: 'refused', firstSeenAt: new Date(now - 86400_000).toISOString(), lastSeenAt: new Date(now - 86400_000).toISOString(), lastOrderId: 'pjd_x', orderCount: 1, waitingSince: null, sentToProviderAt: null, sentToProviderBy: null });
      resetAlertsCache();
      res.writeHead(200, cors).end('ok');
      return;
    }
    if (url.pathname === '/__test/awaiting') {
      const id = url.searchParams.get('order') ?? '';
      const o = cloud.get(`dataOrders/${id}`);
      if (!o) { res.writeHead(404, cors).end('no order'); return; }
      const now = Date.now();
      cloud.put(`dataOrders/${id}`, {
        ...o,
        paymentStatus: 'paid',
        paymentConfirmedAt: new Date(now - 40 * 60_000).toISOString(),
        orderStatus: 'awaiting_approval',
        providerError: 'Trial rejected: This number is blocked from receiving bundles (not eligible).',
        approvalWait: { startedAt: new Date(now - 40 * 60_000).toISOString(), deadline: new Date(now + 71 * 3600_000).toISOString(), trialAt: new Date(now - 39 * 60_000).toISOString(), trialProvider: 'dataplug', trialOutcome: 'rejected', lastCheckAt: new Date(now - 8 * 60_000).toISOString(), checks: 1, approvedAt: null },
      });
      cloud.put(`approvalWaits/${o.recipientNumber}`, { orderId: id, phone: o.recipientNumber, since: new Date(now - 40 * 60_000).toISOString() });
      res.writeHead(200, cors).end('ok');
      return;
    }
    if (url.pathname === '/__test/pushes') {
      // What the fake push service received (endpoints only), for the push browser test.
      res.writeHead(200, { ...cors, 'content-type': 'application/json' }).end(JSON.stringify({ sent: cloud.push.sent.map((p) => p.endpoint) }));
      return;
    }
    if (url.pathname === '/__test/reset-limits') {
      // All browser tests share one address; one test's traffic must not spill into the next.
      resetMemoryLimits();
      for (const k of [...cloud.docs.keys()]) if (k.startsWith('rateLimits/')) cloud.docs.delete(k);
      res.writeHead(200, cors).end('ok');
      return;
    }
    if (url.pathname === '/__test/gateway') {
      const status = url.searchParams.get('status') ?? 'ongoing';
      for (const [ref, st] of cloud.gatewayStatus) if (st !== 'success') cloud.gatewayStatus.set(ref, status);
      res.writeHead(200, cors).end('ok');
      return;
    }
    if (url.pathname === '/__test/paid') {
      for (const ref of cloud.gatewayStatus.keys()) cloud.gatewayStatus.set(ref, 'success');
      res.writeHead(200, cors).end('ok');
      return;
    }
    if (url.pathname === '/__test/stuck-sms') {
      const email = url.searchParams.get('email') ?? 'kofi@example.com';
      const cust = cloud.list('customers').find((d) => d.data.email === email);
      if (!cust) throw new Error(`no customer ${email}`);
      const tok = await mint(cust.id, email, true);
      const pid = String(cust.data.projectId);
      // A Sender ID of this customer's own (approval is by name).
      const sender = cust.id === 'seedcust' ? 'BOATENGRX' : ('RX' + pid.replace(/[^A-Za-z0-9]/g, '').slice(-8)).toUpperCase();
      if (!cloud.list('senderIds').some((d) => d.data.value === sender && d.data.projectId === pid)) {
        await call('POST', '/customer/sender-ids', tok, { value: sender, purpose: 'Transactional & Alerts', description: 'We text patients when their prescriptions are ready for pickup at our pharmacy branches.' });
      }
      await approveSenderIdValue(env, sender, 'root');
      const w = cloud.get(`wallets/${pid}`) ?? { projectId: pid, availableUnits: 0, reservedUnits: 0 };
      if (Number(w.availableUnits) < 50) cloud.put(`wallets/${pid}`, { ...w, availableUnits: 200 });
      const batchId = `sb_stuck${Date.now()}`;
      const at = new Date(Date.now() - 3 * 3600_000).toISOString();
      const nums = ['233241110001', '233241110002', '233241110003', '233241110004'];
      cloud.put(`smsBatches/${batchId}`, { projectId: pid, apiKeyId: null, senderId: sender, message: 'Hello {first_name}, your prescription is ready.', messageEncoding: 'GSM-7', messageSegments: 1, status: 'partial', totalRecipients: 4, totalUnitsReserved: 4, totalUnitsCharged: 0, totalUnitsReleased: 0, submittedCount: 0, failedCount: 0, unknownCount: 4, deliveredCount: 0, idempotencyKey: batchId, personalized: true, createdAt: at, updatedAt: at, completedAt: null });
      nums.forEach((n, i) => cloud.put(`smsRecords/${batchId}__r${i}`, { batchId, projectId: pid, recipient: n, message: `Hello ${['Ama', 'Kojo', 'Esi', 'Yaw'][i]}, your prescription is ready.`, senderId: sender, unitsPerMessage: 1, status: 'unknown', unitsReserved: 1, unitsCharged: 0, unitsReleased: 0, providerMessageId: null, providerError: 'Delivery was interrupted; outcome unknown.', createdAt: at, updatedAt: at }));
      const w2 = cloud.get(`wallets/${pid}`)!;
      cloud.put(`wallets/${pid}`, { ...w2, availableUnits: Number(w2.availableUnits) - 4, reservedUnits: Number(w2.reservedUnits ?? 0) + 4 });
      cloud.put(`walletTransactions/reserve__${batchId}`, { projectId: pid, type: 'reserve', availableDelta: -4, reservedDelta: 4, batchId, description: 'SMS batch', createdBy: 'seed', createdAt: at });
      res.writeHead(200, { 'content-type': 'text/plain', ...cors }).end(batchId);
      return;
    }
    if (url.pathname === '/__test/stale-payment') {
      const r = await call('POST', '/customer/payments', await mint('seedcust', 'kofi@example.com', true), { packageId: 'p1' }, { 'Idempotency-Key': `stale-${Date.now()}-${Math.random()}` });
      const ref = String((r as { payment: { reference: string } }).payment.reference);
      cloud.put(`payments/${ref}`, { ...cloud.get(`payments/${ref}`)!, createdAt: new Date(Date.now() - 3 * 86400_000).toISOString() });
      cloud.gatewayStatus.set(ref, 'abandoned');
      resetAlertsCache();
      res.writeHead(200, { 'content-type': 'text/plain', ...cors }).end(ref);
      return;
    }
    if (url.pathname === '/__test/seed-year') {
      // Sample sales spread over this year and last (screenshots of the yearly reports).
      const projects = cloud.list('projects');
      const names = ['Cape Coast Methodist Church', 'Adisadel Old Students', 'Kotokuraba Traders'];
      names.forEach((name, i) => { if (!projects.some((p) => p.id === `sample_${i}`)) cloud.put(`projects/sample_${i}`, { name, status: 'active', createdAt: '2025-02-01T00:00:00.000Z' }); });
      const thisYear = new Date().getUTCFullYear();
      let n = 0;
      for (const y of [thisYear - 1, thisYear]) {
        const lastMonth = y === thisYear ? new Date().getUTCMonth() : 11;
        for (let m = y === thisYear - 1 ? 1 : 0; m <= lastMonth; m++) {
          const busy = 3 + ((m * 7 + y) % 6);
          for (let k = 0; k < busy; k++) {
            const day = String(2 + ((k * 5) % 25)).padStart(2, '0');
            const at = `${y}-${String(m + 1).padStart(2, '0')}-${day}T1${k % 9}:00:00.000Z`;
            const pid = `sample_${k % 3}`;
            const id = `pjd_5a${String(y).slice(2)}${String(m).padStart(2, '0')}${String(k).padStart(2, '0')}0000000000000000`.slice(0, 28);
            const big = k % 4 === 0;
            const refunded = k === 3 && m % 3 === 0;
            const replaced = k === 4 && m % 4 === 1;
            cloud.put(`dataOrders/${id}`, {
              projectId: pid, bundleId: big ? 'mtn_10gb' : 'mtn_2gb', bundleLabel: big ? 'MTN 10GB' : 'MTN 2GB', network: 'MTN', size: big ? '10GB' : '2GB', recipientNumber: '0240000000',
              amountPesewas: big ? 4760 : 960, chargePesewas: big ? 4855 : 979, sellPriceGhs: big ? 47.6 : 9.6, providerCostGhs: big ? 40 : 8, provider: 'ordermart',
              paymentStatus: 'paid', orderStatus: refunded ? 'refunded' : 'delivered', ...(replaced ? { resolution: 'replaced_manually' } : {}),
              createdAt: at, completedAt: at, updatedAt: at,
            });
            if (k % 3 === 0) cloud.put(`payments/pjc_5a${y}${m}${k}`, { projectId: pid, status: 'success', amountPesewas: 5000 + k * 1000, chargePesewas: 5100 + k * 1020, units: 1700 + k * 300, createdAt: at, paidAt: at });
            if (k % 2 === 0) cloud.put(`smsBatches/sb_5a${y}${m}${k}`, { projectId: pid, status: 'completed', totalUnitsCharged: 600 + k * 50, submittedCount: 600 + k * 50, failedCount: k % 5, createdAt: at });
            if (m >= 5 && k % 3 === 1) cloud.put(`checkerOrders/pjc_ck${y}${m}${k}`, { projectId: pid, exam: 'bece', examName: 'BECE', quantity: 1, amountPesewas: 1200, chargePesewas: 1224, costGhs: 10, paymentStatus: 'paid', orderStatus: 'delivered', createdAt: at, deliveredAt: at });
            n++;
          }
        }
      }
      const { resetProfitReportCache } = await import('../src/services/profitReport');
      resetProfitReportCache();
      res.writeHead(200, cors).end(`seeded ${n}`);
      return;
    }
    if (url.pathname === '/__test/notify') {
      const email = url.searchParams.get('email') ?? '';
      const customer = cloud.list('customers').find((c) => c.data.email === email);
      const projectId = String(customer?.data.projectId ?? '');
      if (!projectId) { res.writeHead(404, cors).end('no such customer'); return; }
      const titles = ['Payment received', 'Sender ID approved', 'Low balance'];
      titles.forEach((title, i) => {
        const at = new Date(Date.now() - (i + 1) * 60_000).toISOString();
        cloud.put(`notifications/test_${projectId}_${i}`, { projectId, type: i === 2 ? 'low_balance' : 'payment', severity: i === 2 ? 'warning' : 'success', title, body: `${title} (sample).`, link: null, readAt: null, createdAt: at });
      });
      res.writeHead(200, cors).end('ok');
      return;
    }
    if (url.pathname === '/__test/email') {
      const n = Number(url.searchParams.get('failures') ?? 0);
      const old = new Date(Date.now() - 3 * 3600_000).toISOString();
      cloud.put('systemStatus/email', n > 0
        ? { consecutiveFailures: n, lastErrorAt: new Date().toISOString(), lastError: 'Resend 422: Invalid `from` field', lastVia: 'resend' }
        : { consecutiveFailures: 0, lastOkAt: new Date().toISOString(), lastErrorAt: old, lastVia: 'resend' });
      resetAlertsCache();
      res.writeHead(200, cors).end('ok');
      return;
    }
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
    // Every browser test signs up from localhost; give each sign-up its own
    // address so the per-network sign-up limit (10/hour) doesn't trip.
    if (url.pathname === '/customer/register' && !headers.has('cf-connecting-ip')) {
      headers.set('cf-connecting-ip', `10.0.${Math.floor(++signupIp / 250)}.${signupIp % 250}`);
    }
    const r = await worker.fetch(
      new Request(url, {
        method: req.method,
        headers,
        body: req.method === 'GET' || req.method === 'HEAD' || chunks.length === 0 ? undefined : Buffer.concat(chunks),
      }) as never,
      env,
      ctx,
    );
    const out: Record<string, string> = {};
    r.headers.forEach((v, k) => (out[k] = v));
    res.writeHead(r.status, out).end(Buffer.from(await r.arrayBuffer()));
  } catch (err) {
    console.error(err);
    res.writeHead(500, cors).end('dev server error');
  }
}).listen(PORT, () => console.log(`fake-cloud API on http://localhost:${PORT}`));
