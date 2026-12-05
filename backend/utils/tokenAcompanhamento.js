// "Chave de acompanhamento" do pedido: entregue ao cliente quando ele faz o
// pedido, serve pra ele (e só ele) receber os avisos de status em tempo real
// e consultar o próprio pedido.
//
// É assinada com uma chave DERIVADA do JWT_SECRET, diferente da do login do
// painel. Assim, um token de cliente nunca é aceito como login de admin/cozinha
// (nem o contrário), mesmo sendo ambos JWT.
const crypto = require('crypto');
const jwt = require('jsonwebtoken');

const VALIDADE = '12h';

function chave() {
    return crypto.createHmac('sha256', String(process.env.JWT_SECRET)).update('acompanhamento-de-pedido').digest('hex');
}

function gerar(pedidoId) {
    return jwt.sign({ pid: Number(pedidoId) }, chave(), { algorithm: 'HS256', expiresIn: VALIDADE });
}

// Devolve o id do pedido ao qual o token dá acesso, ou null se inválido/vencido.
function verificar(token) {
    if (typeof token !== 'string' || token.length > 600) return null;
    try {
        const { pid } = jwt.verify(token, chave(), { algorithms: ['HS256'] });
        return Number.isInteger(pid) ? pid : null;
    } catch {
        return null;
    }
}

module.exports = { gerar, verificar };
