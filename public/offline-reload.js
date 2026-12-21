// A failed top-level reload replaces Neo with a browser error page. A 204
// cancels the navigation, keeping the existing document and its reconnect
// monitor alive. Never cache the boot document (it can contain credentials).
self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (self.navigator.onLine || request.mode !== 'navigate' ||
      request.destination !== 'document' || request.method !== 'GET' ||
      request.cache !== 'no-cache' || new URL(request.url).pathname !== '/') return;

  // Loopback may still work while the OS reports offline. Preserve every
  // HTTP response, including refusals from the server's navigation guard.
  event.respondWith(fetch(request).catch(() => new Response(null, { status: 204 })));
});
