const jwt = require('jsonwebtoken');
const { ALGORITMO_JWT } = require('../middleware/autenticacao');
const tokenAcompanhamento = require('../utils/tokenAcompanhamento');

// Quem pode abrir conexão de socket:
//  - Equipe (admin/cozinha): token de login do painel. Entra na sala "equipe"
//    e recebe 'novoPedido' e 'statusAtualizado'.
//  - Cliente: chave de acompanhamento entregue ao fazer o pedido. Entra só na
//    sala do próprio pedido ("pedido:<id>") e recebe só 'statusPedido' dele.
// Sem um dos dois tokens a conexão é recusada. Os eventos são sempre enviados
// por sala (io.to(...)), nunca para todos, então um cliente jamais vê dados
// de outros pedidos.
function configurarSocket(io) {
    io.use((socket, next) => {
        const token = socket.handshake.auth?.token;
        if (!token) return next(new Error('Token não fornecido.'));

        try {
            socket.usuario = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ALGORITMO_JWT });
            socket.join('equipe');
            return next();
        } catch (err) { /* não é login da equipe: tenta como cliente */ }

        const pedidoId = tokenAcompanhamento.verificar(token);
        if (pedidoId) {
            socket.pedidoId = pedidoId;
            socket.join(`pedido:${pedidoId}`);
            return next();
        }
        next(new Error('Token inválido ou expirado.'));
    });

    io.on('connection', (socket) => {
        if (socket.pedidoId) console.log('Cliente acompanhando pedido', socket.pedidoId);
        else console.log('Cliente conectado ao socket:', socket.id, '-', socket.usuario?.nome);

        socket.on('disconnect', () => {
            if (!socket.pedidoId) console.log('Cliente desconectado:', socket.id);
        });
    });
}

module.exports = configurarSocket;
