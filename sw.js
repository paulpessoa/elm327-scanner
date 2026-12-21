// Service worker: deixa o app abrir sem internet (na garagem) e entrega as notificações de alerta.
// Rede primeiro para pegar sempre a versão nova; o cache só entra quando não há conexão.
const CACHE = 'elm327-v16';
const FILES = ['./', 'index.html', 'app.css', 'manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png',
  'js/core.js', 'js/config.js', 'js/engine.js', 'js/gauges.js', 'js/dash.js', 'js/alerts.js', 'js/lambda.js',
  'js/outside.js', 'js/explain.js', 'js/gps.js', 'js/cars.js', 'js/trips.js', 'js/health.js', 'js/maint.js', 'js/settings.js', 'js/demo.js', 'js/motion.js', 'js/rec.js', 'js/inspect.js', 'js/nav.js', 'js/main.js', 'js/cloud.js', 'js/share.js', 'js/account.js', 'js/live.js', 'js/agent.js', 'js/byok.js', 'js/mechanic.js', 'termos.html', 'js/guide.js', 'vendor/driver/driver.js.iife.js', 'vendor/driver/driver.css', 'share.html'];

self.addEventListener('install', e => {
  // 'reload' ignora o cache HTTP (max-age do servidor): sem isso a versão nova guarda arquivos velhos.
  // O ?v=N das páginas é o mesmo número do CACHE (ver CONTRIBUTING).
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  // API: sessão e dados do usuário nunca vão para o cache (e sem rede não devolvem o index.html)
  if (url.pathname.startsWith('/api/')) return;
  e.respondWith(
    fetch(e.request).then(r => {
      if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
      return r;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('index.html')))
  );
});
// Tocar na notificação volta para o app
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    for (const c of list) if ('focus' in c) return c.focus();
    return self.clients.openWindow('./');
  }));
});
