// POST /api/webhooks/neon-auth: recebe o evento send.otp do Neon Auth (Managed Better Auth) e manda o e-mail do
// código pelo Brevo, com o nosso template. Com o webhook ligado o Neon NÃO manda o e-mail dele, e se esta rota
// falhar ele ainda responde 200 ao app: ninguém recebe o código. Ordem segura de ativação em docs/fase0.md.
//
// Assinatura conforme https://neon.com/docs/auth/guides/webhooks (conferido em 20/12/2026):
// JWS destacado EdDSA (Ed25519) em Neon-Better-Auth-Signature, formato `header..assinatura`; chave pelo kid de
// Neon-Better-Auth-Signature-Kid no JWKS; entrada assinada = header + "." + b64url(timestamp + "." + b64url(corpo cru)).
// Timestamp em milissegundos. Repetições (até 3 tentativas, sem espera) trazem o mesmo Neon-Better-Auth-Event-Id.
//
// Nunca registrar o código, o e-mail, o IP ou o user agent do evento.
import { createPublicKey, verify as verifySignature } from 'node:crypto';
import { ApiError, errorResponse, json } from './http.js';
import { APP_NAME, renderOtpEmail, validityMinutes } from './otp-email.js';

const BREVO_URL = 'https://api.brevo.com/v3/smtp/email';
const MAX_BODY = 64 * 1024;             // signup_metadata sozinho pode ter 10 KiB; send.otp é bem menor
const MAX_AGE_MS = 5 * 60_000;          // recomendação da doc contra replay
const MAX_FUTURE_MS = 60_000;           // relógio do Neon um pouco à frente do nosso
// O Neon espera 5 s por tentativa (padrão, máximo 10) e 15 s no total. JWKS frio + Brevo têm de caber nisso.
const JWKS_TIMEOUT_MS = 2000;
const SEND_TIMEOUT_MS = 3000;
const JWKS_TTL_MS = 10 * 60_000;
const JWKS_COOLDOWN_MS = 30_000;        // kid desconhecido não dispara mais de uma busca a cada 30 s
const DONE_TTL_MS = 15 * 60_000;
const MAX_EVENTS = 1000;

const H = {
  signature: 'neon-better-auth-signature',
  kid: 'neon-better-auth-signature-kid',
  timestamp: 'neon-better-auth-timestamp',
  type: 'neon-better-auth-event-type',
  id: 'neon-better-auth-event-id',
  attempt: 'neon-better-auth-delivery-attempt',
};

const EMAIL = /^[^\s@<>()",;:\\]+@[^\s@<>()",;:\\]+\.[^\s@<>()",;:\\]+$/;
const CODE = /^\d{4,10}$/;
const EVENT_ID = /^[\w-]{1,100}$/;
const B64URL = /^[\w-]+$/;

const httpsUrl = url => {
  try { return new URL(url).protocol === 'https:'; } catch { return false; }
};
const validEmail = v => typeof v === 'string' && v.length <= 254 && EMAIL.test(v);
const oneLine = v => String(v).replace(/[\r\n\t\0]+/g, ' ').trim();

const rejected = () => new ApiError(401, 'invalid_signature', 'Assinatura inválida.');
const unusable = () => new ApiError(400, 'invalid_event', 'Evento inválido.');
// 5xx: o Neon repete (5xx, 429, 408 e erro de rede são repetidos; outros 4xx não)
const retryLater = () => new ApiError(502, 'delivery_failed', 'Falha ao entregar. Tente de novo.');

/** JWKS de onde vêm as chaves do webhook. A doc usa `<NEON_AUTH_BASE_URL>/.well-known/jwks.json`. */
const jwksUrl = env => env.NEON_AUTH_WEBHOOK_JWKS_URL || env.NEON_AUTH_JWKS_URL;

/** Só liga com JWKS em https, chave do Brevo e remetente válido. Sem isso a rota responde 503. */
export function webhookReady(env) {
  return httpsUrl(jwksUrl(env))
    && typeof env.BREVO_API_KEY === 'string' && env.BREVO_API_KEY.trim().length >= 8
    && validEmail(env.MAIL_FROM_EMAIL);
}

/** Lê o corpo como bytes, sem decodificar: a assinatura é sobre os bytes exatos. */
async function readRaw(req) {
  const tooLarge = () => new ApiError(413, 'payload_too_large', 'Envio grande demais.');
  if (Number(req.headers.get('content-length')) > MAX_BODY) throw tooLarge();
  const parts = [];
  let bytes = 0;
  if (req.body) {
    for await (const part of req.body) {
      bytes += part.byteLength;
      if (bytes > MAX_BODY) throw tooLarge();
      parts.push(part);
    }
  }
  return Buffer.concat(parts);
}

/** Cache das chaves Ed25519 por kid, com nova busca (limitada) quando aparece um kid desconhecido. */
function createKeyCache({ url, fetch: doFetch, now }) {
  let keys = new Map(), fetchedAt = -Infinity, failedAt = -Infinity, pending = null;

  async function load() {
    // Pedido sem assinatura válida também chega aqui: com o JWKS fora do ar, no máximo uma busca a cada 5 s
    if (now() - failedAt < 5000) throw retryLater();
    try { await fetchKeys(); } catch (e) { failedAt = now(); throw e; }
  }

  async function fetchKeys() {
    let res;
    try {
      res = await doFetch(url, { headers: { accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(JWKS_TIMEOUT_MS) });
    } catch { throw retryLater(); }
    if (!res.ok) throw retryLater();
    let body;
    try { body = await res.json(); } catch { throw retryLater(); }
    const next = new Map();
    for (const k of Array.isArray(body?.keys) ? body.keys : []) {
      // Só Ed25519 de assinatura: outra chave no mesmo JWKS não pode servir para conferir o webhook
      if (k?.kty !== 'OKP' || k.crv !== 'Ed25519' || typeof k.kid !== 'string' || typeof k.x !== 'string') continue;
      if ((k.alg !== undefined && k.alg !== 'EdDSA') || (k.use !== undefined && k.use !== 'sig')) continue;
      try { next.set(k.kid, createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: k.x }, format: 'jwk' })); } catch { /* chave quebrada */ }
    }
    keys = next;
    fetchedAt = now();
  }

  return async function getKey(kid) {
    const age = now() - fetchedAt;
    if (age < JWKS_TTL_MS && keys.has(kid)) return keys.get(kid);
    if (age >= JWKS_TTL_MS || (!keys.has(kid) && age >= JWKS_COOLDOWN_MS)) {
      pending ??= load().finally(() => { pending = null; });
      try { await pending; } catch (e) {
        if (!keys.has(kid)) throw e;   // JWKS fora do ar mas a chave antiga serve
      }
    }
    return keys.get(kid) ?? null;
  };
}

/**
 * Confere a assinatura e a idade do evento. Devolve o corpo já parseado.
 * @param {Buffer} raw corpo cru
 */
async function verifyEvent(req, raw, { getKey, now }) {
  const signature = req.headers.get(H.signature) || '';
  const kid = req.headers.get(H.kid) || '';
  const timestamp = req.headers.get(H.timestamp) || '';
  if (!signature || !kid || kid.length > 200 || !/^\d{1,16}$/.test(timestamp)) throw rejected();

  const ts = Number(timestamp), t = now();
  if (t - ts > MAX_AGE_MS || ts - t > MAX_FUTURE_MS) throw rejected();

  const parts = signature.split('.');
  if (parts.length !== 3 || parts[1] !== '' || !B64URL.test(parts[0]) || !B64URL.test(parts[2])) throw rejected();
  const [headerB64, , sigB64] = parts;
  let header;
  try { header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8')); } catch { throw rejected(); }
  if (header?.alg !== 'EdDSA') throw rejected();
  const sig = Buffer.from(sigB64, 'base64url');
  if (sig.length !== 64) throw rejected();

  const key = await getKey(kid);
  if (!key) throw rejected();
  const signedPayload = Buffer.from(`${timestamp}.${raw.toString('base64url')}`, 'utf8').toString('base64url');
  if (!verifySignature(null, Buffer.from(`${headerB64}.${signedPayload}`, 'utf8'), key, sig)) throw rejected();

  try {
    const event = JSON.parse(raw.toString('utf8'));
    if (!event || typeof event !== 'object' || Array.isArray(event)) throw new Error('not an object');
    return event;
  } catch { throw unusable(); }
}

/**
 * @param {{env?: object, fetch?: typeof fetch, now?: () => number}} opts `fetch` e `now` injetáveis para os testes
 * @returns {(req: Request) => Promise<Response>}
 */
export function createNeonAuthWebhook({ env = process.env, fetch: doFetch = globalThis.fetch, now = Date.now } = {}) {
  let getKey = null;
  // Idempotência por event id, por instância e de boa-fé: o Neon repete em seguida, quase sempre na mesma
  // instância quente. Na pior hipótese sai um segundo e-mail com o mesmo código, o que não abre nada.
  const done = new Map();       // event id -> quando terminou
  const inFlight = new Map();   // event id -> promessa do envio em andamento

  function remember(id) {
    const t = now();
    for (const [k, at] of done) if (t - at > DONE_TTL_MS || done.size >= MAX_EVENTS) done.delete(k); else break;
    done.set(id, t);
  }

  async function send({ to, code, type, minutes }) {
    const mail = renderOtpEmail({ code, type, minutes });
    let res;
    try {
      res = await doFetch(BREVO_URL, {
        method: 'POST',
        headers: { 'api-key': env.BREVO_API_KEY.trim(), 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          sender: { name: oneLine(env.MAIL_FROM_NAME || APP_NAME).slice(0, 70), email: env.MAIL_FROM_EMAIL },
          to: [{ email: to }],
          subject: oneLine(mail.subject),
          htmlContent: mail.html,
          textContent: mail.text,
          tags: ['otp'],
        }),
        redirect: 'error',
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
    } catch (e) {
      console.error('webhook: brevo sem resposta', e?.name ?? '');
      throw retryLater();
    }
    if (!res.ok) {
      console.error('webhook: brevo recusou', res.status);
      throw retryLater();
    }
  }

  async function handleOtp(event, id) {
    const data = event.event_data;
    if (!data || typeof data !== 'object') throw unusable();
    // SMS não é nosso: confirmamos para o Neon não repetir
    if (data.delivery_preference === 'sms' || data.otp_type === 'phone-number') return json(200, { ignored: true });
    const to = typeof event.user?.email === 'string' ? event.user.email.trim().toLowerCase() : '';
    if (!validEmail(to) || typeof data.otp_code !== 'string' || !CODE.test(data.otp_code)) throw unusable();
    const type = typeof data.otp_type === 'string' ? data.otp_type : 'sign-in';
    const minutes = validityMinutes(data.expires_at, event.timestamp);

    if (done.has(id)) return json(200, { duplicate: true });
    let job = inFlight.get(id);
    if (!job) {
      job = send({ to, code: data.otp_code, type, minutes }).then(() => remember(id)).finally(() => inFlight.delete(id));
      inFlight.set(id, job);
    }
    await job;
    console.log('webhook: send.otp entregue ao brevo', id);
    return json(200, { success: true });
  }

  return async function webhook(req) {
    try {
      if (req.method !== 'POST') throw new ApiError(405, 'method_not_allowed', 'Método não permitido.', { Allow: 'POST' });
      if (!webhookReady(env)) throw new ApiError(503, 'webhook_unavailable', 'Webhook não configurado.');
      getKey ??= createKeyCache({ url: jwksUrl(env), fetch: doFetch, now });
      const raw = await readRaw(req);
      const event = await verifyEvent(req, raw, { getKey, now });

      // Cabeçalhos e corpo têm de contar a mesma história (o corpo é o que foi assinado)
      const id = req.headers.get(H.id) || '';
      const type = req.headers.get(H.type) || '';
      if (!EVENT_ID.test(id) || event.event_id !== id || event.event_type !== type) throw unusable();
      if (type !== 'send.otp') return json(200, { ignored: true });
      return await handleOtp(event, id);
    } catch (e) {
      if (e instanceof ApiError) {
        if (e.status === 401 || e.status === 400) console.warn('webhook: recusado', e.code);
        return errorResponse(e);
      }
      console.error('webhook:', e?.name, e?.code ?? '');
      return errorResponse(new ApiError(500, 'internal_error', 'Erro interno.'));
    }
  };
}
