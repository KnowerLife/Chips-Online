/*
 * Service worker СОТКИ (PWA). Статика сборки (assets/ — имена с хэшем) — из кэша, страница —
 * из сети с запасным вариантом из кэша (открывается и при плохой связи). API и WebSocket не трогаем.
 * Пуши: показываем уведомление, по нажатию — открываем или фокусируем игру на нужном экране.
 */
// Имя подменяется при сборке (vite.config.ts) — у каждого релиза свой кэш, старый удаляется в activate.
const CACHE = 'sotki-8f4b23989d';

self.addEventListener('install', () => {
  // Новая версия ждёт, пока игрок не нажмёт «Обновить» (сообщение skip-waiting), — матч не оборвётся.
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'skip-waiting') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // *.html (документы /legal/, статьи для поисковиков) — отдельные страницы: не кэшируем их вместо оболочки игры (index.html).
  if (url.origin !== self.location.origin || url.pathname.includes('/api/') || url.pathname.includes('/legal/') || (url.pathname.endsWith('.html') && !url.pathname.endsWith('/index.html'))) return;
  if (req.mode === 'navigate') {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE);
        try {
          const fresh = await fetch(req);
          // Ошибку (502 при выкладке) не кэшируем — иначе офлайн откроется она, а не игра.
          if (fresh.ok) cache.put('index.html', fresh.clone());
          return fresh;
        } catch {
          return (await cache.match('index.html')) || Response.error();
        }
      })(),
    );
    return;
  }
  if (url.pathname.includes('/assets/') || url.pathname.includes('/icons/')) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE);
        const hit = await cache.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok) cache.put(req, res.clone());
        return res;
      })(),
    );
  }
});

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: 'СОТКИ', body: event.data ? event.data.text() : '' };
  }
  const title = data.title || 'СОТКИ';
  const basic = { body: data.body || '', icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', tag: data.tag, data: { url: data.url || './' } };
  // Оформление по типу пуша (сервер: push/style.ts). Нет полей — уведомление как раньше. iOS показывает
  // только заголовок, текст и иконку приложения, остальное ОС пропускает.
  const actions = Array.isArray(data.actions) ? data.actions : [];
  const rich = {
    ...basic,
    icon: data.icon || basic.icon,
    badge: data.badge || basic.badge,
    image: data.image,
    actions: actions.map((a) => ({ action: a.action, title: a.title })),
    vibrate: data.vibrate,
    timestamp: data.timestamp,
    // renotify без tag — TypeError.
    renotify: !!(data.renotify && data.tag),
    data: { url: basic.data.url, actions: Object.fromEntries(actions.map((a) => [a.action, a.url || null])) },
  };
  // Браузер не принял какое-то поле — показываем простое уведомление, а не ничего.
  event.waitUntil(self.registration.showNotification(title, rich).catch(() => self.registration.showNotification(title, basic)));
});

/**
 * Куда открыть игру по нажатию: кнопка («Принять», «Играть») — её экран с ?do=…, кнопка без адреса
 * («Позже») — никуда (null), само уведомление или нет кнопок (старый пуш, iOS) — data.url.
 */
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
          if ('navigate' in w && w.url !== target) await w.navigate(target).catch(() => {});
          return;
        }
      }
      await self.clients.openWindow(target);
    })(),
  );
});
