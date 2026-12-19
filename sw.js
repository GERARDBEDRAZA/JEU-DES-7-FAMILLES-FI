/* Service worker : le jeu reste disponible hors ligne une fois chargé.
   Le salon en ligne, lui, a besoin du réseau. Changer VERSION à chaque mise à jour. */
const VERSION = 'jeu7f-v14';
const CORE = ['./', 'index.html', 'app.js', 'engine.js', 'quiz.js', 'cards.js', 'config.js', 'manifest.json', 'icon-192.png', 'icon-512.png', 'img/cover.webp', 'lib/supabase.js', 'lib/qrcode.js', 'tournee.html', 'slogans.js'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(CORE)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.hostname.endsWith('supabase.co')) return;
  const isCode = url.origin === location.origin && /\.(html|js|json)$|\/$/.test(url.pathname);
  if (isCode) {
    // réseau d'abord pour le code (mises à jour), cache en secours
    e.respondWith(fetch(req).then(r => { const copy = r.clone(); caches.open(VERSION).then(c => c.put(req, copy)); return r; }).catch(() => caches.match(req)));
  } else {
    // cache d'abord pour les images, polices et bibliothèques
    e.respondWith(caches.match(req).then(hit => hit || fetch(req).then(r => {
      if (r.ok || r.type === 'opaque') { const copy = r.clone(); caches.open(VERSION).then(c => c.put(req, copy)); }
      return r;
    })));
  }
});
