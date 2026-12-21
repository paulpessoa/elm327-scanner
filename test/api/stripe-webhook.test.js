// POST /api/webhooks/stripe com banco de mentira: assinatura, eventos e respostas que fazem a Stripe repetir ou não.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createStripeWebhook } from '../../api/_lib/stripe-webhook.js';

const SECRET = 'whsec_segredo_de_teste';
const ENV = { STRIPE_WEBHOOK_SECRET: SECRET, DATABASE_URL_BILLING: 'postgres://app_billing@db.example.com/x' };
const NOW = 1_800_000_000_000;
const T = NOW / 1000;
const END = T + 30 * 86_400;

const hmac = (raw, t = T, secret = SECRET) => createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex');

function setup({ env = ENV, rows = { sub_1: 'u1' }, customers = { cus_1: { user: 'u1', subscription: 'sub_1' } }, result = 'ok' } = {}) {
  const calls = [];
  const rec = (name, ...args) => { calls.push([name, ...args]); return result; };
  const billing = {
    bind: async (...a) => rec('bind', ...a),
    userBySubscription: async s => (rows[s] ? { user: rows[s], subscription: s } : null),
    userByCustomer: async c => customers[c] ?? null,
    grant: async g => rec('grant', g),
    revoke: async r => rec('revoke', r),
  };
  const hook = createStripeWebhook({ env, billing, now: () => NOW });
  const send = (body, header) => {
    const raw = typeof body === 'string' ? body : JSON.stringify(body);
    return hook(new Request('https://app.example.com/api/webhooks/stripe', {
      method: 'POST', body: raw, headers: { 'stripe-signature': header ?? `t=${T},v1=${hmac(raw)}` },
    }));
  };
  return { hook, billing, calls, send };
}

const ev = (type, object, id = 'evt_1') => ({ id, type, data: { object } });
const invoice = extra => ({ lines: { data: [{ period: { end: END - 100 } }, { period: { end: END } }] }, ...extra });

test('assinatura: aceita qualquer v1, recusa a errada, a velha e a ausente', async () => {
  const { send, calls } = setup();
  const raw = JSON.stringify(ev('customer.subscription.deleted', { id: 'sub_1' }));
  for (const header of ['', `t=${T}`, `t=${T},v1=abc`, `t=${T},v1=${hmac(raw, T, 'outro')}`,
    `t=${T - 301},v1=${hmac(raw, T - 301)}`, `t=${T + 301},v1=${hmac(raw, T + 301)}`]) {
    assert.equal((await send(raw, header)).status, 400, header);
  }
  assert.equal((await send(raw + ' ', `t=${T},v1=${hmac(raw)}`)).status, 400);
  assert.equal(calls.length, 0);
  assert.equal((await send(raw, `t=${T - 299},v1=${'0'.repeat(64)},v1=${hmac(raw, T - 299)},v0=x`)).status, 200);
  assert.equal(calls.length, 1);
});

test('falha fechado sem segredo ou sem banco; método, tamanho e JSON', async () => {
  for (const env of [{}, { STRIPE_WEBHOOK_SECRET: SECRET }, { DATABASE_URL_BILLING: 'x' }]) {
    assert.equal((await setup({ env }).send(ev('invoice.paid', {}))).status, 503);
  }
  const { hook, send } = setup();
  assert.equal((await hook(new Request('https://app.example.com/api/webhooks/stripe'))).status, 405);
  assert.equal((await send('x'.repeat(64 * 1024 + 1))).status, 413);
  assert.equal((await send('nada')).status, 400);
  assert.equal((await send('{}')).status, 400);
  assert.equal((await send(ev('outro.evento', {}))).status, 200);
  assert.equal((await send(ev('constructor', {}))).status, 200);
});

test('checkout: vincula; sem referência ou sem conta responde 200', async () => {
  const session = { mode: 'subscription', client_reference_id: 'u1', customer: 'cus_1', subscription: 'sub_1' };
  const ok = setup();
  assert.equal((await ok.send(ev('checkout.session.completed', session))).status, 200);
  assert.deepEqual(ok.calls, [['bind', 'u1', 'cus_1', 'sub_1', 'evt_1']]);
  assert.equal((await ok.send(ev('checkout.session.completed', { ...session, client_reference_id: null }))).status, 200);
  assert.equal((await ok.send(ev('checkout.session.completed', { ...session, mode: 'payment' }))).status, 200);
  assert.equal(ok.calls.length, 1);
  assert.equal((await setup({ result: 'no_user' }).send(ev('checkout.session.completed', session))).status, 200);
});

test('checkout pago: libera 2 dias; conflito ou conta inexistente não libera', async () => {
  const session = { mode: 'subscription', client_reference_id: 'u1', customer: 'cus_1', subscription: 'sub_1', payment_status: 'paid' };
  const ok = setup();
  assert.equal((await ok.send(ev('checkout.session.completed', session))).status, 200);
  assert.deepEqual(ok.calls[1], ['grant', {
    user: 'u1', validUntil: new Date(NOW + 2 * 86_400_000), questions: 30, subscription: 'sub_1', eventId: 'evt_1:grant',
  }]);
  for (const result of ['conflict', 'no_user']) {
    const other = setup({ result });
    const res = await other.send(ev('checkout.session.completed', session));
    assert.deepEqual([res.status, await res.json()], [200, { result }]);
    assert.deepEqual(other.calls.map(c => c[0]), ['bind']);
  }
});

test('invoice.paid: os dois formatos, maior fim de período + 3 dias, perguntas do ambiente', async () => {
  for (const extra of [{ subscription: 'sub_1' }, { parent: { subscription_details: { subscription: 'sub_1' } } }]) {
    const { send, calls } = setup();
    assert.equal((await send(ev('invoice.paid', invoice(extra)))).status, 200);
    assert.deepEqual(calls, [['grant', {
      user: 'u1', validUntil: new Date((END + 3 * 86_400) * 1000), questions: 30, subscription: 'sub_1', eventId: 'evt_1',
    }]]);
  }
  const custom = setup({ env: { ...ENV, AI_PLAN_QUESTIONS: '50' }, result: 'duplicate' });
  assert.equal((await custom.send(ev('invoice.paid', invoice({ subscription: 'sub_1' })))).status, 200);
  assert.equal(custom.calls[0][1].questions, 50);
});

test('invoice.paid: desconhecida ou banco fora = 503; sem assinatura ou período = 200', async () => {
  const unknown = setup();
  assert.equal((await unknown.send(ev('invoice.paid', invoice({ subscription: 'sub_x' })))).status, 503);
  assert.equal((await unknown.send(ev('invoice.paid', invoice({})))).status, 200);
  assert.equal((await unknown.send(ev('invoice.paid', { subscription: 'sub_1' }))).status, 200);
  assert.equal((await unknown.send(ev('invoice.payment_failed', invoice({ subscription: 'sub_1' })))).status, 200);
  assert.equal(unknown.calls.length, 0);

  const down = setup();
  down.billing.grant = async () => { throw new Error('connection refused'); };
  assert.equal((await down.send(ev('invoice.paid', invoice({ subscription: 'sub_1' })))).status, 503);
});

test('cancelamento, exclusão e reembolso', async () => {
  const { send, calls } = setup();
  await send(ev('customer.subscription.updated', { id: 'sub_1', cancel_at_period_end: false }));
  await send(ev('charge.refunded', { customer: 'cus_1', amount: 1990, amount_refunded: 500 }));
  await send(ev('charge.dispute.created', { id: 'dp_1' }));
  await send(ev('charge.refunded', { customer: 'cus_1', amount: 1990, amount_refunded: 1990 }));   // só log
  assert.equal(calls.length, 0);

  await send(ev('customer.subscription.updated', { id: 'sub_1', cancel_at_period_end: true }));
  await send(ev('customer.subscription.deleted', { id: 'sub_1' }));
  const base = { user: 'u1', subscription: 'sub_1', status: 'canceled', eventId: 'evt_1' };
  assert.deepEqual(calls.map(c => c[1]), [
    { ...base, until: null }, { ...base, until: new Date(NOW) },
  ]);

  // Assinatura antiga do mesmo cliente: vai com o id antigo, e o banco não mexe no plano atual
  assert.equal((await send(ev('customer.subscription.deleted', { id: 'sub_old', customer: 'cus_1' }))).status, 200);
  assert.equal(calls.at(-1)[1].subscription, 'sub_old');
  assert.equal((await send(ev('customer.subscription.deleted', { id: 'sub_x', customer: 'cus_x' }))).status, 503);
});

test('roteada em instance.js, pelos dois caminhos', async () => {
  const { handle } = await import('../../api/_lib/instance.js');
  for (const path of ['/api/webhooks/stripe', '/api/router?path=webhooks/stripe']) {
    const res = await handle(new Request('https://app.example.com' + path));
    assert.equal(res.status, 405, path);
  }
});

test('assinatura desconhecida há mais de um dia (outro produto da conta) é ignorada com 200', async () => {
  const { send } = setup();
  const old = { ...ev('invoice.paid', invoice({ subscription: 'sub_x' })), created: 1 };
  assert.equal((await send(old)).status, 200);
});
