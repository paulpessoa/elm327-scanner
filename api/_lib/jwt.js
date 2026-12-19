// JWT EdDSA só com node:crypto, para o stub e os testes rodarem sem npm install.
// Contra o Neon Auth real a verificação passa a ser pelo JWKS (jose).
import { sign, verify } from 'node:crypto';

const enc = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const dec = s => JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));
const SKEW_S = 30;

export function signJwt(payload, privateKey, kid) {
  const data = enc({ alg: 'EdDSA', typ: 'JWT', kid }) + '.' + enc(payload);
  return data + '.' + sign(null, Buffer.from(data), privateKey).toString('base64url');
}

/**
 * @param {string} token
 * @param {{keys: Map<string, import('node:crypto').KeyObject>, issuer: string, audience: string, now: number}} opts now em ms
 * @returns {object|null} payload, ou null se qualquer checagem falhar
 */
export function verifyJwt(token, { keys, issuer, audience, now }) {
  try {
    const [h, p, s, extra] = token.split('.');
    if (!h || !p || !s || extra !== undefined) return null;
    const header = dec(h);
    const key = keys.get(header.kid);
    if (header.alg !== 'EdDSA' || !key) return null;
    if (!verify(null, Buffer.from(h + '.' + p), key, Buffer.from(s, 'base64url'))) return null;
    const c = dec(p), t = now / 1000;
    if (c.iss !== issuer || c.aud !== audience) return null;
    if (typeof c.exp !== 'number' || c.exp + SKEW_S <= t) return null;
    if (typeof c.iat !== 'number' || c.iat - SKEW_S > t) return null;
    if (typeof c.sub !== 'string' || !c.sub) return null;
    return c;
  } catch {
    return null;
  }
}
