/*
 * Service worker do Relevo. A lista de ficheiros e a versão são postas aqui
 * pela compilação (ver vite.config.ts).
 *
 * Só serve pedidos desta origem. As ROMs nunca passam por aqui: são lidas do
 * dispositivo pela página, sem pedidos de rede.
 */
const VERSION = '__VERSION__';
const FILES = __FILES__;
const CACHE = `relevo-${VERSION}`;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(FILES.map((file) => new Request(file, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith('relevo-') && key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

function isolated(response) {
  if (response.status === 0) return response;
  const headers = new Headers(response.headers);
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
  headers.set('Cross-Origin-Resource-Policy', 'same-origin');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

/** O mesmo pedido, sem aceitar cópias do browser: uma página de há minutos pede ficheiros que já não existem. */
function uncached(request) {
  try {
    return new Request(request, { cache: 'no-cache' });
  } catch {
    return request;
  }
}

async function page(request) {
  // a página vem da rede, para as versões novas chegarem; sem rede (ou com ela muito lenta), da cópia
  const cached = caches.match('./', { cacheName: CACHE });
  try {
    const slow = new Promise((_, reject) => setTimeout(() => reject(new Error('lento')), 4000));
    const fresh = await Promise.race([fetch(uncached(request)), slow]);
    if (fresh.ok) return isolated(fresh);
    throw new Error(String(fresh.status));
  } catch (error) {
    const copy = await cached;
    if (copy) return isolated(copy);
    throw error;
  }
}

async function asset(request) {
  const copy = await caches.match(request, { cacheName: CACHE, ignoreSearch: true });
  return isolated(copy ?? (await fetch(request)));
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(request.mode === 'navigate' ? page(request) : asset(request));
});
