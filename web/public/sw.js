// Keeps the app itself available offline. The last scorecard is saved by the page (see useMatch.ts).
const CACHE = 'krikbuzz-v2';

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    const shell = await fetch('/', { cache: 'reload' });
    if (!shell.ok) throw new Error('Could not cache the match centre');
    const html = await shell.clone().text();
    // First navigation can finish before this worker takes control. Cache the
    // built entry points now so the very next visit can already be offline.
    const assets = Array.from(html.matchAll(/(?:src|href)=["'](\/assets\/[^"']+)["']/g), m => m[1]);
    await cache.addAll([...new Set([...assets, '/icon.svg', '/manifest.webmanifest'])]);
    await cache.put('/', shell);
    await self.skipWaiting();
  })());
});
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith('krikbuzz-') && key !== CACHE) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api')) return;
  const save = (key, res) => {
    if (res.ok) { const copy = res.clone(); e.waitUntil(caches.open(CACHE).then((c) => c.put(key, copy))); }
    return res;
  };
  if (e.request.mode === 'navigate') {
    // Newest version when online, saved one when not.
    e.respondWith(fetch(e.request).then((res) => save('/', res)).catch(() => caches.match('/')));
  } else {
    // Built files have a hash in their name, so a cached copy is never out of date.
    e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request).then((res) => save(e.request, res))));
  }
});

self.addEventListener('push', (e) => {
  const d = e.data.json();
  // Same tag: a new wicket replaces the old alert instead of piling up.
  e.waitUntil(self.registration.showNotification(d.title, { body: d.body, icon: '/icon-192.png', tag: `wicket-${d.matchId}`, renotify: true, data: { url: `/#${d.matchId}` } }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then((tabs) => (tabs[0] ? tabs[0].focus() : self.clients.openWindow(e.notification.data.url))));
});
