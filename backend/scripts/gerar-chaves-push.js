// Gera o par de chaves VAPID (identidade do seu servidor para notificações push).
// Rode UMA vez no seu computador:   node scripts/gerar-chaves-push.js
// Depois cadastre os dois valores no Render (Environment). A chave PRIVADA é
// secreta: não coloque no GitHub nem mande para ninguém.
const crypto = require('crypto');
const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const jwk = privateKey.export({ format: 'jwk' });
const pub = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]);
console.log('\nVAPID_PUBLIC_KEY=' + pub.toString('base64url'));
console.log('VAPID_PRIVATE_KEY=' + jwk.d);
console.log('VAPID_SUBJECT=mailto:SEU-EMAIL@exemplo.com   (troque pelo e-mail da pizzaria)\n');
