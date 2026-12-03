/* Service worker do Bilhar Brilhante.
   Sem cache de páginas: o app sempre busca a versão mais nova na rede,
   para que os operadores nunca fiquem com uma versão antiga.
   Ele existe para o navegador oferecer a instalação no celular. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
  event.respondWith(fetch(event.request));
});
