// POST /api/webhooks/stripe: libera, renova e encerra o plano do Mecânico IA conforme os eventos da Stripe.
// Sem SDK: a assinatura (Stripe-Signature: t=..,v1=..) é o HMAC-SHA256 de t + "." + corpo cru.
// https://docs.stripe.com/webhooks#verify-manually   Passo a passo para configurar em docs/stripe.md.
//
// Respostas: 2xx = tratado, ignorado ou repetido; 503 = a Stripe tenta de novo (assinatura ainda não vinculada,
// banco fora do ar). Nunca registrar o corpo nem e-mail.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { createBillingStore } from './billing-store.js';
import { ApiError, errorResponse, json } from './http.js';

const MAX_BODY = 64 * 1024;
const TOLERANCE_S = 300;
const GRACE_MS = 3 * 86_400_000;   // folga depois do fim do período, para a cobrança da renovação
const QUESTIONS = 30;
const PROVISIONAL_MS = 2 * 86_400_000;   // libera já no checkout pago; o invoice.paid estende

/** Id da Stripe: vem como texto ou como objeto expandido. */
const idOf = v => (typeof v === 'string' ? v : typeof v?.id === 'string' ? v.id : null) || null;

const retryLater = () => new ApiError(503, 'retry_later', 'Tente de novo.');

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

function verify(header, raw, secret, nowMs) {
  let t = '';
  const signatures = [];
  for (const part of header.split(',')) {
    const [key, value = ''] = part.trim().split('=');
    if (key === 't') t = value;
    else if (key === 'v1' && /^[0-9a-f]{64}$/i.test(value)) signatures.push(Buffer.from(value, 'hex'));
  }
  if (!/^\d{1,12}$/.test(t) || Math.abs(nowMs / 1000 - Number(t)) > TOLERANCE_S) return false;
  const expected = createHmac('sha256', secret).update(`${t}.`).update(raw).digest();
  return signatures.some(s => timingSafeEqual(s, expected));
}

/**
 * @param {{env?: object, billing?: ReturnType<typeof createBillingStore>, now?: () => number}} opts
 * @returns {(req: Request) => Promise<Response>}
 */
export function createStripeWebhook({ env = process.env, billing, now = Date.now } = {}) {
  let store = billing;
  const questions = /^\d{1,3}$/.test(env.AI_PLAN_QUESTIONS ?? '') && Number(env.AI_PLAN_QUESTIONS) <= 500
    ? Number(env.AI_PLAN_QUESTIONS) : QUESTIONS;

  const ignored = () => json(200, { ignored: true });

  /** Resultado das funções do banco: 'ok', 'duplicate', 'no_user' (conta apagada) ou 'conflict' (o usuário já tem
   *  outra assinatura paga, ou ela é de outra conta: ver no painel). Repetir não adianta: sempre 200. */
  function done(event, result) {
    console.log('stripe:', event.type, event.id, result);
    return json(200, { result });
  }

  // Assinatura que não conhecemos: pode ser ordem de chegada (tentar de novo) ou outro produto da mesma conta
  // Stripe. Depois de um dia é a segunda hipótese: responder 2xx para a Stripe não desativar o endpoint.
  const unknown = event => {
    if (now() / 1000 - event.created > 86_400) return ignored();
    throw retryLater();
  };

  async function revoke(event, found, status, until) {
    if (!found) return unknown(event);
    return done(event, await store.revoke({ ...found, status, until, eventId: event.id }));
  }

  const handlers = {
    async 'checkout.session.completed'(event, session) {
      if (session.mode !== 'subscription') return ignored();
      const user = session.client_reference_id;
      const customer = idOf(session.customer), subscription = idOf(session.subscription);
      if (typeof user !== 'string' || !user || user.length > 128 || !customer || !subscription) {
        console.warn('stripe: checkout sem referência de usuário', event.id);
        return ignored();
      }
      const result = await store.bind(user, customer, subscription, event.id);
      if ((result === 'ok' || result === 'duplicate') && session.payment_status === 'paid') {
        const validUntil = new Date(now() + PROVISIONAL_MS);
        await store.grant({ user, validUntil, questions, subscription, eventId: event.id + ':grant' });
      }
      return done(event, result);
    },

    async 'invoice.paid'(event, invoice) {
      // O campo mudou de lugar entre versões da API
      const subscription = idOf(invoice.subscription) ?? idOf(invoice.parent?.subscription_details?.subscription);
      const ends = (invoice.lines?.data ?? []).map(l => l?.period?.end).filter(Number.isFinite);
      if (!subscription || !ends.length) {
        console.warn('stripe: fatura sem assinatura ou período', event.id);
        return ignored();
      }
      // A fatura pode chegar antes do checkout.session.completed: a repetição da Stripe resolve
      const found = await store.userBySubscription(subscription);
      if (!found) return unknown(event);
      const validUntil = new Date(Math.max(...ends) * 1000 + GRACE_MS);
      return done(event, await store.grant({ user: found.user, validUntil, questions, subscription, eventId: event.id }));
    },

    async 'customer.subscription.updated'(event, sub) {
      if (!sub.cancel_at_period_end) return ignored();
      return revoke(event, await findSubscription(sub), 'canceled', null);
    },

    async 'customer.subscription.deleted'(event, sub) {
      return revoke(event, await findSubscription(sub), 'canceled', new Date(now()));
    },

    // Quem encerra é o cancelamento da assinatura (customer.subscription.deleted), feito junto no painel
    async 'charge.refunded'(event) {
      console.warn('stripe: reembolso, ver no painel', event.id);
      return ignored();
    },

    async 'charge.dispute.created'(event) {
      console.warn('stripe: contestação aberta, ver no painel', event.id);
      return ignored();
    },
  };

  // Assinatura antiga (o usuário já tem outra): acha pelo cliente, e o banco não mexe no plano atual
  async function findSubscription(sub) {
    const found = await store.userBySubscription(sub.id);
    if (found) return found;
    const customer = idOf(sub.customer);
    const owner = customer ? await store.userByCustomer(customer) : null;
    return owner && { user: owner.user, subscription: sub.id };
  }

  return async function webhook(req) {
    try {
      if (req.method !== 'POST') throw new ApiError(405, 'method_not_allowed', 'Método não permitido.', { Allow: 'POST' });
      const secret = env.STRIPE_WEBHOOK_SECRET?.trim();
      if (!secret || !env.DATABASE_URL_BILLING) throw new ApiError(503, 'webhook_unavailable', 'Webhook não configurado.');
      const raw = await readRaw(req);
      if (!verify(req.headers.get('stripe-signature') || '', raw, secret, now())) {
        console.warn('stripe: assinatura recusada');
        throw new ApiError(400, 'invalid_signature', 'Assinatura inválida.');
      }
      let event, object;
      try {
        event = JSON.parse(raw.toString('utf8'));
        object = event.data.object;
      } catch { /* cai no teste abaixo */ }
      if (typeof event?.id !== 'string' || !event.id || event.id.length > 194 || !object || typeof object !== 'object') {
        throw new ApiError(400, 'invalid_event', 'Evento inválido.');
      }
      if (!Object.hasOwn(handlers, event.type)) return ignored();
      store ??= createBillingStore({ url: env.DATABASE_URL_BILLING });
      return await handlers[event.type](event, object);
    } catch (e) {
      if (e instanceof ApiError) return errorResponse(e);
      // Banco fora do ar ou pacote ausente. Só nome e código: a mensagem pode trazer dados
      console.error('stripe:', e?.name, e?.code ?? '');
      return errorResponse(retryLater());
    }
  };
}
