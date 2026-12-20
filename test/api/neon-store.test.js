// Store do Neon com um `sql` falso: confere o contrato do db/README.md sem banco (o SQL de verdade é
// conferido em neon-pg.test.js, contra um Postgres local).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createNeonStore, mapDbError } from '../../api/_lib/neon-store.js';
import { fakeSql } from './sqldouble.js';

const UID = 'user-1';
const ITEM = '0b6f5c9e-6a39-4a3c-9a43-2d3b8b1f0e11';
const HASH = 'ab'.repeat(32);
const row = {
  id: ITEM, client_id: 'c1', kind: 'trip', title: 't', car_label: null, vin: null,
  started_at: null, created_at: new Date('2026-01-01T00:00:00Z'), bytes: '12',
};

async function storeWith(answer) {
  const { sql, log } = fakeSql(answer);
  return { store: await createNeonStore({ sql }), log };
}

test('toda operação de usuário é uma transação que começa com app.user_id local', async () => {
  const { store, log } = await storeWith(q => q.map((_, i) => (i === q.length - 1 ? [row] : [{}])));
  await store.getConsent(UID);
  await store.listItems(UID);
  await store.getItem(UID, ITEM);
  await store.insertItem(UID, { id: ITEM, clientId: 'c1', kind: 'trip', title: 't', carLabel: null, vin: null, startedAt: null });
  await store.deleteItem(UID, ITEM);
  await store.revokeShare(UID, HASH);
  await store.deleteUser(UID);
  for (const tx of log) {
    assert.match(tx[0].text, /^select set_config\('app\.user_id', \$1, true\)$/);
    assert.deepEqual(tx[0].params, [UID]);
    // O user_id é sempre parâmetro, nunca texto da consulta; e cada consulta filtra pelo dono
    for (const q of tx.slice(1)) {
      assert.ok(!q.text.includes(UID));
      if (!/^insert into app\.(account|item) /.test(q.text)) assert.match(q.text, /user_id = \$\d/);
    }
  }
});

test('link público usa só app.share_hash, nunca o contexto de um usuário', async () => {
  const { store, log } = await storeWith(q => [[{}], [{ hide_gps: true, hide_vin: false, expires_at: new Date() }], [row], [{ seq: 0, bytes: 5 }]]);
  const got = await store.openShare(HASH);
  assert.equal(got.item.bytes, 12);
  assert.deepEqual(got.chunks, [{ seq: 0, bytes: 5 }]);
  const { store: s2, log: log2 } = await storeWith(() => [[{}], [{ hide_gps: true, hide_vin: true, body: { a: 1 } }]]);
  assert.deepEqual(await s2.sharedChunk(HASH, 0), { body: { a: 1 }, hideGps: true, hideVin: true });
  for (const tx of [...log, ...log2]) {
    assert.match(tx[0].text, /set_config\('app\.share_hash', \$1, true\)/);
    assert.ok(tx.every(q => !q.text.includes('app.user_id')));
    assert.ok(tx.every(q => !/last_access_at/.test(q.text)), 'abrir o link não é acesso do dono');
  }
});

test('ids fora do formato não chegam ao banco', async () => {
  const { store, log } = await storeWith();
  assert.equal(await store.getItem(UID, 'nao-e-uuid'), null);
  assert.equal(await store.deleteItem(UID, 'x'), false);
  assert.deepEqual(await store.listChunks(UID, 'x'), []);
  assert.equal(await store.getChunk(UID, 'x', 0), null);
  assert.equal(await store.revokeShare(UID, 'zz'), false);
  assert.equal(await store.openShare('nao-hex'), null);
  await assert.rejects(store.putChunk(UID, 'x', 0, { body: {} }), { status: 404 });
  await assert.rejects(store.insertShare(UID, { id: 'x', itemId: ITEM, days: 1 }), { status: 404 });
  assert.equal(log.length, 0);
});

test('SQLSTATE vira o erro da API, sem a mensagem do banco', async () => {
  const cases = [
    ['QT001', 413, 'payload_too_large'], ['QT002', 413, 'item_too_large'], ['QT003', 413, 'account_quota'],
    ['QT004', 413, 'item_quota'], ['23503', 404, 'not_found'], ['42501', 404, 'not_found'], ['22P02', 404, 'not_found'],
    ['23514', 422, 'invalid_request'], ['22P05', 422, 'invalid_request'], ['22021', 422, 'invalid_request'],
  ];
  for (const [code, status, api] of cases) {
    const dbError = Object.assign(new Error('falhou: VIN 9BWZZZ377VT004251'), { code });
    const { store } = await storeWith(() => { throw dbError; });
    const err = await store.putChunk(UID, ITEM, 0, { body: {} }).catch(e => e);
    assert.deepEqual([err.status, err.code], [status, api], code);
    assert.ok(!err.message.includes('VIN'));
  }
  const other = Object.assign(new Error('x'), { code: 'QT005' });
  assert.equal(mapDbError(other), other);   // vira 500 no app.js
});

test('putChunk manda o corpo como parâmetro jsonb e devolve os bytes do banco', async () => {
  const { store, log } = await storeWith(() => [[{}], [{ bytes: 99 }]]);
  assert.equal(await store.putChunk(UID, ITEM, 3, { body: { s: [[1, 'p0c', 900]] }, bytes: 10 }), 99);
  const q = log[0][1];
  assert.match(q.text, /\$\d::jsonb/);
  assert.ok(q.params.includes('{"s":[[1,"p0c",900]]}'));
  const { store: none } = await storeWith(() => [[{}], []]);
  await assert.rejects(none.putChunk(UID, ITEM, 3, { body: {} }), { status: 404 });
});

test('limite por minuto devolve os segundos que faltam', async () => {
  const { store } = await storeWith(() => [[{ ok: true }], [{ retry: 40 }]]);
  assert.equal(await store.hit('w:x', 60, 60_000), 0);
  const { store: s2 } = await storeWith(() => [[{ ok: false }], [{ retry: 0 }]]);
  assert.equal(await s2.hit('w:x', 60, 60_000), 1);
  const { store: s3 } = await storeWith(() => [[{ ok: false }], [{ retry: 42 }]]);
  assert.equal(await s3.hit('w:x', 60, 60_000), 42);
});
