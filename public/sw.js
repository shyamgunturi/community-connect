/* Community Connect service worker: makes the site installable and keeps working with no signal.
 * - Pages, styles and scripts: network first (so updates show straight away), with the saved copy as a fallback offline.
 * - API calls are never cached here: personal data stays out of the cache. Tickets for offline use are saved by
 *   the tickets page itself and removed when you log out.
 * - With no connection and no saved copy, pages fall back to offline.html, which links to My tickets.
 */
'use strict';
const VERSION = 'cc-v12-1';
const SHELL = [
  '/', '/index.html', '/event.html', '/community.html', '/tickets.html', '/offline.html', '/me.html', '/my-community.html', '/going.html',
  '/styles.css', '/detail-pages.css', '/v5.css', '/v7.css', '/v8.css',
  '/js/common.js', '/js/qr.js', '/js/extras.js', '/js/v7.js', '/js/roles.js', '/js/me-page.js', '/js/my-community-page.js', '/js/going-page.js', '/js/detail-shared.js', '/js/tickets-page.js',
  '/js/app.js', '/js/charts.js', '/js/event-page.js', '/js/community-page.js',
  '/images/community-fallback.svg', '/manifest.webmanifest',
  '/icons/icon-192.png', '/icons/icon-512.png', '/icons/favicon-32.png'
];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(VERSION);
    // Add one by one so a single missing file never stops the app from installing.
    await Promise.all(SHELL.map(url => cache.add(new Request(url, { cache: 'reload' })).catch(() => {})));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k.startsWith('cc-') && k !== VERSION).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;          // photos and map tiles: browser default
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/uploads/')) return; // always live
  if (url.pathname === '/sw.js') return;

  event.respondWith((async () => {
    const cache = await caches.open(VERSION);
    try {
      const fresh = await fetch(req);
      if (fresh.ok && fresh.type === 'basic') cache.put(req.mode === 'navigate' ? url.pathname : req, fresh.clone()).catch(() => {});
      return fresh;
    } catch {
      const saved = await cache.match(req.mode === 'navigate' ? url.pathname : req, { ignoreSearch: true })
        || (url.pathname === '/' ? await cache.match('/index.html') : null);
      if (saved) return saved;
      if (req.mode === 'navigate') return (await cache.match('/offline.html')) || new Response('You are offline.', { status: 503, headers: { 'Content-Type': 'text/plain' } });
      return new Response('', { status: 504 });
    }
  })());
});

self.addEventListener('message', event => {
  if (event.data === 'skip-waiting') self.skipWaiting();
});
