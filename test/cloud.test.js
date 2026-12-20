// Cliente da nuvem contra a API stub, no mesmo processo (createApi, o mesmo do scripts/dev.mjs --stub).
// js/*.js rodam num contexto vm com DOM de mentira, um IndexedDB em memória e um fetch com cookie.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createStub } = require('./live-stub.js');

const root = path.join(__dirname, '..');
const src = f => fs.readFileSync(path.join(root, f), 'utf8');
const esm = f => import(pathToFileURL(path.join(root, f)).href);
const plain = v => JSON.parse(JSON.stringify(v));
const USER_VIN = '9BWZZZ377VT004251';

const stub = () => new Proxy(function () {}, {
  get: (_, k) => (k === Symbol.toPrimitive ? () => '' : k === 'length' ? 0 : k === 'then' ? undefined : stub()),
  set: () => true, apply: () => stub(), construct: () => stub(),
});

/* ---- IndexedDB de mentira (só o que o app usa) ---- */
const rank = k => Array.isArray(k) ? 3 : typeof k === 'string' ? 2 : 1;
function cmp(a, b){
  if (rank(a) !== rank(b)) return rank(a) - rank(b);
  if (!Array.isArray(a)) return a < b ? -1 : a > b ? 1 : 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++){ const c = cmp(a[i], b[i]); if (c) return c; }
  return a.length - b.length;
}
const KeyRange = { bound: (lo, hi) => ({ lo, hi }) };
function fakeIndexedDB(){
  const stores = new Map();
  let version = 0;
  const copy = v => v === undefined ? v : structuredClone(v);
  function store(name){
    const s = stores.get(name);
    if (!s) throw new Error('no store ' + name);
    const keyOf = v => Array.isArray(s.keyPath) ? s.keyPath.map(k => v[k]) : v[s.keyPath];
    const hit = q => q?.lo !== undefined ? r => cmp(keyOf(r), q.lo) >= 0 && cmp(keyOf(r), q.hi) <= 0 : r => q === undefined || cmp(keyOf(r), q) === 0;
    const sorted = q => s.rows.filter(hit(q)).sort((a, b) => cmp(keyOf(a), keyOf(b)));
    return {
      put(v){ const k = keyOf(v); s.rows = s.rows.filter(r => cmp(keyOf(r), k) !== 0); s.rows.push(copy(v)); return { result: k }; },
      get(k){ const req = {}, found = copy(sorted(k)[0]); req.result = found; queueMicrotask(() => req.onsuccess?.()); return req; },
      getAll(q){ return { result: copy(sorted(q)) }; },
      delete(q){ const h = hit(q); s.rows = s.rows.filter(r => !h(r)); return {}; },
      clear(){ s.rows = []; return {}; },
    };
  }
  const db = {
    objectStoreNames: { contains: n => stores.has(n) },
    createObjectStore(name, { keyPath }){
      if (stores.has(name)) throw new Error('ConstraintError ' + name);
      stores.set(name, { keyPath, rows: [] });
    },
    transaction(){
      const tx = { objectStore: store };
      setImmediate(() => tx.oncomplete?.());
      return tx;
    },
    close(){},
  };
  return {
    stores,
    seed(v, make){ version = v; make(db); },
    open(_, v){
      const req = {};
      queueMicrotask(() => {
        req.result = db;
        if (v > version){ const oldVersion = version; version = v; req.onupgradeneeded?.({ oldVersion }); }
        req.onsuccess();
      });
      return req;
    },
  };
}

/* ---- O app num contexto vm ---- */
async function boot({ env = { AUTH_MODE: 'stub' }, idb = fakeIndexedDB(), server, storage = new Map(), noApi = false, fault = null, cookie = '', hostname = 'localhost' } = {}){
  const clock = server?.clock || { t: Date.now() };
  server ||= { api: await createStub({ env, now: () => clock.t }), clock };
  const net = { calls: [], fault: null, cookie, downloads: [] };
  async function fetch(url, opts = {}){
    const method = opts.method || 'GET';
    net.calls.push(method + ' ' + url);
    const fault = net.fault?.(method, url);
    if (fault === 'offline') throw new TypeError('offline');
    if (noApi) return new Response('Not found', { status: 404 });
    if (fault instanceof Response) return fault;
    const headers = { ...opts.headers, host: 'localhost:3000', 'x-real-ip': '127.0.0.1' };
    if (net.cookie) headers.cookie = net.cookie;
    net.keepalive ||= opts.keepalive === true;
    const res = await server.api(new Request('http://localhost:3000' + url, { method, headers, body: opts.body }));
    const set = res.headers.get('set-cookie');
    if (set) net.cookie = /Max-Age=0/.test(set) ? '' : set.split(';')[0];
    if (fault === 'lost') throw new TypeError('resposta perdida');
    return res;
  }
  const events = new EventTarget();
  const ctx = {
    console, Promise, TextEncoder, TextDecoder, URL, URLSearchParams, Blob, atob, structuredClone, CustomEvent, Event, fetch,
    setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {}, requestAnimationFrame: () => 0,
    ResizeObserver: class { observe() {} }, IDBKeyRange: KeyRange, indexedDB: idb,
    document: stub(), navigator: { userAgent: '' }, location: { hash: '', hostname, href: 'http://localhost:3000/#viagens' }, Notification: {},
    localStorage: { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)), removeItem: k => storage.delete(k) },
    addEventListener: (t, f) => events.addEventListener(t, f), dispatchEvent: e => events.dispatchEvent(e),
    matchMedia: () => ({ matches: false, addEventListener() {} }), __now: () => clock.t,
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext('Date.now = () => __now()', ctx);
  const load = f => vm.runInContext(src('js/' + f + '.js'), ctx, { filename: f + '.js' });
  for (const f of ['config', 'engine', 'core', 'gauges', 'cars', 'trips', 'rec']) load(f);
  const run = code => vm.runInContext(code, ctx);
  run('download = (name, text) => __dl(name, text)');
  ctx.__dl = (name, text) => net.downloads.push({ name, text });
  net.fault = fault;
  load('cloud');
  const cloud = run('cloud');
  await cloud.ready;
  await cloud.flush();
  return { ctx, run, cloud, net, clock, server, idb, storage, events };
}

async function signedIn(consent = { gps: false, vin: false }, email = 'a@b.com', opts){
  const app = await boot(opts);
  await app.cloud.sendCode(email);
  await app.cloud.signIn(email, '000000');
  if (consent) await app.cloud.setConsent(consent);
  await app.cloud.flush();
  return app;
}
// Os envios são disparados sem await: espera o que estiver em andamento
const settle = async app => { await app.cloud.flush(); await app.cloud.flush(); };
const itemsOn = async app => plain((await app.cloud.items()).items);
async function bodies(app, itemId){
  const { chunks } = await app.cloud.item(itemId), out = [];
  for (const c of chunks){
    const data = await app.cloud.downloadData();
    out.push(plain(data.items.find(i => i.id === itemId).chunks.find(x => x.seq === c.seq).body));
  }
  return out;
}
const outboxRows = app => app.idb.stores.get('outbox').rows;

// Grava direto no banco uma viagem como a que o rec.js grava (um pedaço a cada 5 s)
function seedTrip(app, t0, nChunks = 20, perChunk = 10){
  const rows = { trips: app.idb.stores.get('trips').rows, chunks: app.idb.stores.get('chunks').rows };
  rows.trips.push({ id: t0, t0, t1: t0 + nChunks * 5000, car: 'carro1', sim: false, n: nChunks * perChunk, keys: ['p0D', 'g:pos'] });
  for (let seq = 0; seq < nChunks; seq++){
    const s = [];
    for (let i = 0; i < perChunk; i++) s.push([t0 + seq * 5000 + i * 100, 'p0D', 40 + i]);
    s.push([t0 + seq * 5000 + 4000, 'g:pos', [-8.05, -34.9, 5]]);
    rows.chunks.push({ trip: t0, seq, s });
  }
  app.run('cfg').runs.push(app.run('cleanRun')({ t0, t1: t0 + nChunks * 5000, car: 'carro1' }));
}

test('sem API o app não mostra nada da nuvem e não fala mais com o servidor', async () => {
  for (const opts of [{ noApi: true }, { env: {} }]){
    const app = await boot(opts);
    assert.equal(app.cloud.state().available, false);
    assert.deepEqual(app.net.calls, ['GET /api/health']);
    await assert.rejects(app.cloud.sendLog(), /não está disponível/);
    await assert.rejects(app.cloud.sendCode('a@b.com'), /não está disponível/);
    assert.equal(app.storage.size, 0);
  }
});

test('login, termo e envio do log; o token não é guardado', async () => {
  const app = await signedIn(null);
  assert.equal(app.cloud.state().needsConsent, true);
  await assert.rejects(app.cloud.sendLog(), /termo/);
  await app.cloud.setConsent({ gps: false, vin: false });
  app.run("log('→ 0100'); log('← 4100BE3EA813')");
  await app.cloud.sendLog();
  await settle(app);
  const [item] = await itemsOn(app);
  assert.equal(item.kind, 'log');
  assert.equal((await bodies(app, item.id))[0].linhas.length, 2);
  assert.equal(outboxRows(app).length, 0);
  assert.doesNotMatch([...app.storage.values()].join(), /eyJ/);
});

test('sem consentimento, GPS e VIN saem no cliente (a regra do servidor confirma)', async () => {
  const { containsGps, containsVin } = await esm('api/_lib/privacy.js');
  const app = await signedIn();
  app.net.fault = m => m === 'GET' ? null : 'offline';   // fica na fila para olhar
  app.run(`ficha.veiculo['Chassi (VIN)'] = '${USER_VIN}'; log('← 0: 49 02 01 39 42 57'); log('VIN ${USER_VIN}')`);
  app.run(`EXPORTS.teste = ['Teste', () => ({ 'Chassi (VIN)': '${USER_VIN}', chassi: 'ABC', lat: -8, sub: { longitude: -34, keys: ['g:pos', 'p0D'] }, s: [[1, 'g:pos', [1, 2, 3]]] })]`);
  seedTrip(app, 1_700_000_000_000, 3);
  await app.cloud.sendLog();
  app.clock.t += 1;
  await app.cloud.sendReport('teste');
  await app.cloud.sendTrip(1_700_000_000_000);
  await settle(app);
  const queued = plain(outboxRows(app));
  assert.equal(queued.length, 3);
  for (const e of queued){
    assert.equal(containsGps(e.body), false, e.clientId);
    assert.equal(containsVin(e.body), false, e.clientId);
    assert.equal(e.meta.vin, undefined);
    assert.doesNotMatch(JSON.stringify(e), new RegExp(USER_VIN));
  }
});

test('com consentimento vai tudo; retirar o termo depois limpa o que ainda está na fila', async () => {
  const app = await signedIn({ gps: true, vin: true });
  app.run(`ficha.veiculo['Chassi (VIN)'] = '${USER_VIN}'`);
  app.net.fault = m => m === 'POST' ? 'offline' : null;
  seedTrip(app, 1_700_000_000_000, 2);
  await app.cloud.sendTrip(1_700_000_000_000);
  await settle(app);
  assert.match(JSON.stringify(outboxRows(app)), /g:pos/);
  app.net.fault = null;
  await app.cloud.setConsent({ gps: false, vin: false });
  app.clock.t += 60_000;
  await settle(app);
  const [item] = await itemsOn(app);
  assert.doesNotMatch(JSON.stringify(await bodies(app, item.id)), /g:pos/);
  assert.equal(outboxRows(app).length, 0);
});

test('viagem junta os pedaços de 5 s e reenviar não duplica', async () => {
  const app = await signedIn({ gps: true, vin: false });
  seedTrip(app, 1_700_000_000_000, 720, 30);   // uma hora
  await app.cloud.sendTrip(1_700_000_000_000);
  await settle(app);
  const puts = app.net.calls.filter(c => c.startsWith('PUT /api/items/')).length;
  assert.ok(puts > 0 && puts < 5, puts + ' envios');
  await app.cloud.sendTrip(1_700_000_000_000);
  await settle(app);
  const items = await itemsOn(app);
  assert.equal(items.length, 1);
  assert.equal((await bodies(app, items[0].id)).flatMap(b => b.s).length, 720 * 31);
  app.run('tripRec').id = 1_700_000_000_000;
  await assert.rejects(app.cloud.sendTrip(1_700_000_000_000), /sendo gravada/);
});

test('sem rede recua e repete; resposta perdida não duplica', async () => {
  const app = await signedIn();
  app.run("log('oi')");
  app.net.fault = (m) => m === 'PUT' ? 'lost' : null;   // o servidor grava, a resposta não volta
  await app.cloud.sendLog();
  await settle(app);
  let [q] = plain(await app.cloud.queue());
  assert.equal(q.tries, 1);
  assert.equal(q.nextAt, app.clock.t + 5000);
  app.net.fault = null;
  await settle(app);
  assert.equal((await app.cloud.queue()).length, 1, 'ainda na espera');
  app.clock.t += 5000;
  await settle(app);
  assert.equal((await app.cloud.queue()).length, 0);
  const items = await itemsOn(app);
  assert.equal(items.length, 1);
  assert.equal((await app.cloud.item(items[0].id)).chunks.length, 1);
});

test('token vencido é renovado; sessão vencida pede login e mantém a fila', async () => {
  const app = await signedIn();
  app.clock.t += 16 * 60_000;
  app.run("log('oi')");
  await app.cloud.sendLog();
  await settle(app);
  assert.equal((await itemsOn(app)).length, 1);
  app.clock.t += 8 * 86400_000;
  await app.cloud.sendLog();
  await settle(app);
  assert.equal(app.cloud.state().user, null);
  assert.equal(outboxRows(app).length, 1);
});

test('429 respeita Retry-After; 413 vira erro sem repetir; 404 descarta', async () => {
  const app = await signedIn();
  const reply = (status, code, headers) => m => m === 'PUT'
    ? new Response(JSON.stringify({ error: { code, message: code } }), { status, headers }) : null;
  const puts = () => app.net.calls.filter(c => c.startsWith('PUT /api/items/')).length;
  app.run("log('oi')");
  app.net.fault = reply(429, 'rate_limited', { 'Retry-After': '120' });
  await app.cloud.sendLog();
  await settle(app);
  app.net.fault = null;
  app.clock.t += 119_000;
  await settle(app);
  assert.equal(puts(), 1);
  app.clock.t += 1000;
  await settle(app);
  assert.equal(puts(), 2);
  assert.equal((await app.cloud.queue()).length, 0);

  app.clock.t += 1;
  app.net.fault = reply(413, 'item_too_large');
  await app.cloud.sendLog();
  await settle(app);
  app.clock.t += 3600_000;
  await settle(app);
  const [q] = plain(await app.cloud.queue());
  assert.equal(q.error, 'item_too_large');
  assert.equal(puts(), 3);
  app.net.fault = null;
  await app.cloud.retry(q.clientId);
  assert.equal((await app.cloud.queue()).length, 0);

  app.clock.t += 1;
  app.net.fault = reply(404, 'not_found');
  await app.cloud.sendLog();
  await settle(app);
  assert.equal((await app.cloud.queue()).length, 0);
});

test('a fila é de quem enfileirou; sair apaga; outra conta não recebe nada', async () => {
  const app = await signedIn();
  app.run("log('segredo de A')");
  app.net.fault = m => m === 'PUT' || m === 'POST' ? 'offline' : null;
  await app.cloud.sendLog();
  await settle(app);
  // Outra aba troca a conta (o cookie muda) sem este app saber
  app.net.fault = null;
  const other = await signedIn({ gps: false, vin: false }, 'b@b.com', { server: app.server });
  app.net.cookie = other.net.cookie;
  app.clock.t += 16 * 60_000;
  await settle(app);
  assert.equal((await itemsOn(other)).length, 0);
  assert.equal(app.cloud.state().user.email, 'b@b.com');
  assert.equal((await app.cloud.queue()).length, 0);
  assert.equal(outboxRows(app).length, 1);
});

test('abrir sem rede: quem já entrou enfileira e envia quando a rede volta', async () => {
  const first = await signedIn();
  const app = await boot({ server: first.server, storage: first.storage, idb: first.idb, cookie: first.net.cookie, fault: () => 'offline' });
  assert.equal(app.cloud.state().available, true);
  app.run("log('na garagem')");
  await app.cloud.sendLog();
  await settle(app);
  assert.equal(outboxRows(app).length, 1);
  app.net.fault = null;
  app.clock.t += 60_000;
  app.events.dispatchEvent(new Event('online'));
  for (let i = 0; i < 100 && outboxRows(app).length; i++) await new Promise(r => setImmediate(r));
  assert.equal(outboxRows(app).length, 0);
});

test('sair sem rede limpa o aparelho e encerra a sessão quando der', async () => {
  const app = await signedIn();
  app.run("log('oi')");
  app.net.fault = () => 'offline';
  await app.cloud.sendLog();
  await settle(app);
  await app.cloud.signOut();
  assert.equal(app.cloud.state().user, null);
  assert.equal(app.storage.get('elm327.cloud'), undefined);
  assert.equal(outboxRows(app).length, 0);
  // Reabre com rede: o cookie antigo não faz o login voltar
  const again = await boot({ server: app.server, storage: app.storage, idb: app.idb, cookie: app.net.cookie });
  assert.equal(again.cloud.state().user, null);
  assert.equal(again.net.cookie, '');
  assert.equal(again.storage.get('elm327.cloud.out'), undefined);
});

test('todo sensor que o app grava sobrevive à exportação e importação', async () => {
  const from = await boot({ noApi: true });
  const t0 = 1_700_000_000_000;
  const keys = plain(from.run('sensorList().map(s => [s.key, !!s.text])'));
  const texts = plain(from.run('[...Object.values(FUEL_SYS), ...Object.values(OBD_STD), ...Object.values(FUEL_TYPE)]'));
  const s = [...keys.map(([k, text], i) => [t0 + i, k, text ? 'B1S1, B1S2' : '-3.1']), ...texts.map((v, i) => [t0 + 1000 + i, 'p03', v])];
  from.idb.stores.get('trips').rows.push({ id: t0, t0, t1: t0 + 2000, car: 'carro1', sim: false });
  from.idb.stores.get('chunks').rows.push({ trip: t0, seq: 0, s });
  const to = await boot({ noApi: true });
  const file = JSON.stringify(await from.run('recExport')());
  assert.equal((await to.run('recImport')(file)).amostrasDescartadas, 0);
  const text = JSON.parse(file);
  text.viagens[0].t0 = t0 + 86400_000;
  text.viagens[0].s = [[String(t0 + 86400_000), 'p0D', 1], [t0 + 86400_000, 'p0D', 1]];
  assert.equal((await to.run('recImport')(JSON.stringify(text))).amostrasDescartadas, 1);
});

test('links: criar, abrir na página, revogar; baixar e apagar a conta', async () => {
  const app = await signedIn();
  app.run("log('<img src=x onerror=alert(1)>')");
  app.run('cfg').profiles[0].name = '<b>carro</b>';
  await app.cloud.sendLog();
  await settle(app);
  const [item] = await itemsOn(app);
  const link = await app.cloud.share(item.id, { days: 1 });
  assert.equal(link.url, 'http://localhost:3000/share.html#t=' + link.token);

  const el = { innerHTML: '' };
  const page = vm.createContext({ URLSearchParams, Promise, setTimeout, addEventListener() {},
    document: { getElementById: () => null }, location: { hash: '#t=' + link.token },
    fetch: (url, o) => app.server.api(new Request('http://localhost:3000' + url, { ...o, headers: { ...o.headers, host: 'localhost:3000' } })) });
  vm.runInContext(src('js/share.js'), page);
  const view = vm.runInContext('shareView', page);
  await view.show(el);
  assert.match(el.innerHTML, /&lt;img src=x/);
  assert.match(el.innerHTML, /&lt;b&gt;carro/);
  assert.doesNotMatch(el.innerHTML, /<img|<b>carro/);

  await app.cloud.downloadData();
  assert.match(app.net.downloads.at(-1).text, /onerror/);
  await app.cloud.revoke((await app.cloud.shares())[0].id);
  await view.show(el);
  assert.match(el.innerHTML, /revogado/);

  await assert.rejects(app.cloud.deleteAccount('apagar'), /APAGAR/);
  await app.cloud.deleteAccount('APAGAR');
  assert.equal(app.cloud.state().user, null);
  assert.equal(app.storage.get('elm327.cloud'), undefined);
});

test('IndexedDB da versão 1 ganha a outbox sem perder as gravações', async () => {
  const idb = fakeIndexedDB();
  idb.seed(1, db => { db.createObjectStore('trips', { keyPath: 'id' }); db.createObjectStore('chunks', { keyPath: ['trip', 'seq'] }); });
  const t0 = 1_700_000_000_000;
  idb.stores.get('trips').rows.push({ id: t0, t0, t1: t0 + 1000, car: 'carro1', sim: false, n: 1, keys: ['p0D'] });
  const app = await boot({ idb, storage: new Map([['elm327.cfg.v1', JSON.stringify({ runs: [{ t0, t1: t0 + 1000 }] })]]) });
  assert.ok(idb.stores.has('outbox'));
  assert.equal(idb.stores.get('trips').rows.length, 1);
  for (let i = 0; i < 100 && !app.run('recHas')(t0); i++) await new Promise(r => setImmediate(r));
  assert.equal(app.run('recHas')(t0), true);
});

test('exportar e importar gravações; arquivo hostil não entra', async () => {
  const from = await boot({ noApi: true });
  const t0 = 1_700_000_000_000;
  seedTrip(from, t0, 4);
  await from.run('recExportFile')();
  const file = from.net.downloads[0].text;

  const to = await boot({ noApi: true });
  const imp = to.run('recImport');
  assert.deepEqual(plain(await imp(file)), { importadas: 1, repetidas: 0, invalidas: 0, semEspaco: 0, amostrasDescartadas: 0 });
  assert.equal(to.run('cfg').runs.length, 1);
  assert.deepEqual(plain((await to.run('recExport')()).viagens[0].s), JSON.parse(file).viagens[0].s);
  assert.equal(plain(await imp(file)).repetidas, 1);
  await to.run('recPrune')();
  assert.equal(to.idb.stores.get('trips').rows.length, 1);

  for (const bad of ['x', '{}', '[]', JSON.stringify({ app: 'ELM327 Scanner', tipo: 'gravacoes', versao: 1, viagens: {} })])
    await assert.rejects(imp(bad), /Arquivo|arquivo/);
  const t1 = t0 + 86400_000;
  const hostile = await imp(JSON.stringify({ app: 'ELM327 Scanner', tipo: 'gravacoes', versao: 1, viagens: [
    null, { t0: 'x', s: [] }, { t0: 5, s: [[5, 'p0D', 1]] },
    { t0: t1, car: '<script>', run: { km: '<img>', car: '__proto__', fuel: '<x>' }, s: [
      [t1, 'p0D', 10], [t1, '__proto__', 1], [t1, '<img>', 1], [t1, 'p0C', '=HYPERLINK("x")'], [t1, 'p0C', { a: 1 }],
      [t1, 'g:pos', [999, 0, 1]], [t1, 'e:acc', '<img>'], ['x', 'p0D', 1], [t1, 'p0D', 1e99], null ] },
  ] }));
  assert.deepEqual(plain(hostile), { importadas: 1, repetidas: 0, invalidas: 3, semEspaco: 0, amostrasDescartadas: 9 });
  const run = to.run('cfg').runs.at(-1);
  assert.deepEqual([run.km, run.car, run.fuel], [0, '', 'mix']);

  // Trinta viagens daqui, mais novas: a importação não pode expulsar nenhuma delas
  const full = await boot({ noApi: true });
  for (let i = 0; i < 30; i++) seedTrip(full, t0 + 86400_000 * (i + 1), 1);
  assert.equal(plain(await full.run('recImport')(file)).semEspaco, 1);
});

test('apagar os dados do aparelho também esvazia a fila', async () => {
  const app = await signedIn();
  app.net.fault = m => m === 'POST' ? 'offline' : null;
  app.run("log('oi')");
  await app.cloud.sendLog();
  await settle(app);
  await app.run('recClear')();
  assert.equal(outboxRows(app).length, 0);
});

test('service worker: /api/ fora do cache e FILES só com arquivos que existem', () => {
  const on = {};
  const ctx = vm.createContext({ URL, location: { origin: 'https://x.test' }, self: { addEventListener: (t, f) => on[t] = f },
    fetch: () => new Promise(() => {}), caches: {} });
  vm.runInContext(src('sw.js'), ctx);
  const touched = url => { let hit = false; on.fetch({ request: { method: 'GET', url }, respondWith: () => hit = true }); return hit; };
  assert.equal(touched('https://x.test/api/health'), false);
  assert.equal(touched('https://x.test/js/cloud.js'), true);
  const files = vm.runInContext('FILES', ctx);
  assert.ok(files.includes('js/cloud.js') && files.includes('js/share.js'));
  for (const f of files) assert.ok(fs.existsSync(path.join(root, f === './' ? '.' : f)), f);
});

test('relatório medido como o banco mede e NUL do adaptador não trava a fila', async () => {
  const app = await signedIn();
  // ~360 KB compactos, mais de 512.000 no texto do jsonb: recusado já no aparelho, não depois na fila
  app.run("EXPORTS.denso = ['Denso', () => ({ v: Array.from({ length: 180000 }, (_, i) => i % 10) })]");
  await assert.rejects(app.cloud.sendReport('denso'), e => e.code === 'payload_too_large');
  assert.equal(outboxRows(app).length, 0);

  app.run("log('← 41 0C\\u000000'); log('ok')");
  await app.cloud.sendLog();
  await settle(app);
  assert.equal(outboxRows(app).length, 0);
  const [item] = await itemsOn(app);
  const [body] = await bodies(app, item.id);
  assert.ok(body.linhas.every(l => !l.includes('\0')));
});

test('no github.io nem pergunta pela API (sem 404 no console)', async () => {
  const app = await boot({ hostname: 'paulpessoa.github.io' });
  assert.equal(app.cloud.state().available, false);
  assert.deepEqual(app.net.calls, []);
});

test('carLabel cortado em 60 não parte emoji, com e sem toWellFormed', async () => {
  for (const old of [false, true]){
    const app = await signedIn();
    if (old) app.run('delete String.prototype.toWellFormed');
    app.run("profOf().name = 'a'.repeat(59) + '🚗'; log('oi')");
    await app.cloud.sendLog();
    await settle(app);
    const [item] = await itemsOn(app);
    assert.equal(item.carLabel, 'a'.repeat(59) + '\uFFFD', 'sem toWellFormed: ' + old);
  }
});

test('banco travado por outra aba: aviso visível, some ao liberar e volta se a aba ficar antiga', async () => {
  const app = await boot({ noApi: true });
  const notice = {}, req = {}, db = { close(){} };
  app.ctx.document = { getElementById: id => id === 'dbNotice' ? notice : stub() };
  app.ctx.indexedDB = { open: () => req };
  app.run('recDb = null');
  const opened = app.run('recOpen()');
  req.onblocked();
  assert.match(notice.textContent, /Feche as outras abas/);
  req.result = db;
  req.onsuccess();
  await opened;
  assert.equal(notice.textContent, '');
  db.onversionchange();
  assert.match(notice.textContent, /Recarregue esta página/);
});

/* ---- Ao vivo (js/live.js) e tokens de agente, contra o stub de test/live-stub.js ---- */
const idle = () => new Promise(r => setTimeout(r, 20));
async function liveApp(consent = { gps: false, vin: false }, liveError = null){
  const app = await signedIn(consent);
  app.server.api.state.liveError = liveError;
  app.run('navigator.onLine = true; var renderAlertBar, dashNeed = () => {}, kickDraw = () => {}');
  for (const f of ['alerts', 'live']) vm.runInContext(src('js/' + f + '.js'), app.ctx, { filename: f + '.js' });
  app.live = app.run('live');
  await idle();
  app.run("link = { kind: 'Demo', name: 'demo', send: async () => {}, close(){} }");
  app.events.dispatchEvent(new Event('connected'));
  app.state = app.server.api.state;
  // Passa o tempo, publica um valor como o laço de leitura faz e espera o envio
  app.value = async (k, v, ms = 2000) => { app.clock.t += ms; app.run(`store.set(${JSON.stringify(k)}, ${JSON.stringify(v)}, Date.now())`); await app.live.flushed(); await idle(); };
  app.frames = () => app.net.calls.filter(c => c.endsWith('/frames')).length;
  return app;
}
const started = async app => { await app.live.start(); await app.live.flushed(); await idle(); return app; };

test('ao vivo: liga, manda a cada 2 s só o que mudou, urgente em 300 ms, para no fim da viagem', async () => {
  const app = await started(await liveApp());
  assert.equal(app.live.active(), true);
  const [session] = app.state.sessions.values();
  assert.match(session.clientId, /^trip:\d+$/);
  assert.ok(session.keys.p0C.name);
  app.clock.t += 300; app.live.tick(); await app.live.flushed();
  assert.deepEqual(app.state.events.map(e => [e[1], e[2]]), [['trip', 'start'], ['link', 'up']]);

  const before = app.frames();
  await app.value('p0C', 900, 500);
  assert.equal(app.frames(), before, 'antes de 2 s não manda');
  await app.value('p0C', 950, 1600);
  assert.equal(app.frames(), before + 1);
  assert.deepEqual(app.state.frames.at(-1).v, { p0C: 950 });
  await app.value('p0C', 950);
  assert.equal(app.frames(), before + 1, 'sem mudança, nada');
  await app.value('p0C', 950, 15000);
  assert.deepEqual(app.state.frames.at(-1).v, {}, 'pulso');

  app.run("dispatchEvent(new CustomEvent('alert', { detail: { k: 'p05', kind: 'high', v: 110 } }))");
  app.clock.t += 300;
  app.live.tick();
  await app.live.flushed();
  assert.deepEqual(plain(app.state.events.at(-1).slice(1)), ['alert', { k: 'p05', kind: 'high', v: 110 }]);

  app.run('runEnd()');
  await idle();
  assert.equal(app.live.active(), false);
  assert.deepEqual(app.state.ends, ['trip_end']);
  assert.deepEqual(app.state.events.at(-1).slice(1), ['trip', 'end']);
});

test('ao vivo: sem rede não enfileira; na volta vão o quadro que falhou e o estado atual, sem repetir', async () => {
  const app = await started(await liveApp());
  app.net.fault = (m, url) => url.includes('/live/') ? 'lost' : null;   // o servidor grava, a resposta se perde
  for (let i = 0; i < 40; i++) await app.value('p0C', 1000 + i);
  assert.ok(app.live.active());
  const sent = app.state.frames.length, calls = app.frames();
  app.net.fault = null;
  await app.value('p0C', 2000, 30000);
  await app.value('p0C', 2001);
  assert.ok(app.frames() - calls <= 2, 'não reenvia a fila');
  assert.equal(app.state.sessions.values().next().value.state.p0C, 2001);
  const seqs = app.state.frames.map(f => f.seq);
  assert.equal(new Set(seqs).size, seqs.length);
  assert.ok(app.state.frames.length - sent <= 2);
});

test('ao vivo: 10 falhas seguidas, cota e recusa do servidor desligam sozinhos', async () => {
  const app = await started(await liveApp());
  app.net.fault = (m, url) => url.includes('/live/') ? 'offline' : null;
  for (let i = 0; i < 12; i++) await app.value('p0C', 1000 + i, 30000);
  assert.equal(app.live.active(), false);
  for (const error of [[429, 'live_quota'], [403, 'live_disabled'], [409, 'live_ended'], [503, 'auth_unavailable']]){
    const other = await started(await liveApp());
    other.state.liveError = error;
    await other.value('p0C', 1234);
    assert.equal(other.live.active(), false, error[1]);
    assert.deepEqual(other.state.ends, []);
  }
});

test('ao vivo: VIN nunca vai, GPS só com o termo, religar na mesma viagem abre outra sessão', async () => {
  for (const gps of [false, true]){
    const app = await liveApp({ gps, vin: true });
    app.run(`ficha.veiculo['Chassi (VIN)'] = '${USER_VIN}'; profOf().name = 'carro ${USER_VIN}'`);
    await started(app);
    app.run("dispatchEvent(new CustomEvent('gpsfix', { detail: { lat: -8.05, lon: -34.9, acc: 5.4 } }))");
    await app.value('p0C', 900);
    assert.equal(app.state.frames.some(f => f.g), gps);
    assert.doesNotMatch(JSON.stringify([...app.state.sessions.values()]) + JSON.stringify(app.state.frames), new RegExp(USER_VIN));
    await app.live.stop('user');
    await started(app);
    assert.equal(app.live.active(), true);
    assert.equal(app.state.sessions.size, 2);
  }
});

test('ao vivo não gasta a cota de escrita da fila de envio; fechar a aba manda o último lote', async () => {
  const app = await started(await liveApp());
  for (let i = 0; i < 80; i++) await app.value('p0C', 1000 + i, 700);
  app.run("log('oi')");
  await app.cloud.sendLog();
  await settle(app);
  assert.equal((await app.cloud.queue()).length, 0);
  app.run("store.set('p0D', 33, Date.now())");
  app.events.dispatchEvent(new Event('pagehide'));
  await idle();
  assert.equal(app.net.keepalive, true);
  assert.equal(app.state.frames.at(-1).v.p0D, 33);
});

test('ao vivo: conta fora da lista (403) ou servidor sem a rota (404) não vê o botão nem transmite', async () => {
  for (const error of [[403, 'live_disabled'], [404, 'not_found']]){
    const app = await liveApp(undefined, error);
    assert.equal(app.live.available(), false);
    await started(app);
    assert.equal(app.live.active(), false);
    assert.deepEqual(app.net.calls.filter(c => c.includes('/live')), ['GET /api/live']);
  }
  assert.equal((await liveApp()).live.available(), true);
});

test('ao vivo: conta liberada depois de abrir a página vê o botão sem recarregar, sem sondar a toda hora', async () => {
  const app = await liveApp(undefined, [403, 'live_disabled']);
  const probes = () => app.net.calls.filter(c => c === 'GET /api/live').length;
  assert.equal(app.live.available(), false);
  app.state.liveError = null;   // o dono pôs a conta em LIVE_ALLOWED_USERS
  for (const ev of ['visibilitychange', 'connected']) app.events.dispatchEvent(new Event(ev));
  app.run("dispatchEvent(new CustomEvent('tab', { detail: 'conta' }))");
  await idle();
  assert.equal(probes(), 1, 'menos de 1 min depois da recusa não pergunta de novo');
  app.clock.t += 61000;
  app.events.dispatchEvent(new Event('visibilitychange'));
  app.events.dispatchEvent(new Event('visibilitychange'));   // em voo: não duplica
  await idle();
  assert.equal(probes(), 2);
  assert.equal(app.live.available(), true);
  app.clock.t += 61000;
  app.run("dispatchEvent(new CustomEvent('tab', { detail: 'agente' }))");
  await idle();
  assert.equal(probes(), 2, 'liberada: não pergunta mais');
});

test('ao vivo sem termo: pede o termo na hora; recusado não liga, aceito liga em seguida', async () => {
  const app = await liveApp(null);
  let asked = 0, accept = false;
  app.ctx.askConsent = async () => { asked++; if (accept) await app.cloud.setConsent({ gps: false, vin: false }); return accept; };
  await started(app);
  assert.equal(asked, 1);
  assert.equal(app.live.active(), false);
  assert.equal(app.state.sessions.size, 0);
  accept = true;
  await started(app);
  assert.equal(asked, 2);
  assert.equal(app.live.active(), true);
});

test('termo antigo (versão 1) pede aceite de novo', async () => {
  const app = await boot();
  await app.cloud.sendCode('a@b.com');
  app.net.fault = (m, url) => url === '/api/consent'
    ? new Response(JSON.stringify({ consent: { gps: true, vin: false, version: 1 } }), { status: 200 }) : null;
  await app.cloud.signIn('a@b.com', '000000');
  assert.equal(app.cloud.state().needsConsent, true);
});

test('tokens de agente: cria, lista, revoga; nada do token fica guardado', async () => {
  const app = await signedIn();
  const { token, info } = await app.cloud.createToken({ name: 'Claude Code', days: 30, includeGps: false });
  assert.match(token, /^elm_pat_/);
  assert.equal((await app.cloud.tokens()).length, 1);
  await app.cloud.revokeToken(info.id);
  assert.ok((await app.cloud.tokens())[0].revokedAt);
  assert.doesNotMatch([...app.storage.values()].join(), /elm_pat_/);
});
