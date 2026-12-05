// Service worker mínimo: serve só para o celular poder mostrar a notificação
// do pedido (no Android o navegador exige isso). Não guarda nada em cache.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('notificationclick', (e) => {
    e.notification.close();
    e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(lista => {
        if (lista.length) return lista[0].focus();
        return self.clients.openWindow('./');
    }));
});
