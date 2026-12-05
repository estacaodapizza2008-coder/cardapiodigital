// Service worker do cardápio. Serve só para receber as notificações push do
// pedido (inclusive com o site fechado). Não guarda nada em cache.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
    let dados = {};
    try { dados = event.data ? event.data.json() : {}; } catch { /* mensagem sem JSON */ }
    const titulo = dados.titulo || 'Estação da Pizza';
    event.waitUntil(self.registration.showNotification(titulo, {
        body: dados.corpo || 'Seu pedido mudou de etapa.',
        icon: '../imagens/icone-192.png',
        badge: '../imagens/icone-192.png',
        tag: 'pedido-' + (dados.pedidoId || ''),   // um aviso novo substitui o anterior do mesmo pedido
        renotify: true,
        vibrate: [200, 100, 200]
    }));
});

self.addEventListener('notificationclick', (event) => {
    event.notification.close();
    event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(lista => {
        if (lista.length) return lista[0].focus();
        return self.clients.openWindow('./index.html');
    }));
});
