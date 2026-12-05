const tokenAcompanhamento = require('../utils/tokenAcompanhamento');
const { notificarStatus } = require('./pushController');

function lerSabores(valor) {
  if (valor == null || valor === '') return null;
  if (typeof valor !== 'string') return valor; // já veio como objeto/array (coluna jsonb)
  try {
    return JSON.parse(valor);
  } catch {
    return [valor]; // texto solto, como "calabresa", vira lista com um sabor
  }
}
const Pedido = require('../models/Pedido');
const Produto = require('../models/Produto');
const Configuracao = require('../models/Configuracao');
const { PrecoPizza, FATIAS_VALIDAS } = require('../models/PrecoPizza');
const Cupom = require('../models/Cupom');
const Promocao = require('../models/Promocao');
const SecaoCardapio = require('../models/SecaoCardapio');
const validarCupom = require('../utils/validarCupom');
const { obterDiaOperacional } = require('../utils/diaOperacional');

// Limites de segurança do pedido. Ajuste aqui se a pizzaria precisar de mais.
// MAX_ITENS conta LINHAS do carrinho (ex: "2x Calabresa" é 1 linha).
const MAX_ITENS = 50;
const MAX_QUANTIDADE = 99;

// Chave de idempotência: um código aleatório que o cardápio gera por pedido.
// Se a mesma chave chegar duas vezes (duplo clique, reenvio depois de uma
// resposta lenta), o servidor devolve o pedido que já existe em vez de criar
// outro. Aceita só letras, números e hífen, de 16 a 64 caracteres.
const FORMATO_CHAVE = /^[A-Za-z0-9-]{16,64}$/;

// Validação estrutural básica do corpo do pedido (antes de calcular preços)
function validarEstrutura(body) {
    const erros = [];
    const { cliente_nome, tipo_entrega, forma_pagamento, itens } = body;

    // Checar o TIPO antes de usar .trim(): se alguém mandasse um número ou
    // objeto no lugar do nome, o .trim() dava erro fora do try/catch e
    // derrubava o servidor inteiro (qualquer pessoa na internet podia fazer isso).
    const texto = (v, max) => v === undefined || v === null || (typeof v === 'string' && v.length <= max);
    if (typeof cliente_nome !== 'string' || cliente_nome.trim().length < 2) erros.push('Nome do cliente é obrigatório.');
    else if (cliente_nome.length > 100) erros.push('Nome muito longo (máximo 100 letras).');
    if (!texto(body.telefone, 20)) erros.push('Telefone inválido.');
    if (!texto(body.endereco, 500)) erros.push('Endereço muito longo (máximo 500 letras).');
    if (!texto(body.observacoes, 500)) erros.push('Observações muito longas (máximo 500 letras).');
    if (body.cupom_codigo !== undefined && body.cupom_codigo !== null &&
        (typeof body.cupom_codigo !== 'string' || body.cupom_codigo.length > 40)) {
        erros.push('Código de cupom inválido.');
    }
    if (!['local', 'retirada', 'entrega'].includes(tipo_entrega)) erros.push('Tipo de entrega inválido.');
    if (!['pix', 'cartao', 'dinheiro'].includes(forma_pagamento)) erros.push('Forma de pagamento inválida.');
    if (tipo_entrega === 'entrega' && (!body.telefone || !body.endereco)) {
        erros.push('Telefone e endereço são obrigatórios para entrega.');
    }
    if (!Array.isArray(itens) || itens.length === 0) {
        erros.push('O pedido precisa ter ao menos um item.');
    } else if (itens.length > MAX_ITENS) {
        erros.push(`O pedido pode ter no máximo ${MAX_ITENS} itens diferentes. Divida em dois pedidos.`);
    } else {
        // Sem isso, dava pra mandar quantidade negativa (ou fracionada) e
        // derrubar o total do pedido.
        itens.forEach((item, i) => {
            if (!item || typeof item !== 'object' || Array.isArray(item)) {
                erros.push(`Item ${i + 1}: formato inválido.`);
                return;
            }
            const q = item.quantidade;
            if (q !== undefined && q !== null && (!Number.isInteger(q) || q < 1 || q > MAX_QUANTIDADE)) {
                erros.push(`Item ${i + 1}: quantidade inválida (de 1 a ${MAX_QUANTIDADE}).`);
            }
        });
    }

    if (body.chave_idempotencia !== undefined && body.chave_idempotencia !== null &&
        !FORMATO_CHAVE.test(String(body.chave_idempotencia))) {
        erros.push('Chave do pedido inválida.');
    }

    return erros;
}

// Calcula o preço de cada item NO SERVIDOR - nunca confiamos em preço/total
// enviado pelo cliente, senão qualquer pessoa poderia forjar um pedido de R$0,01.
//
// OTIMIZAÇÃO: em vez de consultar o banco várias vezes por item (uma consulta
// esperando a outra terminar), buscamos TODOS os produtos e TODOS os preços
// de uma vez só, no início, e depois só usamos esses dados já carregados em
// memória. Isso é importante porque o banco (TiDB Cloud) e o servidor (Render)
// ficam em datacenters diferentes - cada consulta extra soma um tempo de
// ida-e-volta pela rede, e isso deixava pedidos com vários itens bem lentos.
async function processarItens(itensRecebidos) {
    const erros = [];
    const itensProcessados = [];

    // 1) Descobre todos os IDs de produto envolvidos no pedido inteiro
    const todosOsIds = new Set();
    itensRecebidos.forEach(item => {
        if (item.tipo_item === 'pizza') {
            (item.sabor_ids || []).forEach(id => todosOsIds.add(id));
            if (item.borda_id) todosOsIds.add(item.borda_id);
        } else if (item.produto_id) {
            todosOsIds.add(item.produto_id);
        }
    });

    // 2) Busca tudo de uma vez: produtos por ID + tabela de preços inteira +
    // promoções envolvidas (se algum item referenciar uma)
    const [produtosEncontrados, precosPizza, promocoesEncontradas, secoes] = await Promise.all([
        Produto.buscarPorIds([...todosOsIds]),
        PrecoPizza.listarTodos(),
        Promocao.buscarPorIds([...new Set(itensRecebidos.filter(i => i.promocao_id).map(i => i.promocao_id))]),
        SecaoCardapio.listarTodas()
    ]);
    const produtosPorId = new Map(produtosEncontrados.map(p => [p.id, p]));
    const promocoesPorId = new Map(promocoesEncontradas.map(p => [p.id, p]));
    // Nome da seção NO MOMENTO do pedido, gravado como texto no item (não o
    // id) - assim o histórico continua legível mesmo que a seção seja
    // renomeada ou apagada depois.
    const nomeSecaoPorId = new Map(secoes.map(s => [s.id, s.nome]));
    const buscarPreco = (secao_id, fatias) => {
        const encontrado = precosPizza.find(p => p.secao_id === secao_id && Number(p.fatias) === Number(fatias));
        return encontrado ? Number(encontrado.preco) : null;
    };

    // 3) A partir daqui, tudo é processado em memória, sem novas consultas
    itensRecebidos.forEach((item, i) => {
        const prefixo = `Item ${i + 1}:`;

        if (item.tipo_item === 'pizza') {
            const { fatias, sabor_ids, borda_id } = item;

            if (!FATIAS_VALIDAS.includes(Number(fatias))) {
                return erros.push(`${prefixo} número de fatias inválido.`);
            }
            if (!Array.isArray(sabor_ids) || sabor_ids.length === 0 || sabor_ids.length > 3) {
                return erros.push(`${prefixo} escolha de 1 a 3 sabores.`);
            }

            // Os sabores agora podem vir de categorias diferentes (ex: 1 sabor
            // tradicional + 1 doce na mesma pizza) - não exigimos mais que
            // todos pertençam à mesma categoria enviada pelo cliente.
            const saboresValidos = sabor_ids
                .map(id => produtosPorId.get(id))
                .filter(s => s && s.tipo === 'sabor_pizza' && s.disponivel);
            if (saboresValidos.length !== sabor_ids.length) {
                return erros.push(`${prefixo} um ou mais sabores são inválidos ou não estão disponíveis.`);
            }

            let precoBorda = 0;
            let nomeBorda = null;
            if (borda_id) {
                const borda = produtosPorId.get(borda_id);
                if (!borda || borda.tipo !== 'borda' || !borda.disponivel) {
                    return erros.push(`${prefixo} borda inválida ou indisponível.`);
                }
                precoBorda = Number(borda.preco_base);
                nomeBorda = borda.nome;
            }

            // Pizza de promoção: preço fixo "de/por" definido pelo admin,
            // não usa a tabela de preços por categoria. Nunca confiamos no
            // preço enviado pelo cliente - o valor de verdade vem sempre da
            // promoção buscada agora no banco.
            if (item.promocao_id) {
                const promocao = promocoesPorId.get(Number(item.promocao_id));
                if (!promocao || !promocao.ativo) {
                    return erros.push(`${prefixo} promoção inválida ou não está mais disponível.`);
                }
                if (Number(fatias) !== Number(promocao.fatias)) {
                    return erros.push(`${prefixo} tamanho não corresponde ao da promoção.`);
                }
                const idsPermitidos = promocao.sabor_ids.map(Number);
                const todosPermitidos = sabor_ids.every(id => idsPermitidos.includes(Number(id)));
                if (!todosPermitidos) {
                    return erros.push(`${prefixo} sabor fora da lista permitida para essa promoção.`);
                }

                itensProcessados.push({
                    tipo_item: 'pizza',
                    pizza_categoria: null,
                    fatias: Number(fatias),
                    sabores: saboresValidos.map(s => s.nome),
                    borda: nomeBorda,
                    nome_item: promocao.nome,
                    quantidade: item.quantidade || 1,
                    preco_unitario: Number(promocao.preco_por) + precoBorda
                });
                return;
            }

            // Regra de cobrança pra combinação "mista": vale o preço da
            // seção mais cara entre as envolvidas na pizza. Nunca confiamos
            // na seção enviada pelo cliente - ela é sempre derivada aqui,
            // a partir da seção real de cada sabor (já validada no banco).
            const secoesEnvolvidas = [...new Set(saboresValidos.map(s => s.secao_id))];
            const precosPorSecao = secoesEnvolvidas.map(secao_id => ({
                secao_id,
                preco: buscarPreco(secao_id, Number(fatias))
            }));
            if (precosPorSecao.some(p => p.preco === null)) {
                return erros.push(`${prefixo} preço não configurado para essa seção/tamanho.`);
            }
            const secaoMaisCara = precosPorSecao.reduce((maior, atual) =>
                atual.preco > maior.preco ? atual : maior
            );

            itensProcessados.push({
                tipo_item: 'pizza',
                pizza_categoria: nomeSecaoPorId.get(secaoMaisCara.secao_id) || null,
                fatias: Number(fatias),
                sabores: saboresValidos.map(s => s.nome),
                borda: nomeBorda,
                quantidade: item.quantidade || 1,
                preco_unitario: secaoMaisCara.preco + precoBorda
            });

        } else if (item.tipo_item === 'bebida' || item.tipo_item === 'outros') {
            const produto = produtosPorId.get(item.produto_id);
            if (!produto || !produto.disponivel || !['bebida', 'outros'].includes(produto.tipo)) {
                return erros.push(`${prefixo} produto inválido ou indisponível.`);
            }

            itensProcessados.push({
                tipo_item: produto.tipo,
                nome_item: produto.nome,
                quantidade: item.quantidade || 1,
                preco_unitario: Number(produto.preco_base)
            });

        } else {
            erros.push(`${prefixo} tipo de item inválido.`);
        }
    });

    return { erros, itensProcessados };
}

// Lógica compartilhada entre o pedido do cliente e o pedido criado pelo admin
// Resposta de um pedido que já existe (mesma chave de idempotência enviada
// de novo): mesmo formato da resposta de criação, pro cardápio não perceber
// diferença e mostrar a tela de sucesso normalmente.
function respostaPedidoExistente(existente, mensagemSucesso) {
    return {
        status: 200,
        corpo: {
            mensagem: mensagemSucesso,
            pedidoId: existente.id,
            numeroPedidoDia: existente.numero_pedido_dia,
            total: Number(existente.total),
            taxa_entrega: Number(existente.taxa_entrega),
            desconto: Number(existente.desconto),
            token_acompanhamento: tokenAcompanhamento.gerar(existente.id),
            repetido: true
        }
    };
}

async function processarECriarPedido(req, mensagemSucesso) {
    const chave = req.body.chave_idempotencia || null;

    // Pedido repetido: se essa chave já criou um pedido, devolve ele e pronto
    // (sem recalcular nada, sem usar o cupom de novo, sem avisar a cozinha de novo).
    if (chave) {
        const existente = await Pedido.buscarPorChaveIdempotencia(chave);
        if (existente) return respostaPedidoExistente(existente, mensagemSucesso);
    }

    // Itens e configuração não dependem um do outro: buscamos juntos (uma
    // ida-e-volta ao banco em vez de duas, uma depois da outra).
    // A config é usada pra taxa de entrega e pra descobrir o dia operacional
    // (expediente) do pedido - ver backend/utils/diaOperacional.js.
    const [{ erros, itensProcessados }, config] = await Promise.all([
        processarItens(req.body.itens),
        Configuracao.obter()
    ]);
    if (erros.length > 0) {
        return { status: 400, corpo: { erro: erros.join(' '), detalhes: erros } };
    }

    const subtotal = itensProcessados.reduce((soma, item) => soma + item.preco_unitario * item.quantidade, 0);

    const diaOperacional = obterDiaOperacional(config);

    // Taxa de entrega: só se aplica quando o pedido é do tipo "entrega",
    // e o valor vem do que o admin configurou (nunca confiar em valor do cliente)
    let taxaEntrega = 0;
    if (req.body.tipo_entrega === 'entrega') {
        taxaEntrega = Number(config.taxa_entrega || 0);
    }

    // Cupom: revalidado aqui do zero (nunca confiamos no desconto que
    // vier do cliente) - se o código não existir mais ou tiver expirado
    // entre o momento em que o cliente aplicou e o de confirmar, o pedido
    // é recusado em vez de seguir sem desconto.
    let cupomAplicado = null;
    let desconto = 0;
    if (req.body.cupom_codigo) {
        const resultado = await validarCupom(req.body.cupom_codigo, subtotal);
        if (resultado.erro) {
            return { status: 400, corpo: { erro: `Cupom inválido: ${resultado.erro}` } };
        }
        cupomAplicado = resultado.cupom;
        desconto = resultado.desconto;
    }

    const total = subtotal + taxaEntrega - desconto;

    let pedidoCriado;
    try {
        pedidoCriado = await Pedido.criar({
            ...req.body,
            total,
            taxa_entrega: taxaEntrega,
            cupom_codigo: cupomAplicado ? cupomAplicado.codigo : null,
            desconto,
            itens: itensProcessados,
            dia_operacional: diaOperacional,
            chave_idempotencia: chave
        });
    } catch (err) {
        // Dois envios com a mesma chave chegaram ao mesmo tempo: o banco
        // deixa só um gravar (chave única) e o outro cai aqui. Devolvemos o
        // pedido que venceu, em vez de dar erro.
        if (err.code === 'ER_DUP_ENTRY' && chave) {
            const existente = await Pedido.buscarPorChaveIdempotencia(chave);
            if (existente) return respostaPedidoExistente(existente, mensagemSucesso);
        }
        throw err;
    }
    const { id: pedidoId, numero_pedido_dia: numeroPedidoDia } = pedidoCriado;

    if (cupomAplicado) {
        await Cupom.incrementarUso(cupomAplicado.id);
    }

    const io = req.app.get('io');
    // Só a equipe (admin/cozinha) recebe 'novoPedido'. Nunca io.emit solto: os
    // clientes também usam socket (avisos do próprio pedido) e não podem ver
    // pedidos dos outros.
    io.to('equipe').emit('novoPedido', {
        pedidoId,
        numeroPedidoDia,
        cliente_nome: req.body.cliente_nome,
        tipo_entrega: req.body.tipo_entrega,
        total
    });

    return { status: 201, corpo: { mensagem: mensagemSucesso, pedidoId, numeroPedidoDia, total, taxa_entrega: taxaEntrega, desconto, token_acompanhamento: tokenAcompanhamento.gerar(pedidoId) } };
}

exports.criarPedido = async (req, res) => {
    const errosEstrutura = validarEstrutura(req.body);
    if (errosEstrutura.length > 0) {
        // "erro" leva a mensagem real (o cardápio mostra esse texto ao cliente)
        return res.status(400).json({ erro: errosEstrutura.join(' '), detalhes: errosEstrutura });
    }

    try {
        const { status, corpo } = await processarECriarPedido(req, 'Pedido realizado com sucesso!');
        res.status(status).json(corpo);
    } catch (err) {
        console.error('Erro ao criar pedido:', err.message);
        res.status(500).json({ erro: 'Erro ao salvar o pedido.' });
    }
};

// Mesma lógica do pedido do cliente, mas usada pelo painel admin:
// não é bloqueada pelo horário de funcionamento, pois o atendente pode
// precisar lançar um pedido feito por telefone mesmo fora do horário
// "oficial" (ex: fechando exceção para um cliente).
exports.criarPedidoAdmin = async (req, res) => {
    const errosEstrutura = validarEstrutura(req.body);
    if (errosEstrutura.length > 0) {
        return res.status(400).json({ erro: errosEstrutura.join(' '), detalhes: errosEstrutura });
    }

    try {
        const { status, corpo } = await processarECriarPedido(req, 'Pedido criado com sucesso pelo painel!');
        res.status(status).json(corpo);
    } catch (err) {
        console.error('Erro ao criar pedido (admin):', err.message);
        res.status(500).json({ erro: 'Erro ao salvar o pedido.' });
    }
};

// Aba "Pedidos" do painel/cozinha: mostra só o expediente em curso. Reinicia
// sozinha a cada novo dia operacional - sem precisar de nenhum botão de
// "fechar o dia", é só uma questão de qual dia_operacional está em vigor
// agora (ver backend/utils/diaOperacional.js).
// Card "Acompanhar meu pedido": cliente informa nome + telefone (os dois
// juntos, não só o telefone) e recebe o status do pedido mais recente com
// esses dados. Só devolve o que o próprio cliente já sabe do pedido dele -
// nada de expor dados de outros pedidos.
// O que o cliente pode ver do próprio pedido (nada de dados de outros pedidos).
function dadosRastreio(pedido) {
    return {
        id: pedido.id,
        token_acompanhamento: tokenAcompanhamento.gerar(pedido.id),
        numero_pedido_dia: pedido.numero_pedido_dia,
        status: pedido.status,
        tipo_entrega: pedido.tipo_entrega,
        criado_em: pedido.criado_em,
        total: pedido.total,
        itens: pedido.itens.map(item => ({
            tipo_item: item.tipo_item,
            nome_item: item.nome_item,
            sabores: lerSabores(item.sabores),
            fatias: item.fatias,
            quantidade: item.quantidade
        }))
    };
}

exports.rastrearPedido = async (req, res) => {
    const digitos = String(req.query.telefone || '').replace(/\D/g, '');
    const nome = String(req.query.nome || '').trim();

    if (digitos.length < 10 || digitos.length > 11) {
        return res.status(400).json({ erro: 'Telefone inválido.' });
    }
    if (!nome) {
        return res.status(400).json({ erro: 'Informe o nome usado no pedido.' });
    }

    try {
        const pedido = await Pedido.buscarParaRastreio(digitos, nome);
        if (!pedido) {
            return res.status(404).json({ erro: 'Nenhum pedido encontrado com esse nome e telefone.' });
        }

        res.json(dadosRastreio(pedido));
        } catch (err) {
        console.error('Erro ao rastrear pedido:', err.message);
        res.status(500).json({ erro: 'Erro ao buscar o pedido.' });
    }
};

// Polling da tela "Acompanhar meu pedido": só o status atual, pelo id que o
// próprio cliente recebeu na busca por nome+telefone.
exports.statusPublico = async (req, res) => {
    try {
        const status = await Pedido.buscarStatusPublico(req.params.id);
        if (status === null) return res.status(404).json({ erro: 'Pedido não encontrado.' });
        res.json({ status });
    } catch (err) {
        res.status(500).json({ erro: 'Erro ao buscar status do pedido.' });
    }
};

exports.listarPedidos = async (req, res) => {
    try {
        const config = await Configuracao.obter();
        const diaOperacional = obterDiaOperacional(config);
        const pedidos = await Pedido.listarPorDiaOperacional(diaOperacional);
        res.json(pedidos);
    } catch (err) {
        res.status(500).json({ erro: 'Erro ao buscar pedidos.' });
    }
};

// Histórico: lista os dias com movimento (mais recente primeiro), com
// contagem de pedidos e total faturado de cada um - usado pra montar o
// seletor de dias na aba "Histórico" do admin.
exports.listarDiasHistorico = async (req, res) => {
    try {
        const dias = await Pedido.listarDiasComPedidos();
        res.json(dias);
    } catch (err) {
        res.status(500).json({ erro: 'Erro ao buscar histórico de dias.' });
    }
};

// Histórico: pedidos completos de um dia operacional específico (formato
// YYYY-MM-DD), pra quando o admin abre um dia no seletor.
exports.listarPedidosPorDia = async (req, res) => {
    const { dia } = req.params;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dia)) {
        return res.status(400).json({ erro: 'Data inválida. Use o formato AAAA-MM-DD.' });
    }

    try {
        const pedidos = await Pedido.listarPorDiaOperacional(dia);
        res.json(pedidos);
    } catch (err) {
        res.status(500).json({ erro: 'Erro ao buscar pedidos do dia.' });
    }
};

exports.buscarPedido = async (req, res) => {
    try {
        const pedido = await Pedido.buscarPorId(req.params.id);
        if (!pedido) return res.status(404).json({ erro: 'Pedido não encontrado.' });
        res.json(pedido);
    } catch (err) {
        res.status(500).json({ erro: 'Erro ao buscar pedido.' });
    }
};

exports.atualizarStatus = async (req, res) => {
    try {
        await Pedido.atualizarStatus(req.params.id, req.body.status);

        const io = req.app.get('io');
        // Equipe: painel e cozinha atualizam. Cliente: só a sala do próprio pedido.
        io.to('equipe').emit('statusAtualizado', { pedidoId: req.params.id, status: req.body.status });
        io.to(`pedido:${Number(req.params.id)}`).emit('statusPedido', { status: req.body.status });
        // Notificação push: chega no celular do cliente mesmo com o site fechado
        notificarStatus(Number(req.params.id), req.body.status);

        res.json({ mensagem: 'Status atualizado com sucesso.' });
    } catch (err) {
        res.status(400).json({ erro: err.message });
    }
};

exports.reimprimir = async (req, res) => {
    try {
        const pedido = await Pedido.buscarPorId(req.params.id);
        if (!pedido) return res.status(404).json({ erro: 'Pedido não encontrado.' });

        await Pedido.incrementarImpressao(req.params.id);

        // A geração real da impressão fica no módulo /printer (ESC/POS)
        res.json({ mensagem: 'Comanda enviada para reimpressão.', pedido });
    } catch (err) {
        res.status(500).json({ erro: 'Erro ao reimprimir comanda.' });
    }
};

exports.excluirPedido = async (req, res) => {
    try {
        await Pedido.excluir(req.params.id);
        res.json({ mensagem: 'Pedido excluído com sucesso.' });
    } catch (err) {
        res.status(500).json({ erro: 'Erro ao excluir pedido.' });
    }
};

// Usado pelo agente de IA do painel (controllers/agenteController.js), só
// depois que o dono confirmou o pedido na tela. Passa pelas MESMAS validações
// e pelo MESMO cálculo de preço do pedido normal - o agente nunca define preço.
exports.criarPedidoPeloAgente = async (reqLike) => {
    const erros = validarEstrutura(reqLike.body);
    if (erros.length > 0) return { status: 400, corpo: { erro: erros.join(' ') } };
    return processarECriarPedido(reqLike, 'Pedido criado pelo agente (confirmado no painel)!');
};

// Prévia (sem gravar nada) usada pelo agente para mostrar o total correto na
// tela de confirmação: roda a mesma validação e o mesmo cálculo do pedido real.
exports.calcularPreviaPedido = async (pedido) => {
    const erros = validarEstrutura(pedido);
    if (erros.length > 0) return { erro: erros.join(' ') };
    const [{ erros: errosItens, itensProcessados }, config] = await Promise.all([processarItens(pedido.itens), Configuracao.obter()]);
    if (errosItens.length > 0) return { erro: errosItens.join(' ') };
    const taxa = pedido.tipo_entrega === 'entrega' ? Number(config.taxa_entrega || 0) : 0;
    const subtotal = itensProcessados.reduce((s, i) => s + i.preco_unitario * i.quantidade, 0);
    return {
        total: subtotal + taxa,
        taxa,
        itens: itensProcessados.map(i => ({
            quantidade: i.quantidade,
            preco_unitario: i.preco_unitario,
            descricao: i.tipo_item === 'pizza'
                ? `Pizza ${i.fatias} fatias (${i.sabores.join(' + ')})${i.borda ? ', borda ' + i.borda : ''}`
                : i.nome_item
        }))
    };
};

// Reabre o acompanhamento do pedido que o cliente acabou de fazer, usando a
// chave de acompanhamento (header X-Acompanhamento) em vez de nome+telefone.
exports.acompanharPedido = async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || tokenAcompanhamento.verificar(req.get('x-acompanhamento')) !== id) {
        return res.status(401).json({ erro: 'Acompanhamento expirado. Busque seu pedido pelo nome e telefone.' });
    }
    try {
        const pedido = await Pedido.buscarPorId(id);
        if (!pedido) return res.status(404).json({ erro: 'Pedido não encontrado.' });
        res.json(dadosRastreio(pedido));
    } catch (err) {
        console.error('Erro ao acompanhar pedido:', err.message);
        res.status(500).json({ erro: 'Erro ao buscar o pedido.' });
    }
};
