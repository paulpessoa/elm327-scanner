import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryStore } from '../../api/_lib/store.js';
import { setup, STUB_ENV } from './helpers.js';
import { CONSENT_VERSION } from '../../api/_lib/limits.js';

const VIN = '9BWZZZ377VT004251';

test('sem login e sem consentimento não envia', async () => {
  const { call, login } = setup();
  assert.equal((await call('GET', '/api/items')).status, 401);
  const { token } = await login('c@example.com', null);
  const res = await call('POST', '/api/items', { token, body: { clientId: 'c1', kind: 'log', title: 't' } });
  assert.equal(res.body.error.code, 'consent_required');
});

test('item é idempotente por clientId e pedaço por seq', async () => {
  const { call, login, newItem } = setup();
  const { token } = await login();
  const item = await newItem(token);
  const again = await call('POST', '/api/items', { token, body: { clientId: 'c1', kind: 'trip', title: 'outra' } });
  assert.equal(again.status, 200);
  assert.equal(again.body.item.id, item.id);

  const url = `/api/items/${item.id}/chunks/0`;
  await call('PUT', url, { token, body: { s: [[1, 'p0c', 900]] } });
  await call('PUT', url, { token, body: { s: [[1, 'p0c', 950]] } });
  const got = await call('GET', `/api/items/${item.id}`, { token });
  assert.equal(got.body.chunks.length, 1);
  assert.equal(got.body.item.bytes, got.body.chunks[0].bytes);
  assert.equal((await call('GET', url, { token })).body.body.s[0][2], 950);
});

test('um usuário não enxerga nem mexe no item do outro', async () => {
  const { call, login, newItem } = setup();
  const a = await login('a@example.com'), b = await login('b@example.com');
  const item = await newItem(a.token);
  for (const [method, path, body] of [
    ['GET', `/api/items/${item.id}`], ['DELETE', `/api/items/${item.id}`],
    ['PUT', `/api/items/${item.id}/chunks/0`, {}], ['GET', `/api/items/${item.id}/chunks/0`],
    ['POST', `/api/items/${item.id}/shares`, { days: 1 }],
  ]) assert.equal((await call(method, path, { token: b.token, body })).status, 404, method + ' ' + path);
  assert.equal((await call('GET', '/api/items', { token: b.token })).body.items.length, 0);
});

test('GPS e VIN só entram com consentimento', async () => {
  const { call, login, newItem } = setup();
  const { token } = await login();
  const item = await newItem(token);
  const put = body => call('PUT', `/api/items/${item.id}/chunks/0`, { token, body });
  const gpsChunk = { s: [[1, 'p0c', 900], [2, 'g:pos', [-8.05, -34.9, 5]]] };

  for (const body of [gpsChunk, { pontos: [{ lat: -8, lon: -34 }] }]) {
    assert.equal((await put(body)).body.error.code, 'gps_not_allowed');
  }
  for (const body of [
    { dados: { chassi: VIN } }, { 'Chassi (VIN)': VIN }, { linhas: ['obs ' + VIN] },
    { linhas: ['10:00:00  ← 014 | 0:490201394257'] },
  ]) assert.equal((await put(body)).body.error.code, 'vin_not_allowed', JSON.stringify(body));
  assert.equal((await put({ 'Chassi (VIN)': 'não informado pelo carro', linhas: ['← 41 0C 1A F8'] })).status, 200);
  const withVin = await call('POST', '/api/items', { token, body: { clientId: 'c2', kind: 'report', title: 't', vin: VIN } });
  assert.equal(withVin.status, 422);

  await call('PUT', '/api/consent', { token, body: { vin: true, gps: true, version: CONSENT_VERSION } });
  assert.equal((await put({ ...gpsChunk, chassi: VIN })).status, 200);
});

test('limites: corpo, linhas de log e envios por minuto', async () => {
  const { call, login, newItem, clock } = setup();
  const { token } = await login();
  const item = await newItem(token, { kind: 'log' });
  const url = `/api/items/${item.id}/chunks/`;

  const huge = await call('PUT', url + 0, { token, raw: JSON.stringify({ x: 'a'.repeat(512_000) }) });
  assert.equal(huge.status, 413);
  assert.equal((await call('PUT', url + 0, { token, raw: '{' })).status, 400);
  assert.equal((await call('PUT', url + 2000, { token, body: {} })).status, 400);
  assert.equal((await call('PUT', url + 0, { token, body: { linhas: Array(1500).fill('x') } })).status, 200);
  assert.equal((await call('PUT', url + 1, { token, body: { linhas: Array(501).fill('x') } })).body.error.code, 'log_too_long');

  clock.advance(60);
  let last;
  for (let i = 0; i < 61; i++) last = await call('PUT', url + 0, { token, body: {} });
  assert.equal(last.status, 429);
  assert.ok(Number(last.headers.get('retry-after')) > 0);
});

test('cota de itens e de tamanho', async () => {
  const store = createMemoryStore();
  const { call, login, newItem } = setup(STUB_ENV, { store });
  const { token, user } = await login();
  const item = await newItem(token);
  // Simula pedaços grandes já gravados, sem trafegar 20 MB no teste
  for (let seq = 5; seq < 45; seq++) await store.putChunk(user.id, item.id, seq, { body: {}, bytes: 512_000, lines: 0 });
  const full = await call('PUT', `/api/items/${item.id}/chunks/0`, { token, raw: JSON.stringify({ x: 'a'.repeat(500_000) }) });
  assert.equal(full.body.error.code, 'item_too_large');

  for (let i = 1; i < 200; i++) await store.insertItem(user.id, { id: 'i' + i, clientId: 'x' + i });
  const over = await call('POST', '/api/items', { token, body: { clientId: 'novo', kind: 'log', title: 't' } });
  assert.equal(over.body.error.code, 'item_quota');
});

test('exportar e apagar a conta', async () => {
  const { call, login, newItem } = setup();
  const { token, cookie } = await login();
  await newItem(token);
  const dump = await call('GET', '/api/account/export', { token });
  assert.equal(dump.body.items.length, 1);
  assert.equal((await call('DELETE', '/api/account', { token, body: {} })).status, 400);
  assert.equal((await call('DELETE', '/api/account', { token, body: { confirm: 'APAGAR' } })).status, 200);
  assert.equal((await call('GET', '/api/auth/token', { headers: { cookie } })).status, 401);
  const after = await call('GET', '/api/account', { token });
  assert.deepEqual([after.body.usage.items, after.body.consent], [0, null]);
});

test('rota e método desconhecidos, e caminho vindo do rewrite', async () => {
  const { call, login } = setup();
  const { token } = await login();
  assert.equal((await call('GET', '/api/nada', { token })).status, 404);
  assert.equal((await call('PATCH', '/api/items', { token })).status, 405);
  assert.equal((await call('GET', '/api/router?path=items', { token })).status, 200);
  assert.equal((await call('GET', '/api/router?path=account/export', { token })).status, 200);
});

test('pedaço conta bytes como o jsonb do Postgres e NUL é recusado sem virar 500', async () => {
  const { jsonbTextBytes } = await import('../../api/_lib/limits.js');
  // jsonb::text põe espaço depois de , e : fora das strings
  assert.equal(jsonbTextBytes(JSON.stringify({ a: [1, 2, 3], 'b,c': 'x:y' })), JSON.stringify({ a: [1, 2, 3], 'b,c': 'x:y' }).length + 5);
  assert.equal(jsonbTextBytes(JSON.stringify({ s: 'a\\"b,' })), JSON.stringify({ s: 'a\\"b,' }).length + 1);

  const { call, login, newItem } = setup();
  const { token } = await login();
  const item = await newItem(token, { kind: 'report' });
  const url = `/api/items/${item.id}/chunks/0`;
  // ~360 KB compactos, mas passa de 512.000 no jsonb: a produção recusa, o stub também
  const dense = { v: Array.from({ length: 180_000 }, (_, i) => i % 10) };
  assert.ok(JSON.stringify(dense).length < 512_000);
  const res = await call('PUT', url, { token, body: dense });
  assert.deepEqual([res.status, res.body.error.code], [413, 'payload_too_large']);

  const nul = await call('PUT', url, { token, body: { linhas: ['← 41 0C\u000000'] } });
  assert.deepEqual([nul.status, nul.body.error.code], [422, 'invalid_request']);
  const title = await call('POST', '/api/items', { token, body: { clientId: 'n1', kind: 'log', title: 'a\u0000b' } });
  assert.equal(title.status, 400);
});
