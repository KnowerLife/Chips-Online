/**
 * CHIPS offline shell + push notifications.
 *
 * Shell/assets strategy: precache the app shell, serve navigations
 * network-first (so a deploy is picked up immediately) with a cache fallback
 * when offline. Hashed Vite assets and icons are cached on first use
 * (cache-first). `/api/` traffic is never touched.
 *
 * Push/notification handling is adapted from the SOTKI build assets and kept
 * generic so the app can receive notifications when the server supports them.
 */

const VERSION = 'chips-v2';
const SHELL = ['./', './index.html', './manifest.webmanifest', './icon.svg', './maskable.svg'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(VERSION)
      // A single missing file must not break installation.
      .then((cache) => Promise.allSettled(SHELL.map((url) => cache.add(url))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((key) => key !== VERSION).map((key) => caches.delete(key)));
      await self.clients.claim();
    })(),
  );
});

// Allow the app to request activation after an update prompt.
self.addEventListener('message', (event) => {
  if (event.data === 'skip-waiting' || event.data?.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.includes('/api/')) return;
  // Keep standalone HTML docs/pages out of the app-shell cache.
  if (url.pathname.includes('/legal/') || (url.pathname.endsWith('.html') && !url.pathname.endsWith('/index.html'))) return;

  // Navigations: fresh HTML first (deploys win), cached shell when offline.
  if (request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        try {
          const response = await fetch(request);
          // Don't cache error responses (e.g. 502 during deploy).
          if (response.ok) {
            const copy = response.clone();
            void caches.open(VERSION).then((cache) => cache.put(request, copy));
          }
          return response;
        } catch {
          return (await caches.match(request)) || (await caches.match('./index.html')) || Response.error();
        }
      })(),
    );
    return;
  }

  // Static assets/icons: cache-first, then network, caching what comes back.
  if (url.pathname.includes('/assets/') || url.pathname.includes('/icons/')) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(VERSION);
        const hit = await cache.match(request);
        if (hit) return hit;
        const response = await fetch(request);
        if (response.ok) cache.put(request, response.clone());
        return response;
      })(),
    );
    return;
  }

  // Other same-origin GETs: cache-first fallback to network.
  event.respondWith(
    caches.match(request).then((hit) => {
      if (hit) return hit;
      return fetch(request).then((response) => {
        if (response.ok) {
          const copy = response.clone();
          void caches.open(VERSION).then((cache) => cache.put(request, copy));
        }
        return response;
      });
    }),
  );
});

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: 'CHIPS', body: event.data ? event.data.text() : '' };
  }

  const title = data.title || 'CHIPS';
  const icon = data.icon || './icon.svg';
  const badge = data.badge || './maskable.svg';
  const basic = {
    body: data.body || '',
    icon,
    badge,
    tag: data.tag,
    data: { url: data.url || './' },
  };

  const actions = Array.isArray(data.actions) ? data.actions : [];
  const rich = {
    ...basic,
    image: data.image,
    actions: actions.map((a) => ({ action: a.action, title: a.title })),
    vibrate: data.vibrate,
    timestamp: data.timestamp,
    renotify: !!(data.renotify && data.tag),
    data: {
      url: basic.data.url,
      actions: Object.fromEntries(actions.map((a) => [a.action, a.url || null])),
    },
  };

  event.waitUntil(
    self.registration
      .showNotification(title, rich)
      .catch(() => self.registration.showNotification(title, basic)),
  );
});

function clickTarget(data, action) {
  const byAction = action && data.actions ? data.actions[action] : undefined;
  if (byAction === null) return null;
  return new URL(byAction || data.url || './', self.registration.scope).href;
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = clickTarget(event.notification.data || {}, event.action);
  if (!target) return;

  event.waitUntil(
    (async () => {
      const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const w of wins) {
        if ('focus' in w) {
          await w.focus();
          if ('navigate' in w && w.url !== target) {
            try { await w.navigate(target); } catch { /* ignore */ }
          }
          return;
        }
      }
      if (self.clients.openWindow) await self.clients.openWindow(target);
    })(),
  );
});
