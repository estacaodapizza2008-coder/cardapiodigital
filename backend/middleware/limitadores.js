const rateLimit = require('express-rate-limit');

// Login: no máximo 10 tentativas por IP a cada 15 minutos. Sem isso, alguém
// podia tentar milhares de senhas por segundo contra /api/auth/login (força
// bruta) - o bcrypt até deixa isso lento, mas não impede um script de ficar
// tentando indefinidamente.
const limitarLogin = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    message: { erro: 'Muitas tentativas de login. Tente novamente em alguns minutos.' }
});

// Criação de pedido (rota pública, sem login): limita quantos pedidos o
// mesmo IP consegue disparar, pra evitar spam de comandas falsas lotando a
// cozinha ou o banco.
const limitarCriacaoPedido = rateLimit({
    windowMs: 5 * 60 * 1000,
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: { erro: 'Muitos pedidos enviados em pouco tempo. Aguarde alguns minutos.' }
});

// Limite geral, mais frouxo, pra toda a API - uma última barreira contra
// scraping/DoS básico sem atrapalhar o uso normal do cliente/admin/cozinha.
const limitarGeral = rateLimit({
    windowMs: 60 * 1000,
    max: 300,
    standardHeaders: true,
    legacyHeaders: false,
    message: { erro: 'Muitas requisições. Aguarde um instante.' }
});

// Busca de dados salvos do cliente por telefone (rota pública, sem login):
// devolve nome e endereço de quem já fez pedido com aquele número. Como
// isso expõe nome+endereço pra quem souber/adivinhar um telefone, o limite
// é bem mais apertado que os outros - dificulta tentar vários números em
// sequência pra "catalogar" clientes.
const limitarBuscaCliente = rateLimit({
    windowMs: 10 * 60 * 1000,
    max: 15,
    standardHeaders: true,
    legacyHeaders: false,
    message: { erro: 'Muitas consultas em pouco tempo. Aguarde alguns minutos.' }
});

// Consulta de status por id (rota pública, usada pra atualizar a tela
// "Acompanhar meu pedido" sozinha, sem precisar recarregar). Só devolve o
// status (pendente/preparo/saiu_entrega/entregue) - nenhum dado pessoal -
// então o limite pode ser bem mais folgado que o de buscar nome+telefone,
// mesmo sendo consultado várias vezes durante o preparo do pedido.
const limitarStatusPedido = rateLimit({
    windowMs: 10 * 60 * 1000,
    max: 60,
    standardHeaders: true,
    legacyHeaders: false,
    message: { erro: 'Muitas consultas em pouco tempo. Aguarde alguns minutos.' }
});

// Validação de cupom (rota pública): sem limite próprio, dava pra ficar
// testando códigos até acertar um. Conta SÓ as tentativas que falham
// (skipSuccessfulRequests), então o cliente que usa um cupom válido nunca
// gasta esse limite - só quem fica chutando códigos.
const limitarValidacaoCupom = rateLimit({
    windowMs: 10 * 60 * 1000,
    max: 20,
    skipSuccessfulRequests: true,
    standardHeaders: true,
    legacyHeaders: false,
    message: { erro: 'Muitas tentativas de cupom. Aguarde alguns minutos.' }
});

// Cadastro de usuário: raríssimo no dia a dia, então o limite é bem baixo.
// Protege o código de instalação (SETUP_TOKEN) contra tentativa de adivinhar.
const limitarCadastro = rateLimit({
    windowMs: 60 * 60 * 1000,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    message: { erro: 'Muitas tentativas de cadastro. Tente novamente mais tarde.' }
});

// Agente de IA do painel: cada mensagem gasta cota da chave do Gemini.
const limitarAgente = rateLimit({
    windowMs: 60 * 1000,
    max: 12,
    standardHeaders: true,
    legacyHeaders: false,
    message: { erro: 'Muitas mensagens para o agente em pouco tempo. Aguarde um minuto.' }
});

module.exports = { limitarAgente, limitarLogin, limitarCriacaoPedido, limitarGeral, limitarBuscaCliente, limitarStatusPedido, limitarValidacaoCupom, limitarCadastro };
