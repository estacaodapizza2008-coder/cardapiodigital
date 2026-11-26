// ATENÇÃO: quando for publicar online, troque as duas linhas abaixo
// pelo endereço do seu backend hospedado (ex: https://sua-api.onrender.com)
const API_URL = 'https://cardapiodigital1.onrender.com/api';
// ATENÇÃO: o endereço do socket NÃO leva "/api" no final. No Socket.IO, o que
// vem depois do domínio é lido como "namespace" (um canal separado), e o
// servidor só tem o canal padrão - com "/api" a conexão é recusada com
// "Invalid namespace" e os pedidos novos nunca chegam em tempo real.
const SOCKET_URL = 'https://cardapiodigital1.onrender.com';

function getToken() {
    return localStorage.getItem('pizzaria_token');
}

// Escapa texto antes de inserir em innerHTML. Sem isso, um cliente poderia
// digitar algo como <script> no nome ou nas observações do pedido, e esse
// código rodaria na tela de quem está no admin/cozinha ao ver o pedido.
function escapeHtml(texto) {
    if (texto === null || texto === undefined) return '';
    return String(texto)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// Lê a data de validade que vem dentro do token (sem validar a assinatura -
// quem valida é o servidor). Serve só pra não abrir o painel com um login
// que já venceu. Se não conseguir ler, devolve false e deixa o servidor decidir.
function tokenExpirado(token) {
    try {
        const parte = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
        const payload = JSON.parse(atob(parte.padEnd(Math.ceil(parte.length / 4) * 4, '=')));
        return typeof payload.exp === 'number' && payload.exp * 1000 <= Date.now();
    } catch {
        return false;
    }
}

async function apiFetch(endpoint, options = {}) {
    const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
    const token = getToken();
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const resp = await fetch(`${API_URL}${endpoint}`, { ...options, headers });
    const data = await resp.json().catch(() => ({}));

    if (!resp.ok) {
        // Login vencido (o token dura 8 horas) ou invalidado: apaga o token e
        // avisa a tela (admin/cozinha definem aoExpirarSessao) pra pedir login
        // de novo, em vez de ficar mostrando erro em cada aba. A própria rota
        // de login fica de fora: lá o 401 significa "senha errada".
        if (resp.status === 401 && token && endpoint !== '/auth/login') {
            localStorage.removeItem('pizzaria_token');
            if (typeof aoExpirarSessao === 'function') aoExpirarSessao();
        }
        throw new Error(data.erro || data.mensagem || 'Erro na requisição');
    }
    return data;
}
