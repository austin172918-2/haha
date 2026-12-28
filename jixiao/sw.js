/* 第一次打開就整包存進手機，之後沒有網路也打得開。有網路的時候在背後檢查有沒有新版，下次打開就是新的 */
const V = 'jxmt-f772578cb4', L = ['./', 'manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(V).then(c => c.addAll(L.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(n => n.startsWith('jxmt-') && n !== V).map(n => caches.delete(n)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  const nav = e.request.mode === 'navigate';
  e.respondWith(caches.open(V).then(c => c.match(nav ? './' : e.request, { ignoreSearch: true }).then(r => r || fetch(e.request))));
});
