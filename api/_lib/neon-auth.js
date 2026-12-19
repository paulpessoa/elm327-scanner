// Login real: repasse ao Neon Auth (Managed Better Auth, código por e-mail) a partir de uma Function comum,
// sem o SDK do Next. O navegador só fala com /api/auth/*; aqui chamamos NEON_AUTH_BASE_URL no servidor e
// guardamos os cookies de sessão do Neon Auth dentro do nosso cookie (httpOnly, da nossa origem).
// As rotas de dados validam o JWT (EdDSA, 15 min) pelo JWKS com `jose`, carregado com import() dinâmico.
import { ApiError } from './http.js';

const TIMEOUT_MS = 8000;
const MAX_COOKIE = 3500;                 // o nosso cookie inteiro tem de caber nos ~4 KB do navegador
const NAME = /^[\w.!#$%&'*+^`|~-]{1,128}$/;
const VALUE = /^[\x21\x23-\x2B\x2D-\x3A\x3C-\x5B\x5D-\x7E]{0,3000}$/;   // RFC 6265, sem ; , espaço, aspas e \

const upstreamDown = () => new ApiError(502, 'auth_upstream', 'O login está fora do ar. Tente de novo em instantes.');

/** Verificador de JWT pelo JWKS do Neon Auth. Erro de rede no JWKS vira 502 (tentar de novo), não 401. */
export async function createJoseVerifier({ jwksUrl, issuer, audience, jose }) {
  jose ??= await import('jose');
  const jwks = jose.createRemoteJWKSet(new URL(jwksUrl), { timeoutDuration: 5000, cooldownDuration: 30_000, cacheMaxAge: 600_000 });
  const UNAVAILABLE = new Set(['ERR_JWKS_TIMEOUT', 'ERR_JWKS_INVALID', 'ERR_JOSE_GENERIC']);
  return async function verify(token) {
    try {
      const { payload } = await jose.jwtVerify(token, jwks, {
        issuer, audience: audience || undefined, algorithms: ['EdDSA'], clockTolerance: 30, requiredClaims: ['sub', 'exp', 'iat'],
      });
      return typeof payload.sub === 'string' && payload.sub.length >= 1 && payload.sub.length <= 128 ? payload : null;
    } catch (e) {
      if (UNAVAILABLE.has(e?.code) || !String(e?.code || '').startsWith('ERR_J')) throw upstreamDown();
      return null;
    }
  };
}

/* ---- cookies do Neon Auth guardados no nosso ---- */
export function decodeJar(value) {
  if (!value || value.length > MAX_COOKIE) return {};
  try {
    const obj = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
    return Object.fromEntries(Object.entries(obj).filter(([k, v]) => NAME.test(k) && typeof v === 'string' && VALUE.test(v)));
  } catch { return {}; }
}

export function encodeJar(jar) {
  const pack = j => (Object.keys(j).length ? Buffer.from(JSON.stringify(j)).toString('base64url') : '');
  let out = pack(jar);
  // Grande demais (cache de sessão, por exemplo): fica só o token de sessão
  if (out.length > MAX_COOKIE) out = pack(Object.fromEntries(Object.entries(jar).filter(([k]) => /session_token$/.test(k))));
  return out.length > MAX_COOKIE ? '' : out;
}

/** Aplica os Set-Cookie da resposta do Neon Auth: grava, troca ou apaga (Max-Age<=0 ou Expires no passado). */
export function applySetCookies(jar, setCookies, now = Date.now()) {
  const next = { ...jar };
  for (const line of setCookies) {
    const [pair, ...attrs] = line.split(';');
    const eq = pair.indexOf('=');
    if (eq < 1) continue;
    const name = pair.slice(0, eq).trim(), value = pair.slice(eq + 1).trim();
    if (!NAME.test(name) || !VALUE.test(value)) continue;
    let gone = value === '';
    for (const a of attrs) {
      const [k, v = ''] = a.split('=');
      const key = k.trim().toLowerCase();
      if (key === 'max-age' && Number(v) <= 0) gone = true;
      if (key === 'expires' && Date.parse(v) <= now) gone = true;
    }
    if (gone) delete next[name]; else next[name] = value;
  }
  return next;
}

const cookieHeader = jar => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
const publicUser = u => (u && typeof u.id === 'string' ? { id: u.id, email: typeof u.email === 'string' ? u.email : null } : null);

/** Erro do Neon Auth (Better Auth) -> erro da API. Nada do corpo de lá é repassado. */
function mapUpstream(res, data, { signIn = false } = {}) {
  if (res.status >= 500) return upstreamDown();
  const code = typeof data?.code === 'string' ? data.code.toUpperCase() : '';
  if (res.status === 429) {
    const wait = Number(res.headers.get('x-retry-after') ?? res.headers.get('retry-after'));
    return new ApiError(429, 'rate_limited', 'Muitos pedidos. Espere um pouco.',
      { 'Retry-After': String(Number.isFinite(wait) && wait > 0 ? Math.ceil(wait) : 60) });
  }
  if (code === 'OTP_EXPIRED') return new ApiError(400, 'otp_expired', 'O código venceu. Peça outro.');
  if (code === 'TOO_MANY_ATTEMPTS') return new ApiError(429, 'too_many_attempts', 'Muitas tentativas. Peça outro código.');
  if (code === 'INVALID_EMAIL') return new ApiError(400, 'invalid_email', 'E-mail inválido.');
  if (signIn) return new ApiError(400, 'invalid_otp', 'Código inválido.');
  return new ApiError(400, 'invalid_request', 'Não foi possível pedir o código.');
}

/**
 * @param {{env: object, fetch?: typeof fetch, verify?: (token: string) => Promise<object|null>, now?: () => number}} opts
 *   `fetch` e `verify` são injetáveis para os testes; sem `verify`, usa o JWKS (NEON_AUTH_JWKS_URL) com `jose`.
 */
export async function createNeonAuth({ env, fetch: doFetch = globalThis.fetch, verify, now = Date.now } = {}) {
  const base = String(env.NEON_AUTH_BASE_URL).replace(/\/+$/, '');
  const issuer = env.NEON_AUTH_ISSUER || new URL(base).origin;
  verify ??= await createJoseVerifier({ jwksUrl: env.NEON_AUTH_JWKS_URL, issuer, audience: env.NEON_AUTH_AUDIENCE });
  const deleteUpstream = env.NEON_AUTH_DELETE_USER === '1';

  async function call(method, path, { body, jar = {}, meta }) {
    const headers = { accept: 'application/json' };
    // O Neon Auth confere a origem (trusted domains) e limita por IP: mandamos os nossos, não os da Vercel
    if (meta?.origin) headers.origin = meta.origin;
    if (meta?.ip && meta.ip !== 'unknown') headers['x-forwarded-for'] = meta.ip;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const cookie = cookieHeader(jar);
    if (cookie) headers.cookie = cookie;
    let res;
    try {
      res = await doFetch(base + path, {
        method, headers, body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw upstreamDown();
    }
    let data = null;
    try { data = await res.json(); } catch { /* corpo vazio ou não-JSON */ }
    const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    return { res, data, setCookies };
  }

  /** Renova o nosso cookie se o Neon Auth trocou ou apagou o dele. */
  function track(meta, jar, setCookies) {
    if (!setCookies.length) return jar;
    const next = applySetCookies(jar, setCookies, now());
    meta.renew = encodeJar(next);
    return next;
  }

  return {
    kind: 'neon',
    verify,

    async sendOtp(email, meta) {
      const { res, data } = await call('POST', '/email-otp/send-verification-otp', { body: { email, type: 'sign-in' }, meta });
      if (!res.ok) throw mapUpstream(res, data);
    },

    async signIn(email, otp, meta) {
      const { res, data, setCookies } = await call('POST', '/sign-in/email-otp', { body: { email, otp }, meta });
      if (!res.ok) throw mapUpstream(res, data, { signIn: true });
      const token = encodeJar(applySetCookies({}, setCookies, now()));
      const user = publicUser(data?.user);
      if (!token || !user) throw upstreamDown();   // sem cookie de sessão não há como seguir logado
      return { token, user };
    },

    async session(value, meta) {
      const jar = decodeJar(value);
      if (!Object.keys(jar).length) {
        if (value) meta.renew = '';
        return null;
      }
      const { res, data, setCookies } = await call('GET', '/get-session', { jar, meta });
      if (res.status >= 500) throw upstreamDown();
      track(meta, jar, setCookies);
      const user = res.ok ? publicUser(data?.user) : null;
      if (!user) {
        meta.renew = '';
        return null;
      }
      return { user, session: { expiresAt: data.session?.expiresAt ? new Date(data.session.expiresAt).toISOString() : null } };
    },

    async jwt(value, meta) {
      const jar = decodeJar(value);
      if (!Object.keys(jar).length) {
        if (value) meta.renew = '';
        return null;
      }
      const { res, data, setCookies } = await call('GET', '/token', { jar, meta });
      if (res.status >= 500) throw upstreamDown();
      track(meta, jar, setCookies);
      if (!res.ok || typeof data?.token !== 'string') {
        if (res.status === 401 || res.status === 403) meta.renew = '';
        return null;
      }
      // Confere aqui o que as rotas vão conferir: se falhar, a configuração (issuer, JWKS) está errada
      const claims = await verify(data.token);
      if (!claims) throw upstreamDown();
      return { token: data.token, expiresAt: new Date(claims.exp * 1000).toISOString() };
    },

    async signOut(value, meta) {
      const jar = decodeJar(value);
      if (!Object.keys(jar).length) return;
      try { await call('POST', '/sign-out', { body: {}, jar, meta }); } catch { /* o nosso cookie some de qualquer jeito */ }
    },

    /**
     * Os dados já foram apagados pelo store. O usuário no Neon Auth só é apagado com NEON_AUTH_DELETE_USER=1,
     * depois de conferir na Fase 0 que o Managed Auth aceita `POST /delete-user` (docs/fase0.md). Sempre encerra a sessão.
     */
    async deleteUser(userId, value, meta) {
      const jar = decodeJar(value);
      if (!Object.keys(jar).length) return;
      if (deleteUpstream) {
        try {
          // Só apaga se a sessão do cookie for do mesmo usuário do JWT que autorizou apagar os dados
          const who = await call('GET', '/get-session', { jar, meta });
          if (publicUser(who.data?.user)?.id !== userId) throw new Error('session mismatch');
          const { res } = await call('POST', '/delete-user', { body: {}, jar, meta });
          if (!res.ok) console.error('auth: delete-user', res.status);
        } catch { console.error('auth: delete-user skipped'); }
      }
      await this.signOut(value, meta);
    },
  };
}
