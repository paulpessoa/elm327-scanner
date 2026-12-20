import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { signJwt, verifyJwt } from '../../api/_lib/jwt.js';
import { setup } from './helpers.js';

const SEND = '/api/auth/email-otp/send-verification-otp';
const SIGN = '/api/auth/sign-in/email-otp';

test('código por e-mail cria sessão em cookie httpOnly e emite JWT', async () => {
  const { call, login } = setup();
  const { token, cookie, user } = await login();
  assert.equal(user.email, 'ana@example.com');
  assert.equal(token.split('.').length, 3);
  assert.equal((await call('GET', '/api/auth/get-session', { headers: { cookie } })).body.user.id, user.id);
  const out = await call('POST', '/api/auth/sign-out', { body: {}, headers: { cookie } });
  assert.match(out.headers.get('set-cookie'), /HttpOnly; SameSite=Lax; Path=\/api; Max-Age=0/);
  assert.equal((await call('GET', '/api/auth/token', { headers: { cookie } })).status, 401);
  assert.equal((await call('GET', '/api/auth/get-session', { headers: { cookie } })).body, null);
});

test('código errado, tentativas, validade e intervalo de reenvio', async () => {
  const { call, clock } = setup();
  const email = 'b@example.com';
  const send = () => call('POST', SEND, { body: { email, type: 'sign-in' } });
  const sign = otp => call('POST', SIGN, { body: { email, otp } });

  assert.equal((await sign('000000')).body.error.code, 'invalid_otp');   // sem pedir antes
  assert.equal((await send()).status, 200);
  const early = await send();
  assert.equal(early.status, 429);
  assert.equal(early.headers.get('retry-after'), '30');
  for (let i = 0; i < 5; i++) assert.equal((await sign('111111')).status, 400);
  assert.equal((await sign('000000')).body.error.code, 'too_many_attempts');
  clock.advance(31);
  await send();
  clock.advance(601);
  assert.equal((await sign('000000')).body.error.code, 'otp_expired');
});

test('e-mail inválido, content-type e origem de fora são recusados', async () => {
  const { call } = setup();
  const body = { email: 'x@y.co', type: 'sign-in' };
  assert.equal((await call('POST', SEND, { body: { email: 'x', type: 'sign-in' } })).status, 400);
  assert.equal((await call('POST', SEND, { body, headers: { 'content-type': 'text/plain' } })).status, 415);
  assert.equal((await call('POST', SEND, { body, headers: { origin: 'https://evil.example' } })).status, 403);
  assert.equal((await call('POST', SEND, { body, headers: { origin: 'http://localhost:3000' } })).status, 200);
});

test('JWT vence em 15 minutos e o cookie emite outro', async () => {
  const { call, login, clock } = setup();
  const { token, cookie } = await login();
  clock.advance(15 * 60 + 31);
  assert.equal((await call('GET', '/api/items', { token })).status, 401);
  const fresh = (await call('GET', '/api/auth/token', { headers: { cookie } })).body.token;
  assert.equal((await call('GET', '/api/items', { token: fresh })).status, 200);
});

test('verifyJwt recusa token adulterado, outra chave, outro alg e sem sub', () => {
  const a = generateKeyPairSync('ed25519'), b = generateKeyPairSync('ed25519');
  const now = Date.now(), iat = Math.floor(now / 1000);
  const claims = { sub: 'u1', iss: 'i', aud: 'a', iat, exp: iat + 60 };
  const opts = { keys: new Map([['k', a.publicKey]]), issuer: 'i', audience: 'a', now };
  const good = signJwt(claims, a.privateKey, 'k');
  const [h, p, s] = good.split('.');
  const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');

  assert.equal(verifyJwt(good, opts).sub, 'u1');
  for (const bad of [
    `${h}.${b64({ ...claims, sub: 'u2' })}.${s}`,
    `${b64({ alg: 'none', kid: 'k' })}.${p}.`,
    `${b64({ alg: 'HS256', kid: 'k' })}.${p}.${s}`,
    signJwt(claims, b.privateKey, 'k'),
    signJwt(claims, a.privateKey, 'outro'),
    signJwt({ ...claims, sub: '' }, a.privateKey, 'k'),
    signJwt({ ...claims, iss: 'x' }, a.privateKey, 'k'),
    signJwt({ ...claims, aud: 'x' }, a.privateKey, 'k'),
    signJwt({ ...claims, exp: iat - 31 }, a.privateKey, 'k'),
    signJwt({ ...claims, iat: iat + 120 }, a.privateKey, 'k'),
    'lixo',
  ]) assert.equal(verifyJwt(bad, opts), null, bad);
});
