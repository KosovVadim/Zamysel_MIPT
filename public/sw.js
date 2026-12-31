// Only static assets can be served offline. Never store sessions, invitations or API data.
const assets = [
  '/',
  '/app.js',
  '/theme.js',
  '/themes.css',
  '/infobot.html',
  '/infobot.css',
  '/infobot.js',
  '/welcome.js',
  '/invite-motion.js',
  '/welcome.css',
  '/ui.js',
  '/art.js',
  '/nodes.js',
  '/runs.js',
  '/jira.js',
  '/knowledge.js',
  '/knowledge.css',
  '/app.css',
  '/mobile.css',
  '/fleet.css',
  '/mulish-1.woff2',
  '/mulish-2.woff2',
  '/mark.svg',
];
self.addEventListener('install', (event) => event.waitUntil(caches.open('shell-v1').then((c) => c.addAll(assets))));
self.addEventListener('fetch', (event) => {
  const req = event.request,
    url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || url.search || !assets.includes(url.pathname)) return;
  event.respondWith(fetch(req).catch(() => caches.match(req)));
});
