/**
 * Short per-isolate cache for public, read-only answers (prices, bundles,
 * business details). Many visitors at once share one database read, and a
 * repeat visit within `ttlMs` is instant. Admin changes show within ttlMs.
 * Never use for anything user-specific.
 */
const store = new Map<string, { value: unknown; at: number }>();
const inflight = new Map<string, Promise<unknown>>();

export async function publicMemo<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
  const hit = store.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value as T;
  const running = inflight.get(key);
  if (running) return running as Promise<T>;
  const p = (async () => {
    try {
      const value = await load();
      store.set(key, { value, at: Date.now() });
      return value;
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, p);
  return p;
}

/** Forget everything (tests, and after an admin change in this isolate). */
export function clearPublicMemo(key?: string) {
  if (key) store.delete(key);
  else store.clear();
}
