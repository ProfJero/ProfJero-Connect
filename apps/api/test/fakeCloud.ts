/**
 * In-memory stand-ins for every external HTTP API the Worker calls, so the
 * real Hono app can be exercised end to end in Node with no credentials:
 *
 *   - Google OAuth token endpoint + Firebase x509 certs + Auth Admin
 *   - Firestore REST (get/list/create/patch/delete/runQuery/transactions)
 *   - Payment gateway (initialize / verify)
 *   - Resend (records outgoing email)
 *
 * The Firestore fake implements only what apps/api/src/lib/firestore.ts
 * uses, with the semantics that matter for correctness: ALREADY_EXISTS on
 * create, currentDocument preconditions, updateTime optimistic
 * concurrency, and updateMask partial writes.
 */

type FsValue = Record<string, unknown>;
type FsFields = Record<string, FsValue>;

interface StoredDoc {
  fields: FsFields;
  createTime: string;
  updateTime: string;
}

export interface FakeCloud {
  docs: Map<string, StoredDoc>;
  claims: Map<string, Record<string, unknown>>;
  emails: Array<{ to: string[]; subject: string; text: string }>;
  gatewayStatus: Map<string, string>;
  /** Firebase Auth users: email → { uid, disabled }. */
  authUsers: Map<string, { uid: string; disabled: boolean }>;
  /**
   * SMS provider behaviour for SMS_PROVIDER=arkesel tests:
   * ok | http400 | http503 | network. reports: providerMessageId → status.
   */
  provider: {
    mode: 'ok' | 'http400' | 'http503' | 'network' | 'prohibited';
    reports: Map<string, string>;
    balance: number;
    sent: number;
    calls: number;
    delayMs: number;
    /** Sender ID registrations at the provider (v3 API). */
    senderIds: Map<string, { status: 'pending' | 'approved' | 'rejected' | 'block'; description: string; organization_type: string; organization_name: string | null; callback_url: string | null; comment: string | null }>;
    /** 'portal' = the account must register in the provider's portal (422). */
    registrationMode: 'api' | 'portal';
    /** Refuse sends from names not approved here (the provider's new rule). */
    requireApprovedSender: boolean;
    /** Approve new registrations at once (suites that aren't about Sender IDs). */
    autoApproveRegistrations: boolean;
    /** Every accepted send: recipients, sender and text (for checks on what was texted). */
    messages: Array<{ to: string[]; sender: string; message: string }>;
  };
  /**
   * iDataGH (idatagh.com): results checkers and airtime. mode: what
   * POST /checker-order does. Orders are kept by client_reference; a repeat
   * returns the same PIN with duplicate: true and no second charge.
   */
  idatagh: {
    mode: 'ok' | 'outOfStock' | 'lowBalance' | 'paused' | 'busy' | 'invalidKey' | 'badPhone' | 'network' | 'lostReply' | 'http500';
    balance: number;
    exams: Array<{ exam: 'bece' | 'wassce'; name: string; price: number; in_stock: boolean; website: string }>;
    orders: Map<string, { order_id: number; client_reference: string; exam: string; pin: string; serial: string; amount: number; website: string; phone: string | null }>;
    /** Every purchase body received. */
    purchases: Array<Record<string, unknown>>;
    requests: string[];
    webhookUrl: string | null;
    webhookSecret: string;
  };
  /**
   * Data bundle provider. mode: what POST /purchase does — accept as
   * "processing", deliver immediately, reject (400), or fail with 503 /
   * a network error (outcome unknown). orders: provider order id → status.
   */
  dataProvider: {
    /**
     * live: accepts like the real API does — numeric id, no bundleSize /
     * pricePaid / recipientNumber / createdAt. lostReply: accepts the order
     * but the reply never arrives (503 after recording it).
     */
    mode: 'processing' | 'delivered' | 'reject' | 'http503' | 'network' | 'live' | 'lostReply' | 'noFunds' | 'rejectNumber' | 'notEligible' | 'locked' | 'throttled';
    /** Wallet balance the provider reports. */
    balance: number;
    /** Every request the provider received, in order (method + path). */
    requests: string[];
    bundles: Array<{ bundleId: string; network: string; size: string; price: number; label: string }>;
    orders: Map<string, { status: string; clientReference: string }>;
    purchases: Array<{ bundleId: string; recipientNumber: string; clientReference: string }>;
  };
  /**
   * OrderMart (ordermartgh.com). mode: what POST /orders does. Orders are
   * kept by reference; a repeated reference replays the first answer.
   */
  ordermart: {
    mode: 'processing' | 'delivered' | 'failedNotDelivered' | 'invalidNumber' | 'newNumber' | 'noFunds' | 'suspended' | 'http500' | 'network' | 'lostReply' | 'duplicate' | 'rateLimited' | 'badProduct';
    balance: number;
    packages: Array<{ code: string; network: string; size_gb: number; price: string }>;
    orders: Map<string, { id: string; reference: string; phone_number: string; bundle: string; status: string; failure_code: string | null; refunded: boolean; amount: string }>;
    purchases: Array<Record<string, unknown>>;
    requests: string[];
    /** Number check answers by local number (default approved); precheckDown: the check returns 500. */
    approvals: Map<string, 'approved' | 'not_approved'>;
    precheckDown: boolean;
    /** Registered webhook (GET /webhook). */
    webhook: { url: string; active: boolean; events: string[] } | null;
    /** "Not received" reports by OrderMart order id. reportMode: what POST /orders/{id}/report does. */
    reports: Map<string, { order_id: string; reference: string; status: string; status_text: string; note: string; reported_at: string }>;
    reportMode: 'ok' | 'tooLate' | 'http500';
  };
  /** DataPlug / JustBuy (api.dataplug.store). No references: orders are found by phone, network, size and time. */
  dataplug: {
    mode: 'processing' | 'delivered' | 'noFunds' | 'blocked' | 'badPhone' | 'unavailable' | 'sameNumber65s' | 'rateLimited' | 'lostReply' | 'network' | 'http500';
    balance: number;
    packages: Array<{ network: string; size_gb: number; price: number; size_gb_text?: string }>;
    orders: Array<{ order_id: string; id: string; phone: string; network: string; size_gb: number; status: string; amount: number; created_at: string }>;
    purchases: Array<Record<string, unknown>>;
    requests: string[];
    webhookUrl: string | null;
    /** Delivery Progress feed per DataPlug network (dpk_ key); null makes the call fail with 500. */
    progress: Record<string, Record<string, unknown> | null>;
    /** Complaints API. complaintsDown: POST /api-complaints answers 500. */
    complaints: Map<string, { complaint_id: string; order_id: string; external_reference: string | null; status: string; details: string; issue: string; replies: Array<{ reply_id: string; message: string; needs_your_response: boolean; your_response: string | null; created_at: string }>; evidence: Array<{ type: string; url: string; added_at: string }> }>;
    complaintsDown: boolean;
  };
  /** Amount (pesewas) each checkout was initialised with at the gateway, by reference. */
  gatewayAmounts: Map<string, number>;
  /** Collections whose composite indexes are "not deployed": such queries fail like Firestore's 400. */
  missingIndexes: Set<string>;
  /** Collections whose aggregation (count/sum) queries fail with a 500. */
  aggregationDown: Set<string>;
  /** Gateway refunds requested (transaction references). refundMode 'error' makes them fail. */
  refunds: string[];
  refundMode: 'ok' | 'error';
  /** Simulate a database outage: every Firestore call returns 503. */
  firestoreDown: boolean;
  /** Web Push service (fcm.googleapis.com): what was sent, and a reply status per endpoint (default 201). */
  push: { sent: Array<{ endpoint: string; headers: Record<string, string>; body: Uint8Array }>; status: Map<string, number> };
  /** Count of Firestore HTTP calls (for load/efficiency checks). */
  firestoreCalls: number;
  /** Billable Firestore reads / writes / deletes since the last reset. */
  usage: { reads: number; writes: number; deletes: number; byCollection: Map<string, { reads: number; writes: number }> };
  resetUsage(): void;
  fetch: typeof fetch;
  /** Decoded view of one document, for assertions. */
  get(path: string): Record<string, unknown> | null;
  /** Decoded view of a whole collection. */
  list(collection: string): Array<{ id: string; data: Record<string, unknown> }>;
  /** Seed a document directly. */
  put(path: string, data: Record<string, unknown>): void;
}

// ---------- value codec (mirror of lib/firestore.ts) ----------

export function encodeValue(v: unknown): FsValue {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'string') return { stringValue: v };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(encodeValue) } };
  if (typeof v === 'object') {
    const fields: FsFields = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) fields[k] = encodeValue(x);
    return { mapValue: { fields } };
  }
  throw new Error(`cannot encode ${typeof v}`);
}

export function decodeValue(v: FsValue): unknown {
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return parseInt(String(v.integerValue), 10);
  if ('doubleValue' in v) return v.doubleValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('nullValue' in v) return null;
  if ('mapValue' in v) return decodeFields(((v.mapValue as { fields?: FsFields }).fields) ?? {});
  if ('arrayValue' in v) return (((v.arrayValue as { values?: FsValue[] }).values) ?? []).map(decodeValue);
  return null;
}

function decodeFields(f: FsFields): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(f)) out[k] = decodeValue(v);
  return out;
}

function compare(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a === null || a === undefined) return -1;
  if (b === null || b === undefined) return 1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b));
}

// ---------- the fake ----------

export function createFakeCloud(opts: { projectId: string; certPem: string; kid: string }): FakeCloud {
  const docs = new Map<string, StoredDoc>();
  const claims = new Map<string, Record<string, unknown>>();
  const emails: FakeCloud['emails'] = [];
  const gatewayStatus = new Map<string, string>();
  const gatewayAmounts = new Map<string, number>();
  const authUsers = new Map<string, { uid: string; disabled: boolean }>();
  const dataProvider: FakeCloud['dataProvider'] = {
    mode: 'processing',
    bundles: [
      { bundleId: 'mtn_1gb', network: 'MTN', size: '1GB', price: 4.7, label: 'MTN 1GB Data' },
      { bundleId: 'mtn_5gb', network: 'MTN', size: '5GB', price: 23.5, label: 'MTN 5GB Data' },
      { bundleId: 'tel_2gb', network: 'Telecel', size: '2GB', price: 8.0, label: 'Telecel 2GB Data' },
      { bundleId: 'at_3gb', network: 'AirtelTigo', size: '3GB', price: 9.0, label: 'AirtelTigo 3GB Data' },
    ],
    orders: new Map(),
    purchases: [],
    balance: 500,
    requests: [],
  };
  const ordermart: FakeCloud['ordermart'] = {
    mode: 'processing',
    balance: 300,
    packages: [
      { code: 'MTN-1GB', network: 'MTN', size_gb: 1, price: '3.90' },
      { code: 'MTN-5GB', network: 'MTN', size_gb: 5, price: '19.80' },
      { code: 'TELECEL-2GB', network: 'TELECEL', size_gb: 2, price: '7.60' },
      { code: 'AT-3GB', network: 'AIRTELTIGO', size_gb: 3, price: '8.70' },
    ],
    orders: new Map(),
    purchases: [],
    requests: [],
    approvals: new Map(),
    precheckDown: false,
    webhook: null,
    reports: new Map(),
    reportMode: 'ok',
  };
  const dataplug: FakeCloud['dataplug'] = {
    mode: 'processing',
    balance: 300,
    packages: [
      { network: 'mtn', size_gb: 1, price: 4.0 },
      { network: 'mtn', size_gb: 5, price: 20.0 },
      { network: 'telecel', size_gb: 2, price: 7.8 },
      { network: 'airteltigo', size_gb: 3, price: 8.9 },
      { network: 'mtn_special', size_gb: 1, price: 3.0, size_gb_text: '1GB Night' },
    ],
    orders: [],
    purchases: [],
    requests: [],
    webhookUrl: null,
    progress: {},
    complaints: new Map(),
    complaintsDown: false,
  };
  const refunds: string[] = [];
  const missingIndexes = new Set<string>();
  const aggregationDown = new Set<string>();
  const refundState = { mode: 'ok' as 'ok' | 'error' };
  const provider: FakeCloud['provider'] = { mode: 'ok', reports: new Map(), balance: 50_000, sent: 0, calls: 0, delayMs: 0, senderIds: new Map(), registrationMode: 'api', requireApprovedSender: false, autoApproveRegistrations: false, messages: [] };
  const idatagh: FakeCloud['idatagh'] = {
    mode: 'ok',
    balance: 500,
    exams: [
      { exam: 'bece', name: 'BECE', price: 10, in_stock: true, website: 'https://eresults.waecgh.org/' },
      { exam: 'wassce', name: 'WASSCE', price: 15, in_stock: true, website: 'https://ghana.waecdirect.org/' },
    ],
    orders: new Map(),
    purchases: [],
    requests: [],
    webhookUrl: null,
    webhookSecret: 'a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0a1b2',
  };
  const state = { firestoreDown: false, firestoreCalls: 0 };
  // Billable Firestore operations, counted like Google does (a query reads each
  // document returned, at least 1; a count reads 1 per 1000 matches).
  const usage = { reads: 0, writes: 0, deletes: 0, byCollection: new Map<string, { reads: number; writes: number }>() };
  const bill = (kind: 'reads' | 'writes' | 'deletes', path: string, n = 1) => {
    usage[kind] += n;
    if (kind === 'deletes') return;
    const col = path.split('/')[0] || '?';
    const c = usage.byCollection.get(col) ?? { reads: 0, writes: 0 };
    c[kind] += n;
    usage.byCollection.set(col, c);
  };
  let clock = 0;
  let autoId = 0;

  const now = () => new Date(Date.now() + clock++).toISOString();
  const root = `projects/${opts.projectId}/databases/(default)/documents`;
  const base = `https://firestore.googleapis.com/v1/${root}`;

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fsError = (status: number, code: string, message: string) => json({ error: { code: status, status: code, message } }, status);

  const toFs = (path: string, d: StoredDoc) => ({
    name: `${root}/${path}`,
    fields: d.fields,
    createTime: d.createTime,
    updateTime: d.updateTime,
  });

  const write = (path: string, fields: FsFields, mask?: string[]) => {
    const existing = docs.get(path);
    const t = now();
    if (mask && existing) {
      const merged = { ...existing.fields };
      for (const k of mask) {
        if (k in fields) merged[k] = fields[k];
        else delete merged[k];
      }
      docs.set(path, { fields: merged, createTime: existing.createTime, updateTime: t });
    } else if (mask) {
      const picked: FsFields = {};
      for (const k of mask) if (k in fields) picked[k] = fields[k];
      docs.set(path, { fields: picked, createTime: t, updateTime: t });
    } else {
      docs.set(path, { fields, createTime: existing?.createTime ?? t, updateTime: t });
    }
  };

  const collectionDocs = (collection: string) =>
    [...docs.entries()]
      .filter(([p]) => p.split('/').length === 2 && p.startsWith(`${collection}/`))
      .map(([p, d]) => ({ path: p, id: p.split('/')[1], doc: d }));

  type FieldFilter = { field: { fieldPath: string }; op: string; value: FsValue };
  type RawFilter = { fieldFilter?: FieldFilter; unaryFilter?: { op: string; field: { fieldPath: string } } };
  const unwrap = (f: RawFilter): FieldFilter =>
    f.unaryFilter ? { field: f.unaryFilter.field, op: f.unaryFilter.op, value: { nullValue: null } } : f.fieldFilter!;
  const whereFilters = (w: (RawFilter & { compositeFilter?: { filters: RawFilter[] } }) | undefined): FieldFilter[] =>
    !w ? [] : w.compositeFilter ? w.compositeFilter.filters.map(unwrap) : [unwrap(w)];
  /** Like Firestore, "a.b" reads a field inside a map. */
  const fieldAt = (data: Record<string, unknown>, path: string): unknown =>
    path.split('.').reduce<unknown>((v, k) => (v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined), data);
  const matches = (data: Record<string, unknown>, f: FieldFilter) => {
    const actual = fieldAt(data, f.field.fieldPath);
    const expected = decodeValue(f.value);
    if (f.op === 'IS_NULL') return actual === null;
    // Like Firestore: range filters only match values of the same type (a null never matches a string range).
    if (f.op !== 'EQUAL' && (actual === null || typeof actual !== typeof expected)) return false;
    switch (f.op) {
      case 'EQUAL':
        return actual === expected;
      case 'LESS_THAN':
        return actual !== undefined && compare(actual, expected) < 0;
      case 'LESS_THAN_OR_EQUAL':
        return actual !== undefined && compare(actual, expected) <= 0;
      case 'GREATER_THAN':
        return actual !== undefined && compare(actual, expected) > 0;
      case 'GREATER_THAN_OR_EQUAL':
        return actual !== undefined && compare(actual, expected) >= 0;
      default:
        throw new Error(`fake firestore: unsupported op ${f.op}`);
    }
  };

  async function handleFirestore(url: URL, init: RequestInit): Promise<Response> {
    const method = (init.method ?? 'GET').toUpperCase();
    const rest = decodeURIComponent(url.pathname.replace(`/v1/${root}`, '')).replace(/^\//, '');
    const body = init.body ? JSON.parse(String(init.body)) : null;

    if (rest === ':beginTransaction' || url.pathname.endsWith(':beginTransaction')) {
      return json({ transaction: `txn-${++autoId}` });
    }

    if (url.pathname.endsWith(':runAggregationQuery')) {
      const q = body.structuredAggregationQuery.structuredQuery;
      const filters: FieldFilter[] = whereFilters(q.where);
      const aggList = (body.structuredAggregationQuery.aggregations ?? []) as Array<{ sum?: { field: { fieldPath: string } } }>;
      // Like Firestore: summing two or more different fields in one query needs a composite index.
      if (new Set(aggList.filter((a) => a.sum).map((a) => a.sum!.field.fieldPath)).size > 1) {
        return json({ error: { code: 400, message: `The query requires an index. You can create it here: https://console.firebase.google.com/v1/r/project/${opts.projectId}/firestore/indexes?create_composite=abc`, status: 'FAILED_PRECONDITION' } }, 400);
      }
      if (aggregationDown.has(q.from[0].collectionId)) return json({ error: { code: 500, message: 'internal', status: 'INTERNAL' } }, 500);
      const docs = collectionDocs(q.from[0].collectionId)
        .map((r) => decodeFields(r.doc.fields))
        .filter((d) => filters.every((f) => matches(d, f)));
      const n = docs.length;
      bill('reads', q.from[0].collectionId, Math.max(1, Math.ceil(n / 1000)));
      const aggs = (body.structuredAggregationQuery.aggregations ?? [{ alias: 'n', count: {} }]) as Array<{ alias: string; count?: object; sum?: { field: { fieldPath: string } } }>;
      const fields: Record<string, FsValue> = {};
      for (const a of aggs) {
        if (a.sum) {
          const total = docs.reduce((t, d) => t + (typeof d[a.sum!.field.fieldPath] === 'number' ? (d[a.sum!.field.fieldPath] as number) : 0), 0);
          fields[a.alias] = Number.isInteger(total) ? { integerValue: String(total) } : { doubleValue: total };
        } else fields[a.alias] = { integerValue: String(n) };
      }
      return json([{ result: { aggregateFields: fields }, readTime: now() }]);
    }

    if (url.pathname.endsWith(':runQuery')) {
      const q = body.structuredQuery;
      const collection = q.from[0].collectionId;
      const filters: FieldFilter[] = whereFilters(q.where);
      // Simulate an undeployed composite index for chosen collections.
      if (missingIndexes.has(collection) && (filters.length > 1 || (filters.length === 1 && q.orderBy?.length))) {
        return json({ error: { code: 400, message: `The query requires an index. You can create it here: https://console.firebase.google.com/v1/r/project/${opts.projectId}/firestore/indexes?create_composite=abc`, status: 'FAILED_PRECONDITION' } }, 400);
      }
      let rows = collectionDocs(collection)
        .map((r) => ({ ...r, data: decodeFields(r.doc.fields) }))
        .filter((r) => filters.every((f) => matches(r.data, f)));
      if (q.orderBy?.[0]) {
        const { field, direction } = q.orderBy[0];
        rows = rows
          .filter((r) => r.data[field.fieldPath] !== undefined)
          .sort((a, b) => compare(a.data[field.fieldPath], b.data[field.fieldPath]) * (direction === 'DESCENDING' ? -1 : 1));
      }
      if (q.limit) rows = rows.slice(0, q.limit);
      bill('reads', collection, Math.max(1, rows.length));
      if (rows.length === 0) return json([{ readTime: now() }]);
      return json(rows.map((r) => ({ document: toFs(r.path, r.doc) })));
    }

    if (url.pathname.endsWith(':commit')) {
      const writes: Array<Record<string, unknown>> = body.writes ?? [];
      // Validate every precondition first: commits are atomic.
      for (const w of writes) {
        if (w.delete) continue;
        const update = w.update as { name: string };
        const path = update.name.replace(`${root}/`, '');
        const cur = w.currentDocument as { exists?: boolean; updateTime?: string } | undefined;
        const existing = docs.get(path);
        if (cur?.exists === false && existing) return fsError(409, 'ALREADY_EXISTS', `Document already exists: ${path}`);
        if (cur?.exists === true && !existing) return fsError(404, 'NOT_FOUND', `No document to update: ${path}`);
        if (cur?.updateTime && existing?.updateTime !== cur.updateTime) {
          return fsError(400, 'FAILED_PRECONDITION', `updateTime mismatch for ${path}`);
        }
      }
      for (const w of writes) {
        if (w.delete) bill('deletes', String(w.delete).replace(`${root}/`, ''));
        else bill('writes', String((w.update as { name: string }).name).replace(`${root}/`, ''));
      }
      for (const w of writes) {
        if (w.delete) {
          docs.delete(String(w.delete).replace(`${root}/`, ''));
          continue;
        }
        const update = w.update as { name: string; fields: FsFields };
        const path = update.name.replace(`${root}/`, '');
        const mask = (w.updateMask as { fieldPaths?: string[] } | undefined)?.fieldPaths;
        const transforms = (w.updateTransforms as Array<{ fieldPath: string; increment?: FsValue; maximum?: FsValue; minimum?: FsValue }> | undefined) ?? [];
        if (transforms.length > 0) {
          // Masked fields first, then server-side increments (doc created if missing).
          const cur = docs.get(path);
          const fields: FsFields = { ...(cur?.fields ?? {}) };
          for (const k of mask ?? []) if (update.fields?.[k]) fields[k] = update.fields[k];
          for (const t of transforms) {
            const has = !!fields[t.fieldPath];
            const prev = has ? Number(decodeValue(fields[t.fieldPath])) : 0;
            if (t.increment) fields[t.fieldPath] = encodeValue(prev + Number(decodeValue(t.increment)));
            else if (t.maximum) { const v = Number(decodeValue(t.maximum)); fields[t.fieldPath] = encodeValue(has ? Math.max(prev, v) : v); }
            else if (t.minimum) { const v = Number(decodeValue(t.minimum)); fields[t.fieldPath] = encodeValue(has ? Math.min(prev, v) : v); }
          }
          write(path, fields);
          continue;
        }
        write(path, update.fields ?? {}, mask);
      }
      return json({ commitTime: now() });
    }

    if (url.pathname.endsWith(':batchGet')) {
      const names: string[] = body.documents ?? [];
      for (const n of names) bill('reads', n.replace(`${root}/`, ''));
      return json(
        names.map((n) => {
          const path = n.replace(`${root}/`, '');
          const d = docs.get(path);
          return d ? { found: toFs(path, d) } : { missing: n, readTime: now() };
        }),
      );
    }

    const parts = rest.split('/');
    if (parts.length === 1) {
      const collection = parts[0];
      if (method === 'GET') {
        bill('reads', collection, Math.max(1, collectionDocs(collection).length));
        return json({ documents: collectionDocs(collection).map((r) => toFs(r.path, r.doc)) });
      }
      if (method === 'POST') {
        const id = url.searchParams.get('documentId') ?? `auto${String(++autoId).padStart(6, '0')}`;
        const path = `${collection}/${id}`;
        if (docs.has(path)) return fsError(409, 'ALREADY_EXISTS', `Document already exists: ${path}`);
        bill('writes', path);
        write(path, body.fields ?? {});
        return json(toFs(path, docs.get(path)!));
      }
    }

    if (parts.length === 2) {
      const path = rest;
      if (method === 'GET') {
        bill('reads', path);
        const d = docs.get(path);
        return d ? json(toFs(path, d)) : fsError(404, 'NOT_FOUND', `not found: ${path}`);
      }
      if (method === 'PATCH') {
        bill('writes', path);
        const mask = url.searchParams.getAll('updateMask.fieldPaths');
        write(path, body.fields ?? {}, mask.length ? mask : undefined);
        return json(toFs(path, docs.get(path)!));
      }
      if (method === 'DELETE') {
        bill('deletes', path);
        docs.delete(path);
        return json({});
      }
    }

    throw new Error(`fake firestore: unhandled ${method} ${url.pathname}`);
  }

  const pushState: FakeCloud['push'] = { sent: [], status: new Map() };
  const fakeFetch: typeof fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const method = (init.method ?? 'GET').toUpperCase();

    if (url.href.startsWith('https://www.googleapis.com/robot/v1/metadata/x509/')) {
      return new Response(JSON.stringify({ [opts.kid]: opts.certPem }), {
        headers: { 'cache-control': 'max-age=3600', 'content-type': 'application/json' },
      });
    }
    if (url.href === 'https://oauth2.googleapis.com/token') {
      return json({ access_token: 'fake-access-token', expires_in: 3600 });
    }
    if (url.hostname === 'fcm.googleapis.com') {
      const headers: Record<string, string> = {};
      new Headers(init.headers as HeadersInit).forEach((v, k) => { headers[k.toLowerCase()] = v; });
      const raw = init.body as ArrayBuffer | Uint8Array;
      pushState.sent.push({ endpoint: url.href, headers, body: raw instanceof Uint8Array ? raw : new Uint8Array(raw) });
      const status = pushState.status.get(url.href) ?? 201;
      return new Response(status >= 400 ? 'push error' : null, { status });
    }
    if (url.hostname === 'identitytoolkit.googleapis.com') {
      const body = init.body ? JSON.parse(String(init.body)) : {};
      if (url.pathname.endsWith('accounts:update')) {
        if (body.customAttributes) claims.set(body.localId, JSON.parse(body.customAttributes));
        if (body.emailVerified === true) {
          for (const u of authUsers.values()) if (u.uid === body.localId) (u as { emailVerified?: boolean }).emailVerified = true;
        }
        if (typeof body.disableUser === 'boolean') {
          for (const u of authUsers.values()) if (u.uid === body.localId) u.disabled = body.disableUser;
        }
        return json({ localId: body.localId });
      }
      if (url.pathname.endsWith('accounts:lookup')) {
        if (body.localId) {
          for (const [email, u] of authUsers) {
            if (u.uid === body.localId[0]) return json({ users: [{ localId: u.uid, email, disabled: u.disabled, emailVerified: !!(u as { emailVerified?: boolean }).emailVerified }] });
          }
          return json({});
        }
        const email = String(body.email?.[0] ?? '').toLowerCase();
        const u = authUsers.get(email);
        return json(u ? { users: [{ localId: u.uid, email, disabled: u.disabled }] } : {});
      }
      if (url.pathname.endsWith('accounts:sendOobCode')) {
        return json({ email: body.email, oobLink: `https://auth.example/reset?email=${encodeURIComponent(body.email)}&code=${++autoId}` });
      }
      if (url.pathname.endsWith('/accounts')) {
        const email = String(body.email).toLowerCase();
        if (authUsers.has(email)) return json({ error: { code: 400, message: 'EMAIL_EXISTS' } }, 400);
        const uid = `fbuid${++autoId}`;
        authUsers.set(email, { uid, disabled: false });
        return json({ localId: uid, email });
      }
    }
    if (url.hostname === 'firestore.googleapis.com') {
      state.firestoreCalls += 1;
      if (state.firestoreDown) return fsError(503, 'UNAVAILABLE', 'The service is currently unavailable.');
      return handleFirestore(url, init);
    }
    if (url.hostname === 'sms.arkesel.com') {
      if (url.pathname === '/api/v3/sender-ids/registrations' && method === 'POST') {
        const body = JSON.parse(String(init.body));
        const view = (id: string) => {
          const r = provider.senderIds.get(id)!;
          return { sender_id: id, description: r.description, organization_type: r.organization_type, organization_name: r.organization_name, verification_status: r.status, verification_message: `Your sender ID registration is ${r.status}.`, comment: r.comment, created_via: 'api', callback_url: r.callback_url, submitted_at: new Date().toISOString(), reviewed_at: null };
        };
        if (provider.registrationMode === 'portal') {
          return json({ status: 'error', message: 'Sender IDs for your country cannot be registered through the API.', error_code: 'SENDER_ID_REGISTER_ON_PORTAL' }, 422);
        }
        const id = String(body.sender_id ?? '').trim();
        if (id.length < 3 || id.length > 11) return json({ status: 'error', message: 'Sender ID should not exceed 11 characters.' }, 422);
        if (String(body.description ?? '').trim().length < 50) return json({ status: 'error', message: 'Description should say what the sender ID is for in at least 50 characters.' }, 422);
        if (!['Personal', 'Group', 'Company'].includes(body.organization_type)) return json({ status: 'error', message: 'organization_type must be one of Personal, Group or Company.' }, 422);
        if (body.organization_type !== 'Personal' && !body.organization_name) return json({ status: 'error', message: 'organization_name is required when organization_type is Group or Company.' }, 422);
        if (provider.senderIds.has(id)) return json({ status: 'success', message: 'Sender ID registration already exists.', data: view(id) }, 200);
        provider.senderIds.set(id, { status: provider.autoApproveRegistrations ? 'approved' : 'pending', description: body.description, organization_type: body.organization_type, organization_name: body.organization_name ?? null, callback_url: body.callback_url ?? null, comment: null });
        return json({ status: 'success', message: 'Sender ID registration submitted for review.', data: view(id) }, 201);
      }
      const statusMatch = url.pathname.match(/^\/api\/v3\/sender-ids\/([^/]+)\/status$/);
      if (statusMatch) {
        const id = decodeURIComponent(statusMatch[1]);
        const r = provider.senderIds.get(id);
        if (!r) return json({ status: 'error', message: 'Sender ID was not found.' }, 404);
        return json({ status: 'success', message: 'Sender ID status fetched successfully.', data: { sender_id: id, verification_status: r.status, verification_message: `Your sender ID registration is ${r.status}.`, comment: r.comment, submitted_at: new Date().toISOString(), reviewed_at: r.status === 'pending' ? null : new Date().toISOString() } });
      }
      if (url.pathname.endsWith('/sms/send')) {
        provider.calls += 1;
        if (provider.delayMs) await new Promise((r) => setTimeout(r, provider.delayMs));
        if (provider.mode === 'network') throw new TypeError('fetch failed: ECONNRESET');
        if (provider.mode === 'http400') return json({ status: 'error', message: 'Invalid Sender Id' }, 400);
        if (provider.mode === 'http503') return json({ status: 'error', message: 'Service Unavailable' }, 503);
        if (provider.mode === 'prohibited') return json({ status: 'error', message: 'Your message contains prohibited content.' }, 422);
        const body = JSON.parse(String(init.body));
        // The provider's content filter (it publishes no list; "refund" is one it blocks).
        if (/\brefund/i.test(String(body.message ?? ''))) {
          return json({ status: 'error', message: 'Your message contains prohibited content.' }, 422);
        }
        if (provider.requireApprovedSender && provider.senderIds.get(body.sender)?.status !== 'approved') {
          return json({ status: 'error', message: 'Invalid Sender ID' }, 422);
        }
        // Like the real API: a number it can't use is listed under
        // "invalid numbers" (put first here, so positions don't line up).
        const bad = (body.recipients as string[]).filter((r) => r.startsWith('23320000'));
        const data: unknown[] = (body.recipients as string[]).filter((r) => !bad.includes(r)).map((r) => ({ recipient: r, id: `prov-${++autoId}` }));
        provider.sent += data.length;
        provider.messages.push({ to: body.recipients, sender: body.sender, message: String(body.message ?? '') });
        if (bad.length) data.unshift({ 'invalid numbers': bad });
        return json({ status: 'success', data });
      }
      if (url.pathname.endsWith('/sms/message-reports')) {
        const body = JSON.parse(String(init.body));
        const data: Record<string, unknown> = {};
        for (const id of body.msg_ids as string[]) {
          const st = provider.reports.get(id);
          if (st) data[id] = { status: st };
        }
        return json({ status: 'success', data });
      }
      if (url.pathname.endsWith('/clients/balance-details')) {
        return json({ status: 'success', data: { sms_balance: provider.balance, main_balance: 12.5 } });
      }
    }
    if (url.hostname === 'elitedatagh.com') {
      dataProvider.requests.push(`${method} ${url.pathname}${url.search}`);
      if (dataProvider.mode === 'locked') return json({ success: false, message: 'Your account is suspended' }, 403);
      if (url.pathname === '/api/v1/bundles') return json({ success: true, bundles: dataProvider.bundles });
      if (url.pathname === '/api/v1/balance') return json({ success: true, data: { username: 'pj', balance: dataProvider.balance, currency: 'GHS', status: 'active' } });
      if (url.pathname === '/api/v1/purchase' && method === 'POST') {
        const body = JSON.parse(String(init.body));
        if (dataProvider.mode === 'network') throw new TypeError('fetch failed: ECONNRESET');
        if (dataProvider.mode === 'http503') return json({ success: false, message: 'Service Unavailable' }, 503);
        if (dataProvider.mode === 'reject') return json({ success: false, message: 'Insufficient wallet balance' }, 400);
        if (dataProvider.mode === 'noFunds') return json({ success: false, message: 'Insufficient funds' }, 402);
        if (dataProvider.mode === 'rejectNumber') return json({ success: false, message: 'Invalid recipient number' }, 400);
        if (dataProvider.mode === 'notEligible') return json({ success: false, message: 'Number is not eligible for this bundle' }, 422);
        if (dataProvider.mode === 'throttled') return json({ success: false, message: 'Too many requests' }, 429);
        dataProvider.purchases.push(body);
        if (dataProvider.mode === 'live' || dataProvider.mode === 'lostReply') {
          const numericId = 90000 + ++autoId;
          dataProvider.orders.set(String(numericId), { status: 'PROCESSING', clientReference: body.clientReference });
          if (dataProvider.mode === 'lostReply') return json({ success: false, message: 'Gateway Timeout' }, 504);
          return json({ success: true, order: { id: numericId, clientReference: body.clientReference, status: 'PROCESSING' } });
        }
        const id = `ed_${++autoId}`;
        const status = dataProvider.mode === 'delivered' ? 'delivered' : 'processing';
        dataProvider.orders.set(id, { status, clientReference: body.clientReference });
        const b = dataProvider.bundles.find((x) => x.bundleId === body.bundleId);
        return json({ success: true, order: { id, clientReference: body.clientReference, bundleSize: b?.size ?? '?', pricePaid: b?.price ?? 0, recipientNumber: body.recipientNumber, status, createdAt: new Date().toISOString() } });
      }
      if (url.pathname === '/api/v1/orders' && !url.searchParams.has('id')) {
        const recent = [...dataProvider.orders.entries()].slice(-10).reverse()
          .map(([id, o]) => ({ id: /^\d+$/.test(id) ? Number(id) : id, clientReference: o.clientReference, status: o.status }));
        return json({ success: true, orders: recent });
      }
      if (url.pathname === '/api/v1/orders') {
        const id = url.searchParams.get('id') ?? '';
        const o = dataProvider.orders.get(id);
        if (!o) return json({ success: false, message: 'Order not found' }, 404);
        return json({ success: true, order: { id, clientReference: o.clientReference, bundleSize: '1GB', pricePaid: 4, recipientNumber: '0240000000', status: o.status, createdAt: new Date().toISOString() } });
      }
    }
    if (url.hostname === 'ordermartgh.com') {
      const om = ordermart;
      const path = url.pathname.replace(/^\/api\/v1/, '');
      om.requests.push(`${method} ${path}${url.search}`);
      const h = new Headers(init.headers as HeadersInit);
      if (!/^omk_(test|live)_/.test(h.get('X-API-Key') ?? '')) return json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Invalid API key' } }, 401);
      const err = (status: number, code: string, message: string) => json({ success: false, error: { code, message } }, status);
      const orderJson = (o: FakeCloud['ordermart']['orders'] extends Map<string, infer V> ? V : never) => ({
        id: o.id, reference: o.reference, phone_number: o.phone_number, network: 'MTN', bundle: o.bundle, size_gb: 1, amount: o.amount,
        status: o.status, waiting_reason: null, failure_code: o.failure_code, failure_reason: o.failure_code ? 'Failed' : null, refunded: o.refunded,
        created_at: new Date().toISOString(), delivered_at: o.status === 'delivered' ? new Date().toISOString() : null, failed_at: o.status === 'failed' ? new Date().toISOString() : null,
      });
      if (path === '/balance') return json({ success: true, data: { balance: om.balance.toFixed(2), available_to_spend: om.balance.toFixed(2), currency: 'GHS' } });
      if (path === '/bundles') {
        const net = url.searchParams.get('network');
        return json({ success: true, data: om.packages.filter((p) => !net || p.network === net).map((p) => ({ ...p, name: `${p.network} ${p.size_gb}GB` })) });
      }
      if (path === '/orders' && method === 'POST') {
        if (om.mode === 'network') throw new TypeError('fetch failed: ECONNRESET');
        const body = JSON.parse(String(init.body));
        const prev = om.orders.get(body.reference);
        if (prev) return new Response(JSON.stringify({ success: true, data: orderJson(prev) }), { status: 200, headers: { 'content-type': 'application/json', 'Idempotent-Replayed': 'true' } });
        switch (om.mode) {
          case 'noFunds': return err(402, 'INSUFFICIENT_BALANCE', 'Insufficient balance');
          case 'suspended': return err(403, 'ACCOUNT_SUSPENDED', 'Account suspended');
          case 'invalidNumber': return err(422, 'INVALID_NUMBER', 'Invalid phone number');
          case 'newNumber': return err(422, 'NEW_NUMBER', 'This number has not been approved by MTN');
          case 'badProduct': return err(422, 'INVALID_PRODUCT', 'Unknown bundle');
          case 'duplicate': if (body.allow_duplicate !== true) return err(409, 'DUPLICATE_ORDER', 'Same number and bundle within 30 minutes'); break;
          case 'rateLimited': return new Response(JSON.stringify({ success: false, error: { code: 'RATE_LIMITED', message: 'Slow down' } }), { status: 429, headers: { 'Retry-After': '30' } });
          case 'http500': return err(500, 'INTERNAL_ERROR', 'Something went wrong');
        }
        om.purchases.push(body);
        const pkg = om.packages.find((p) => p.code === body.bundle);
        const o = {
          id: `ord_${om.orders.size + 1}`, reference: body.reference, phone_number: body.phone_number, bundle: body.bundle,
          status: om.mode === 'delivered' ? 'delivered' : om.mode === 'failedNotDelivered' ? 'failed' : 'pending',
          failure_code: om.mode === 'failedNotDelivered' ? 'NOT_DELIVERED' : null, refunded: false, amount: pkg?.price ?? '0.00',
        };
        om.orders.set(body.reference, o);
        om.balance -= Number(o.amount);
        if (om.mode === 'lostReply') return new Response('upstream timeout', { status: 504 });
        return json({ success: true, data: orderJson(o) }, 201);
      }
      if (path === '/webhook' && method === 'GET') {
        return om.webhook ? json({ success: true, data: { ...om.webhook, all_events: om.webhook.events } }) : err(404, 'NOT_FOUND', 'No webhook');
      }
      if (path === '/numbers/precheck' && method === 'POST') {
        if (om.precheckDown) return err(500, 'INTERNAL_ERROR', 'Something went wrong');
        const body = JSON.parse(String(init.body));
        return json({ success: true, data: { approved_only: body.approved_only === true, results: (body.phone_numbers as string[]).map((n, index) => {
          const valid = /^0\d{9}$/.test(n);
          const st = !valid ? 'invalid' : om.approvals.get(n) ?? 'approved';
          return { index, phone_number: n, valid, ready: st === 'approved', status: st, ...(st === 'not_approved' ? { error: { code: 'NEW_NUMBER', message: 'First-time MTN number' } } : {}) };
        }) } });
      }
      const rep = /^\/orders\/([^/]+)\/report$/.exec(path);
      if (rep && method === 'POST') {
        const o = [...om.orders.values()].find((x) => x.id === decodeURIComponent(rep[1]));
        if (!o) return err(404, 'NOT_FOUND', 'Order not found');
        if (om.reportMode === 'http500') return err(500, 'INTERNAL_ERROR', 'Something went wrong');
        if (om.reportMode === 'tooLate') return err(422, 'REPORT_TOO_LATE', 'Reports are accepted up to 3 days after delivery');
        if (o.status !== 'delivered') return err(422, 'NOT_REPORTABLE', 'Only delivered orders can be reported');
        const body = JSON.parse(String(init.body ?? '{}'));
        const prev = om.reports.get(o.id) ?? { order_id: o.id, reference: o.reference, status: 'pending', status_text: 'Reported, waiting for review', note: String(body.note ?? ''), reported_at: new Date().toISOString() };
        om.reports.set(o.id, prev);
        return json({ success: true, data: { ...orderJson(o), report: prev } }, 201);
      }
      if (path === '/reports' && method === 'GET') {
        return json({ success: true, data: [...om.reports.values()].reverse(), meta: { page: 1, per_page: 100, total: om.reports.size, last_page: 1 } });
      }
      const byRef = /^\/orders\/reference\/(.+)$/.exec(path);
      if (byRef && method === 'GET') {
        const o = om.orders.get(decodeURIComponent(byRef[1]));
        return o ? json({ success: true, data: orderJson(o) }) : err(404, 'NOT_FOUND', 'Order not found');
      }
      return err(404, 'NOT_FOUND', `fake ordermart: ${method} ${path}`);
    }
    if (url.hostname === 'api.dataplug.store') {
      const dp = dataplug;
      const path = url.pathname.replace(/^\/functions\/v1/, '');
      dp.requests.push(`${method} ${path}${url.search}`);
      const h = new Headers(init.headers as HeadersInit);
      if (path === '/delivery-progress') {
        // Only the browser-safe dpk_ key, never the main API key.
        if (!(h.get('x-progress-key') ?? '').startsWith('dpk_') || h.get('Authorization')) return json({ success: false, error: 'Bad key' }, 401);
        const net = url.searchParams.get('network') ?? '';
        const feed = dp.progress[net];
        if (feed === null) return json({ success: false, error: 'down' }, 500);
        return json({ success: true, data: { network: net, enabled: true, statusColor: 'green', message: 'MTN PORTAL IS STABLE DELIVERY IS A NORMAL', estimatedDelivery: { minMinutes: 11, maxMinutes: 34, text: '11 minutes – 34 minutes' }, lastDelivered: { customerNumber: '054****252' }, updatedAt: new Date(Date.now() - 86400_000).toISOString(), ...(feed ?? {}) } });
      }
      if (!(h.get('Authorization') ?? '').startsWith('Bearer ')) return json({ success: false, error: 'Unauthorized' }, 401);
      if (path === '/get-balance') return json({ success: true, data: { balance: dp.balance } });
      if (path === '/api-webhook-settings' && method === 'POST') {
        const body = JSON.parse(String(init.body));
        if (body.action === 'get') return json({ success: true, data: { url: dp.webhookUrl, enabled: dp.webhookUrl !== null, secret: 'whsec_****' } });
      }
      if (path === '/get-packages') return json({ success: true, data: dp.packages });
      if (path === '/api-complaints') {
        const out = (c: NonNullable<ReturnType<typeof dp.complaints.get>>, status = 200, extra: Record<string, unknown> = {}) =>
          json({ success: true, ...extra, data: { complaint_id: c.complaint_id, type: 'order', order_id: c.order_id, external_reference: c.external_reference, status: c.status, replies: c.replies, evidence: c.evidence } }, status);
        if (method === 'GET') {
          const cid = url.searchParams.get('complaint_id');
          const ext = url.searchParams.get('external_reference');
          const c = [...dp.complaints.values()].find((x) => (cid && x.complaint_id === cid) || (ext && x.external_reference === ext));
          return c ? out(c) : json({ success: false, error: 'COMPLAINT_NOT_FOUND', message: 'No such complaint' }, 404);
        }
        const body = JSON.parse(String(init.body ?? '{}'));
        if (body.action === 'respond') {
          const c = [...dp.complaints.values()].find((x) => x.complaint_id === body.complaint_id);
          if (!c) return json({ success: false, error: 'COMPLAINT_NOT_FOUND', message: 'No such complaint' }, 404);
          const q = c.replies.find((r) => r.needs_your_response && !r.your_response);
          if (!q) return json({ success: false, error: 'NO_QUESTION_PENDING', message: 'Nothing to answer' }, 409);
          q.your_response = String(body.message);
          c.status = 'in_progress';
          return out(c);
        }
        if (dp.complaintsDown) return json({ success: false, error: 'INTERNAL', message: 'Internal error' }, 500);
        const o = dp.orders.find((x) => x.order_id === body.order_id);
        if (!o) return json({ success: false, error: 'ORDER_NOT_FOUND', message: 'Order not found' }, 404);
        if (o.status !== 'delivered') return json({ success: false, error: 'ORDER_NOT_DELIVERED', message: 'Only delivered orders can be reported' }, 409);
        if (typeof body.details !== 'string' || body.details.length < 10) return json({ success: false, error: 'VALIDATION_ERROR', message: 'details too short' }, 400);
        const prev = [...dp.complaints.values()].find((x) => x.order_id === body.order_id);
        if (prev) return out(prev, 200, { duplicate: true });
        const c = { complaint_id: `cmp_${dp.complaints.size + 1}`, order_id: body.order_id, external_reference: body.external_reference ?? null, status: 'pending', details: body.details, issue: body.issue, replies: [], evidence: [] };
        dp.complaints.set(c.complaint_id, c);
        return out(c, 201);
      }
      if (path === '/purchase' && method === 'POST') {
        if (dp.mode === 'network') throw new TypeError('fetch failed: ECONNRESET');
        const body = JSON.parse(String(init.body));
        switch (dp.mode) {
          case 'noFunds': return json({ success: false, error: 'Insufficient wallet balance', wallet_balance: dp.balance, required: 4, deficit: 4 - dp.balance }, 402);
          case 'blocked': return json({ success: false, error: 'NUMBER_BLOCKED', message: 'This number is blocked' }, 403);
          case 'badPhone': return json({ success: false, error: 'Invalid phone number' }, 400);
          case 'unavailable': return json({ success: false, error: 'This package is not available on the API right now' }, 400);
          case 'sameNumber65s': return json({ success: false, error: 'Please wait before ordering the same package for this number', rate_limited: true }, 429);
          case 'rateLimited': return new Response(JSON.stringify({ success: false, error: 'rate_limited' }), { status: 429, headers: { 'Retry-After': '20' } });
          case 'http500': return json({ success: false, error: 'Internal error' }, 500);
        }
        dp.purchases.push(body);
        const pkg = dp.packages.find((p) => p.network === body.network && p.size_gb === body.size_gb && !p.size_gb_text);
        const n = dp.orders.length + 1;
        const o = { order_id: `DP${1000 + n}`, id: `uuid-${n}`, phone: body.phone, network: body.network, size_gb: body.size_gb, status: dp.mode === 'delivered' ? 'delivered' : 'processing', amount: pkg?.price ?? 0, created_at: new Date().toISOString() };
        dp.orders.push(o);
        dp.balance -= o.amount;
        if (dp.mode === 'lostReply') return new Response('gateway timeout', { status: 504 });
        return json({ success: true, data: { order_id: o.order_id, reference: o.order_id, provider_reference: null, amount: o.amount, wallet_balance: dp.balance, status: 'processing', payment_status: 'paid', is_final: false } });
      }
      if (path === '/track-order') {
        const o = dp.orders.find((x) => x.order_id === url.searchParams.get('reference'));
        return o ? json({ success: true, data: { ...o, final: ['delivered', 'failed', 'refunded', 'cancelled'].includes(o.status) } }) : json({ success: false, error: 'Order not found' }, 404);
      }
      if (path === '/get-orders') {
        const net = url.searchParams.get('network');
        const list = dp.orders.filter((o) => !net || o.network === net).slice().reverse().map((o) => ({ ...o, customer_number: o.phone, updated_at: o.created_at, is_final: false }));
        return json({ success: true, data: { orders: list } });
      }
      return json({ success: false, error: `fake dataplug: ${method} ${path}` }, 404);
    }
    if (url.hostname === 'idatagh.com') {
      const ig = idatagh;
      const path = url.pathname.replace(/^\/wp-json\/custom\/v1/, '');
      ig.requests.push(`${method} ${path}${url.search}`);
      const h = new Headers(init.headers as HeadersInit);
      const wpErr = (status: number, code: string, message: string) => json({ code, message, data: { status } }, status);
      if (!(h.get('Authorization') ?? '').startsWith('Bearer ')) return wpErr(401, 'no_key', 'API key required');
      if (ig.mode === 'invalidKey') return wpErr(401, 'invalid_key', 'Invalid API key');
      if (path === '/checker-info') return json({ status: 'success', currency: 'GHS', exams: ig.exams, balance: ig.balance });
      if (path === '/wallet-balance') return json({ status: 'success', balance: ig.balance });
      if (path === '/webhook-settings' && method === 'POST') {
        const body = JSON.parse(String(init.body));
        ig.webhookUrl = body.webhook_url;
        return json({ status: 'success', message: 'Webhook URL saved successfully', webhook_url: body.webhook_url, webhook_secret: ig.webhookSecret });
      }
      if (path === '/checker-order' && method === 'POST') {
        if (ig.mode === 'network') throw new TypeError('fetch failed: ECONNRESET');
        const body = JSON.parse(String(init.body));
        ig.purchases.push(body);
        const prev = ig.orders.get(body.client_reference);
        const reply = (o: NonNullable<typeof prev>, status: number, duplicate: boolean) => json({ status: 'success', type: 'checker', order_id: o.order_id, client_reference: o.client_reference, exam: o.exam.toUpperCase(), pin: o.pin, serial: o.serial, amount: o.amount, website: o.website, sms_sent: false, balance: ig.balance, ...(duplicate ? { duplicate: true } : {}) }, status);
        if (prev) return reply(prev, 200, true);
        switch (ig.mode) {
          case 'outOfStock': return wpErr(409, 'out_of_stock', 'No checkers of this exam are available right now.');
          case 'lowBalance': return wpErr(402, 'low_balance', 'Insufficient wallet balance');
          case 'paused': return wpErr(503, 'api_paused', 'The API is temporarily paused for maintenance');
          case 'busy': return wpErr(409, 'request_in_progress', 'The service is busy. Retry in a few seconds');
          case 'badPhone': return wpErr(400, 'invalid_phone', 'phone must be 10 digits');
          case 'http500': return new Response('<html>Internal Server Error</html>', { status: 500 });
        }
        const exam = ig.exams.find((e) => e.exam === body.exam);
        if (!exam) return wpErr(400, 'invalid_exam', 'exam must be bece or wassce');
        const n = 1669250 + ig.orders.size;
        const o = { order_id: n, client_reference: body.client_reference, exam: body.exam, pin: `PIN${String(n).padStart(9, '0')}`, serial: `SER${body.exam.toUpperCase().slice(0, 3)}${n}`, amount: exam.price, website: exam.website, phone: body.phone ?? null };
        ig.orders.set(body.client_reference, o);
        ig.balance -= exam.price;
        if (ig.mode === 'lostReply') return new Response('upstream timeout', { status: 504 });
        return reply(o, 201, false);
      }
      const get = /^\/checker-order\/(\d+)$/.exec(path);
      if (get && method === 'GET') {
        const o = [...ig.orders.values()].find((x) => String(x.order_id) === get[1]);
        if (!o) return wpErr(404, 'not_found', 'Order not found');
        return json({ status: 'success', type: 'checker', order_id: o.order_id, client_reference: o.client_reference, exam: o.exam.toUpperCase(), pin: o.pin, serial: o.serial, amount: o.amount, website: o.website, order_status: 'Completed', created_at: '2026-12-06 12:30:05', balance: ig.balance });
      }
      return wpErr(404, 'rest_no_route', `fake idatagh: ${method} ${path}`);
    }
    if (url.href === 'https://api.paystack.co/refund' && method === 'POST') {
      const body = JSON.parse(String(init.body));
      if (refundState.mode === 'error') return json({ status: false, message: 'Refund could not be processed' }, 400);
      refunds.push(body.transaction);
      return json({ status: true, message: 'Refund has been queued for processing', data: { status: 'pending' } });
    }
    if (url.href === 'https://api.paystack.co/transaction/initialize') {
      const body = JSON.parse(String(init.body));
      gatewayStatus.set(body.reference, 'abandoned');
      gatewayAmounts.set(body.reference, body.amount);
      return json({
        status: true,
        message: 'Authorization URL created',
        data: { authorization_url: `https://checkout.example/${body.reference}`, access_code: `ac_${body.reference}`, reference: body.reference },
      });
    }
    if (url.href.startsWith('https://api.paystack.co/transaction/verify/')) {
      const ref = decodeURIComponent(url.pathname.split('/').pop()!);
      // Test hooks: a checkout Paystack never saw, and a Paystack outage.
      if (gatewayStatus.get(ref) === 'not_found') {
        return new Response(JSON.stringify({ status: false, message: 'Transaction reference not found', code: 'transaction_not_found' }), { status: 400 });
      }
      if (gatewayStatus.get(ref) === 'outage') return new Response('upstream error', { status: 503 });
      return json({
        status: true,
        message: 'Verification successful',
        data: { status: gatewayStatus.get(ref) ?? 'abandoned', reference: ref, amount: gatewayAmounts.get(ref) ?? 0, currency: 'GHS', paid_at: null },
      });
    }
    if (url.href === 'https://api.resend.com/emails' && method === 'POST') {
      const body = JSON.parse(String(init.body));
      emails.push({ to: body.to, subject: body.subject, text: body.text });
      return json({ id: `email_${emails.length}` });
    }
    throw new Error(`fake cloud: unexpected request ${method} ${url.href}`);
  };

  return {
    docs,
    claims,
    emails,
    gatewayStatus,
    gatewayAmounts,
    missingIndexes,
    aggregationDown,
    push: pushState,
    authUsers,
    provider,
    dataProvider,
    ordermart,
    dataplug,
    idatagh,
    refunds,
    get refundMode() {
      return refundState.mode;
    },
    set refundMode(v: 'ok' | 'error') {
      refundState.mode = v;
    },
    get firestoreDown() {
      return state.firestoreDown;
    },
    set firestoreDown(v: boolean) {
      state.firestoreDown = v;
    },
    usage,
    resetUsage() { usage.reads = 0; usage.writes = 0; usage.deletes = 0; usage.byCollection.clear(); },
    get firestoreCalls() {
      return state.firestoreCalls;
    },
    set firestoreCalls(v: number) {
      state.firestoreCalls = v;
    },
    fetch: fakeFetch,
    get(path) {
      const d = docs.get(path);
      return d ? decodeFields(d.fields) : null;
    },
    list(collection) {
      return collectionDocs(collection).map((r) => ({ id: r.id, data: decodeFields(r.doc.fields) }));
    },
    put(path, data) {
      const fields: FsFields = {};
      for (const [k, v] of Object.entries(data)) fields[k] = encodeValue(v);
      write(path, fields);
    },
  };
}
