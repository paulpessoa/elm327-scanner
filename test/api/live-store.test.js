// Ao vivo e tokens do MCP no store (fase 1 de docs/ao-vivo-mcp.md). A mesma bateria roda no store em memória
// (sempre) e no store do Neon contra um Postgres de verdade (só com ELM_PG_*, como neon-pg.test.js; montagem em
// docs/fase0.md, "Testar o SQL sem a nuvem", com db/001_init.sql e db/002_live_mcp.sql aplicados).
// No fim, o contrato do store do Neon com um `sql` falso (roda na CI) e o portão LIVE_ENABLED/LIVE_ALLOWED_USERS.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { createMemoryStore } from '../../api/_lib/store.js';
import { createNeonStore } from '../../api/_lib/neon-store.js';
import { CONSENT_VERSION, LIVE, liveGate } from '../../api/_lib/limits.js';
import { fakeSql, pgSql } from './sqldouble.js';

const { ELM_PG_APP, ELM_PG_MAINT, ELM_PG_OWNER, ELM_DEPS_DIR } = process.env;
const pgSkip = !(ELM_PG_APP && ELM_PG_MAINT && ELM_PG_OWNER && ELM_DEPS_DIR) && 'sem ELM_PG_* (Postgres local)';
const pg = pgSkip ? null : createRequire(join(ELM_DEPS_DIR, 'noop.js'))('pg');
const run = randomBytes(4).toString('hex');
const VIN = '9BWZZZ377VT004251';
const newHash = () => createHash('sha256').update(randomBytes(32)).digest('hex');
let n = 0;
const uid = tag => `${tag}-${run}-${++n}`;

async function owner(text, params = []) {
  const c = new pg.Client({ connectionString: ELM_PG_OWNER });
  await c.connect();
  try {
    await c.query('begin');
    // O dono também é filtrado (FORCE): desliga só nesta transação para preparar cenários
    for (const t of ['live_session', 'live_usage', 'agent_token']) {
      await c.query(`alter table app.${t} no force row level security; alter table app.${t} disable row level security`);
    }
    const rows = (await c.query(text, params)).rows;
    for (const t of ['live_session', 'live_usage', 'agent_token']) {
      await c.query(`alter table app.${t} enable row level security; alter table app.${t} force row level security`);
    }
    await c.query('commit');
    return rows;
  } catch (e) {
    await c.query('rollback').catch(() => {});
    throw e;
  } finally { await c.end(); }
}

// Cada backend sabe "envelhecer" uma sessão ou um token; o resto da bateria é igual.
const backends = {
  memory: {
    skip: false,
    async make(opts = {}) {
      const clock = { t: Date.UTC(2026, 5, 1, 12, 0, 0) };
      const store = createMemoryStore({ now: () => clock.t, ...opts });
      return {
        store,
        idle: async (_id, secs) => { clock.t += secs * 1000; },
        expireToken: async () => { clock.t += 91 * 86400_000; },
        ageToken: async () => { clock.t += 61_000; },
      };
    },
  },
  neon: {
    skip: pgSkip,
    async make(opts = {}) {
      const store = await createNeonStore({ sql: pgSql(pg, ELM_PG_APP), ...opts });
      return {
        store,
        idle: (id, secs) => owner(`update app.live_session set last_at = last_at - make_interval(secs => $2::int)
          where id = $1`, [id, secs]),
        expireToken: hash => owner(`update app.agent_token set created_at = now() - interval '10 days', expires_at = now() - interval '1 second'
          where token_hash = decode($1, 'hex')`, [hash]),
        ageToken: hash => owner(`update app.agent_token set last_used_at = last_used_at - interval '61 seconds' where token_hash = decode($1, 'hex')`, [hash]),
      };
    },
  },
};

const consent = (store, userId, gps = false) => store.putConsent(userId, { vin: false, gps, version: CONSENT_VERSION, acceptedAt: new Date().toISOString() });
const frame = (seq, v, extra = {}) => ({ seq, t: 1780000000000 + seq * 2000, v, ...extra });
const code = async p => { try { await p; return 'ok'; } catch (e) { return e.code; } };

for (const [name, b] of Object.entries(backends)) {
  describe(`store ${name}: ao vivo e tokens`, { skip: b.skip }, () => {
    test('abrir pede o termo atual; uma sessão por usuário; clientId de sessão encerrada dá live_ended', async () => {
      const { store } = await b.make();
      const u = uid('open');
      assert.equal(await code(store.openLiveSession(u, { clientId: 'trip:1' })), 'consent_required');
      await store.putConsent(u, { vin: false, gps: false, version: CONSENT_VERSION - 1, acceptedAt: new Date().toISOString() });
      assert.equal(await code(store.openLiveSession(u, { clientId: 'trip:1' })), 'consent_required');
      await consent(store, u);

      const a = await store.openLiveSession(u, { clientId: 'trip:1', carLabel: 'Gol', keys: { p0c: { name: 'RPM', unit: 'rpm' } } });
      assert.equal(a.created, true);
      assert.deepEqual([a.session.active, a.session.lastSeq, a.session.includeGps, a.session.keys.p0c.unit], [true, -1, false, 'rpm']);
      assert.equal(Date.parse(a.session.maxEndsAt) - Date.parse(a.session.startedAt), LIVE.maxSessionS * 1000);
      const again = await store.openLiveSession(u, { clientId: 'trip:1' });
      assert.deepEqual([again.created, again.session.id], [false, a.session.id]);

      const c = await store.openLiveSession(u, { clientId: 'trip:2' });
      assert.notEqual(c.session.id, a.session.id);
      const list = await store.listLiveSessions(u);
      assert.deepEqual(list.map(s => [s.id, s.active, s.endReason]), [[c.session.id, true, null], [a.session.id, false, 'server']]);
      assert.equal(await code(store.openLiveSession(u, { clientId: 'trip:1' })), 'live_ended');
    });

    test('estado: acima de LIVE.stateKeys chaves, as novas param de entrar e as conhecidas seguem atualizando', async () => {
      const { store } = await b.make();
      const u = uid('cap');
      await consent(store, u);
      const { session } = await store.openLiveSession(u, { clientId: 'trip:cap' });
      const many = Object.fromEntries(Array.from({ length: LIVE.stateKeys }, (_, i) => ['k' + i, i]));
      await store.appendLiveFrames(u, session.id, [frame(0, many)]);
      await store.appendLiveFrames(u, session.id, [frame(1, { k0: 99, novo: 1 })]);
      const { state } = (await store.getLive(u)).session;
      assert.equal(Object.keys(state).length, LIVE.stateKeys);
      assert.deepEqual([state.k0.v, state.novo], [99, undefined]);
      // O quadro fica guardado inteiro: só o estado tem teto
      const page = await store.listLiveFrames(u, session.id, { afterSeq: 0 });
      assert.deepEqual(page.frames[0].v, { k0: 99, novo: 1 });
    });

    test('lote: ack, seq repetido ignorado (eventos também), estado com o último valor e leituras por cursor', async () => {
      const { store } = await b.make();
      const u = uid('push');
      await consent(store, u);
      const { session } = await store.openLiveSession(u, { clientId: 'trip:p' });
      const r1 = await store.appendLiveFrames(u, session.id, [
        frame(0, { p0c: 900, p0d: 0 }),
        frame(1, { p0c: 950 }, { e: [[1780000002000, 'brk', 0.5]] }),
        frame(1, { p0c: 1 }, { e: [[1, 'acc', 9]] }), // repetido no mesmo lote: vale o primeiro
      ]);
      assert.deepEqual(r1, { ack: 1 });
      // Reenvio do mesmo lote (idempotente) e um quadro atrasado (seq menor não mexe no estado)
      assert.deepEqual(await store.appendLiveFrames(u, session.id, [frame(1, { p0c: 950 }, { e: [[1780000002000, 'brk', 0.5]] })]), { ack: 1 });
      assert.deepEqual(await store.appendLiveFrames(u, session.id, [frame(3, { p0d: 40 }, { e: [[1780000006000, 'alert', { k: 'p05', kind: 'max', v: 110 }]] })]), { ack: 3 });
      assert.deepEqual(await store.appendLiveFrames(u, session.id, [frame(2, { p0c: 5 })]), { ack: 3 });

      const live = await store.getLive(u);
      assert.equal(live.session.id, session.id);
      assert.deepEqual(live.session.state, { p0c: { v: 950, t: 1780000002000 }, p0d: { v: 40, t: 1780000006000 } });
      assert.deepEqual(live.events.map(e => [e.kind, e.t]), [['brk', 1780000002000], ['alert', 1780000006000]]);
      assert.deepEqual(live.events[1].v, { k: 'p05', kind: 'max', v: 110 });
      assert.equal(live.session.lastSeq, 3);

      const page = await store.listLiveFrames(u, session.id, { afterSeq: 0, limit: 2 });
      assert.deepEqual(page.frames.map(f => [f.seq, f.t, f.v]), [[1, 1780000002000, { p0c: 950 }], [2, 1780000004000, { p0c: 5 }]]);
      assert.equal(page.last, 3);
      assert.ok(page.frames.every(f => !('g' in f)));
      const since = await store.listLiveFrames(u, session.id, { sinceMs: 1780000004000 });
      assert.deepEqual(since.frames.map(f => f.seq), [2, 3]);

      const evs = await store.listLiveEvents(u, session.id, {});
      assert.equal(evs.events.length, 2);
      const after = await store.listLiveEvents(u, session.id, { afterId: evs.events[0].id });
      assert.deepEqual([after.events.map(e => e.kind), after.last], [['alert'], evs.events[1].id]);
      assert.deepEqual((await store.listLiveEvents(u, session.id, { kinds: ['brk'] })).events.map(e => e.kind), ['brk']);
      assert.deepEqual((await store.listLiveEvents(u, session.id, { afterId: after.last })).events, []);

      assert.equal(await code(store.appendLiveFrames(u, session.id, [frame(9, {}, { e: [[1, 'nao-existe', 1]] })])), 'invalid_request');
    });

    test('GPS: recusado sem termo; com termo vai para o estado; outro usuário não enxerga nada', async () => {
      const { store } = await b.make();
      const u = uid('gps'), other = uid('other');
      await consent(store, u, false);
      await consent(store, other, true);
      const s1 = (await store.openLiveSession(u, { clientId: 'trip:g1' })).session;
      assert.equal(await code(store.appendLiveFrames(u, s1.id, [frame(0, { p0c: 1 }, { g: [-8.05, -34.9, 5] })])), 'gps_not_allowed');
      await consent(store, u, true);
      // A sessão guardou o termo do início (sem GPS): continua recusando
      assert.equal(await code(store.appendLiveFrames(u, s1.id, [frame(0, { p0c: 1 }, { g: [-8.05, -34.9, 5] })])), 'gps_not_allowed');
      const s2 = (await store.openLiveSession(u, { clientId: 'trip:g2' })).session;
      assert.equal(s2.includeGps, true);
      await store.appendLiveFrames(u, s2.id, [frame(0, { p0c: 1 }, { g: [-8.05, -34.9, 5] }), frame(1, { p0c: 2 })]);
      const live = await store.getLive(u);
      assert.deepEqual(live.session.lastGps, [-8.05, -34.9, 5]);
      assert.deepEqual((await store.listLiveFrames(u, s2.id)).frames[0].g, [-8.05, -34.9, 5]);

      assert.equal(await code(store.appendLiveFrames(other, s2.id, [frame(5, { p0c: 1 })])), 'not_found');
      assert.equal(await store.listLiveFrames(other, s2.id), null);
      assert.equal(await store.listLiveEvents(other, s2.id), null);
      assert.equal(await store.endLiveSession(other, s2.id, 'user'), null);
      assert.deepEqual(await store.getLive(other), { session: null, events: [] });
      assert.equal(await store.listLiveFrames(u, 'nao-e-uuid'), null);
      assert.equal(await code(store.appendLiveFrames(u, 'nao-e-uuid', [])), 'not_found');
    });

    test('encerrar, ficar parado (idle) e passar do limite de lotes por minuto', async () => {
      const { store, idle } = await b.make();
      const u = uid('end');
      await consent(store, u);
      const s = (await store.openLiveSession(u, { clientId: 'trip:e' })).session;
      assert.equal(await code(store.endLiveSession(u, s.id, 'bogus')), 'invalid_request');
      const end = await store.endLiveSession(u, s.id, 'trip_end');
      assert.deepEqual([end.already, end.session.active, end.session.endReason], [false, false, 'trip_end']);
      const twice = await store.endLiveSession(u, s.id, 'user');
      assert.deepEqual([twice.already, twice.session.endReason], [true, 'trip_end']);
      assert.equal(await code(store.appendLiveFrames(u, s.id, [frame(0, {})])), 'live_ended');

      const q = (await store.openLiveSession(u, { clientId: 'trip:i' })).session;
      await idle(q.id, LIVE.idleS + 1);
      const quiet = await store.getLive(u);
      assert.deepEqual([quiet.session.id, quiet.session.active, quiet.session.endReason, quiet.session.endedAt], [q.id, false, 'idle', null]);
      assert.equal(await code(store.appendLiveFrames(u, q.id, [frame(0, {})])), 'live_ended');
      assert.ok((await store.getLive(u)).session.endedAt, 'a escrita fechou de verdade');

      // Balde novo: as tentativas acima também contaram
      const w = uid('rate');
      await consent(store, w);
      const r = (await store.openLiveSession(w, { clientId: 'trip:r' })).session;
      for (let i = 0; i < LIVE.batchesPerMinute; i++) await store.appendLiveFrames(w, r.id, [frame(i, { p0c: i })]);
      let err;
      try { await store.appendLiveFrames(w, r.id, [frame(99, {})]); } catch (e) { err = e; }
      assert.equal(err.code, 'rate_limited');
      const retry = Number(err.headers['Retry-After']);
      assert.ok(retry >= 1 && retry <= 60, String(retry));
      // O balde 'l:' não é o 'w:' das outras escritas
      assert.equal(await store.hit('w:' + w, 60, 60_000), 0);
    });

    test('minutos do dia: abrir recusa e o lote encerra a sessão com quota', async () => {
      const { store } = await b.make({ liveQuota: { user: 1, global: 1_000_000 } });
      const u = uid('quota');
      await consent(store, u);
      const s = (await store.openLiveSession(u, { clientId: 'trip:q1' })).session; // conta o minuto 1 de 1
      assert.equal(await code(store.appendLiveFrames(u, s.id, [frame(0, {})])), 'live_quota');
      assert.equal((await store.listLiveSessions(u))[0].endReason, 'quota');
      assert.equal(await code(store.openLiveSession(u, { clientId: 'trip:q2' })), 'live_quota');
    });

    test('tokens: no máximo 5 ativos, revogar libera; leitura por token sem VIN e GPS só com permissão', async () => {
      const { store, expireToken, ageToken } = await b.make();
      const u = uid('tok'), stranger = uid('tok-x');
      await consent(store, u, true);
      const hashes = [];
      for (let i = 0; i < 5; i++) {
        const h = newHash();
        hashes.push(h);
        const info = await store.insertAgentToken(u, { hash: h, name: 'Claude ' + i, days: 30, includeGps: i === 1 });
        assert.deepEqual([info.name, info.revokedAt, info.lastUsedAt], ['Claude ' + i, null, null]);
        assert.ok(!JSON.stringify(info).includes(h));
      }
      assert.equal(await code(store.insertAgentToken(u, { hash: newHash(), name: 'sexto', days: 7 })), 'token_limit');
      assert.equal(await code(store.insertAgentToken(u, { hash: newHash(), name: 'x', days: 365 })), 'invalid_request');
      const list = await store.listAgentTokens(u);
      assert.equal(list.length, 5);
      assert.ok(!JSON.stringify(list).includes(hashes[0]));
      assert.equal(await store.revokeAgentToken(stranger, list[0].id), false);
      assert.equal(await store.revokeAgentToken(u, list.find(t => t.name === 'Claude 4').id), true);
      await store.insertAgentToken(u, { hash: newHash(), name: 'sexto', days: 7 });

      // Dados: item com VIN no campo e no título; sessão com GPS
      await store.insertItem(u, { id: randomUUID(), clientId: 'c-vin', kind: 'trip', title: 'Carro ' + VIN, carLabel: 'Gol', vin: VIN, startedAt: null });
      const s = (await store.openLiveSession(u, { clientId: 'trip:t', carLabel: 'Gol ' + VIN })).session;
      await store.appendLiveFrames(u, s.id, [frame(0, { p0c: 900 }, { g: [-8, -34, 5], e: [[1, 'dtc', { codes: ['P0300'] }]] })]);

      // GPS fora de `g` (como a gravação guarda, 'g:pos', ou lat/lon): o dono vê, nenhum token vê
      await store.appendLiveFrames(u, s.id, [frame(1, { 'g:pos': [-8, -34, 5], lat: -8, p0d: 30 })]);
      assert.deepEqual((await store.getLive(u)).session.state['g:pos'].v, [-8, -34, 5]);
      const noGps = store.agent(hashes[0]), withGps = store.agent(hashes[1]);
      for (const tok of [noGps, withGps]) {
        const seen = JSON.stringify([await tok.getLive(), await tok.listLiveFrames(s.id)]);
        assert.ok(!seen.includes('g:pos') && !seen.includes('"lat"'), seen);
        assert.ok(seen.includes('p0d'));
      }
      const st = await noGps.getLive();
      assert.equal(st.token.userId, u);
      assert.equal(st.data.session.id, s.id);
      assert.equal(st.data.session.lastGps, null);
      assert.ok(!JSON.stringify(st).includes(VIN), 'VIN nunca sai por token');
      assert.deepEqual(st.data.events.map(e => e.v), [{ codes: ['P0300'] }]);
      assert.ok(!('g' in (await noGps.listLiveFrames(s.id)).data.frames[0]));
      assert.deepEqual((await withGps.getLive()).data.session.lastGps, [-8, -34, 5]);
      assert.deepEqual((await withGps.listLiveFrames(s.id)).data.frames[0].g, [-8, -34, 5]);
      const items = (await noGps.listItems()).data;
      assert.deepEqual([items.length, items[0].vin], [1, null]);
      assert.ok(!JSON.stringify(items).includes(VIN));
      assert.equal((await noGps.listLiveSessions()).data.length, 1);
      assert.equal((await noGps.listLiveEvents(s.id, { kinds: ['dtc'] })).data.events.length, 1);
      assert.equal((await noGps.listLiveFrames('nao-e-uuid')).data, null);

      // Termo atual sem GPS: some também do token que permitia
      await consent(store, u, false);
      assert.equal((await withGps.getLive()).data.session.lastGps, null);

      // Revogado, desconhecido, malformado e vencido: null
      assert.equal(await store.agent(hashes[4]).getLive(), null);
      assert.equal(await store.agent(newHash()).getLive(), null);
      assert.equal(await store.agent('xyz').listItems(), null);
      await store.touchAgentToken(u, hashes[0]);
      const used = (await store.listAgentTokens(u)).find(t => t.name === 'Claude 0').lastUsedAt;
      assert.ok(used);
      await store.touchAgentToken(u, hashes[0]);
      assert.equal((await store.listAgentTokens(u)).find(t => t.name === 'Claude 0').lastUsedAt, used, 'no máximo 1 vez por minuto');
      await ageToken(hashes[0]);
      await store.touchAgentToken(u, hashes[0]);
      assert.notEqual((await store.listAgentTokens(u)).find(t => t.name === 'Claude 0').lastUsedAt, used);
      await store.touchAgentToken(stranger, hashes[0]); // de outro usuário: nada
      await expireToken(hashes[0]);
      assert.equal(await store.agent(hashes[0]).getLive(), null);
    });

    test('exportar inclui sessões e tokens; apagar a conta leva tudo do ao vivo', async () => {
      const { store } = await b.make();
      const u = uid('del');
      await consent(store, u);
      const h = newHash();
      await store.insertAgentToken(u, { hash: h, name: 'agente', days: 7 });
      const s = (await store.openLiveSession(u, { clientId: 'trip:d' })).session;
      await store.appendLiveFrames(u, s.id, [frame(0, { p0c: 1 }, { e: [[1, 'trip', 'start']] })]);
      const dump = await store.exportUser(u);
      assert.deepEqual([dump.liveSessions.length, dump.agentTokens.length], [1, 1]);
      assert.ok(!JSON.stringify(dump).includes(h));
      await store.deleteUser(u);
      assert.deepEqual(await store.getLive(u), { session: null, events: [] });
      assert.deepEqual(await store.listAgentTokens(u), []);
      assert.equal(await store.agent(h).getLive(), null);
      assert.equal(await store.listLiveFrames(u, s.id), null);
    });
  });
}

describe('Postgres: RLS do ao vivo e do caminho do token', { skip: pgSkip }, () => {
  const tx = async (url, statements) => {
    const c = new pg.Client({ connectionString: url });
    await c.connect();
    try {
      await c.query('begin');
      const out = [];
      for (const [text, params = []] of statements) out.push((await c.query(text, params)).rows);
      await c.query('commit');
      return out;
    } catch (e) {
      await c.query('rollback').catch(() => {});
      throw e;
    } finally { await c.end(); }
  };
  const asToken = hash => [
    [`select set_config('app.token_hash', $1, true)`, [hash]],
    [`select set_config('app.user_id', coalesce((select user_id from app.agent_token where token_hash = app.token_hash()
       and revoked_at is null and expires_at > now()), ''), true)`],
  ];
  const sqlstate = async p => { try { await p; return 'ok'; } catch (e) { return e.code; } };

  test('outro usuário e sessão sem contexto não veem nada; token só lê e só a própria linha', async () => {
    const store = await createNeonStore({ sql: pgSql(pg, ELM_PG_APP) });
    const a = uid('rls-a'), b2 = uid('rls-b');
    await consent(store, a, true);
    await consent(store, b2);
    const s = (await store.openLiveSession(a, { clientId: 'trip:rls' })).session;
    await store.appendLiveFrames(a, s.id, [frame(0, { p0c: 1 }, { e: [[1, 'link', 'up']] })]);
    const h1 = newHash(), h2 = newHash(), hr = newHash();
    await store.insertAgentToken(a, { hash: h1, name: 'um', days: 7 });
    await store.insertAgentToken(a, { hash: h2, name: 'dois', days: 7 });
    const revoked = await store.insertAgentToken(a, { hash: hr, name: 'revogado', days: 7 });
    await store.revokeAgentToken(a, revoked.id);

    const count = `select (select count(*) from app.live_session where user_id = $1)::int as s,
      (select count(*) from app.live_frame f join app.live_session x on x.id = f.session_id where x.user_id = $1)::int as f,
      (select count(*) from app.live_event)::int as e, (select count(*) from app.agent_token where user_id = $1)::int as t`;
    const [, [asB]] = await tx(ELM_PG_APP, [[`select set_config('app.user_id', $1, true)`, [b2]], [count, [a]]]);
    assert.deepEqual(asB, { s: 0, f: 0, e: 0, t: 0 });
    const [[none]] = await tx(ELM_PG_APP, [[count, [a]]]);
    assert.deepEqual(none, { s: 0, f: 0, e: 0, t: 0 });
    // B não grava na sessão de A
    assert.equal(await sqlstate(tx(ELM_PG_APP, [[`select set_config('app.user_id', $1, true)`, [b2]],
      [`insert into app.live_frame (session_id, seq, t, body) values ($1, 50, now(), '{}')`, [s.id]]])), '42501');

    // Token válido: vê as linhas de A, mas só a própria linha de token
    const [, , [asTok]] = await tx(ELM_PG_APP, [...asToken(h1), [count, [a]]]);
    assert.deepEqual([asTok.s, asTok.f, asTok.t], [1, 1, 1]);
    // Token revogado: app.uid() nulo, nada aparece
    const [, , [asRev]] = await tx(ELM_PG_APP, [...asToken(hr), [count, [a]]]);
    assert.deepEqual(asRev, { s: 0, f: 0, e: 0, t: 0 });
    // Mesmo com app.user_id preenchido pelo token, não cria nem revoga tokens
    assert.equal(await sqlstate(tx(ELM_PG_APP, [...asToken(h1),
      [`insert into app.agent_token (token_hash, user_id, name, expires_at) values (decode($1, 'hex'), $2, 'x', now() + interval '1 day')`, [newHash(), a]]])), '42501');
    const [, , upd] = await tx(ELM_PG_APP, [...asToken(h1), [`update app.agent_token set revoked_at = now() where user_id = $1 returning 1`, [a]]]);
    assert.equal(upd.length, 0);
    assert.equal((await store.agent(h2).getLive()).data.session.id, s.id, 'o outro token continua valendo');

    // Transação somente leitura: qualquer escrita é recusada pelo próprio Postgres (25006)
    for (const write of [
      [`insert into app.consent (user_id, vin, gps, version) values ($1, true, true, 2) on conflict (user_id) do update set vin = true`, [a]],
      [`update app.item set title = 'x' where user_id = $1`, [a]],
      [`update app.live_session set ended_at = now(), end_reason = 'user' where user_id = $1`, [a]],
      [`delete from app.live_frame`],
      [`select app.live_append($1::uuid, '[]'::jsonb, 2, 'l:x', 40, 240, 600, 120, 14400)`, [s.id]],
    ]) {
      assert.equal(await sqlstate(tx(ELM_PG_APP, [['set transaction read only'], ...asToken(h1), write])), '25006', write[0]);
    }
  });

  test('app_maint só lê e apaga; a retenção leva o ao vivo com mais de 48 h e o cron antigo continua lendo 3 colunas', async () => {
    const store = await createNeonStore({ sql: pgSql(pg, ELM_PG_APP) });
    const u = uid('purge');
    await consent(store, u);
    const old = (await store.openLiveSession(u, { clientId: 'trip:old' })).session;
    await store.appendLiveFrames(u, old.id, [frame(0, { p0c: 1 }, { e: [[1, 'trip', 'start']] })]);
    await store.endLiveSession(u, old.id, 'trip_end');
    const fresh = (await store.openLiveSession(u, { clientId: 'trip:new' })).session;
    await owner(`update app.live_session set started_at = now() - interval '50 hours', last_at = now() - interval '50 hours',
      ended_at = now() - interval '49 hours' where id = $1`, [old.id]);
    const h = newHash();
    await store.insertAgentToken(u, { hash: h, name: 'velho', days: 7 });
    await owner(`update app.agent_token set created_at = now() - interval '60 days', expires_at = now() - interval '53 days' where token_hash = decode($1, 'hex')`, [h]);

    assert.equal(await sqlstate(tx(ELM_PG_MAINT, [[`insert into app.live_usage (day, user_id) values (current_date, 'x')`]])), '42501');
    assert.equal(await sqlstate(tx(ELM_PG_MAINT, [[`update app.agent_token set revoked_at = now()`]])), '42501');
    const [[row]] = await tx(ELM_PG_MAINT, [['select * from app.purge_stale()']]);
    assert.deepEqual(Object.keys(row), ['items_deleted', 'shares_deleted', 'rate_rows_deleted']);
    const left = await owner(`select (select count(*) from app.live_session where user_id = $1)::int as s,
      (select count(*) from app.agent_token where user_id = $1)::int as t`, [u]);
    assert.deepEqual(left[0], { s: 1, t: 0 });
    assert.equal((await store.listLiveSessions(u))[0].id, fresh.id);
    assert.equal(await store.listLiveFrames(u, old.id), null);
  });
});

describe('store do Neon com sql falso (contrato, sem banco)', () => {
  const UID = 'user-live-1';
  const SID = '0b6f5c9e-6a39-4a3c-9a43-2d3b8b1f0e11';
  const HASH = 'cd'.repeat(32);
  const sessionRow = {
    id: SID, client_id: 'trip:1', car_label: null, keys: {}, include_gps: false, started_at: new Date(), last_at: new Date(),
    ended_at: null, end_reason: null, last_seq: 3, state: {}, last_gps: null, db_now: new Date(), was: null,
    seq: 0, t: new Date(), body: { v: {} }, kind: 'trip', ok: 1, chunks: [],
  };

  test('toda operação do dono começa com app.user_id local e nunca põe o id no texto', async () => {
    const calls = [];
    const { sql, log } = fakeSql(q => q.map(x => (/live_open/.test(x.text) ? [{ r: { status: 'created' } }]
      : /live_append/.test(x.text) ? [{ r: { status: 'ok', ack: 3 } }]
      : /agent_token/.test(x.text) ? [{ id: SID, name: 'x', include_gps: false, created_at: new Date(), expires_at: new Date() }]
      : [sessionRow])));
    const store = await createNeonStore({ sql });
    await store.openLiveSession(UID, { clientId: 'trip:1' });
    await store.appendLiveFrames(UID, SID, [frame(0, {})]);
    await store.endLiveSession(UID, SID, 'user');
    await store.getLive(UID);
    await store.listLiveSessions(UID);
    await store.listLiveFrames(UID, SID);
    await store.listLiveEvents(UID, SID);
    await store.insertAgentToken(UID, { hash: HASH, name: 'x', days: 7 });
    await store.listAgentTokens(UID);
    await store.revokeAgentToken(UID, SID);
    await store.touchAgentToken(UID, HASH);
    await store.exportUser(UID);
    await store.deleteUser(UID);
    calls.push(...log);
    assert.equal(calls.length, 14);
    for (const t of calls) {
      assert.match(t[0].text, /^select set_config\('app\.user_id', \$1, true\)$/);
      assert.deepEqual(t[0].params, [UID]);
      for (const q of t.slice(1)) {
        assert.ok(!q.text.includes(UID), q.text);
        assert.ok(!q.text.includes('app.token_hash'), 'o caminho do dono não usa o contexto do token');
      }
    }
    // O balde do ao vivo é 'l:<sub>', parâmetro da função
    assert.ok(calls[1][1].params.includes('l:' + UID));
  });

  test('caminho do token: somente leitura, hash antes do dono, sem VIN, null para token inválido', async () => {
    const opts = [];
    const { sql, log } = fakeSql(q => q.map((x, i) => (i === 3 ? [{ id: SID, user_id: UID, include_gps: true, consent_gps: true }]
      : /from app\.item/.test(x.text) ? [{ id: SID, client_id: 'c', kind: 'trip', title: 'Carro ' + VIN, car_label: null, started_at: null, created_at: new Date(), bytes: 1 }]
      : [])));
    const orig = sql.transaction;
    sql.transaction = (queries, o) => { opts.push(o); return orig(queries); };
    const store = await createNeonStore({ sql });
    const got = await store.agent(HASH).listItems();
    assert.deepEqual(got.token, { id: SID, userId: UID, includeGps: true, consentGps: true });
    assert.ok(!JSON.stringify(got).includes(VIN));
    assert.equal(got.data[0].vin, null);
    await store.agent(HASH).getLive();
    assert.deepEqual(opts, [{ readOnly: true }, { readOnly: true }]);
    for (const t of log) {
      assert.equal(t[0].text, 'set transaction read only');
      assert.match(t[1].text, /set_config\('app\.token_hash', \$1, true\)/);
      assert.deepEqual(t[1].params, [HASH]);
      assert.match(t[2].text, /set_config\('app\.user_id', coalesce\(\(select t\.user_id from app\.agent_token t where t\.token_hash = app\.token_hash\(\)/);
      for (const q of t) assert.ok(!q.text.includes(UID));
      for (const q of t.slice(4)) assert.match(q.text, /user_id = coalesce\(\$\d+::text, app\.uid\(\)\)/);
    }
    assert.equal(await store.agent('nao-hex').getLive(), null);
    const { sql: empty } = fakeSql(q => q.map(() => []));
    assert.equal(await (await createNeonStore({ sql: empty })).agent(HASH).getLive(), null);
  });

  test('status do banco viram os mesmos erros do store em memória', async () => {
    for (const [status, codeName] of [['consent', 'consent_required'], ['gps', 'gps_not_allowed'], ['not_found', 'not_found'],
      ['ended', 'live_ended'], ['quota', 'live_quota'], ['rate', 'rate_limited']]) {
      const { sql } = fakeSql(q => q.map(() => [{ r: { status, retry: 7 } }]));
      const store = await createNeonStore({ sql });
      let err;
      try { await store.appendLiveFrames(UID, SID, []); } catch (e) { err = e; }
      assert.equal(err.code, codeName);
      if (status === 'rate') assert.equal(err.headers['Retry-After'], '7');
    }
    const { sql } = fakeSql(q => q.map(() => [{ r: { status: 'ended' } }]));
    assert.equal(await code((await createNeonStore({ sql })).openLiveSession(UID, { clientId: 'x' })), 'live_ended');
    const { sql: q6 } = fakeSql(() => { throw Object.assign(new Error('token limit'), { code: 'QT006' }); });
    assert.equal(await code((await createNeonStore({ sql: q6 })).insertAgentToken(UID, { hash: HASH, name: 'x', days: 7 })), 'token_limit');
  });
});

test('portão do ao vivo falha fechado', () => {
  const owner1 = 'f3c0a1b2-0000-4000-8000-000000000001';
  assert.equal(liveGate({})(owner1), false);
  assert.equal(liveGate({ LIVE_ENABLED: '1' })(owner1), false);
  assert.equal(liveGate({ LIVE_ENABLED: '1', LIVE_ALLOWED_USERS: '' })(owner1), false);
  assert.equal(liveGate({ LIVE_ENABLED: 'true', LIVE_ALLOWED_USERS: owner1 })(owner1), false);
  assert.equal(liveGate({ LIVE_ENABLED: '0', LIVE_ALLOWED_USERS: owner1 })(owner1), false);
  assert.equal(liveGate({ LIVE_ENABLED: '1', LIVE_ALLOWED_USERS: '*' })(owner1), false);
  assert.equal(liveGate({ LIVE_ENABLED: '1', LIVE_ALLOWED_USERS: owner1 + ',,' })(owner1), false);
  assert.equal(liveGate({ LIVE_ENABLED: '1', LIVE_ALLOWED_USERS: owner1 + ', x y' })(owner1), false);
  const gate = liveGate({ LIVE_ENABLED: '1', LIVE_ALLOWED_USERS: ` ${owner1} , outro-id ` });
  assert.deepEqual([gate(owner1), gate('outro-id'), gate('terceiro'), gate(undefined), gate('')], [true, true, false, false, false]);
});
