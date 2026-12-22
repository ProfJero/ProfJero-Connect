/*
 * ProfJero Connect service worker. Its only jobs: make the site installable
 * as an app, and show a friendly page when there's no connection.
 * It never caches the app, prices or API answers, so updates and balances
 * are always live.
 */
const OFFLINE = '/offline'; // Pages serves offline.html here (no redirect)
const CACHE = 'pj-offline-v2';

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll([OFFLINE, '/icon-192.png'])).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  // Only page loads; everything else goes straight to the network as normal.
  if (req.mode !== 'navigate' || req.method !== 'GET') return;
  event.respondWith(fetch(req).catch(() => caches.match(OFFLINE)));
});
