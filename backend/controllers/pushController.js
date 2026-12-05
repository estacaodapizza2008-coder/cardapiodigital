// Notificações push do pedido: chegam no celular do cliente MESMO com o site
// fechado. O cliente autoriza no próprio aparelho; a inscrição vale só para o
// pedido dele (chave de acompanhamento) e é apagada quando o pedido termina.
const InscricaoPush = require('../models/InscricaoPush');
const Pedido = require('../models/Pedido');
const webPush = require('../utils/webPush');
const tokenAcompanhamento = require('../utils/tokenAcompanhamento');

const MAX_INSCRICOES_POR_PEDIDO = 3; // ex.: celular + computador

const MENSAGENS = (retirada) => ({
    pendente: { titulo: 'Pedido recebido', corpo: 'Recebemos seu pedido!' },
    preparo: { titulo: 'Em preparo', corpo: 'Seu pedido está sendo preparado!' },
    saiu_entrega: retirada
        ? { titulo: 'Pronto para retirar', corpo: 'Seu pedido está pronto. Pode vir buscar!' }
        : { titulo: 'Saiu para entrega', corpo: 'Seu pedido saiu para entrega!' },
    entregue: { titulo: retirada ? 'Retirado' : 'Entregue', corpo: 'Bom apetite! Obrigado pela preferência.' }
});

exports.chavePublica = (req, res) => {
    if (!webPush.configurado()) return res.status(503).json({ erro: 'Avisos no celular ainda não estão ativados nesta loja.' });
    res.json({ chave: process.env.VAPID_PUBLIC_KEY });
};

const BASE64URL = /^[A-Za-z0-9_-]+$/;

exports.inscrever = async (req, res) => {
    if (!webPush.configurado()) return res.status(503).json({ erro: 'Avisos no celular ainda não estão ativados nesta loja.' });
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || tokenAcompanhamento.verificar(req.get('x-acompanhamento')) !== id) {
        return res.status(401).json({ erro: 'Acompanhamento expirado. Busque seu pedido pelo nome e telefone.' });
    }
    const { endpoint, keys } = req.body || {};
    const p256dh = keys && keys.p256dh, auth = keys && keys.auth;
    if (typeof endpoint !== 'string' || endpoint.length > 512 || !webPush.endpointPermitido(endpoint)
        || typeof p256dh !== 'string' || typeof auth !== 'string'
        || !BASE64URL.test(p256dh) || !BASE64URL.test(auth)
        || webPush.b64u.dec(p256dh).length !== 65 || webPush.b64u.dec(auth).length !== 16) {
        return res.status(400).json({ erro: 'Inscrição inválida.' });
    }
    try {
        if (await InscricaoPush.contarPorPedido(id) >= MAX_INSCRICOES_POR_PEDIDO) {
            return res.status(429).json({ erro: 'Já existem avisos ativados para este pedido em outros aparelhos.' });
        }
        await InscricaoPush.salvar(id, { endpoint, p256dh, auth });
        res.status(201).json({ mensagem: 'Avisos ativados.' });
    } catch (err) {
        console.error('Erro ao salvar inscrição push:', err.message);
        res.status(500).json({ erro: 'Não foi possível ativar os avisos.' });
    }
};

// Chamada pelo painel quando a etapa muda. Não bloqueia a resposta do painel:
// erros aqui só vão para o log.
exports.notificarStatus = async (pedidoId, status) => {
    try {
        if (!webPush.configurado()) return;
        const inscricoes = await InscricaoPush.listarPorPedido(pedidoId);
        if (inscricoes.length === 0) return;
        const pedido = await Pedido.buscarPorId(pedidoId);
        if (!pedido) return;
        const msg = MENSAGENS(pedido.tipo_entrega === 'retirada')[status];
        if (!msg) return;
        const numero = String(pedido.numero_pedido_dia).padStart(4, '0');
        const dados = { titulo: `Pedido #${numero}: ${msg.titulo}`, corpo: msg.corpo, pedidoId: Number(pedidoId), status };
        await Promise.all(inscricoes.map(async (i) => {
            try {
                const r = await webPush.enviar(i, dados, { topico: `p${pedidoId}` });
                if (r.expirou) await InscricaoPush.removerEndpoint(i.endpoint);
            } catch (err) {
                console.error('Web Push: falha ao enviar -', err.message);
            }
        }));
        if (status === 'entregue') await InscricaoPush.removerPorPedido(pedidoId);
    } catch (err) {
        console.error('Web Push: erro ao notificar -', err.message);
    }
};
