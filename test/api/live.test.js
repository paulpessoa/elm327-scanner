// Rotas do ao vivo (docs/api.md), sobre o store em memória. As regras do store têm bateria própria (live-store).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { LIMITS, LIVE } from '../../api/_lib/limits.js';
import { createMemoryStore } from '../../api/_lib/store.js';
import { setup, STUB_ENV } from './helpers.js';

const idOf = email => 'stub_' + createHash('sha256').update(email).digest('hex').slice(0, 24);
const ENV = { ...STUB_ENV, LIVE_ENABLED: '1', LIVE_ALLOWED_USERS: [idOf('ana@example.com'), idOf('bia@example.com')].join(',') };
const VIN = '9BWZZZ377VT004251';
const T = Date.UTC(2026, 0, 1);
const frame = (seq, v = { p0D: 40 }, over = {}) => ({ seq, t: T + seq * 2000, v, ...over });
const sessionBody = (clientId = 'trip:1') => ({
  clientId, carLabel: 'Gol', startedAt: new Date(T).toISOString(), keys: { p0D: { name: 'Velocidade', unit: 'km/h' }, p30: { name: 'Aquecimentos' } },
});

async function start(env = ENV, deps) {
  const app = setup(env, deps);
  const { token } = await app.login('ana@example.com');
  const post = (path, body, t = token) => app.call('POST', path, { token: t, body });
  const open = (clientId, t) => post('/api/live/sessions', sessionBody(clientId), t);
  const get = (path, t = token) => app.call('GET', path, { token: t });
  return { ...app, token, post, open, get };
}
const error = r => [r.status, r.body.error?.code];

test('fora da lista, desligado ou lista vazia: 403 live_disabled em todas as rotas, sem falar de termo', async () => {
  for (const env of [STUB_ENV, { ...ENV, LIVE_ENABLED: '0' }, { ...ENV, LIVE_ALLOWED_USERS: '' }]) {
    const { get, post, open } = await start(env);
    for (const res of [await get('/api/live'), await open(), await get('/api/live/sessions/x/frames'),
      await post('/api/live/sessions/x/frames', { frames: [frame(0)] }), await post('/api/live/sessions/x/end', { reason: 'user' })]) {
      assert.deepEqual(error(res), [403, 'live_disabled']);
    }
  }
  const app = await start();
  const other = await app.login('zeca@example.com', null);
  assert.deepEqual(error(await app.get('/api/live', other.token)), [403, 'live_disabled']);
  assert.equal((await app.call('GET', '/api/live')).status, 401);
});

test('abrir, mandar, ler, reabrir e encerrar', async () => {
  const { get, post, open } = await start();
  assert.deepEqual((await get('/api/live')).body, { session: null, state: {}, events: [] });

  const first = await open();
  assert.equal(first.status, 201);
  const { id, startedAt, maxEndsAt } = first.body.session;
  assert.equal(startedAt, new Date(T).toISOString());
  assert.equal(Date.parse(maxEndsAt) - Date.parse(startedAt), LIVE.maxSessionS * 1000);
  assert.deepEqual(first.body.policy, { batchMs: 2000, pulseS: 15, maxS: 14400 });
  const again = await open();
  assert.deepEqual([again.status, again.body.session.id], [200, id]);

  const url = `/api/live/sessions/${id}/frames`;
  const events = [[T, 'trip', 'start'], [T, 'link', 'up'], [T + 1, 'alert', { k: 'p05', kind: 'high', v: 110, extra: 1 }],
    [T + 2, 'dtc', { codes: ['P0301'] }], [T + 3, 'brk', -4.2]];
  // Dois quadros num POST; chaves fora de `keys` e textos valem
  const sent = await post(url, { frames: [frame(0, { p0D: 40, 'c:kml': 12.5 }, { e: events }), frame(1, { p03: 'Malha fechada' })] });
  assert.deepEqual(sent.body, { ack: 1, nextInMs: LIVE.batchMs });
  assert.deepEqual((await post(url, { frames: [frame(1, { p03: 'outro' })] })).body.ack, 1); // seq repetido: ignorado

  const live = (await get('/api/live')).body;
  assert.equal(live.session.id, id);
  assert.equal(live.state.p03.v, 'Malha fechada');
  assert.equal(live.state.p0D.v, 40);
  assert.equal(live.events.length, events.length);
  assert.deepEqual(live.events[2].v, { k: 'p05', kind: 'high', v: 110 });
  const page = (await get(url + '?after=0')).body;
  assert.deepEqual([page.frames.map(f => f.seq), page.last], [[1], 1]);
  // Depois do rewrite da Vercel
  assert.equal((await get(`/api/router?path=live/sessions/${id}/frames&after=0`)).body.frames.length, 1);

  // Último quadro só com eventos, seguido do /end
  assert.equal((await post(url, { frames: [{ seq: 2, t: T + 5000, v: {}, e: [[T + 5000, 'trip', 'end']] }] })).status, 200);
  assert.deepEqual((await post(`/api/live/sessions/${id}/end`, { reason: 'user' })).body, { success: true });
  assert.equal((await post(`/api/live/sessions/${id}/end`, { reason: 'trip_end' })).status, 200);
  assert.deepEqual(error(await post(url, { frames: [frame(3)] })), [409, 'live_ended']);
  assert.deepEqual(error(await open()), [409, 'live_ended']);
});

test('uma sessão por usuário; sessão de outro é 404; sem termo não abre', async () => {
  const app = await start();
  const a = (await app.open('trip:1')).body.session.id;
  const bia = await app.login('bia@example.com', null);
  assert.deepEqual(error(await app.open('trip:9', bia.token)), [403, 'consent_required']);
  assert.equal((await app.get('/api/live', bia.token)).status, 200);
  const url = `/api/live/sessions/${a}`;
  assert.deepEqual(error(await app.get(url + '/frames', bia.token)), [404, 'not_found']);
  assert.deepEqual(error(await app.post(url + '/end', { reason: 'user' }, bia.token)), [404, 'not_found']);

  await app.open('trip:2');
  assert.deepEqual(error(await app.post(url + '/frames', { frames: [frame(0)] })), [409, 'live_ended']);
});

test('GPS só em g e com o termo; VIN nunca', async () => {
  const app = await start();
  const url = `/api/live/sessions/${(await app.open()).body.session.id}/frames`;
  assert.deepEqual(error(await app.post(url, { frames: [frame(0, {}, { g: [-8.05, -34.9, 10] })] })), [422, 'gps_not_allowed']);
  assert.deepEqual(error(await app.post(url, { frames: [frame(0, { lat: -8.05 })] })), [422, 'gps_not_allowed']);
  assert.deepEqual(error(await app.post(url, { frames: [frame(0, { p03: VIN })] })), [422, 'vin_not_allowed']);
  assert.deepEqual(error(await app.post('/api/live/sessions', { clientId: 'trip:v', carLabel: VIN })), [422, 'vin_not_allowed']);

  // Com o termo (inclusive de VIN): g passa numa sessão nova, VIN continua recusado
  await app.call('PUT', '/api/consent', { token: app.token, body: { vin: true, gps: true, version: 2 } });
  const next = `/api/live/sessions/${(await app.open('trip:2')).body.session.id}/frames`;
  assert.equal((await app.post(next, { frames: [frame(0, {}, { g: [-8.05, -34.9, 10] })] })).status, 200);
  assert.deepEqual((await app.get(next)).body.frames[0].g, [-8.05, -34.9, 10]);
  assert.deepEqual(error(await app.post(next, { frames: [frame(1, { p03: VIN })] })), [422, 'vin_not_allowed']);
});

test('formato inválido é 400 e nada é gravado; corpo grande é 413', async () => {
  const app = await start();
  const url = `/api/live/sessions/${(await app.open()).body.session.id}/frames`;
  const bad = [
    {}, { frames: [] }, { frames: Array.from({ length: 31 }, (_, i) => frame(i)) }, { frames: [frame(-1)] },
    { frames: [frame(100_001)] }, { frames: [{ seq: 0, t: 5, v: {} }] }, { frames: [frame(0, { p0D: {} })] },
    { frames: [frame(0, { p0D: 'x'.repeat(61) })] }, { frames: [frame(0, {}, { g: [200, 0, 1] })] },
    { frames: [frame(0, {}, { e: [[T, 'boom', 1]] })] }, { frames: [frame(0, {}, { e: [[T, ['acc'], 1]] })] }, { frames: [frame(0, {}, { e: [[T, 'link', 'x']] })] },
    { frames: [frame(0), frame(1, {}, { e: [[T, 'acc', '9']] })] },
  ];
  for (const body of bad) assert.deepEqual(error(await app.post(url, body)), [400, 'invalid_request'], JSON.stringify(body).slice(0, 80));
  assert.deepEqual((await app.get(url)).body, { frames: [], last: -1 });
  assert.equal((await app.call('POST', url, { token: app.token, raw: ' '.repeat(LIVE.batchBytes + 1) })).status, 413);
  assert.equal((await app.post('/api/live/sessions', { clientId: 'a b' })).status, 400);
  assert.equal((await app.post(url.replace('/frames', '/end'), { reason: 'quota' })).status, 400);
});

test('um lote é uma chamada ao store; o balde l: é separado do w:', async () => {
  const clock = { t: T };
  const store = createMemoryStore({ now: () => clock.t });
  const calls = [];
  const spied = Object.fromEntries(Object.entries(store).map(([k, v]) => [k, typeof v !== 'function' ? v
    : (...args) => { calls.push(k === 'hit' ? 'hit ' + args[0].split(':')[0] : k); return v.apply(store, args); }]));
  const app = await start(ENV, { store: spied });
  const url = `/api/live/sessions/${(await app.open()).body.session.id}/frames`;
  calls.length = 0;
  assert.equal((await app.post(url, { frames: [frame(0)] })).status, 200);
  assert.deepEqual(calls, ['appendLiveFrames']);

  // Esgota o w: (escritas gerais): os lotes continuam
  for (let i = 0; i < LIMITS.writesPerMinute; i++) await app.post('/api/items', {});
  assert.equal((await app.post('/api/items', {})).status, 429);
  for (let i = 1; i < LIVE.batchesPerMinute; i++) assert.equal((await app.post(url, { frames: [frame(i)] })).status, 200);
  const over = await app.post(url, { frames: [frame(99)] });
  assert.deepEqual(error(over), [429, 'rate_limited']);
  assert.ok(Number(over.headers.get('retry-after')) > 0);
  assert.equal((await app.post(url.replace('/frames', '/end'), { reason: 'user' })).status, 200);
});

test('minutos do dia esgotados: 429 live_quota sem Retry-After', async () => {
  const clock = { t: T };
  const app = await start(ENV, { store: createMemoryStore({ now: () => clock.t, liveQuota: { user: 1 } }) });
  assert.equal((await app.open('trip:1')).status, 201);
  const res = await app.open('trip:2');
  assert.deepEqual(error(res), [429, 'live_quota']);
  assert.equal(res.headers.get('retry-after'), null);
});

test('reabrir a mesma sessão devolve lastSeq e includeGps; o estado para de aceitar chaves novas em 200', async () => {
  const { post, open, get } = await start();
  const first = await open('trip:cap');
  assert.deepEqual([first.body.session.lastSeq, first.body.session.includeGps], [-1, false]);
  const url = `/api/live/sessions/${first.body.session.id}/frames`;
  const many = Object.fromEntries(Array.from({ length: LIVE.stateKeys + 5 }, (_, i) => ['k' + i, i]));
  assert.equal((await post(url, { frames: [frame(0, many)] })).status, 200);
  const again = await open('trip:cap');
  assert.deepEqual([again.status, again.body.session.lastSeq], [200, 0]);
  // Chave conhecida continua atualizando; nova não entra
  assert.equal((await post(url, { frames: [frame(1, { k0: 99, novo: 1 })] })).status, 200);
  const { state } = (await get('/api/live')).body;
  assert.equal(state.k0.v, 99);
  assert.equal(state.novo, undefined);
  assert.ok(Object.keys(state).length >= LIVE.stateKeys);
});
