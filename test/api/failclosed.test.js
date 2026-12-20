import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.js';

const OFF = [
  ['sem AUTH_MODE', {}],
  ['AUTH_MODE diferente de stub', { AUTH_MODE: 'STUB' }],
  ['produção', { AUTH_MODE: 'stub', VERCEL_ENV: 'production', VERCEL: '1' }],
  ['preview', { AUTH_MODE: 'stub', VERCEL_ENV: 'preview', VERCEL: '1' }],
  ['Vercel sem VERCEL_ENV', { AUTH_MODE: 'stub', VERCEL: '1' }],
  ['NODE_ENV=production', { AUTH_MODE: 'stub', NODE_ENV: 'production' }],
  ['Lambda', { AUTH_MODE: 'stub', AWS_LAMBDA_FUNCTION_NAME: 'x' }],
  ['banco configurado', { AUTH_MODE: 'stub', DATABASE_URL: 'postgres://x' }],
];

for (const [name, env] of OFF) {
  test('stub desligado: ' + name, async () => {
    const { call } = setup(env);
    const health = await call('GET', '/api/health');
    assert.equal(health.status, 503);
    assert.deepEqual(health.body, { ok: false, auth: 'off', store: 'none' });
    for (const [method, path, opts] of [
      ['POST', '/api/auth/email-otp/send-verification-otp', { body: { email: 'a@b.co', type: 'sign-in' } }],
      ['POST', '/api/auth/sign-in/email-otp', { body: { email: 'a@b.co', otp: '000000' } }],
      ['GET', '/api/items', {}],
      ['POST', '/api/share/open', { body: { token: 'x' } }],
    ]) {
      const res = await call(method, path, opts);
      assert.equal(res.status, 503);
      assert.equal(res.body.error.code, 'auth_unavailable');
      assert.equal(res.headers.get('set-cookie'), null);
    }
  });
}

test('stub recusa host que não é local', async () => {
  const res = await setup().call('GET', '/api/health', { headers: { host: 'elm327.example.com' } });
  assert.equal(res.status, 503);
});

test('stub ligado no localhost e no vercel dev', async () => {
  for (const env of [{ AUTH_MODE: 'stub' }, { AUTH_MODE: 'stub', VERCEL: '1', VERCEL_ENV: 'development' }]) {
    const res = await setup(env).call('GET', '/api/health');
    assert.deepEqual(res.body, { ok: true, auth: 'stub', store: 'memory' });
    assert.equal(res.headers.get('cache-control'), 'no-store');
  }
});

test('o que foi injetado tem de ser o modo que o ambiente permite', async () => {
  for (const deps of [{ auth: { kind: 'neon' } }, { store: { kind: 'neon' } }]) {
    const { call } = setup({ AUTH_MODE: 'stub' }, deps);
    assert.deepEqual((await call('GET', '/api/health')).body, { ok: false, auth: 'off', store: 'none' });
    const res = await call('POST', '/api/auth/email-otp/send-verification-otp', { body: { email: 'a@b.co', type: 'sign-in' } });
    assert.equal(res.status, 503);
  }
});
