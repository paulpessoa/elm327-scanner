// Mecânico IA contra um Postgres de verdade (001, 002 e 003 aplicadas; app_billing com login). Mesmas variáveis
// do neon-pg.test.js, mais ELM_PG_BILLING. Sem elas, é pulado.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { createNeonStore } from '../../api/_lib/neon-store.js';
import { AI } from '../../api/_lib/limits.js';
import { pgSql } from './sqldouble.js';

const { ELM_PG_APP, ELM_PG_MAINT, ELM_PG_BILLING, ELM_DEPS_DIR } = process.env;
const skip = !(ELM_PG_APP && ELM_PG_MAINT && ELM_PG_BILLING && ELM_DEPS_DIR) && 'sem ELM_PG_* (Postgres local)';
const pg = skip ? null : createRequire(join(ELM_DEPS_DIR, 'noop.js'))('pg');
const run = randomBytes(4).toString('hex');

async function query(url, text, params = []) {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try { return (await c.query(text, params)).rows; } finally { await c.end(); }
}
const grant = async (user, { status = 'active', days = 30, questions = 2, event = null } = {}) => (await query(ELM_PG_BILLING,
  `select app.ai_grant($1, 'mecanico', $2, now() + make_interval(days => $3), $4, 'manual', null, $5) as r`,
  [user, status, days, questions, event]))[0].r;
const opts = { model: 'm', reserveMicro: 1000, userDayQ: 10, userMonthMicro: 1e6, globDayMicro: 1e9, globMonthMicro: 1e9, termsVersion: AI.termsVersion };

test('Mecânico IA: concessão, termos, reserva, acerto e RLS', { skip }, async () => {
  const store = await createNeonStore({ sql: pgSql(pg, ELM_PG_APP) });
  const a = 'ai-a-' + run, b = 'ai-b-' + run;
  assert.equal(await grant('ninguem-' + run), 'no_user');
  assert.equal((await store.aiStatus(a)).plan, null);              // abrir a tela cria a conta
  assert.equal((await store.aiReserve(a, opts)).status, 'no_plan');
  assert.equal(await grant(a, { event: 'ev-' + run }), 'ok');
  assert.equal(await grant(a, { event: 'ev-' + run }), 'duplicate');
  assert.equal((await store.aiReserve(a, opts)).status, 'terms');
  assert.equal(await store.aiAcceptTerms(a, AI.termsVersion), true);

  const first = await store.aiReserve(a, opts);
  assert.deepEqual([first.status, first.questionsLeft], ['ok', 1]);
  assert.equal((await store.aiReserve(a, opts)).status, 'busy');
  await store.aiSettle(a, first.requestId, { inTok: 10, outTok: 5, costMicro: 0, stop: 'error', refundQuestion: true });
  assert.equal((await store.aiStatus(a)).monthQuestions, 0);

  for (let i = 0; i < 2; i++) {
    const r = await store.aiReserve(a, opts);
    await store.aiSettle(a, r.requestId, { inTok: 1, outTok: 1, costMicro: 500, stop: 'end_turn' });
  }
  const full = await store.aiReserve(a, opts);
  assert.equal(full.status, 'quota');
  assert.ok(Date.parse(full.resetsAt) > Date.now());
  // Regravar o plano não apaga o aceite
  await grant(a, { questions: 100 });
  assert.equal((await store.aiStatus(a)).termsVersion, AI.termsVersion);
  assert.equal((await store.aiReserve(a, { ...opts, globDayMicro: 1 })).status, 'global');

  // Outro usuário não vê nem acerta nada do primeiro
  assert.equal((await store.aiStatus(b)).plan, null);
});

test('Mecânico IA: o papel do app não consegue se dar um plano; o expurgo roda', { skip }, async () => {
  const user = 'ai-c-' + run;
  const store = await createNeonStore({ sql: pgSql(pg, ELM_PG_APP) });
  await store.aiStatus(user);
  const asUser = text => query(ELM_PG_APP, `select set_config('app.user_id', '${user}', false); ${text}`);
  await assert.rejects(asUser(`insert into app.ai_entitlement (user_id, plan, source, status, valid_until, questions_per_month)
    values ('${user}', 'mecanico', 'manual', 'active', now() + interval '1 day', 5)`), { code: '42501' });
  await assert.rejects(asUser(`select app.ai_grant('${user}', 'mecanico', 'active', now(), 5, 'manual', null, null)`), { code: '42501' });
  await grant(user, { days: -1 });
  await assert.rejects(asUser(`update app.ai_entitlement set valid_until = now() + interval '1 year'`), { code: '42501' });
  assert.equal((await store.aiReserve(user, opts)).status, 'no_plan');
  await query(ELM_PG_MAINT, 'select * from app.purge_stale()');
  await store.deleteUser(user);
  assert.equal((await store.aiStatus(user)).plan, null);
});
