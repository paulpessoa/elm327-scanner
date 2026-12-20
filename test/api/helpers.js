// Só funções (o node --test também executa este arquivo, por estar em test/).
import { createApi } from '../../api/_lib/app.js';
import { CONSENT_VERSION } from '../../api/_lib/limits.js';

export const STUB_ENV = { AUTH_MODE: 'stub' };

export function setup(env = STUB_ENV, deps = {}) {
  const clock = { t: Date.UTC(2026, 0, 1), advance(s) { this.t += s * 1000; } };
  const handle = createApi({ env, now: () => clock.t, ...deps });

  async function call(method, path, { body, token, headers = {}, raw } = {}) {
    const h = { host: 'localhost:3000', ...(method !== 'GET' && { 'content-type': 'application/json' }), ...headers };
    if (token) h.authorization = 'Bearer ' + token;
    const payload = raw ?? (body === undefined ? undefined : JSON.stringify(body));
    const res = await handle(new Request('http://localhost:3000' + path, { method, headers: h, body: payload }));
    return { status: res.status, headers: res.headers, body: await res.json() };
  }

  /** Login completo (e consentimento, se pedido); devolve o JWT e o cookie de sessão. */
  async function login(email = 'ana@example.com', consent = { vin: false, gps: false }) {
    await call('POST', '/api/auth/email-otp/send-verification-otp', { body: { email, type: 'sign-in' } });
    const signed = await call('POST', '/api/auth/sign-in/email-otp', { body: { email, otp: '000000' } });
    const cookie = signed.headers.get('set-cookie').split(';')[0];
    const token = (await call('GET', '/api/auth/token', { headers: { cookie } })).body.token;
    if (consent) await call('PUT', '/api/consent', { token, body: { ...consent, version: CONSENT_VERSION } });
    return { token, cookie, user: signed.body.user };
  }

  async function newItem(token, over = {}) {
    const res = await call('POST', '/api/items', { token, body: { clientId: 'c1', kind: 'trip', title: 'Viagem', ...over } });
    return res.body.item;
  }

  return { call, login, newItem, clock };
}
