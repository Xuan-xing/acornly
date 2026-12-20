const CACHE_PREFIX = 'pet-quadrant-shell:';
const cacheName = CACHE_PREFIX + self.registration.scope + 'v28';
const shell = [
  './', './index.html', './styles.css', './app.webmanifest',
  './assets/pet.svg', './assets/icon-192.png', './assets/icon-512.png',
  './assets/fonts/ibm-plex-sans-latin-400-normal.woff2',
  './assets/fonts/ibm-plex-sans-latin-500-normal.woff2',
  './assets/fonts/ibm-plex-sans-latin-600-normal.woff2',
  './assets/fonts/ibm-plex-sans-latin-700-normal.woff2',
  './src/app.js', './src/ai.js', './src/domain.js', './src/repository.js',
  './src/i18n.js', './src/photo.js', './src/avatar.js', './src/calendar.js',
  './src/icons.js', './src/quick-parse.js', './src/scene.js', './src/sync-engine.js', './src/sync-client.js',
];

self.addEventListener('install', event => {
  const files = shell.map(url => new Request(new URL(url, self.registration.scope), { cache: 'reload' }));
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(files)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  const scopePrefix = CACHE_PREFIX + self.registration.scope;
  event.waitUntil(caches.keys().then(keys => Promise.all(
    keys.filter(key => key.startsWith(scopePrefix) && key !== cacheName).map(key => caches.delete(key)),
  )).then(() => self.clients.claim()));
});

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET' || !request.url.startsWith(self.registration.scope)) return;
  const url = new URL(request.url);
  if (url.pathname.includes('/api/')) return;
  if (request.mode === 'navigate') {
    const entry = new URL('./', self.registration.scope);
    if (url.pathname !== entry.pathname && url.pathname !== entry.pathname + 'index.html') return;
    event.respondWith(caches.open(cacheName).then(cache => cache.match('./index.html')).then(cached => cached || fetch(request)));
    return;
  }
  event.respondWith(caches.open(cacheName).then(cache => cache.match(request)).then(cached => cached || fetch(request)));
});
