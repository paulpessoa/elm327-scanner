// Roteador da API. Recebe um Request e devolve um Response: o mesmo código roda na Vercel,
// no scripts/dev.mjs e nos testes. Contrato em docs/api.md.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readConfig, isDeployed } from './config.js';
import { aiRoutes } from './ai.js';
import { ApiError, assertSameOrigin, errorResponse, json, readJson } from './http.js';
import { aiGate, CONSENT_VERSION, LIMITS, TOKENS, hasNul, jsonbTextBytes, liveGate } from './limits.js';
import { createMcp } from './mcp.js';
import { containsGps, containsVin, scrub } from './privacy.js';
import { liveRoutes } from './live.js';
import { createMemoryStore } from './store.js';
import { createStubAuth } from './stub-auth.js';
import { createTokenRoutes } from './tokens.js';
import { bad, bool, email, itemInput } from './validate.js';

const COOKIE = 'elm_session';
const notFound = () => new ApiError(404, 'not_found', 'Não encontrado.');
const unauthorized = () => new ApiError(401, 'unauthorized', 'Faça login de novo.');
const sha256 = s => createHash('sha256').update(s).digest('hex');
const AGENT_TOKEN = new RegExp(`^${TOKENS.prefix}[A-Za-z0-9_-]{43}$`);

/** O que fica guardado de um token pessoal: SHA-256 (hex) do token inteiro, com o prefixo. Criação e consulta usam esta. */
export const agentTokenHash = token => sha256(token);

/** O valor de `Authorization: Bearer x`, ou '' se o cabeçalho não tiver exatamente esta forma. */
function bearer(req) {
  const [scheme, token, extra] = (req.headers.get('authorization') || '').split(' ');
  return scheme === 'Bearer' && token && extra === undefined ? token : '';
}

/**
 * Entrada do token pessoal (MCP). Não vai ao banco: quem diz se o token vale é `store.agent(hash)`, numa transação
 * somente leitura. Limite por token e cache ficam com quem chama.
 * @returns {{hash: string}}
 */
export function requireAgentToken({ req }) {
  const token = bearer(req);
  if (!AGENT_TOKEN.test(token)) throw new ApiError(401, 'unauthorized', 'Token inválido.');
  return { hash: agentTokenHash(token) };
}

/** Balde padrão das escritas. */
const WRITES = { key: 'w', max: LIMITS.writesPerMinute };

export function createApi({ env = process.env, now = Date.now, store = createMemoryStore({ now }), auth = createStubAuth({ now }), askModel } = {}) {
  const iso = () => new Date(now()).toISOString();
  // IP e e-mail nunca entram crus na tabela de limites. Sem sal configurado (só no stub), um por processo.
  const salt = env.IP_HASH_SALT || randomBytes(16).toString('hex');
  const hashed = (kind, value) => kind + ':' + sha256(salt + '\0' + value);

  async function limit(key, max, windowMs = 60_000) {
    const retry = await store.hit(key, max, windowMs);
    if (retry) throw new ApiError(429, 'rate_limited', 'Muitos pedidos. Espere um pouco.', { 'Retry-After': String(retry) });
  }

  // Só confiamos em cabeçalho de IP porque quem o escreve é a Vercel (ou o dev.mjs). Conferir na Fase 0.
  const clientIp = req => req.headers.get('x-real-ip') || req.headers.get('x-forwarded-for')?.split(',')[0].trim() || 'unknown';

  const cookie = (ctx, value, maxAge) =>
    `${COOKIE}=${value}; HttpOnly; SameSite=Lax; Path=/api; Max-Age=${maxAge}` + (ctx.https ? '; Secure' : '');

  const sessionToken = req =>
    (req.headers.get('cookie') || '').split(/;\s*/).find(c => c.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1) || '';

  /** O que o login real precisa saber da requisição. Se ele renovar a sessão, preenche `renew`. */
  const authMeta = ctx => ({ ip: clientIp(ctx.req), origin: ctx.origin, renew: undefined });
  const renewed = (ctx, meta) =>
    meta.renew === undefined ? {} : { 'Set-Cookie': cookie(ctx, meta.renew, meta.renew ? LIMITS.sessionTtlS : 0) };

  /**
   * Login do app (JWT). Um token pessoal nunca vale como login: o acesso dele é só leitura, pelo MCP.
   * `bucket` é o balde de limite por minuto das escritas da rota; `null` quando o store já conta dentro da
   * própria transação (lotes do ao vivo).
   */
  async function requireUser({ req }, { bucket = WRITES } = {}) {
    const token = bearer(req);
    const claims = token && !token.startsWith(TOKENS.prefix) ? await auth.verify(token) : null;
    if (!claims || typeof claims.sub !== 'string' || !claims.sub) throw unauthorized();
    if (bucket && req.method !== 'GET') await limit(bucket.key + ':' + claims.sub, bucket.max);
    return {
      id: claims.sub, email: typeof claims.email === 'string' ? claims.email : null,
      ...(typeof claims.emailVerified === 'boolean' && { emailVerified: claims.emailVerified }),
    };
  }

  async function requireConsent(userId) {
    const c = await store.getConsent(userId);
    if (!c || c.version !== CONSENT_VERSION) throw new ApiError(403, 'consent_required', 'Aceite o termo antes de enviar.');
    return c;
  }

  async function ownItem(userId, id) {
    const item = await store.getItem(userId, id);
    if (!item) throw notFound();
    return item;
  }
  const accountLimits = { items: LIMITS.items, bytes: LIMITS.accountBytes, itemBytes: LIMITS.itemBytes, chunkBytes: LIMITS.chunkBytes };

  /* ---- auth ---- */
  async function authInput(ctx) {
    await limit(hashed('auth', clientIp(ctx.req)), LIMITS.authPerMinutePerIp);
    return (await readJson(ctx.req, LIMITS.jsonBytes)).value;
  }
  async function sendOtp(ctx) {
    const body = await authInput(ctx);
    if (body.type !== 'sign-in') throw bad('Campo "type" deve ser "sign-in".');
    const address = email(body.email);
    await limit(hashed('otp', address), 1, LIMITS.otpCooldownS * 1000);
    await auth.sendOtp(address, authMeta(ctx));
    return json(200, { success: true });
  }
  async function signIn(ctx) {
    const body = await authInput(ctx);
    const { token, user } = await auth.signIn(email(body.email), String(body.otp ?? ''), authMeta(ctx));
    return json(200, { user }, { 'Set-Cookie': cookie(ctx, token, LIMITS.sessionTtlS) });
  }
  async function getSession(ctx) {
    const meta = authMeta(ctx);
    const session = await auth.session(sessionToken(ctx.req), meta);
    return json(200, session, renewed(ctx, meta));
  }
  async function getToken(ctx) {
    const meta = authMeta(ctx);
    const t = await auth.jwt(sessionToken(ctx.req), meta);
    if (!t) throw new ApiError(401, 'unauthorized', 'Faça login de novo.', renewed(ctx, meta));
    return json(200, t, renewed(ctx, meta));
  }
  async function signOut(ctx) {
    await auth.signOut(sessionToken(ctx.req), authMeta(ctx));
    return json(200, { success: true }, { 'Set-Cookie': cookie(ctx, '', 0) });
  }

  /* ---- consentimento e conta ---- */
  async function readConsent(ctx) {
    const user = await requireUser(ctx);
    return json(200, { consent: await store.getConsent(user.id), currentVersion: CONSENT_VERSION });
  }
  async function writeConsent(ctx) {
    const user = await requireUser(ctx);
    const { value } = await readJson(ctx.req, LIMITS.jsonBytes);
    if (value.version !== CONSENT_VERSION) throw bad('Versão do termo desatualizada.', 'consent_version');
    const consent = { vin: bool(value.vin, 'vin'), gps: bool(value.gps, 'gps'), version: CONSENT_VERSION, acceptedAt: iso() };
    return json(200, { consent: await store.putConsent(user.id, consent) });
  }
  async function account(ctx) {
    const user = await requireUser(ctx);
    return json(200, { user, usage: await store.usage(user.id), limits: accountLimits, consent: await store.getConsent(user.id) });
  }
  // Só metadados: a resposta de uma Function tem teto, os pedaços o cliente baixa um a um
  async function exportAccount(ctx) {
    const user = await requireUser(ctx);
    // O plano só existe com o Mecânico ligado (e a 003 aplicada)
    const ai = aiGate(env) ? { aiPlan: (await store.aiStatus(user.id)).plan } : {};
    const aiConversations = await store.aiConversations(user.id);   // o histórico sai mesmo com a IA desligada
    return json(200, { exportedAt: iso(), user, ...(await store.exportUser(user.id)), ...ai, aiConversations });
  }
  async function deleteAccount(ctx) {
    const user = await requireUser(ctx);
    const { value } = await readJson(ctx.req, LIMITS.jsonBytes);
    if (value.confirm !== 'APAGAR') throw bad('Confirme com {"confirm":"APAGAR"}.', 'confirm_required');
    // Apagar a conta não cancela a cobrança na Stripe: quem tem assinatura ativa cancela antes
    if (aiGate(env) || env.STRIPE_WEBHOOK_SECRET) {
      let plan = null;
      try { ({ plan } = await store.aiStatus(user.id)); } catch (e) { if (e.code !== '42P01') throw e; }   // banco sem a 003
      if (plan?.source === 'gateway' && plan.status === 'active' && Date.parse(plan.validUntil) > now()) {
        throw new ApiError(409, 'ai_subscription_active',
          'Cancele a assinatura antes de apagar a conta: abra o Mecânico IA e toque em "Gerenciar assinatura".');
      }
    }
    await store.deleteUser(user.id);
    await auth.deleteUser(user.id, sessionToken(ctx.req), authMeta(ctx));
    return json(200, { success: true }, { 'Set-Cookie': cookie(ctx, '', 0) });
  }

  /* ---- itens e pedaços ---- */
  async function listItems(ctx) {
    const user = await requireUser(ctx);
    const [items, usage] = await Promise.all([store.listItems(user.id), store.usage(user.id)]);
    return json(200, { items, usage, limits: accountLimits });
  }
  async function createItem(ctx) {
    const user = await requireUser(ctx);
    const consent = await requireConsent(user.id);
    const input = itemInput((await readJson(ctx.req, LIMITS.jsonBytes)).value);
    if (!consent.vin && (input.vin || containsVin([input.title, input.carLabel]))) {
      throw new ApiError(422, 'vin_not_allowed', 'VIN sem consentimento.');
    }
    const id = randomUUID();
    const item = await store.insertItem(user.id, { id, ...input, createdAt: iso() });
    return json(item.id === id ? 201 : 200, { item });
  }
  async function getItem(ctx, id) {
    const user = await requireUser(ctx);
    const item = await ownItem(user.id, id);
    const chunks = (await store.listChunks(user.id, id)).map(({ seq, bytes }) => ({ seq, bytes }));
    return json(200, { item, chunks });
  }
  async function deleteItem(ctx, id) {
    const user = await requireUser(ctx);
    if (!(await store.deleteItem(user.id, id))) throw notFound();
    return json(200, { success: true });
  }
  async function getChunk(ctx, id, seqText) {
    const user = await requireUser(ctx);
    await ownItem(user.id, id);
    const seq = Number(seqText);
    const body = seq <= LIMITS.maxSeq ? await store.getChunk(user.id, id, seq) : null;
    if (body === null) throw notFound();
    return json(200, { seq, body });
  }
  async function putChunk(ctx, id, seqText) {
    const user = await requireUser(ctx);
    const consent = await requireConsent(user.id);
    const seq = Number(seqText);
    if (seq > LIMITS.maxSeq) throw bad('Número do pedaço inválido.');
    const item = await ownItem(user.id, id);
    const { value } = await readJson(ctx.req, LIMITS.chunkBytes);
    // O Postgres recusa NUL no jsonb: sem isto vira 500 e o cliente repetiria para sempre
    if (hasNul(value)) throw new ApiError(422, 'invalid_request', 'Dados recusados (caractere nulo).');
    if (!consent.gps && containsGps(value)) throw new ApiError(422, 'gps_not_allowed', 'GPS sem consentimento.');
    if (!consent.vin && containsVin(value)) throw new ApiError(422, 'vin_not_allowed', 'VIN sem consentimento.');

    // Tamanho do item e da conta: quem garante é o store (no Neon, os gatilhos do banco)
    const lines = item.kind === 'log' && Array.isArray(value.linhas) ? value.linhas.length : 0;
    if (item.kind === 'log') {
      const others = (await store.listChunks(user.id, id)).filter(c => c.seq !== seq);
      if (others.reduce((a, c) => a + c.lines, lines) > LIMITS.logLines) throw new ApiError(413, 'log_too_long', 'Log com linhas demais.');
    }
    // Conta como o banco conta (texto do jsonb), para o store em memória recusar o mesmo que a produção
    const bytes = jsonbTextBytes(JSON.stringify(value));
    const stored = await store.putChunk(user.id, id, seq, { body: value, bytes, lines });
    return json(200, { seq, bytes: stored });
  }

  /* ---- compartilhamento ---- */
  async function createShare(ctx, itemId) {
    const user = await requireUser(ctx);
    await ownItem(user.id, itemId);
    const { value } = await readJson(ctx.req, LIMITS.jsonBytes);
    if (!LIMITS.shareDays.includes(value.days)) throw bad('Validade deve ser 1, 7 ou 30 dias.');
    const token = randomBytes(32).toString('base64url');
    const share = await store.insertShare(user.id, {
      id: sha256(token), itemId, days: value.days,
      hideGps: bool(value.hideGps ?? true, 'hideGps'), hideVin: bool(value.hideVin ?? true, 'hideVin'),
    });
    return json(201, { token, share });
  }
  async function listShares(ctx) {
    const user = await requireUser(ctx);
    return json(200, { shares: await store.listShares(user.id) });
  }
  async function revokeShare(ctx, id) {
    const user = await requireUser(ctx);
    if (!(await store.revokeShare(user.id, id))) throw notFound();
    return json(200, { success: true });
  }
  // Público: entra só pelo hash do token, nunca com o contexto do dono
  async function openShare({ req }) {
    await limit(hashed('open', clientIp(req)), LIMITS.opensPerMinutePerIp);
    const { value } = await readJson(req, LIMITS.jsonBytes);
    if (typeof value.token !== 'string' || !/^[\w-]{43}$/.test(value.token)) throw notFound();
    const hash = sha256(value.token);

    if (value.seq !== undefined) {
      const ok = Number.isInteger(value.seq) && value.seq >= 0 && value.seq <= LIMITS.maxSeq;
      const got = ok ? await store.sharedChunk(hash, value.seq) : null;
      if (!got) throw notFound();
      return json(200, { seq: value.seq, body: scrub(got.body, { gps: got.hideGps, vin: got.hideVin }) });
    }
    const got = await store.openShare(hash);
    if (!got) throw notFound();
    const hide = { gps: got.hideGps, vin: got.hideVin };
    const { kind, title, carLabel, vin, startedAt, createdAt, bytes } = got.item;
    return json(200, {
      item: { ...scrub({ kind, title, carLabel, startedAt, createdAt, bytes }, hide), vin: hide.vin ? null : vin },
      chunks: got.chunks,
      expiresAt: got.expiresAt,
    });
  }

  /* ---- tokens pessoais e MCP (só leitura) ---- */
  const tokens = createTokenRoutes({ store, requireUser, requireConsent, hash: agentTokenHash, canLive: liveGate(env) });
  const mcp = createMcp({ store, now, requireAgentToken, clientIp, env });

  const ID = '([\\w-]{1,80})', SEQ = '(\\d{1,4})';
  const routes = [
    ['auth/email-otp/send-verification-otp', { POST: sendOtp }],
    ['auth/sign-in/email-otp', { POST: signIn }],
    ['auth/get-session', { GET: getSession }],
    ['auth/token', { GET: getToken }],
    ['auth/sign-out', { POST: signOut }],
    ['consent', { GET: readConsent, PUT: writeConsent }],
    ['account', { GET: account, DELETE: deleteAccount }],
    ['account/export', { GET: exportAccount }],
    ['items', { GET: listItems, POST: createItem }],
    [`items/${ID}`, { GET: getItem, DELETE: deleteItem }],
    [`items/${ID}/chunks/${SEQ}`, { GET: getChunk, PUT: putChunk }],
    [`items/${ID}/shares`, { POST: createShare }],
    ['shares', { GET: listShares }],
    [`shares/${ID}`, { DELETE: revokeShare }],
    ['share/open', { POST: openShare }],
    ...liveRoutes({ store, requireUser, canLive: liveGate(env), ID }),
    ...aiRoutes({ store, requireUser, env, now, askModel, ID }),
    ['tokens', { GET: tokens.list, POST: tokens.create }],
    [`tokens/${ID}`, { DELETE: tokens.revoke }],
    ['mcp', { POST: mcp }],
  ].map(([path, methods]) => [new RegExp(`^${path}$`), methods]);

  const notAllowed = allow => new ApiError(405, 'method_not_allowed', 'Método não permitido.', { Allow: allow });

  return async function handle(req) {
    try {
      const url = new URL(req.url);
      // Depois do rewrite do vercel.json a URL pode chegar como /api/router?path=items/abc
      const path = url.pathname === '/api/router'
        ? url.searchParams.getAll('path').join('/')
        : url.pathname.replace(/^\/api\//, '');
      const host = req.headers.get('host') || url.host;
      const config = readConfig(env, host);
      // O ambiente pedir um modo não basta: o que foi injetado tem de ser esse modo
      const ready = config.auth !== 'off' && config.auth === auth.kind && config.store === store.kind;

      if (path === 'health') {
        if (req.method !== 'GET') throw notAllowed('GET');
        return json(ready ? 200 : 503, { ok: ready, auth: ready ? auth.kind : 'off', store: ready ? store.kind : 'none' });
      }
      if (!ready) throw new ApiError(503, 'auth_unavailable', 'A nuvem não está disponível aqui.');

      for (const [pattern, methods] of routes) {
        const match = pattern.exec(path);
        if (!match) continue;
        const handler = methods[req.method];
        if (!handler) throw notAllowed(Object.keys(methods).join(', '));
        if (req.method !== 'GET') assertSameOrigin(req, host);
        const https = url.protocol === 'https:' || req.headers.get('x-forwarded-proto') === 'https' || isDeployed(env);
        const origin = (https ? 'https://' : 'http://') + host;
        return await handler({ req, https, origin }, ...match.slice(1));
      }
      throw notFound();
    } catch (e) {
      if (e instanceof ApiError) return errorResponse(e);
      console.error('api:', e?.name, e?.code ?? '');   // nunca registrar corpo, mensagem do banco, VIN, GPS ou token
      return errorResponse(new ApiError(500, 'internal_error', 'Erro interno.'));
    }
  };
}
