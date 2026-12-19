import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cronReady, neonReady, readConfig } from '../../api/_lib/config.js';
import { buildApi, handle } from '../../api/_lib/instance.js';
import { createPurge } from '../../api/_lib/purge.js';
import { fakeSql } from './sqldouble.js';

const NEON = {
  AUTH_MODE: 'neon',
  DATABASE_URL: 'postgresql://neondb_owner:x@ep-1-pooler.example/neondb',
  DATABASE_URL_APP: 'postgresql://app_rw:y@ep-1-pooler.example/neondb',
  NEON_AUTH_BASE_URL: 'https://ep-1.neonauth.example/neondb/auth',
  NEON_AUTH_JWKS_URL: 'https://ep-1.neonauth.example/neondb/auth/jwks',
  IP_HASH_SALT: '0123456789abcdef0123',
  VERCEL: '1', VERCEL_ENV: 'production',
};
const get = (h, path, headers = {}) => h(new Request('https://elm.example' + path, { headers: { host: 'elm.example', ...headers } }));

test('modo neon só liga com tudo configurado e nunca com a URL do dono', () => {
  assert.equal(neonReady(NEON), true);
  assert.deepEqual(readConfig(NEON, 'qualquer.host'), { auth: 'neon', store: 'neon' });
  for (const [why, over] of [
    ['sem AUTH_MODE', { AUTH_MODE: undefined }],
    ['sem DATABASE_URL_APP', { DATABASE_URL_APP: undefined }],
    ['DATABASE_URL_APP com o dono', { DATABASE_URL_APP: 'postgresql://neondb_owner:x@ep-1-pooler.example/neondb' }],
    ['DATABASE_URL_APP igual à do cron', { DATABASE_URL_MAINT: 'postgresql://app_rw:z@h/neondb' }],
    ['URL que não é postgres', { DATABASE_URL_APP: 'https://app_rw@h/x' }],
    ['auth sem https', { NEON_AUTH_BASE_URL: 'http://ep-1.neonauth.example/neondb/auth' }],
    ['sem JWKS', { NEON_AUTH_JWKS_URL: undefined }],
    ['sal curto', { IP_HASH_SALT: 'curto' }],
  ]) {
    assert.equal(neonReady({ ...NEON, ...over }), false, why);
    assert.deepEqual(readConfig({ ...NEON, ...over }, 'h'), { auth: 'off', store: 'none' }, why);
  }
  // O stub não liga com banco do app configurado
  assert.deepEqual(readConfig({ AUTH_MODE: 'stub', DATABASE_URL_APP: 'postgres://a@b/c' }, 'localhost'), { auth: 'off', store: 'none' });
});

test('buildApi: se os pacotes não carregam, a API responde 503 (falha fechado)', async () => {
  const boom = () => Promise.reject(new Error('Cannot find package'));
  const original = console.error;
  console.error = () => {};
  try {
    for (const loaders of [{ loadStore: boom }, { loadAuth: boom }]) {
      const h = await buildApi(NEON, loaders);
      const res = await get(h, '/api/health');
      assert.deepEqual([res.status, await res.json()], [503, { ok: false, auth: 'off', store: 'none' }]);
      assert.equal((await get(h, '/api/items', { authorization: 'Bearer x' })).status, 503);
    }
  } finally { console.error = original; }
});

test('buildApi: com os módulos carregados, health diz neon', async () => {
  const h = await buildApi(NEON, {
    loadStore: async () => ({ createNeonStore: async () => ({ kind: 'neon' }) }),
    loadAuth: async () => ({ createNeonAuth: async () => ({ kind: 'neon', verify: async () => null }) }),
  });
  const res = await get(h, '/api/health');
  assert.deepEqual(await res.json(), { ok: true, auth: 'neon', store: 'neon' });
});

test('a instância das Functions carrega sem npm install e, sem ambiente, fica desligada', async () => {
  // process.env dos testes não tem AUTH_MODE nem CRON_SECRET
  assert.equal((await get(handle, '/api/health')).status, 503);
  assert.equal((await get(handle, '/api/cron/purge', { authorization: 'Bearer x' })).status, 503);
  assert.equal((await get(handle, '/api/router?path=cron/purge')).status, 503);
});

test('cron de retenção: segredo, método e role certos', async () => {
  const secret = 'segredo-forte-1234567890';
  const env = { CRON_SECRET: secret, DATABASE_URL_MAINT: 'postgresql://app_maint:z@h/neondb', DATABASE_URL: 'postgresql://neondb_owner:x@h/neondb' };
  assert.equal(cronReady(env), true);
  assert.equal(cronReady({ ...env, CRON_SECRET: 'curto' }), false);
  assert.equal(cronReady({ ...env, DATABASE_URL_MAINT: env.DATABASE_URL }), false);

  const { sql, log } = fakeSql(() => [[{ items_deleted: 2, shares_deleted: '1', rate_rows_deleted: 0 }]]);
  const purge = createPurge({ env, sql });
  const req = (auth, method = 'GET') => new Request('https://elm.example/api/cron/purge', { method, headers: auth ? { authorization: auth } : {} });
  assert.equal((await purge(req())).status, 401);
  assert.equal((await purge(req('Bearer ' + secret + 'x'))).status, 401);
  assert.equal((await purge(req('bearer ' + secret))).status, 401);
  assert.equal((await purge(req('Bearer ' + secret, 'POST'))).status, 405);
  assert.equal(log.length, 0);
  const ok = await purge(req('Bearer ' + secret));
  assert.deepEqual(await ok.json(), { ok: true, itemsDeleted: 2, sharesDeleted: 1, rateRowsDeleted: 0 });
  assert.match(log[0][0].text, /app\.purge_stale\(\)/);
  assert.equal((await createPurge({ env: { ...env, CRON_SECRET: undefined }, sql })(req('Bearer undefined'))).status, 503);
});
