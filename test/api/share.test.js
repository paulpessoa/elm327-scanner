import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.js';

const VIN = '9BWZZZ377VT004251';

async function shared(shareBody) {
  const ctx = setup();
  const { token } = await ctx.login('s@example.com', { vin: true, gps: true });
  const item = await ctx.newItem(token, { vin: VIN, title: 'Carro ' + VIN });
  await ctx.call('PUT', `/api/items/${item.id}/chunks/0`, {
    token,
    body: { s: [[1, 'p0c', 900], [2, 'g:pos', [-8, -34, 5]]], keys: ['p0c', 'g:pos'], chassi: VIN, ponto: { lat: -8, lon: -34 } },
  });
  const share = await ctx.call('POST', `/api/items/${item.id}/shares`, { token, body: shareBody });
  return { ...ctx, token, item, share };
}

test('link esconde GPS e VIN por padrão', async () => {
  const { call, share } = await shared({ days: 7 });
  assert.equal(share.status, 201);
  const t = share.body.token;
  const meta = await call('POST', '/api/share/open', { body: { token: t } });
  assert.equal(meta.body.item.vin, null);
  assert.equal(meta.body.item.title, 'Carro [VIN oculto]');
  assert.equal(meta.body.chunks.length, 1);
  assert.equal(meta.headers.get('cache-control'), 'no-store');
  assert.equal(meta.headers.get('referrer-policy'), 'no-referrer');
  const chunk = await call('POST', '/api/share/open', { body: { token: t, seq: 0 } });
  assert.deepEqual(chunk.body.body, { s: [[1, 'p0c', 900]], keys: ['p0c'], chassi: null, ponto: {} });
});

test('o dono pode liberar GPS e VIN no link', async () => {
  const { call, share } = await shared({ days: 1, hideGps: false, hideVin: false });
  const chunk = await call('POST', '/api/share/open', { body: { token: share.body.token, seq: 0 } });
  assert.equal(chunk.body.body.chassi, VIN);
  assert.equal(chunk.body.body.s.length, 2);
});

test('inexistente, vencido e revogado respondem igual', async () => {
  const { call, share, token, item, clock } = await shared({ days: 1 });
  const open = t => call('POST', '/api/share/open', { body: { token: t } });
  const missing = await open('A'.repeat(43));
  assert.equal(missing.status, 404);

  const second = await call('POST', `/api/items/${item.id}/shares`, { token, body: { days: 30 } });
  await call('DELETE', `/api/shares/${second.body.share.id}`, { token });
  assert.deepEqual((await open(second.body.token)).body, missing.body);

  const list = await call('GET', '/api/shares', { token });
  assert.equal(list.body.shares.length, 2);
  assert.ok(!JSON.stringify(list.body).includes(share.body.token));   // o token só aparece na criação

  clock.advance(86_401);
  assert.deepEqual((await open(share.body.token)).body, missing.body);
});

test('validade fora de 1, 7 ou 30 é recusada e apagar o item derruba o link', async () => {
  const { call, share, token, item } = await shared({ days: 30 });
  assert.equal((await call('POST', `/api/items/${item.id}/shares`, { token, body: { days: 31 } })).status, 400);
  await call('DELETE', `/api/items/${item.id}`, { token });
  assert.equal((await call('POST', '/api/share/open', { body: { token: share.body.token } })).status, 404);
});

test('limite por IP ao abrir links', async () => {
  const { call } = setup();
  let last;
  for (let i = 0; i < 121; i++) {
    last = await call('POST', '/api/share/open', { body: { token: 'x' }, headers: { 'x-real-ip': '10.0.0.1' } });
  }
  assert.equal(last.status, 429);
});
