// Repasse do Neon Auth com um fetch falso (imita o Better Auth) e um verificador falso. O verificador de
// verdade (jose + JWKS) só roda com ELM_DEPS_DIR apontando para um node_modules com `jose`, fora do repo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { generateKeyPairSync } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { applySetCookies, createJoseVerifier, createNeonAuth, decodeJar, encodeJar } from '../../api/_lib/neon-auth.js';
import { signJwt } from '../../api/_lib/jwt.js';
import { createMemoryStore } from '../../api/_lib/store.js';
import { setup } from './helpers.js';

const BASE = 'https://ep-x.neonauth.example/neondb/auth';
const ENV = {
  AUTH_MODE: 'neon', DATABASE_URL_APP: 'postgres://app_rw@db/neondb', NEON_AUTH_BASE_URL: BASE,
  NEON_AUTH_JWKS_URL: BASE + '/jwks', IP_HASH_SALT: 'sal-de-teste-0123456789',
};
const SESSION = '__Secure-neon-auth.session_token';

/** Neon Auth de mentira: código 123456, sessão em cookie, /token devolve "jwt:<user>". */
function fakeUpstream() {
  const calls = [];
  const sessions = new Map([['s1', { id: 'u_1', email: 'ana@example.com' }]]);
  const reply = (status, body, headers = {}) => {
    const h = new Headers({ 'content-type': 'application/json' });
    for (const [k, v] of Object.entries(headers)) for (const x of [].concat(v)) h.append(k, x);
    return new Response(body === undefined ? '' : JSON.stringify(body), { status, headers: h });
  };
  const cookieOf = headers => Object.fromEntries((headers.cookie || '').split(/;\s*/).filter(Boolean).map(c => c.split('=')));
  let down = false, nextStatus = null;
  async function fetch(url, init) {
    calls.push({ url, ...init });
    if (down) throw new TypeError('fetch failed');
    if (nextStatus) { const r = reply(...nextStatus); nextStatus = null; return r; }
    const path = url.slice(BASE.length);
    const user = sessions.get(cookieOf(init.headers)[SESSION]);
    const body = init.body ? JSON.parse(init.body) : {};
    switch (path) {
      case '/email-otp/send-verification-otp': return reply(200, { success: true });
      case '/sign-in/email-otp':
        if (body.otp !== '123456') return reply(400, { code: 'INVALID_OTP', message: 'Invalid OTP' });
        return reply(200, { token: 's1', user: { id: 'u_1', email: body.email, name: '' } }, {
          'set-cookie': [`${SESSION}=s1.assinatura; Path=/; HttpOnly; Secure; SameSite=None; Max-Age=604800`],
        });
      case '/get-session':
        return user ? reply(200, { session: { expiresAt: '2026-01-08T00:00:00.000Z', token: 's1' }, user }) : reply(200, null);
      case '/token': return user ? reply(200, { token: 'jwt:' + user.id }) : reply(401, { code: 'UNAUTHORIZED' });
      case '/sign-out': return reply(200, { success: true }, { 'set-cookie': `${SESSION}=; Max-Age=0; Path=/` });
      default: return reply(404, {});
    }
  }
  sessions.set('s1.assinatura', sessions.get('s1'));
  return { fetch, calls, setDown: v => { down = v; }, failNext: (...r) => { nextStatus = r; } };
}

const verify = async t => (t === 'jwt:u_1' ? { sub: 'u_1', email: 'ana@example.com', exp: 1767230100, iat: 1767229200 } : null);

async function world(over = {}) {
  const up = fakeUpstream();
  const auth = await createNeonAuth({ env: ENV, fetch: up.fetch, verify, ...over });
  const store = { ...createMemoryStore(), kind: 'neon' };
  return { up, auth, ...setup(ENV, { store, auth }) };
}

test('login por código repassado: nosso cookie guarda o do Neon Auth, o token dele nunca vai no corpo', async () => {
  const { call, up } = await world();
  const sent = await call('POST', '/api/auth/email-otp/send-verification-otp', {
    body: { email: 'Ana@Example.com', type: 'sign-in' }, headers: { 'x-real-ip': '200.1.2.3' },
  });
  assert.deepEqual([sent.status, sent.body], [200, { success: true }]);
  const first = up.calls[0];
  assert.equal(first.url, BASE + '/email-otp/send-verification-otp');
  assert.deepEqual(JSON.parse(first.body), { email: 'ana@example.com', type: 'sign-in' });
  assert.equal(first.headers.origin, 'http://localhost:3000');
  assert.equal(first.headers['x-forwarded-for'], '200.1.2.3');
  assert.equal(first.redirect, 'manual');

  const wrong = await call('POST', '/api/auth/sign-in/email-otp', { body: { email: 'ana@example.com', otp: '000000' } });
  assert.deepEqual([wrong.status, wrong.body.error.code], [400, 'invalid_otp']);
  const ok = await call('POST', '/api/auth/sign-in/email-otp', { body: { email: 'ana@example.com', otp: '123456' } });
  assert.deepEqual(ok.body, { user: { id: 'u_1', email: 'ana@example.com' } });
  const setCookie = ok.headers.get('set-cookie');
  assert.match(setCookie, /^elm_session=[\w-]+; HttpOnly; SameSite=Lax; Path=\/api; Max-Age=604800$/);
  assert.ok(!JSON.stringify(ok.body).includes('s1'));
  const cookie = setCookie.split(';')[0];
  assert.deepEqual(decodeJar(cookie.slice('elm_session='.length)), { [SESSION]: 's1.assinatura' });

  const session = await call('GET', '/api/auth/get-session', { headers: { cookie } });
  assert.deepEqual(session.body, { user: { id: 'u_1', email: 'ana@example.com' }, session: { expiresAt: '2026-01-08T00:00:00.000Z' } });
  assert.equal(up.calls.at(-1).headers.cookie, `${SESSION}=s1.assinatura`);

  const token = await call('GET', '/api/auth/token', { headers: { cookie } });
  assert.deepEqual(token.body, { token: 'jwt:u_1', expiresAt: new Date(1767230100 * 1000).toISOString() });
  assert.equal((await call('GET', '/api/items', { token: token.body.token })).status, 200);
  assert.equal((await call('GET', '/api/items', { token: 'jwt:outro' })).status, 401);

  const out = await call('POST', '/api/auth/sign-out', { body: {}, headers: { cookie } });
  assert.match(out.headers.get('set-cookie'), /Max-Age=0/);
  assert.equal(up.calls.at(-1).url, BASE + '/sign-out');
});

test('sessão vencida no Neon Auth apaga o nosso cookie; cookie adulterado não vai para lá', async () => {
  const { call, up } = await world();
  const stale = 'elm_session=' + encodeJar({ [SESSION]: 'velha' });
  const res = await call('GET', '/api/auth/get-session', { headers: { cookie: stale } });
  assert.equal(res.body, null);
  assert.match(res.headers.get('set-cookie'), /^elm_session=; .*Max-Age=0/);
  const tok = await call('GET', '/api/auth/token', { headers: { cookie: stale } });
  assert.equal(tok.status, 401);
  assert.match(tok.headers.get('set-cookie'), /Max-Age=0/);

  const before = up.calls.length;
  const junk = Buffer.from(JSON.stringify({ 'a\r\nb': 'x', ok: 'tem espaço', [SESSION]: 'v;x' })).toString('base64url');
  assert.equal((await call('GET', '/api/auth/get-session', { headers: { cookie: 'elm_session=' + junk } })).body, null);
  assert.equal(up.calls.length, before, 'nada aproveitável: nem chama o Neon Auth');
});

test('Neon Auth trocou o cookie: renovamos o nosso', async () => {
  const { call, up } = await world();
  const cookie = 'elm_session=' + encodeJar({ [SESSION]: 's1.assinatura' });
  up.failNext(200, { session: { expiresAt: null }, user: { id: 'u_1', email: 'a@b.co' } },
    { 'set-cookie': `${SESSION}=s2.nova; Path=/; Max-Age=604800` });
  const res = await call('GET', '/api/auth/get-session', { headers: { cookie } });
  const value = res.headers.get('set-cookie').split(';')[0].slice('elm_session='.length);
  assert.deepEqual(decodeJar(value), { [SESSION]: 's2.nova' });
});

test('erros do Neon Auth no formato daqui', async () => {
  const { call, up } = await world();
  const sign = () => call('POST', '/api/auth/sign-in/email-otp', { body: { email: 'a@b.co', otp: '1' } });
  for (const [status, body, headers, want, wantStatus] of [
    [400, { code: 'OTP_EXPIRED' }, {}, 'otp_expired', 400],
    [403, { code: 'TOO_MANY_ATTEMPTS' }, {}, 'too_many_attempts', 429],
    [429, { message: 'slow down' }, { 'x-retry-after': '17' }, 'rate_limited', 429],
    [400, { code: 'QUALQUER_OUTRO', message: 'detalhe interno' }, {}, 'invalid_otp', 400],
    [503, {}, {}, 'auth_upstream', 502],
  ]) {
    up.failNext(status, body, headers);
    const res = await sign();
    assert.deepEqual([res.status, res.body.error.code], [wantStatus, want], want);
    assert.ok(!JSON.stringify(res.body).includes('detalhe interno'));
    if (want === 'rate_limited') assert.equal(res.headers.get('retry-after'), '17');
  }
  up.setDown(true);
  const down = await call('POST', '/api/auth/email-otp/send-verification-otp', { body: { email: 'z@b.co', type: 'sign-in' } });
  assert.deepEqual([down.status, down.body.error.code], [502, 'auth_upstream']);
});

test('reenvio do código: um por e-mail a cada 30 s, contado aqui', async () => {
  const { call, up } = await world();
  const send = () => call('POST', '/api/auth/email-otp/send-verification-otp', { body: { email: 'c@b.co', type: 'sign-in' } });
  assert.equal((await send()).status, 200);
  const again = await send();
  assert.deepEqual([again.status, again.headers.get('retry-after')], [429, '30']);
  assert.equal(up.calls.length, 1);
});

test('apagar a conta encerra a sessão no Neon Auth; delete-user só com NEON_AUTH_DELETE_USER=1', async () => {
  for (const flag of [undefined, '1']) {
    const up = fakeUpstream();
    const auth = await createNeonAuth({ env: { ...ENV, NEON_AUTH_DELETE_USER: flag }, fetch: up.fetch, verify });
    const { call } = setup(ENV, { store: { ...createMemoryStore(), kind: 'neon' }, auth });
    const cookie = 'elm_session=' + encodeJar({ [SESSION]: 's1.assinatura' });
    const res = await call('DELETE', '/api/account', { token: 'jwt:u_1', body: { confirm: 'APAGAR' }, headers: { cookie } });
    assert.equal(res.status, 200);
    const paths = up.calls.map(c => c.url.slice(BASE.length));
    assert.deepEqual(paths, flag ? ['/get-session', '/delete-user', '/sign-out'] : ['/sign-out']);
  }
});

test('verificador que falha ou demora não libera ninguém', async () => {
  for (const bad of [async () => { throw new Error('jwks fora'); }, async () => undefined, async () => ({ sub: '' }), async () => ({})]) {
    const { call } = await world({ verify: bad });
    const res = await call('GET', '/api/items', { token: 'qualquer' });
    assert.ok([401, 500].includes(res.status), String(res.status));
    assert.ok(!res.body.items);
  }
});

test('Set-Cookie: grava, troca, apaga e ignora lixo', () => {
  const now = Date.UTC(2026, 0, 1);
  const jar = applySetCookies({ a: '1', b: '2' }, [
    'a=9; Path=/', 'b=; Max-Age=0', 'c=3; Expires=Wed, 01 Jan 2025 00:00:00 GMT', 'd=4; Max-Age=60', 'sem-igual', 'e=com espaço',
  ], now);
  assert.deepEqual(jar, { a: '9', d: '4' });
  const big = { x: 'a'.repeat(3000), [SESSION]: 'tok' };
  assert.deepEqual(decodeJar(encodeJar(big)), { [SESSION]: 'tok' });
});

const deps = process.env.ELM_DEPS_DIR;
test('jose de verdade: assinatura, emissor, algoritmo e validade pelo JWKS', { skip: !deps && 'sem ELM_DEPS_DIR' }, async () => {
  const jose = await import(pathToFileURL(createRequire(join(deps, 'noop.js')).resolve('jose')).href);
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const other = generateKeyPairSync('ed25519');
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'EdDSA', use: 'sig' };
  const server = createServer((req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ keys: [jwk] })); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  try {
    const url = `http://127.0.0.1:${server.address().port}/jwks`;
    const issuer = 'https://ep-x.neonauth.example';
    const v = await createJoseVerifier({ jwksUrl: url, issuer, jose });
    const iat = Math.floor(Date.now() / 1000);
    const claims = { sub: 'u_1', email: 'a@b.co', iss: issuer, aud: issuer, iat, exp: iat + 900 };
    assert.equal((await v(signJwt(claims, privateKey, 'k1'))).sub, 'u_1');
    for (const bad of [
      signJwt(claims, other.privateKey, 'k1'),
      signJwt({ ...claims, iss: 'https://outro' }, privateKey, 'k1'),
      signJwt({ ...claims, exp: iat - 60 }, privateKey, 'k1'),
      signJwt({ ...claims, sub: 'x'.repeat(129) }, privateKey, 'k1'),
      signJwt({ ...claims, sub: undefined }, privateKey, 'k1'),
      'lixo',
    ]) assert.equal(await v(bad), null);
    // JWKS fora do ar é erro de infraestrutura (502), não "faça login de novo"
    const down = await createJoseVerifier({ jwksUrl: 'http://127.0.0.1:9/jwks', issuer, jose });
    await assert.rejects(down(signJwt(claims, privateKey, 'k1')), { status: 502 });
  } finally {
    server.close();
  }
});
