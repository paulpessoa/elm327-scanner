// Webhook send.otp do Neon Auth: assinatura gerada aqui com node:crypto, do jeito descrito em
// https://neon.com/docs/auth/guides/webhooks (JWS destacado EdDSA, payload = timestamp + "." + b64url(corpo)).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { createNeonAuthWebhook, webhookReady } from '../../api/_lib/neon-webhook.js';
import { escapeHtml, renderOtpEmail, validityMinutes } from '../../api/_lib/otp-email.js';

const JWKS = 'https://ep-test.neonauth.example.com/neondb/auth/.well-known/jwks.json';
const BREVO = 'https://api.brevo.com/v3/smtp/email';
const ENV = { NEON_AUTH_JWKS_URL: JWKS, BREVO_API_KEY: 'xkeysib-test-0000', MAIL_FROM_EMAIL: 'nao-responda@exemplo.com' };
const T0 = Date.UTC(2026, 11, 20, 12, 0, 0);
const KID = '01dec52b-4666-40f7-87ed-6423552eecaf';
const CODE = '481516';
const TO = 'voce@exemplo.com';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const b64 = s => Buffer.from(s, 'utf8').toString('base64url');

function event(over = {}, data = {}) {
  return {
    event_id: '550e8400-e29b-41d4-a716-446655440000',
    event_type: 'send.otp',
    timestamp: new Date(T0).toISOString(),
    context: { endpoint_id: 'ep-test', project_name: 'teste' },
    user: { email: TO },
    ...over,
    event_data: {
      otp_code: CODE, otp_type: 'sign-in', user_exists: false,
      expires_at: new Date(T0 + 5 * 60_000).toISOString(), ip_address: '192.0.2.1', user_agent: 'Mozilla/5.0',
      ...data,
    },
  };
}

function signed(body, { ts = T0, key = privateKey, kid = KID, header = { alg: 'EdDSA', typ: 'JWS', kid: '01dec52b' }, extra = {} } = {}) {
  const raw = typeof body === 'string' ? body : JSON.stringify(body);
  const h = b64(JSON.stringify(header));
  const input = `${h}.${b64(`${ts}.${b64(raw)}`)}`;
  const sig = sign(null, Buffer.from(input), key).toString('base64url');
  const parsed = typeof body === 'string' ? {} : body;
  return {
    raw,
    headers: {
      'content-type': 'application/json',
      'neon-better-auth-signature': `${h}..${sig}`,
      'neon-better-auth-signature-kid': kid,
      'neon-better-auth-timestamp': String(ts),
      'neon-better-auth-event-type': parsed.event_type ?? 'send.otp',
      'neon-better-auth-event-id': parsed.event_id ?? 'x',
      'neon-better-auth-delivery-attempt': '1',
      ...extra,
    },
  };
}

function setup({ env = ENV, brevo = () => new Response('{"messageId":"<m@x>"}', { status: 201 }), jwks } = {}) {
  const clock = { t: T0 };
  const sent = [], calls = { jwks: 0 };
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: KID, alg: 'EdDSA', use: 'sig' };
  async function fakeFetch(url, init) {
    if (url === JWKS) {
      calls.jwks++;
      return jwks ? jwks() : Response.json({ keys: [{ kty: 'EC', crv: 'P-256', kid: KID, x: 'a', y: 'b' }, jwk] });
    }
    if (url === BREVO) {
      sent.push({ headers: init.headers, body: JSON.parse(init.body) });
      return brevo(init);
    }
    throw new Error('url inesperada');
  }
  const hook = createNeonAuthWebhook({ env, fetch: fakeFetch, now: () => clock.t });
  async function post({ raw, headers }, path = 'https://app.exemplo.com/api/webhooks/neon-auth') {
    const res = await hook(new Request(path, { method: 'POST', headers, body: raw }));
    return { status: res.status, body: await res.json() };
  }
  return { post, sent, calls, clock };
}

/** Captura console.* durante fn e confere que nada sensível saiu. */
async function quiet(fn) {
  const lines = [], orig = {};
  for (const k of ['log', 'warn', 'error', 'info', 'debug']) {
    orig[k] = console[k];
    console[k] = (...a) => lines.push(a.map(String).join(' '));
  }
  try { await fn(); } finally { Object.assign(console, orig); }
  const all = lines.join('\n');
  for (const secret of [CODE, TO, '192.0.2.1', ENV.BREVO_API_KEY]) assert.ok(!all.includes(secret), 'log vazou: ' + secret);
  return lines;
}

test('evento assinado manda um e-mail pelo Brevo com HTML e texto', async () => {
  const { post, sent } = setup();
  await quiet(async () => {
    const res = await post(signed(event()));
    assert.equal(res.status, 200);
  });
  assert.equal(sent.length, 1);
  const { headers, body } = sent[0];
  assert.equal(headers['api-key'], ENV.BREVO_API_KEY);
  assert.deepEqual(body.sender, { name: 'ELM327 Scanner', email: ENV.MAIL_FROM_EMAIL });
  assert.deepEqual(body.to, [{ email: TO }]);
  assert.match(body.htmlContent, new RegExp(`>${CODE}<`));
  assert.match(body.textContent, /Código: 481516/);
  assert.match(body.textContent, /vale por 5 minutos/);
  assert.match(body.textContent, /Se não foi você/);
  assert.ok(!body.subject.includes(CODE), 'código não vai no assunto');
  assert.ok(!/(src|href)\s*=|url\(|@import/i.test(body.htmlContent), 'nada externo no HTML');
});

test('assinatura errada, corpo trocado, outra chave e kid desconhecido dão 401 sem enviar', async () => {
  const { post, sent } = setup();
  const good = signed(event());
  const other = generateKeyPairSync('ed25519').privateKey;
  await quiet(async () => {
    assert.equal((await post({ ...good, raw: good.raw.replace(CODE, '000000') })).status, 401);
    assert.equal((await post(signed(event(), { key: other }))).status, 401);
    assert.equal((await post(signed(event(), { kid: 'outra' }))).status, 401);
    assert.equal((await post(signed(event(), { header: { alg: 'none' } }))).status, 401);
    const noMid = good.headers['neon-better-auth-signature'].replace('..', '.' + b64('x') + '.');
    assert.equal((await post({ ...good, headers: { ...good.headers, 'neon-better-auth-signature': noMid } })).status, 401);
    for (const h of ['neon-better-auth-signature', 'neon-better-auth-signature-kid', 'neon-better-auth-timestamp']) {
      const headers = { ...good.headers };
      delete headers[h];
      assert.equal((await post({ ...good, headers })).status, 401, h);
    }
    // cabeçalho do timestamp trocado depois de assinar
    assert.equal((await post({ ...good, headers: { ...good.headers, 'neon-better-auth-timestamp': String(T0 + 1) } })).status, 401);
  });
  assert.equal(sent.length, 0);
});

test('timestamp com mais de 5 minutos ou no futuro é recusado', async () => {
  const { post, sent } = setup();
  await quiet(async () => {
    assert.equal((await post(signed(event(), { ts: T0 - 5 * 60_000 - 1 }))).status, 401);
    assert.equal((await post(signed(event(), { ts: T0 + 2 * 60_000 }))).status, 401);
    assert.equal((await post(signed(event(), { ts: T0 - 4 * 60_000 }))).status, 200);
  });
  assert.equal(sent.length, 1);
});

test('mesmo event id não manda duas vezes, nem em paralelo', async () => {
  const { post, sent } = setup();
  await quiet(async () => {
    const req = signed(event());
    const [a, b] = await Promise.all([post(req), post(req)]);
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    assert.equal((await post(req)).status, 200);
  });
  assert.equal(sent.length, 1);
});

test('Brevo fora do ar ou lento dá 5xx (o Neon repete) e a repetição envia', async () => {
  let mode = 'fail';
  const { post, sent } = setup({
    brevo: init => {
      if (mode === 'fail') return new Response('{}', { status: 500 });
      if (mode === 'slow') {
        // O timer do AbortSignal.timeout não segura o processo (no Node 22 o teste acabaria antes): este segura
        return new Promise((_, reject) => {
          const hold = setTimeout(() => reject(new Error('sem timeout')), 10_000);
          init.signal.addEventListener('abort', () => { clearTimeout(hold); reject(init.signal.reason); });
        });
      }
      return new Response('{}', { status: 201 });
    },
  });
  const req = signed(event());
  await quiet(async () => {
    assert.equal((await post(req)).status, 502);
    mode = 'slow';
    const started = Date.now();
    assert.equal((await post(req)).status, 502);
    assert.ok(Date.now() - started < 4500, 'timeout menor que os 5 s do webhook');
    mode = 'ok';
    assert.equal((await post(req)).status, 200);
  });
  assert.equal(sent.length, 3);
});

test('JWKS fora do ar dá 502; kid novo busca o JWKS de novo, com intervalo', async () => {
  const down = setup({ jwks: () => new Response('', { status: 503 }) });
  await quiet(async () => {
    assert.equal((await down.post(signed(event()))).status, 502);
  });
  assert.equal(down.sent.length, 0);
  const ok = setup();
  await quiet(async () => {
    assert.equal((await ok.post(signed(event(), { kid: 'nao-existe' }))).status, 401);
    assert.equal((await ok.post(signed(event(), { kid: 'nao-existe' }))).status, 401);
    assert.equal(ok.calls.jwks, 1, 'não busca de novo antes de 30 s');
    ok.clock.t += 31_000;
    assert.equal((await ok.post(signed(event({ event_id: 'e2' }), { kid: 'nao-existe', ts: ok.clock.t }))).status, 401);
    assert.equal(ok.calls.jwks, 2);
  });
});

test('outros eventos e OTP por SMS respondem 200 sem enviar', async () => {
  const { post, sent } = setup();
  await quiet(async () => {
    assert.equal((await post(signed(event({ event_type: 'user.created' })))).status, 200);
    assert.equal((await post(signed(event({ event_id: 'e3' }, { delivery_preference: 'sms', otp_type: 'phone-number' })))).status, 200);
  });
  assert.equal(sent.length, 0);
});

test('cabeçalho diferente do corpo, código ou e-mail inválido dão 400', async () => {
  const { post, sent } = setup();
  await quiet(async () => {
    const r = signed(event());
    assert.equal((await post({ ...r, headers: { ...r.headers, 'neon-better-auth-event-id': 'outro' } })).status, 400);
    assert.equal((await post({ ...r, headers: { ...r.headers, 'neon-better-auth-event-type': 'user.created' } })).status, 400);
    assert.equal((await post(signed(event({}, { otp_code: '<b>1</b>' })))).status, 400);
    assert.equal((await post(signed(event({ user: { email: 'a@b.co\r\nBcc: x@y.co' } })))).status, 400);
    assert.equal((await post(signed('nao é json'))).status, 400);   // assinado, mas não dá para usar
  });
  assert.equal(sent.length, 0);
});

test('sem as variáveis responde 503; outros métodos 405; corpo grande 413', async () => {
  for (const env of [{}, { ...ENV, BREVO_API_KEY: '' }, { ...ENV, MAIL_FROM_EMAIL: 'x' }, { ...ENV, NEON_AUTH_JWKS_URL: 'http://inseguro.example.com/j' }]) {
    assert.equal(webhookReady(env), false);
    const { post, sent } = setup({ env });
    assert.equal((await post(signed(event()))).status, 503);
    assert.equal(sent.length, 0);
  }
  const { post } = setup();
  const hook = createNeonAuthWebhook({ env: ENV, fetch: () => { throw new Error('não'); } });
  assert.equal((await hook(new Request('https://a.example.com/api/webhooks/neon-auth'))).status, 405);
  await quiet(async () => {
    assert.equal((await post(signed('x'.repeat(70 * 1024)))).status, 413);
  });
});

test('template: escapa tudo, validade pelo horário do evento, tipos de código', () => {
  assert.equal(escapeHtml(`<script>"'&\``), '&#60;script&#62;&#34;&#39;&#38;&#96;');
  assert.equal(validityMinutes('2026-12-20T12:10:00Z', '2026-12-20T12:00:00Z'), 10);
  assert.equal(validityMinutes('<img>', '2026-12-20T12:00:00Z'), null);
  assert.equal(validityMinutes('2026-12-20T11:00:00Z', '2026-12-20T12:00:00Z'), null);
  const one = renderOtpEmail({ code: '123456', minutes: 1 });
  assert.match(one.text, /vale por 1 minuto\./);
  const unknown = renderOtpEmail({ code: '123456', minutes: null });
  assert.match(unknown.text, /poucos minutos/);
  assert.match(renderOtpEmail({ code: '1', type: 'forget-password' }).subject, /senha/);
  assert.match(renderOtpEmail({ code: '1', type: '<x>' }).subject, /entrar/);
  const { html } = renderOtpEmail({ code: '12<34', minutes: 5 });
  assert.ok(!html.includes('12<34'));
  assert.match(html, /lang="pt-BR"/);
});

test('instance.js encaminha a rota, também depois do rewrite do vercel.json', async () => {
  const { handle } = await import('../../api/_lib/instance.js');
  for (const path of ['/api/webhooks/neon-auth', '/api/router?path=webhooks/neon-auth']) {
    const res = await handle(new Request('http://localhost:3000' + path, { method: 'POST', body: '{}' }));
    assert.equal(res.status, 503);   // o ambiente dos testes não tem as variáveis
    assert.equal((await res.json()).error.code, 'webhook_unavailable');
  }
});
