// MCP somente leitura e tokens pessoais (fase 4 de docs/ao-vivo-mcp.md): protocolo das duas eras, ferramentas,
// privacidade (VIN nunca, GPS só com token e termo), limites e a garantia de que nenhuma ferramenta escreve.
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { createMemoryStore } from '../../api/_lib/store.js';
import { TOKENS } from '../../api/_lib/limits.js';
import { setup, STUB_ENV } from './helpers.js';

const VIN = '9BWZZZ377VT004251';
const MODERN = '2026-07-28';
const idOf = email => 'stub_' + createHash('sha256').update(email).digest('hex').slice(0, 24);
const ENV = { ...STUB_ENV, LIVE_ENABLED: '1', LIVE_ALLOWED_USERS: [idOf('ana@example.com'), idOf('bia@example.com')].join(',') };

/** API com o store espionado (`used` = métodos chamados) e o relógio do teste. */
function world(env = { ...ENV }) {
  const time = { t: Date.UTC(2026, 0, 1) };
  const store = createMemoryStore({ now: () => time.t });
  const used = [];
  const spy = new Proxy(store, {
    get: (target, p) => (typeof target[p] === 'function' ? (...a) => { used.push(p); return target[p](...a); } : target[p]),
  });
  const api = setup(env, { store: spy, now: () => time.t });
  return { ...api, env, store, used, advance: s => { time.t += s * 1000; }, now: () => time.t };
}

async function owner(w, { gps = false, includeGps = false, email = 'ana@example.com' } = {}) {
  const user = await w.login(email, { vin: true, gps });
  const res = await w.call('POST', '/api/tokens', { token: user.token, body: { name: 'agente', days: 7, includeGps } });
  assert.equal(res.status, 201);
  return { jwt: user.token, id: user.user.id, pat: res.body.token, info: res.body.info };
}

const rpc = (w, pat, method, params, { id = 1, headers = {} } = {}) =>
  w.call('POST', '/api/mcp', { token: pat, headers, body: { jsonrpc: '2.0', ...(id !== null && { id }), method, params } });

/** Pedido da era 2026-07-28, com _meta e cabeçalhos espelhados. */
const modern = (w, pat, method, params = {}, headers = {}) => rpc(w, pat, method, {
  ...params,
  _meta: { 'io.modelcontextprotocol/protocolVersion': MODERN, 'io.modelcontextprotocol/clientCapabilities': {} },
}, { headers: { 'mcp-protocol-version': MODERN, 'mcp-method': method, ...(method === 'tools/call' && { 'mcp-name': params.name }), ...headers } });

async function call(w, pat, name, args = {}) {
  const res = await rpc(w, pat, 'tools/call', { name, arguments: args }, { headers: { 'mcp-protocol-version': '2025-11-25' } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.result;
}
const data = async (...a) => (await call(...a)).structuredContent;

/** Uma transmissão com GPS (se o termo deixar) e VIN escondido em vários textos. */
async function stream(w, userId, { gps = false, clientId = 'trip:1' } = {}) {
  const { session } = await w.store.openLiveSession(userId, {
    clientId, carLabel: `Gol ${VIN}`, keys: { '0C': { name: 'Rotação', unit: 'rpm' } },
  });
  const t = w.now();
  await w.store.appendLiveFrames(userId, session.id, [
    { seq: 0, t: t - 2000, v: { '0C': 900 }, ...(gps && { g: [-8.05, -34.9, 5] }) },
    { seq: 1, t, v: { '0C': 2100, lat: -8.05, vin: VIN }, e: [[t, 'alert', { k: '0C', kind: 'high', note: VIN }]] },
  ]);
  return session;
}

test('tokens: criar, listar e revogar; o token em claro sai uma vez e não vale como login', async () => {
  const w = world();
  const a = await owner(w);
  assert.match(a.pat, /^elm_pat_[A-Za-z0-9_-]{43}$/);
  const list = await w.call('GET', '/api/tokens', { token: a.jwt });
  assert.equal(list.body.tokens.length, 1);
  assert.ok(!JSON.stringify(list.body).includes(a.pat));
  assert.equal((await w.call('GET', '/api/items', { token: a.pat })).status, 401);
  assert.equal((await w.call('GET', '/api/tokens', { token: a.pat })).status, 401);
  assert.equal((await w.call('GET', '/api/tokens')).status, 401);

  const bia = await w.login('bia@example.com');
  assert.equal((await w.call('DELETE', '/api/tokens/' + a.info.id, { token: bia.token })).status, 404);
  assert.equal((await w.call('DELETE', '/api/tokens/' + a.info.id, { token: a.jwt })).status, 200);
});

test('tokens: validação, termo obrigatório e limite de 5 com 409 token_limit', async () => {
  const w = world();
  const user = await w.login('ana@example.com', null);
  const create = body => w.call('POST', '/api/tokens', { token: user.token, body });
  assert.equal((await create({ name: 'x', days: 7 })).body.error.code, 'consent_required');
  await w.call('PUT', '/api/consent', { token: user.token, body: { vin: false, gps: false, version: 2 } });
  for (const body of [{ days: 7 }, { name: 'x'.repeat(61), days: 7 }, { name: 'x', days: 8 }, { name: 'x', days: 7, includeGps: 'sim' }]) {
    assert.equal((await create(body)).status, 400, JSON.stringify(body));
  }
  for (let i = 0; i < TOKENS.maxActive; i++) assert.equal((await create({ name: 'n' + i, days: 30 })).status, 201);
  const full = await create({ name: 'sexto', days: 90 });
  assert.equal(full.status, 409);
  assert.equal(full.body.error.code, 'token_limit');
  assert.match(full.body.error.message, /5 tokens ativos\. Revogue um/);
});

test('mcp 2025: initialize, initialized (202), tools/list e ping, sem sessão e sem ir ao banco', async () => {
  const w = world();
  const a = await owner(w);
  w.used.length = 0;
  for (const version of ['2025-11-25', '2025-06-18', '2025-03-26']) {
    const res = await rpc(w, a.pat, 'initialize', { protocolVersion: version, capabilities: {}, clientInfo: { name: 'c', version: '1' } });
    assert.equal(res.body.result.protocolVersion, version);
    assert.deepEqual(res.body.result.capabilities, { tools: {} });
    assert.equal(res.headers.get('mcp-session-id'), null);
  }
  const unknown = await rpc(w, a.pat, 'initialize', { protocolVersion: '2099-01-01' });
  assert.equal(unknown.body.result.protocolVersion, '2025-11-25');

  const note = await w.call('POST', '/api/mcp', { token: a.pat, body: { jsonrpc: '2.0', method: 'notifications/initialized' } })
    .catch(e => e); // helpers.call lê JSON; 202 não tem corpo
  assert.ok(note instanceof SyntaxError);

  const list = await rpc(w, a.pat, 'tools/list', {}, { headers: { 'mcp-protocol-version': '2025-11-25' } });
  assert.deepEqual(list.body.result.tools.map(t => t.name),
    ['get_live_status', 'get_live_series', 'wait_for_update', 'list_live_sessions', 'list_items', 'get_trip_summary']);
  assert.ok(list.body.result.tools.every(t => t.annotations.readOnlyHint));
  assert.equal(list.body.result.resultType, undefined);
  assert.deepEqual((await rpc(w, a.pat, 'ping')).body.result, {});
  assert.equal((await rpc(w, a.pat, 'resources/list')).body.error.code, -32601);
  assert.equal((await rpc(w, a.pat, 'tools/list', {}, { headers: { 'mcp-protocol-version': '1999-01-01' } })).status, 400);
  assert.deepEqual(w.used, []);
});

test('mcp 2026-07-28: discover, list, call e as recusas de cabeçalho e versão', async () => {
  const w = world();
  const a = await owner(w);
  const disc = (await modern(w, a.pat, 'server/discover')).body.result;
  assert.deepEqual(disc.supportedVersions, [MODERN]);
  assert.equal(disc.resultType, 'complete');
  assert.ok(disc.ttlMs > 0 && disc.cacheScope && disc._meta['io.modelcontextprotocol/serverInfo'].name);
  const list = (await modern(w, a.pat, 'tools/list')).body.result;
  assert.equal(list.tools.length, 6);
  assert.ok(list.ttlMs > 0);
  const called = await modern(w, a.pat, 'tools/call', { name: 'list_items' });
  assert.equal(called.body.result.resultType, 'complete');
  assert.deepEqual(called.body.result.structuredContent, { items: [] });
  const encoded = '=?base64?' + Buffer.from('list_items').toString('base64') + '?=';
  assert.equal((await modern(w, a.pat, 'tools/call', { name: 'list_items' }, { 'mcp-name': encoded })).status, 200);

  for (const headers of [{ 'mcp-method': 'tools/call' }, { 'mcp-protocol-version': '2025-11-25' }]) {
    const res = await modern(w, a.pat, 'tools/list', {}, headers);
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, -32020);
  }
  assert.equal((await modern(w, a.pat, 'tools/call', { name: 'list_items' }, { 'mcp-name': 'outra' })).body.error.code, -32020);
  const noHeader = await rpc(w, a.pat, 'tools/list', { _meta: { 'io.modelcontextprotocol/protocolVersion': MODERN } });
  assert.equal(noHeader.body.error.code, -32020);
  const old = await rpc(w, a.pat, 'tools/list', { _meta: { 'io.modelcontextprotocol/protocolVersion': '2027-01-01' } },
    { headers: { 'mcp-protocol-version': '2027-01-01' } });
  assert.equal(old.body.error.code, -32022);
  assert.ok(old.body.error.data.supported.includes(MODERN));
  const noMeta = await rpc(w, a.pat, 'tools/list', {}, { headers: { 'mcp-protocol-version': MODERN, 'mcp-method': 'tools/list' } });
  assert.equal(noMeta.body.error.code, -32602);
  for (const method of ['ping', 'initialize', 'subscriptions/listen']) {
    const res = await modern(w, a.pat, method);
    assert.equal(res.status, 404, method);
    assert.equal(res.body.error.code, -32601);
  }
});

test('mcp: transporte (405, Origin, token, corpo)', async () => {
  const w = world();
  const a = await owner(w);
  for (const method of ['GET', 'DELETE']) {
    const res = await w.call(method, '/api/mcp', { token: a.pat });
    assert.equal(res.status, 405);
    assert.equal(res.headers.get('allow'), 'POST');
  }
  assert.equal((await rpc(w, a.pat, 'ping', {}, { headers: { origin: 'https://outro.example' } })).status, 403);
  for (const token of [undefined, a.jwt, 'elm_pat_curto']) assert.equal((await rpc(w, token, 'initialize')).status, 401);
  assert.equal((await w.call('POST', '/api/mcp', { token: a.pat, raw: '{' })).body.error.code, -32700);
  assert.equal((await w.call('POST', '/api/mcp', { token: a.pat, raw: '[]' })).body.error.code, -32600);
  assert.equal((await w.call('POST', '/api/mcp', { token: a.pat, raw: 'x'.repeat(20_000) })).status, 413);
  assert.equal((await rpc(w, a.pat, 'tools/call', { name: 'apagar_tudo' })).body.error.code, -32602);
  assert.equal((await rpc(w, a.pat, 'tools/call', { name: '__proto__' })).body.error.code, -32602);
  assert.equal((await call(w, a.pat, 'list_items', { limit: 999 })).isError, true);
  assert.equal((await call(w, a.pat, 'list_items', { userId: 'outro' })).isError, true);
  assert.equal((await call(w, a.pat, 'get_live_series', { keys: [] })).isError, true);
});

test('mcp: as 6 ferramentas leem pelo caminho do token, sem escrever, sem VIN e sem GPS sem permissão', async () => {
  const w = world();
  const a = await owner(w, { gps: true, includeGps: false });
  const session = await stream(w, a.id, { gps: true });
  await w.store.insertItem(a.id, {
    id: 'item-1', clientId: 'trip:1', kind: 'trip', title: `Viagem ${VIN}`, carLabel: 'Gol', vin: VIN, startedAt: null, createdAt: new Date(w.now()).toISOString(),
  });
  w.used.length = 0;

  const out = [];
  const run = async (name, args) => { const d = await data(w, a.pat, name, args); out.push(d); return d; };
  const status = await run('get_live_status');
  assert.equal(status.live, true);
  assert.deepEqual(status.sensors.find(s => s.key === '0C'), { key: '0C', name: 'Rotação', unit: 'rpm', value: 2100, ageS: 0 });
  assert.equal(status.recentAlerts.length, 1);
  assert.equal(status.session.car.source, 'user');
  assert.equal(status.position, undefined);
  const series = await run('get_live_series', { keys: ['0C', 'lat'] });
  assert.deepEqual(series.series['0C'].points.map(p => p[1]), [900, 2100]);
  assert.deepEqual(series.series.lat.points, []);
  const fresh = await run('wait_for_update', { sessionId: session.id, afterSeq: 0, afterEventId: 0, timeoutS: 1 });
  assert.equal(fresh.frames.length, 1);
  assert.equal(fresh.events.length, 1);
  assert.deepEqual(fresh.cursor, { sessionId: session.id, afterSeq: 1, afterEventId: fresh.events[0].id });
  assert.equal((await run('list_live_sessions')).sessions.length, 1);
  assert.equal((await run('list_items', { kind: 'trip' })).items[0].title.source, 'user');
  const summary = await run('get_trip_summary', { itemId: 'item-1' });
  assert.equal(summary.summary, null);
  assert.deepEqual(summary.live.eventCounts, { alert: 1 });
  assert.equal((await call(w, a.pat, 'get_trip_summary', { itemId: 'nao-existe' })).isError, true);

  const text = JSON.stringify(out);
  assert.ok(!text.includes(VIN) && !text.includes('-8.05') && !text.includes('-34.9'), text);
  assert.deepEqual([...new Set(w.used)].sort(), ['agent', 'touchAgentToken']);
  assert.equal(w.used.filter(m => m === 'touchAgentToken').length, 1);
});

test('mcp: GPS só com token e termo; o token não vê dados de outra conta', async () => {
  const w = world();
  const a = await owner(w, { gps: true, includeGps: true });
  const b = await owner(w, { email: 'bia@example.com' });
  await stream(w, a.id, { gps: true });
  assert.deepEqual((await data(w, a.pat, 'get_live_status')).position, { lat: -8.05, lon: -34.9, accuracyM: 5 });
  assert.equal((await data(w, b.pat, 'get_live_status')).live, false);
  assert.deepEqual((await data(w, b.pat, 'list_live_sessions')).sessions, []);
  // Termo sem GPS tira a posição na hora, mesmo com o token permitindo
  await w.call('PUT', '/api/consent', { token: a.jwt, body: { vin: false, gps: false, version: 2 } });
  assert.equal((await data(w, a.pat, 'get_live_status')).position, undefined);
});

test('mcp: sem viagem, responde do cache por 60 s sem tocar o banco; revogado para em até 60 s', async () => {
  const w = world();
  const a = await owner(w);
  const first = await data(w, a.pat, 'get_live_status');
  assert.deepEqual([first.live, first.retryAfterS], [false, 1800]);
  w.used.length = 0;
  assert.deepEqual(await data(w, a.pat, 'get_live_status'), first);
  assert.deepEqual(await data(w, a.pat, 'wait_for_update'), first);
  assert.deepEqual(w.used, []);
  await w.call('DELETE', '/api/tokens/' + a.info.id, { token: a.jwt });
  w.advance(61);
  assert.equal((await rpc(w, a.pat, 'tools/call', { name: 'get_live_status' })).status, 401);
});

test('mcp: 30 chamadas por minuto por token e tokens recusados limitados por IP', async () => {
  const w = world();
  const a = await owner(w);
  const tool = pat => rpc(w, pat, 'tools/call', { name: 'list_items' });
  for (let i = 0; i < TOKENS.callsPerMinute; i++) assert.equal((await tool(a.pat)).status, 200);
  const limited = await tool(a.pat);
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get('retry-after')) > 0);
  w.advance(61);
  assert.equal((await tool(a.pat)).status, 200);

  for (let i = 0; i < 10; i++) assert.equal((await tool(`elm_pat_${String(i).padStart(43, 'x')}`)).status, 401);
  w.used.length = 0;
  assert.equal((await tool('elm_pat_' + 'y'.repeat(43))).status, 429);
  assert.deepEqual(w.used, []);
});

test('mcp: wait_for_update acorda com dado novo, dá timeout sem nada e percebe viagem nova', async () => {
  const w = world();
  const a = await owner(w);
  const session = await stream(w, a.id);
  const { cursor } = await data(w, a.pat, 'get_live_status');
  assert.deepEqual(await data(w, a.pat, 'wait_for_update', { ...cursor, timeoutS: 1 }), { live: true, timeout: true, cursor });

  setTimeout(() => w.store.appendLiveFrames(a.id, session.id, [{ seq: 2, t: w.now(), v: { '0C': 3000 } }]), 100);
  const next = await data(w, a.pat, 'wait_for_update', { ...cursor, timeoutS: 3 });
  assert.deepEqual(next.frames.map(f => f.values['0C']), [3000]);

  await stream(w, a.id, { clientId: 'trip:2' });
  const other = await data(w, a.pat, 'wait_for_update', { ...next.cursor, timeoutS: 1 });
  assert.equal(other.frames.length, 2);
  assert.notEqual(other.cursor.sessionId, session.id);
});

test('portão: só a lista cria token; desligado, tools/call não toca o banco; fora da lista é recusado', async () => {
  const w = world();
  const a = await owner(w);
  const eva = await w.login('eva@example.com');
  const denied = await w.call('POST', '/api/tokens', { token: eva.token, body: { name: 'x', days: 7 } });
  assert.deepEqual([denied.status, denied.body.error.code], [403, 'live_disabled']);
  const tool = () => rpc(w, a.pat, 'tools/call', { name: 'list_items' });

  w.env.LIVE_ENABLED = '0';
  w.used.length = 0;
  assert.equal((await tool()).body.error.code, 'live_disabled');
  assert.equal((await rpc(w, a.pat, 'tools/list')).status, 200);
  assert.deepEqual(w.used, []);
  // Listar e revogar continuam valendo com tudo desligado
  assert.equal((await w.call('GET', '/api/tokens', { token: a.jwt })).status, 200);

  // Tirado da lista depois de criar o token (nova instância, mesmo store)
  const out = setup({ ...ENV, LIVE_ALLOWED_USERS: idOf('bia@example.com') }, { store: w.store, now: w.now });
  const res = await rpc({ ...w, call: out.call }, a.pat, 'tools/call', { name: 'list_items' });
  assert.deepEqual([res.status, res.body.error.code], [403, 'live_disabled']);
});
