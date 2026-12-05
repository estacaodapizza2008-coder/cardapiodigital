// Web Push (notificação que chega com o site FECHADO), sem biblioteca externa:
// só o módulo "crypto" do Node. Implementa:
//  - RFC 8291: criptografia da mensagem (aes128gcm) com a chave do aparelho;
//  - RFC 8292: identificação do servidor (VAPID, JWT ES256).
// Validado contra o vetor de teste oficial do RFC 8291 (ver teste_webpush.js).
const crypto = require('crypto');

const b64u = {
    enc: (buf) => Buffer.from(buf).toString('base64url'),
    dec: (txt) => Buffer.from(String(txt), 'base64url')
};

// Só enviamos para os serviços de push oficiais dos navegadores. Sem isto, um
// visitante poderia cadastrar um endereço qualquer e usar o servidor para
// fazer requisições a ele (SSRF).
const HOSPEDEIROS_PERMITIDOS = [
    /^fcm\.googleapis\.com$/,                     // Chrome, Edge, Opera, Samsung (Android e desktop)
    /^android\.googleapis\.com$/,
    /(^|\.)push\.services\.mozilla\.com$/,        // Firefox
    /(^|\.)push\.apple\.com$/,                    // Safari (iPhone/Mac)
    /(^|\.)notify\.windows\.com$/                 // Edge antigo/Windows
];

function endpointPermitido(endpoint) {
    try {
        const u = new URL(endpoint);
        return u.protocol === 'https:' && !u.port && HOSPEDEIROS_PERMITIDOS.some(r => r.test(u.hostname));
    } catch { return false; }
}

function configurado() {
    return !!(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY);
}

function assunto() {
    const s = process.env.VAPID_SUBJECT || '';
    return /^(mailto:|https:\/\/)/.test(s) ? s : 'mailto:contato@exemplo.com';
}

// ---------- RFC 8291 ----------
// opcoes.asPrivate / opcoes.salt existem só para o teste com o vetor oficial.
function criptografar(payload, uaPublicB64u, authB64u, opcoes = {}) {
    const uaPublic = b64u.dec(uaPublicB64u);
    const authSecret = b64u.dec(authB64u);
    if (uaPublic.length !== 65 || uaPublic[0] !== 4 || authSecret.length !== 16) throw new Error('Chaves do aparelho inválidas.');

    const ecdh = crypto.createECDH('prime256v1');
    if (opcoes.asPrivate) ecdh.setPrivateKey(b64u.dec(opcoes.asPrivate)); else ecdh.generateKeys();
    const asPublic = ecdh.getPublicKey(); // 65 bytes
    const segredo = ecdh.computeSecret(uaPublic);
    const salt = opcoes.salt ? b64u.dec(opcoes.salt) : crypto.randomBytes(16);

    const infoChave = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]);
    const ikm = Buffer.from(crypto.hkdfSync('sha256', segredo, authSecret, infoChave, 32));
    const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
    const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));

    const claro = Buffer.concat([Buffer.from(payload), Buffer.from([2])]); // 0x02 = último (e único) registro
    if (claro.length > 4096 - 17) throw new Error('Mensagem grande demais.');
    const cifra = crypto.createCipheriv('aes-128-gcm', cek, nonce);
    const cifrado = Buffer.concat([cifra.update(claro), cifra.final(), cifra.getAuthTag()]);

    const cabecalho = Buffer.alloc(21);
    salt.copy(cabecalho, 0);
    cabecalho.writeUInt32BE(4096, 16);
    cabecalho[20] = asPublic.length;
    return Buffer.concat([cabecalho, asPublic, cifrado]);
}

// ---------- RFC 8292 (VAPID) ----------
function chavePrivadaVapid() {
    const d = process.env.VAPID_PRIVATE_KEY;
    const pub = b64u.dec(process.env.VAPID_PUBLIC_KEY);
    return crypto.createPrivateKey({
        key: { kty: 'EC', crv: 'P-256', d, x: b64u.enc(pub.subarray(1, 33)), y: b64u.enc(pub.subarray(33, 65)) },
        format: 'jwk'
    });
}

function cabecalhoVapid(endpoint) {
    const aud = new URL(endpoint).origin;
    const cab = b64u.enc(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
    const corpo = b64u.enc(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: assunto() }));
    const assinatura = crypto.sign('sha256', Buffer.from(`${cab}.${corpo}`), { key: chavePrivadaVapid(), dsaEncoding: 'ieee-p1363' });
    return `vapid t=${cab}.${corpo}.${b64u.enc(assinatura)}, k=${process.env.VAPID_PUBLIC_KEY}`;
}

// Envia uma mensagem. Devolve { ok, expirou }: expirou=true quando o aparelho
// cancelou/limpou a inscrição (404/410) e ela deve ser apagada do banco.
async function enviar(inscricao, objeto, { fetchImpl = fetch, topico } = {}) {
    if (!configurado() || !endpointPermitido(inscricao.endpoint)) return { ok: false, expirou: false };
    const corpo = criptografar(JSON.stringify(objeto), inscricao.p256dh, inscricao.auth);
    const headers = {
        Authorization: cabecalhoVapid(inscricao.endpoint),
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        TTL: '3600',        // se o celular estiver desligado, a mensagem espera até 1 hora
        Urgency: 'high'
    };
    if (topico) headers.Topic = String(topico).slice(0, 32);
    const resp = await fetchImpl(inscricao.endpoint, { method: 'POST', headers, body: corpo, signal: AbortSignal.timeout(10000) });
    if (resp.status === 404 || resp.status === 410) return { ok: false, expirou: true };
    if (resp.status < 200 || resp.status >= 300) {
        console.error('Web Push: serviço respondeu', resp.status);
        return { ok: false, expirou: false };
    }
    return { ok: true, expirou: false };
}

module.exports = { criptografar, enviar, endpointPermitido, configurado, cabecalhoVapid, b64u };
