import { countDeletes, countReads, countWrites } from './usage';
import { sharedRead } from './subrequests';
import { importPKCS8, SignJWT } from 'jose';
import type { Env } from '../types/env';
import { DomainError } from './domainError';

// ---------- OAuth2 access token ----------

interface AccessToken {
  token: string;
  expiresAt: number;
}

let accessTokenCache: AccessToken | null = null;

function normalizePrivateKey(raw: string): string {
  return raw.includes('\\n') ? raw.replace(/\\n/g, '\n') : raw;
}

async function mintServiceAccountJwt(env: Env, scope: string): Promise<string> {
  const privateKey = await importPKCS8(
    normalizePrivateKey(env.FIREBASE_PRIVATE_KEY),
    'RS256',
  );

  const now = Math.floor(Date.now() / 1000);
  return await new SignJWT({ scope })
    .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
    .setIssuer(env.FIREBASE_CLIENT_EMAIL)
    .setSubject(env.FIREBASE_CLIENT_EMAIL)
    .setAudience('https://oauth2.googleapis.com/token')
    .setIssuedAt(now)
    .setExpirationTime(now + 3600)
    .sign(privateKey);
}

export async function getFirestoreAccessToken(env: Env): Promise<string> {
  const now = Date.now();
  if (accessTokenCache && accessTokenCache.expiresAt > now) {
    return accessTokenCache.token;
  }

  const assertion = await mintServiceAccountJwt(
    env,
    'https://www.googleapis.com/auth/datastore',
  );

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`OAuth token exchange failed (${res.status}): ${body}`);
  }

  const data = (await res.json()) as { access_token: string; expires_in: number };
  accessTokenCache = {
    token: data.access_token,
    expiresAt: now + (data.expires_in - 60) * 1000,
  };
  return data.access_token;
}

// ---------- Field encoding / decoding ----------

type FsValue = Record<string, unknown>;
type FsFields = Record<string, FsValue>;

function encodeValue(v: unknown): FsValue {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'string') return { stringValue: v };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') {
    return Number.isInteger(v)
      ? { integerValue: String(v) }
      : { doubleValue: v };
  }
  if (Array.isArray(v)) return { arrayValue: { values: v.map(encodeValue) } };
  if (typeof v === 'object') {
    return { mapValue: { fields: encodeFields(v as Record<string, unknown>) } };
  }
  throw new Error(`Cannot encode value of type ${typeof v}`);
}

function encodeFields(data: Record<string, unknown>): FsFields {
  const out: FsFields = {};
  for (const [k, v] of Object.entries(data)) {
    if (v === undefined) continue;
    out[k] = encodeValue(v);
  }
  return out;
}

function decodeValue(v: FsValue): unknown {
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return parseInt(String(v.integerValue), 10);
  if ('doubleValue' in v) return v.doubleValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('nullValue' in v) return null;
  if ('timestampValue' in v) return v.timestampValue;
  if ('mapValue' in v) {
    const m = v.mapValue as { fields?: FsFields };
    return decodeFields(m.fields ?? {});
  }
  if ('arrayValue' in v) {
    const a = v.arrayValue as { values?: FsValue[] };
    return (a.values ?? []).map(decodeValue);
  }
  return null;
}

function decodeFields(fields: FsFields): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) out[k] = decodeValue(v);
  return out;
}

// ---------- Core types ----------

interface FsDocument {
  name: string;
  fields?: FsFields;
  updateTime?: string;
  createTime?: string;
}

export interface FirestoreDoc {
  id: string;
  data: Record<string, unknown>;
  /**
   * Firestore's updateTime for this document. Used as an optimistic-
   * concurrency token in transaction preconditions. Always present on
   * documents that exist.
   */
  updateTime: string;
}

function baseUrl(env: Env, path: string): string {
  return `https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents/${path}`;
}

async function fsFetch(env: Env, url: string, init?: RequestInit): Promise<Response> {
  const token = await getFirestoreAccessToken(env);
  return fetch(url, {
    ...init,
    headers: {
      ...(init?.headers ?? {}),
      Authorization: `Bearer ${token}`,
    },
  });
}

function idFromName(name: string): string {
  const parts = name.split('/');
  return parts[parts.length - 1];
}

function docFromFs(doc: FsDocument): FirestoreDoc {
  return {
    id: idFromName(doc.name),
    data: decodeFields(doc.fields ?? {}),
    updateTime: doc.updateTime ?? '',
  };
}

// ---------- Document ID safety ----------

/**
 * Firestore's own document-ID rules, enforced before any request. IDs often
 * come from URLs and request bodies; a "/" or ".." would otherwise let a
 * caller address a different collection (e.g. packageId="../../admins/x").
 */
export function isValidDocId(id: string): boolean {
  return (
    typeof id === 'string' &&
    id.length > 0 &&
    id.length <= 1500 &&
    !id.includes('/') &&
    id !== '.' &&
    id !== '..' &&
    !/^__.*__$/.test(id)
  );
}

function assertDocId(id: string): void {
  if (!isValidDocId(id)) throw new DomainError('Not found.', 404);
}

// ---------- Simple operations (non-transactional) ----------

export async function firestoreGetDoc(
  env: Env,
  collection: string,
  docId: string,
): Promise<FirestoreDoc | null> {
  if (!isValidDocId(docId)) return null;
  return sharedRead(`doc:${collection}/${docId}`, async () => {
    const res = await fsFetch(
      env,
      baseUrl(env, `${collection}/${encodeURIComponent(docId)}`),
    );
    countReads(1);
    if (res.status === 404) return null;
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Firestore getDoc failed (${res.status}): ${body}`);
    }
    const doc = (await res.json()) as FsDocument;
    return docFromFs(doc);
  });
}

export async function firestoreListDocs(
  env: Env,
  collection: string,
  opts: { pageSize?: number; pageToken?: string } = {},
): Promise<{ docs: FirestoreDoc[]; nextPageToken: string | null }> {
  const url = new URL(baseUrl(env, collection));
  if (opts.pageSize) url.searchParams.set('pageSize', String(opts.pageSize));
  if (opts.pageToken) url.searchParams.set('pageToken', opts.pageToken);

  return sharedRead(`list:${url.toString()}`, async () => {
    const res = await fsFetch(env, url.toString());
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Firestore listDocs failed (${res.status}): ${body}`);
    }
    const data = (await res.json()) as {
      documents?: FsDocument[];
      nextPageToken?: string;
    };
    countReads(data.documents?.length ?? 0);
    return {
      docs: (data.documents ?? []).map(docFromFs),
      nextPageToken: data.nextPageToken ?? null,
    };
  });
}

export async function firestoreCreateDoc(
  env: Env,
  collection: string,
  data: Record<string, unknown>,
  opts: { docId?: string } = {},
): Promise<FirestoreDoc> {
  const url = new URL(baseUrl(env, collection));
  if (opts.docId) {
    if (!isValidDocId(opts.docId)) throw new DomainError('Invalid identifier.', 400);
    url.searchParams.set('documentId', opts.docId);
  }

  const res = await fsFetch(env, url.toString(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: encodeFields(data) }),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Firestore createDoc failed (${res.status}): ${body}`);
  }
  countWrites(1);
  const doc = (await res.json()) as FsDocument;
  return docFromFs(doc);
}

export async function firestoreUpdateDoc(
  env: Env,
  collection: string,
  docId: string,
  data: Record<string, unknown>,
): Promise<FirestoreDoc> {
  assertDocId(docId);
  const url = new URL(
    baseUrl(env, `${collection}/${encodeURIComponent(docId)}`),
  );
  for (const key of Object.keys(data)) {
    url.searchParams.append('updateMask.fieldPaths', key);
  }

  const res = await fsFetch(env, url.toString(), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: encodeFields(data) }),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Firestore updateDoc failed (${res.status}): ${body}`);
  }
  countWrites(1);
  const doc = (await res.json()) as FsDocument;
  return docFromFs(doc);
}

export async function firestoreDeleteDoc(
  env: Env,
  collection: string,
  docId: string,
): Promise<void> {
  if (!isValidDocId(docId)) return;
  const res = await fsFetch(
    env,
    baseUrl(env, `${collection}/${encodeURIComponent(docId)}`),
    { method: 'DELETE' },
  );
  countDeletes(1);
  if (!res.ok && res.status !== 404) {
    const body = await res.text();
    throw new Error(`Firestore deleteDoc failed (${res.status}): ${body}`);
  }
}

// ---------- Structured queries ----------

export type QueryOp = 'EQUAL' | 'LESS_THAN' | 'LESS_THAN_OR_EQUAL' | 'GREATER_THAN' | 'GREATER_THAN_OR_EQUAL' | 'IS_NULL';

/** One filter in Firestore's REST shape (IS_NULL is a unary filter; its value is ignored). */
function encodeFilter(f: QueryFilter): Record<string, unknown> {
  if (f.op === 'IS_NULL') return { unaryFilter: { op: 'IS_NULL', field: { fieldPath: f.field } } };
  return { fieldFilter: { field: { fieldPath: f.field }, op: f.op, value: encodeValue(f.value) } };
}

/**
 * A query needs a composite index that isn't deployed. Deploy them with
 * `firebase deploy --only firestore:indexes` (definitions in
 * firebase/firestore.indexes.json). `createLink` opens the console with
 * the index pre-filled.
 */
export class MissingIndexError extends Error {
  readonly collection: string;
  readonly createLink: string | null;
  constructor(collection: string, createLink: string | null) {
    super(`Database index missing for "${collection}". Deploy the Firestore indexes (firebase deploy --only firestore:indexes).`);
    this.name = 'MissingIndexError';
    this.collection = collection;
    this.createLink = createLink;
  }
}

export interface QueryFilter {
  field: string;
  op: QueryOp;
  value: unknown;
}

/** Number of documents matching the filters (server-side count, no documents read). */
export async function firestoreCount(env: Env, collection: string, filters: QueryFilter[]): Promise<number> {
  const token = await getFirestoreAccessToken(env);
  const url = `https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents:runAggregationQuery`;
  const where =
    filters.length === 0
      ? undefined
      : filters.length === 1
        ? encodeFilter(filters[0])
        : { compositeFilter: { op: 'AND', filters: filters.map(encodeFilter) } };
  const res = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      structuredAggregationQuery: { structuredQuery: { from: [{ collectionId: collection }], ...(where ? { where } : {}) }, aggregations: [{ alias: 'n', count: {} }] },
    }),
  });
  if (!res.ok) throw new Error(`Firestore count failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
  const rows = (await res.json()) as Array<{ result?: { aggregateFields?: { n?: { integerValue?: string } } } }>;
  const n = Number(rows[0]?.result?.aggregateFields?.n?.integerValue ?? 0);
  countReads(Math.ceil(n / 1000));
  return n;
}

/**
 * Sums of number fields over the documents matching the filters, worked out
 * by Firestore (no documents read: billed like a count, 1 read per 1000).
 */
export async function firestoreSum(env: Env, collection: string, filters: QueryFilter[], fields: string[]): Promise<Record<string, number>> {
  const token = await getFirestoreAccessToken(env);
  const url = `https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents:runAggregationQuery`;
  const where =
    filters.length === 0
      ? undefined
      : filters.length === 1
        ? encodeFilter(filters[0])
        : { compositeFilter: { op: 'AND', filters: filters.map(encodeFilter) } };
  const aggregations = [
    { alias: 'n', count: {} },
    ...fields.map((f, i) => ({ alias: `s${i}`, sum: { field: { fieldPath: f } } })),
  ];
  const res = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ structuredAggregationQuery: { structuredQuery: { from: [{ collectionId: collection }], ...(where ? { where } : {}) }, aggregations } }),
  });
  if (!res.ok) throw new Error(`Firestore sum failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
  type Agg = { integerValue?: string; doubleValue?: number };
  const rows = (await res.json()) as Array<{ result?: { aggregateFields?: Record<string, Agg> } }>;
  const got = rows[0]?.result?.aggregateFields ?? {};
  const num = (v: Agg | undefined) => Number(v?.integerValue ?? v?.doubleValue ?? 0);
  countReads(Math.ceil(num(got.n) / 1000));
  return Object.fromEntries(fields.map((f, i) => [f, num(got[`s${i}`])]));
}

export async function firestoreQuery(
  env: Env,
  collection: string,
  filters: QueryFilter[],
  opts: { orderBy?: { field: string; direction: 'ASCENDING' | 'DESCENDING' }; limit?: number } = {},
): Promise<FirestoreDoc[]> {
  const token = await getFirestoreAccessToken(env);
  const url = `https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents:runQuery`;

  const query: Record<string, unknown> = {
    from: [{ collectionId: collection }],
  };

  if (filters.length === 1) {
    query.where = encodeFilter(filters[0]);
  } else if (filters.length > 1) {
    query.where = { compositeFilter: { op: 'AND', filters: filters.map(encodeFilter) } };
  }

  if (opts.orderBy) {
    query.orderBy = [
      {
        field: { fieldPath: opts.orderBy.field },
        direction: opts.orderBy.direction,
      },
    ];
  }
  if (opts.limit) query.limit = opts.limit;

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ structuredQuery: query }),
  });

  if (!res.ok) {
    const body = await res.text();
    if (res.status === 400 && /requires an index/i.test(body)) {
      const link = body.match(/https:\/\/console\.firebase\.google\.com\/[^\s"\\]+/)?.[0] ?? null;
      throw new MissingIndexError(collection, link);
    }
    throw new Error(`Firestore query failed (${res.status}): ${body}`);
  }

  // runQuery returns an array of { document } or { readTime } for empty rows.
  const results = (await res.json()) as Array<{ document?: FsDocument }>;
  countReads(results.filter((r) => r.document).length);
  return results
    .filter((r): r is { document: FsDocument } => !!r.document)
    .map((r) => docFromFs(r.document));
}

// ---------- Transactions ----------

export type FirestorePrecondition =
  | { exists: true }
  | { exists: false }
  | { updateTime: string };

export interface FirestoreWrite {
  /** Path within the database: "collection/docId" */
  path: string;
  /** Fields to write */
  fields: Record<string, unknown>;
  /**
   * If provided, only these fields are updated; other fields are preserved.
   * If omitted, the entire document is replaced (Firestore's default).
   */
  updateFieldPaths?: string[];
  /** Precondition to fail the write atomically if not met. */
  precondition?: FirestorePrecondition;
  /**
   * Server-side increments in the same commit (document created if missing).
   * With increments, only `updateFieldPaths` (or the keys of `fields`) are set.
   */
  increments?: Record<string, number>;
  /** Server-side "keep the larger value" (a missing field takes this value). */
  maximums?: Record<string, number>;
  /** Server-side "keep the smaller value" (a missing field takes this value). */
  minimums?: Record<string, number>;
}

export interface TransactionHandle {
  get: (collection: string, docId: string) => Promise<FirestoreDoc | null>;
  write: (write: FirestoreWrite) => void;
}

async function beginTransaction(env: Env): Promise<string> {
  const token = await getFirestoreAccessToken(env);
  const url = `https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents:beginTransaction`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ options: { readWrite: {} } }),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`beginTransaction failed (${res.status}): ${body}`);
  }
  const data = (await res.json()) as { transaction: string };
  return data.transaction;
}

async function getDocInTransaction(
  env: Env,
  txnId: string,
  collection: string,
  docId: string,
): Promise<FirestoreDoc | null> {
  if (!isValidDocId(docId)) return null;
  const token = await getFirestoreAccessToken(env);
  const url = new URL(
    baseUrl(env, `${collection}/${encodeURIComponent(docId)}`),
  );
  url.searchParams.set('transaction', txnId);
  const res = await fetch(url.toString(), {
    headers: { Authorization: `Bearer ${token}` },
  });
  countReads(1);
  if (res.status === 404) return null;
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`getDocInTransaction failed (${res.status}): ${body}`);
  }
  const doc = (await res.json()) as FsDocument;
  return docFromFs(doc);
}

async function commitTransaction(
  env: Env,
  txnId: string,
  writes: FirestoreWrite[],
): Promise<void> {
  const token = await getFirestoreAccessToken(env);
  const url = `https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents:commit`;

  const fsWrites: Record<string, unknown>[] = [];
  for (const w of writes) {
    const docName = `projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents/${w.path}`;
    const entry: Record<string, unknown> = {
      update: { name: docName, fields: encodeFields(w.fields) },
    };
    if (w.updateFieldPaths && w.updateFieldPaths.length > 0) {
      entry.updateMask = { fieldPaths: w.updateFieldPaths };
    }
    const num = (n: number) => (Number.isInteger(n) ? { integerValue: String(n) } : { doubleValue: n });
    const transforms = [
      ...Object.entries(w.increments ?? {}).map(([fieldPath, n]) => ({ fieldPath, increment: num(n) })),
      ...Object.entries(w.maximums ?? {}).map(([fieldPath, n]) => ({ fieldPath, maximum: num(n) })),
      ...Object.entries(w.minimums ?? {}).map(([fieldPath, n]) => ({ fieldPath, minimum: num(n) })),
    ];
    if (transforms.length > 0) {
      entry.updateMask = { fieldPaths: w.updateFieldPaths ?? Object.keys(w.fields) };
      entry.updateTransforms = transforms;
    }
    if (w.precondition) {
      // Firestore's Precondition is a oneof: exists OR updateTime, never both.
      if ('updateTime' in w.precondition && w.precondition.updateTime) {
        entry.currentDocument = { updateTime: w.precondition.updateTime };
      } else if ('exists' in w.precondition) {
        entry.currentDocument = { exists: w.precondition.exists };
      }
    }
    fsWrites.push(entry);
  }

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ transaction: txnId, writes: fsWrites }),
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`commitTransaction failed (${res.status}): ${body}`);
  }
  countWrites(writes.length);
}

/**
 * Run a function within a Firestore transaction, retrying on precondition
 * failures. The function receives a handle with `get` (reads locked to this
 * transaction) and `write` (queued; flushed atomically at the end).
 */
export async function runTransaction<T>(
  env: Env,
  fn: (txn: TransactionHandle) => Promise<T>,
  options: { maxAttempts?: number } = {},
): Promise<T> {
  const maxAttempts = options.maxAttempts ?? 8;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const txnId = await beginTransaction(env);
    const writes: FirestoreWrite[] = [];

    const txn: TransactionHandle = {
      get: (collection, docId) =>
        getDocInTransaction(env, txnId, collection, docId),
      write: (write) => {
        writes.push(write);
      },
    };

    try {
      const result = await fn(txn);
      await commitTransaction(env, txnId, writes);
      return result;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // Firestore returns 409 ABORTED / FAILED_PRECONDITION when a
      // transaction's precondition fails. Retry with a fresh transaction.
      const isRetryable =
        msg.includes('409') ||
        msg.includes('ABORTED') ||
        msg.includes('FAILED_PRECONDITION');

      if (!isRetryable || attempt === maxAttempts - 1) {
        throw err;
      }

      // Exponential backoff — 50ms, 100ms, 200ms, 400ms.
            // Exponential backoff with jitter. Base 100ms, cap 3000ms, plus 0-50%
      // random jitter to prevent retry storms from synchronized clients.
      const base = Math.min(100 * Math.pow(2, attempt), 3000);
      const jitter = base * 0.5 * Math.random();
      await new Promise((r) => setTimeout(r, base + jitter));
    }
  }

  throw new Error('runTransaction exhausted retries');
}
// ---------- Batched writes (non-transactional) ----------

export type BatchWrite = FirestoreWrite | { deletePath: string };

/**
 * Apply many writes with as few round-trips as possible. Each chunk of up
 * to 500 writes commits atomically (Firestore's per-commit limit); chunks
 * are independent. Use for bulk, idempotent operations like contact
 * imports — never for wallet/ledger changes, which go through
 * runTransaction.
 */
export async function firestoreBatchWrite(
  env: Env,
  writes: BatchWrite[],
): Promise<void> {
  if (writes.length === 0) return;
  const token = await getFirestoreAccessToken(env);
  const url = `https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents:commit`;
  const docPrefix = `projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents/`;

  for (let i = 0; i < writes.length; i += 500) {
    const chunk = writes.slice(i, i + 500).map((w) => {
      if ('deletePath' in w) return { delete: docPrefix + w.deletePath };
      const entry: Record<string, unknown> = {
        update: { name: docPrefix + w.path, fields: encodeFields(w.fields) },
      };
      if (w.updateFieldPaths && w.updateFieldPaths.length > 0) {
        entry.updateMask = { fieldPaths: w.updateFieldPaths };
      }
      if (w.precondition && 'exists' in w.precondition) {
        entry.currentDocument = { exists: w.precondition.exists };
      }
      return entry;
    });

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ writes: chunk }),
    });
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`firestoreBatchWrite failed (${res.status}): ${body}`);
    }
    countWrites(chunk.filter((w) => !('delete' in w)).length);
    countDeletes(chunk.filter((w) => 'delete' in w).length);
  }
}

// ---------- Counters + batch reads (monitoring) ----------

/**
 * Atomically add to numeric fields of one or more documents (created if
 * missing) in a single commit. Server-side increments: concurrent writers
 * never lose counts and no transaction is needed.
 */
export async function firestoreIncrement(
  env: Env,
  docs: Array<{ path: string; increments: Record<string, number>; set?: Record<string, unknown> }>,
): Promise<void> {
  const writes = docs
    .filter((d) => Object.keys(d.increments).length > 0)
    .map((d) => {
      const name = `projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents/${d.path}`;
      return {
        update: { name, fields: encodeFields(d.set ?? {}) },
        updateMask: { fieldPaths: Object.keys(d.set ?? {}) },
        updateTransforms: Object.entries(d.increments).map(([fieldPath, n]) => ({
          fieldPath,
          increment: Number.isInteger(n) ? { integerValue: String(n) } : { doubleValue: n },
        })),
      };
    });
  if (writes.length === 0) return;
  const token = await getFirestoreAccessToken(env);
  const url = `https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents:commit`;
  for (let i = 0; i < writes.length; i += 500) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ writes: writes.slice(i, i + 500) }),
    });
    if (!res.ok) throw new Error(`firestoreIncrement failed (${res.status}): ${await res.text()}`);
    countWrites(Math.min(500, writes.length - i));
  }
}

/** Read many documents of one collection in one request. Missing → absent. */
export async function firestoreBatchGet(env: Env, collection: string, ids: string[]): Promise<FirestoreDoc[]> {
  if (ids.length === 0) return [];
  const token = await getFirestoreAccessToken(env);
  const prefix = `projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents/${collection}/`;
  const out: FirestoreDoc[] = [];
  for (let i = 0; i < ids.length; i += 300) {
    const res = await fetch(
      `https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents:batchGet`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ documents: ids.slice(i, i + 300).filter(isValidDocId).map((id) => prefix + id) }),
      },
    );
    if (!res.ok) throw new Error(`firestoreBatchGet failed (${res.status}): ${await res.text()}`);
    const rows = (await res.json()) as Array<{ found?: FsDocument }>;
    countReads(rows.length);
    for (const r of rows) if (r.found) out.push(docFromFs(r.found));
  }
  return out;
}
