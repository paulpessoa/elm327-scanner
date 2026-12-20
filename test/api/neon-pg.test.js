// Store do Neon contra um Postgres de verdade (db/001_init.sql aplicado, roles app_rw e app_maint com login).
// Fora da CI: só roda com as variáveis abaixo e o pacote `pg` instalado FORA do repo (ELM_DEPS_DIR/node_modules/pg).
//   ELM_PG_APP=postgres://app_rw:...@127.0.0.1:54329/neondb
//   ELM_PG_MAINT=postgres://app_maint:...@127.0.0.1:54329/neondb
//   ELM_PG_OWNER=postgres://neondb_owner:...@127.0.0.1:54329/neondb
//   ELM_DEPS_DIR=/caminho/com/node_modules
// Como montar o banco descartável: docs/fase0.md ("Testar o SQL sem a nuvem").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { createNeonStore } from '../../api/_lib/neon-store.js';
import { createPurge } from '../../api/_lib/purge.js';
import { setup } from './helpers.js';
import { pgSql } from './sqldouble.js';
import { CONSENT_VERSION } from '../../api/_lib/limits.js';

const { ELM_PG_APP, ELM_PG_MAINT, ELM_PG_OWNER, ELM_DEPS_DIR } = process.env;
const skip = !(ELM_PG_APP && ELM_PG_MAINT && ELM_PG_OWNER && ELM_DEPS_DIR) && 'sem ELM_PG_* (Postgres local)';
const pg = skip ? null : createRequire(join(ELM_DEPS_DIR, 'noop.js'))('pg');

const ENV = {
  AUTH_MODE: 'neon', DATABASE_URL_APP: 'postgres://app_rw@db/neondb', NEON_AUTH_BASE_URL: 'https://auth.example/neondb/auth',
  NEON_AUTH_JWKS_URL: 'https://auth.example/jwks', IP_HASH_SALT: 'sal-de-teste-0123456789',
};
// Login falso: o token "u:<id>" vale para o usuário <id>. O que importa aqui é o banco.
const fakeAuth = {
  kind: 'neon',
  verify: async t => (t.startsWith('u:') ? { sub: t.slice(2), email: null } : null),
  signOut: async () => {},
  deleteUser: async () => {},
};
const run = randomBytes(4).toString('hex');
const VIN = '9BWZZZ377VT004251';

async function owner(text, params = []) {
  const c = new pg.Client({ connectionString: ELM_PG_OWNER });
  await c.connect();
  try { return (await c.query(text, params)).rows; } finally { await c.end(); }
}
// O dono também é filtrado (FORCE). Para preparar cenários, desliga o FORCE só dentro da transação.
const asOwnerNoForce = (tables, body) => owner(
  `begin; ${tables.map(t => `alter table app.${t} no force row level security; alter table app.${t} disable row level security;`).join(' ')}
   ${body}
   ${tables.map(t => `alter table app.${t} enable row level security; alter table app.${t} force row level security;`).join(' ')} commit;`);

/** Lê como dono com a RLS desligada só nesta transação (desfeita no fim). */
async function ownerRead(tables, text, params = []) {
  const c = new pg.Client({ connectionString: ELM_PG_OWNER });
  await c.connect();
  try {
    await c.query('begin');
    for (const t of tables) await c.query(`alter table app.${t} no force row level security; alter table app.${t} disable row level security`);
    return (await c.query(text, params)).rows;
  } finally {
    await c.query('rollback').catch(() => {});
    await c.end();
  }
}

async function world() {
  const store = await createNeonStore({ sql: pgSql(pg, ELM_PG_APP) });
  const ctx = setup(ENV, { store, auth: fakeAuth });
  return { store, ...ctx };
}

test('neon + Postgres: consentimento, item idempotente, pedaço e isolamento entre usuários', { skip }, async () => {
  const { call } = await world();
  const a = 'u:a-' + run, b = 'u:b-' + run;
  assert.equal((await call('POST', '/api/items', { token: a, body: { clientId: 'c1', kind: 'trip', title: 't' } })).body.error.code, 'consent_required');
  const consent = await call('PUT', '/api/consent', { token: a, body: { vin: true, gps: true, version: CONSENT_VERSION } });
  assert.equal(consent.status, 200);
  assert.equal(consent.body.consent.vin, true);

  const made = await call('POST', '/api/items', { token: a, body: { clientId: 'c1', kind: 'trip', title: 'Viagem', vin: VIN, startedAt: '2026-01-01T10:00:00Z' } });
  assert.equal(made.status, 201);
  const again = await call('POST', '/api/items', { token: a, body: { clientId: 'c1', kind: 'trip', title: 'outra' } });
  assert.deepEqual([again.status, again.body.item.id, again.body.item.title], [200, made.body.item.id, 'Viagem']);
  const id = made.body.item.id;

  const put1 = await call('PUT', `/api/items/${id}/chunks/0`, { token: a, body: { s: [[1, 'p0c', 900]] } });
  const put2 = await call('PUT', `/api/items/${id}/chunks/0`, { token: a, body: { s: [[1, 'p0c', 950]] } });
  assert.equal(put1.status, 200);
  const got = await call('GET', `/api/items/${id}`, { token: a });
  assert.equal(got.body.chunks.length, 1);
  assert.equal(got.body.item.bytes, put2.body.bytes);
  assert.equal((await call('GET', `/api/items/${id}/chunks/0`, { token: a })).body.body.s[0][2], 950);
  assert.equal((await call('GET', '/api/account', { token: a })).body.usage.items, 1);

  await call('PUT', '/api/consent', { token: b, body: { vin: false, gps: false, version: CONSENT_VERSION } });
  for (const [method, path, body] of [
    ['GET', `/api/items/${id}`], ['DELETE', `/api/items/${id}`], ['PUT', `/api/items/${id}/chunks/1`, {}],
    ['GET', `/api/items/${id}/chunks/0`], ['POST', `/api/items/${id}/shares`, { days: 1 }],
    ['GET', '/api/items/nao-e-uuid'], ['DELETE', '/api/shares/' + 'f'.repeat(64)], ['DELETE', '/api/shares/xyz'],
  ]) assert.equal((await call(method, path, { token: b, body })).status, 404, method + ' ' + path);
  assert.equal((await call('GET', '/api/items', { token: b })).body.items.length, 0);

  // Sem contexto (como numa conexão reaproveitada do pool) o app_rw não vê nada
  const c = new pg.Client({ connectionString: ELM_PG_APP });
  await c.connect();
  try {
    await c.query('begin');
    await c.query(`select set_config('app.user_id', $1, true)`, [a.slice(2)]);
    assert.equal((await c.query('select count(*)::int n from app.item')).rows[0].n, 1);
    await c.query('commit');
    assert.equal((await c.query('select count(*)::int n from app.item')).rows[0].n, 0);
  } finally { await c.end(); }
});

test('neon + Postgres: bytes do jsonb, QT001, QT002, QT003, QT004 e linhas de log', { skip }, async t => {
  const { call } = await world();
  const u = 'u:q-' + run, uid = u.slice(2);
  await call('PUT', '/api/consent', { token: u, body: { vin: false, gps: false, version: CONSENT_VERSION } });
  const item = async (clientId, kind = 'trip') =>
    (await call('POST', '/api/items', { token: u, body: { clientId, kind, title: clientId } })).body.item.id;

  // Viagem compacta perto do teto: o jsonb guarda com espaço depois de "," e ":"
  const samples = [];
  for (let i = 0; JSON.stringify({ s: samples }).length < 400_000; i++) samples.push([1735700000000 + i * 250, 'p0c', 900 + (i % 50)]);
  const raw = JSON.stringify({ s: samples });
  const trip = await item('trip');
  const res = await call('PUT', `/api/items/${trip}/chunks/0`, { token: u, raw });
  assert.equal(res.status, 200);
  const ratio = res.body.bytes / Buffer.byteLength(raw);
  t.diagnostic(`viagem: ${Buffer.byteLength(raw)} bytes recebidos, ${res.body.bytes} no jsonb (x${ratio.toFixed(3)})`);
  assert.ok(ratio > 1.1);

  // QT001: cabe no corpo (512.000) mas passa no jsonb
  const big = [];
  while (JSON.stringify({ s: big }).length < 505_000) big.push([1, 'p0c', 9]);
  const over = await call('PUT', `/api/items/${trip}/chunks/1`, { token: u, raw: JSON.stringify({ s: big }) });
  assert.equal(over.body.error.code, 'payload_too_large');

  // QT002: 41 pedaços de ~510 KB passam de 20 MB
  const fat = await item('fat');
  const blob = JSON.stringify({ x: 'a'.repeat(510_000) });
  let last;
  for (let seq = 0; seq < 42 && (!last || last.status === 200); seq++) last = await call('PUT', `/api/items/${fat}/chunks/${seq}`, { token: u, raw: blob });
  assert.equal(last.body.error.code, 'item_too_large');

  // Log com mais de 2.000 linhas
  const log = await item('log', 'log');
  assert.equal((await call('PUT', `/api/items/${log}/chunks/0`, { token: u, body: { linhas: Array(1500).fill('x') } })).status, 200);
  assert.equal((await call('PUT', `/api/items/${log}/chunks/1`, { token: u, body: { linhas: Array(501).fill('x') } })).body.error.code, 'log_too_long');

  // QT003: conta com 100 MB (bytes preparados pelo dono) recusa mais um pedaço
  await asOwnerNoForce(['item'], `update app.item set bytes = 20971520 where user_id = '${uid}';
    insert into app.item (user_id, client_id, kind, title, bytes) select '${uid}', 'pad' || g, 'trip', 't', 20971520 from generate_series(1, 2) g;`);
  const spare = await item('spare');
  const full = await call('PUT', `/api/items/${spare}/chunks/0`, { token: u, body: { s: [[1, 'p0c', 1]] } });
  assert.equal(full.body.error.code, 'account_quota');

  // QT004: 200 itens
  await asOwnerNoForce(['item'], `insert into app.item (user_id, client_id, kind, title)
    select '${uid}', 'n' || g, 'log', 't' from generate_series(1, 200 - (select count(*) from app.item where user_id = '${uid}')) g;`);
  const quota = await call('POST', '/api/items', { token: u, body: { clientId: 'mais-um', kind: 'log', title: 't' } });
  assert.deepEqual([quota.status, quota.body.error.code], [413, 'item_quota']);
  // Reenviar um que já existe continua dando certo
  assert.equal((await call('POST', '/api/items', { token: u, body: { clientId: 'trip', kind: 'trip', title: 't' } })).status, 200);
});

test('neon + Postgres: limite de escritas por minuto é do banco', { skip }, async () => {
  const { call } = await world();
  const u = 'u:r-' + run;
  let res;
  for (let i = 0; i < 61; i++) res = await call('PUT', '/api/consent', { token: u, body: { vin: false, gps: false, version: CONSENT_VERSION } });
  assert.equal(res.status, 429);
  const retry = Number(res.headers.get('retry-after'));
  assert.ok(retry >= 1 && retry <= 60, String(retry));
  for (let i = 0; i < 2; i++) await call('POST', '/api/share/open', { body: { token: 'x' }, headers: { 'x-real-ip': '10.123.45.67' } });
  const keys = (await ownerRead(['rate_limit'], 'select key from app.rate_limit')).map(r => r.key);
  assert.ok(keys.includes('w:' + u.slice(2)));
  assert.ok(keys.some(k => /^open:[0-9a-f]{64}$/.test(k)));
  assert.ok(!keys.some(k => k.includes('10.123.45.67')), 'IP nunca entra cru');
});

test('neon + Postgres: link compartilhado, visitas, GPS/VIN escondidos, revogado e vencido', { skip }, async () => {
  const { call } = await world();
  const u = 'u:s-' + run;
  await call('PUT', '/api/consent', { token: u, body: { vin: true, gps: true, version: CONSENT_VERSION } });
  const id = (await call('POST', '/api/items', { token: u, body: { clientId: 's1', kind: 'trip', title: 'Carro ' + VIN, vin: VIN } })).body.item.id;
  await call('PUT', `/api/items/${id}/chunks/0`, { token: u, body: { s: [[1, 'p0c', 900], [2, 'g:pos', [-8, -34, 5]]], chassi: VIN } });

  const share = await call('POST', `/api/items/${id}/shares`, { token: u, body: { days: 7 } });
  assert.equal(share.status, 201);
  assert.equal(share.body.share.views, 0);
  const t = share.body.token;
  // Criar o link é acesso do dono; abrir não é
  const [before] = await ownerRead(['item'], 'select last_access_at from app.item where id = $1', [id]);
  const meta = await call('POST', '/api/share/open', { body: { token: t } });
  assert.equal(meta.status, 200);
  assert.deepEqual([meta.body.item.vin, meta.body.item.title, meta.body.chunks.length], [null, 'Carro [VIN oculto]', 1]);
  const chunk = await call('POST', '/api/share/open', { body: { token: t, seq: 0 } });
  assert.deepEqual(chunk.body.body, { s: [[1, 'p0c', 900]], chassi: null });
  assert.equal((await call('POST', '/api/share/open', { body: { token: t, seq: 9 } })).status, 404);
  const list = await call('GET', '/api/shares', { token: u });
  assert.equal(list.body.shares[0].views, 1);
  assert.equal(list.body.shares[0].id, share.body.share.id);
  const [after] = await ownerRead(['item'], 'select last_access_at from app.item where id = $1', [id]);
  assert.equal(after.last_access_at.getTime(), before.last_access_at.getTime(), 'abrir o link não conta como acesso do dono');

  const missing = await call('POST', '/api/share/open', { body: { token: 'A'.repeat(43) } });
  assert.equal(missing.status, 404);
  assert.equal((await call('DELETE', `/api/shares/${share.body.share.id}`, { token: u })).status, 200);
  assert.deepEqual((await call('POST', '/api/share/open', { body: { token: t } })).body, missing.body);

  const second = await call('POST', `/api/items/${id}/shares`, { token: u, body: { days: 1, hideGps: false, hideVin: false } });
  const open2 = await call('POST', '/api/share/open', { body: { token: second.body.token, seq: 0 } });
  assert.equal(open2.body.body.chassi, VIN);
  await asOwnerNoForce(['share'], `update app.share set created_at = now() - interval '3 days', expires_at = now() - interval '1 day'
    where token_hash = decode('${second.body.share.id}', 'hex');`);
  assert.deepEqual((await call('POST', '/api/share/open', { body: { token: second.body.token } })).body, missing.body);

  const dump = await call('GET', '/api/account/export', { token: u });
  assert.equal(dump.body.items[0].chunks.length, 1);
  assert.equal(dump.body.shares.length, 2);
  assert.ok(!JSON.stringify(dump.body).includes(t));
});

test('neon + Postgres: apagar a conta leva tudo e o cron (app_maint) apaga o que venceu', { skip }, async () => {
  const { call } = await world();
  const u = 'u:d-' + run, old = 'u:o-' + run;
  await call('PUT', '/api/consent', { token: u, body: { vin: false, gps: false, version: CONSENT_VERSION } });
  const id = (await call('POST', '/api/items', { token: u, body: { clientId: 'd1', kind: 'log', title: 't' } })).body.item.id;
  await call('PUT', `/api/items/${id}/chunks/0`, { token: u, body: { linhas: ['a'] } });
  await call('POST', `/api/items/${id}/shares`, { token: u, body: { days: 1 } });
  assert.equal((await call('DELETE', '/api/account', { token: u, body: { confirm: 'APAGAR' } })).status, 200);
  const after = await call('GET', '/api/account', { token: u });
  assert.deepEqual([after.body.usage, after.body.consent], [{ items: 0, bytes: 0 }, null]);
  const left = await ownerRead(['account', 'consent', 'item', 'share'], `select
    (select count(*) from app.account where user_id = $1) + (select count(*) from app.consent where user_id = $1)
    + (select count(*) from app.item where user_id = $1) + (select count(*) from app.share where user_id = $1) as n`, [u.slice(2)]);
  assert.equal(Number(left[0].n), 0);
  const orphan = await ownerRead(['chunk'], 'select count(*)::int as n from app.chunk where item_id = $1', [id]);
  assert.equal(orphan[0].n, 0);

  await call('PUT', '/api/consent', { token: old, body: { vin: false, gps: false, version: CONSENT_VERSION } });
  const stale = (await call('POST', '/api/items', { token: old, body: { clientId: 'velho', kind: 'log', title: 't' } })).body.item.id;
  await call('PUT', `/api/items/${stale}/chunks/0`, { token: old, body: { linhas: ['a'] } });
  await asOwnerNoForce(['item'], `update app.item set last_access_at = now() - interval '13 months' where id = '${stale}';`);

  const secret = 'segredo-do-cron-' + run;
  const purge = createPurge({ env: { CRON_SECRET: secret, DATABASE_URL_MAINT: ELM_PG_MAINT }, sql: pgSql(pg, ELM_PG_MAINT) });
  const req = auth => new Request('http://localhost/api/cron/purge', { headers: auth ? { authorization: auth } : {} });
  assert.equal((await purge(req())).status, 401);
  assert.equal((await purge(req('Bearer errado'))).status, 401);
  const ok = await purge(req('Bearer ' + secret));
  const body = await ok.json();
  assert.equal(ok.status, 200);
  assert.ok(body.itemsDeleted >= 1, JSON.stringify(body));
  assert.equal((await call('GET', `/api/items/${stale}`, { token: old })).status, 404);

  // app_maint não escreve dados de usuário
  await assert.rejects(pgSql(pg, ELM_PG_MAINT).transaction([{ text: `insert into app.account (user_id) values ('x')`, params: [] }]), { code: '42501' });
});
