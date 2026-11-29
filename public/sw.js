/*
 * Service worker theremAin: офлайн-режим (FR-10).
 *
 * Версия кеша меняется при каждом деплое: старый кеш удаляется в activate, а
 * навигация идёт network-first — то есть свежая страница доезжает всегда,
 * даже если service worker остался прежним.
 *
 * Кэш-стратегии по типу запроса:
 *   - навигация (документ) — network-first: деплой обязан доезжать до
 *     пользователей сразу; при отсутствии сети отдаём закешированную
 *     оболочку;
 *   - /assets/ — cache-first: имена файлов с хешем, содержимое равно имени,
 *     поэтому закешированный файл всегда «правильный»;
 *   - прочие same-origin GET (wasm, модель, манифест) — cache-first после
 *     первого захода: они никогда не меняются.
 *
 * Аудио и видео в сеть не ходят никогда — не из кеша, не из сети (FR-10).
 */

const CACHE = 'theremain-v2';
const SHELL = ['/', '/manifest.webmanifest', '/icon.svg'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  const isNavigation = request.mode === 'navigate';
  const isHashedAsset = url.pathname.startsWith('/assets/');

  if (isNavigation) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(request, copy));
          return response;
        })
        .catch(() => caches.match(request).then((cached) => cached ?? caches.match('/'))),
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached !== undefined) return cached;
      const fetched = fetch(request).then((response) => {
        if (response.ok || isHashedAsset) {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(request, copy));
        }
        return response;
      });
      return fetched;
    }),
  );
});
