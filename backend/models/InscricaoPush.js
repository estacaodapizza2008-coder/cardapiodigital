const db = require('../config/db');

// Inscrições de notificação push: cada uma liga um aparelho (endpoint + chaves)
// a UM pedido. Ficam no banco (e não na memória) porque o servidor do Render
// dorme e reinicia - na memória elas se perderiam.
const InscricaoPush = {
    async salvar(pedidoId, { endpoint, p256dh, auth }) {
        // Limpa inscrições antigas (pedido de mais de 2 dias já acabou)
        await db.query('DELETE FROM inscricoes_push WHERE criado_em < (NOW() - INTERVAL 2 DAY)');
        await db.query(
            `INSERT INTO inscricoes_push (pedido_id, endpoint, p256dh, auth) VALUES (?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE pedido_id = VALUES(pedido_id), p256dh = VALUES(p256dh), auth = VALUES(auth)`,
            [pedidoId, endpoint, p256dh, auth]
        );
    },
    async contarPorPedido(pedidoId) {
        const [[{ total }]] = await db.query('SELECT COUNT(*) AS total FROM inscricoes_push WHERE pedido_id = ?', [pedidoId]);
        return Number(total);
    },
    async listarPorPedido(pedidoId) {
        const [rows] = await db.query('SELECT endpoint, p256dh, auth FROM inscricoes_push WHERE pedido_id = ?', [pedidoId]);
        return rows;
    },
    async removerEndpoint(endpoint) {
        await db.query('DELETE FROM inscricoes_push WHERE endpoint = ?', [endpoint]);
    },
    async removerPorPedido(pedidoId) {
        await db.query('DELETE FROM inscricoes_push WHERE pedido_id = ?', [pedidoId]);
    }
};
module.exports = InscricaoPush;
