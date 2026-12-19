// Roteador da API. Recebe um Request e devolve um Response: o mesmo código roda na Vercel,
// no scripts/dev.mjs e nos testes. Contrato em docs/api.md.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readConfig, isDeployed } from './config.js';
import { ApiError, assertSameOrigin, errorResponse, json, readJson } from './http.js';
import { CONSENT_VERSION, LIMITS } from './limits.js';
import { containsGps, containsVin, scrub } from './privacy.js';
import { createMemoryStore } from './store.js';
import { createStubAuth } from './stub-auth.js';
import { bad, bool, email, itemInput } from './validate.js';

const COOKIE = 'elm_session';
const notFound = () => new ApiError(404, 'not_found', 'Não encontrado.');
const unauthorized = () => new ApiError(401, 'unauthorized', 'Faça login de novo.');
const sha256 = s => createHash('sha256').update(s).digest('hex');
const sum = list => list.reduce((a, x) => a + x.bytes, 0);
const publicShare = ({ userId, ...share }) => share;

export function createApi({ env = process.env, now = Date.now, store = createMemoryStore(), auth = createStubAuth({ now }) } = {}) {
  const iso = () => new Date(now()).toISOString();

  async function limit(key, max) {
    const retry = await store.hit(key, max, 60_000, now());
    if (retry) throw new ApiError(429, 'rate_limited', 'Muitos pedidos. Espere um pouco.', { 'Retry-After': String(retry) });
  }

  // Só confiamos em cabeçalho de IP porque quem o escreve é a Vercel (ou o dev.mjs). Conferir na Fase 0.
  const clientIp = req => req.headers.get('x-real-ip') || req.headers.get('x-forwarded-for')?.split(',')[0].trim() || 'unknown';

  const cookie = (ctx, value, maxAge) =>
    `${COOKIE}=${value}; HttpOnly; SameSite=Lax; Path=/api; Max-Age=${maxAge}` + (ctx.https ? '; Secure' : '');

  const sessionToken = req =>
    (req.headers.get('cookie') || '').split(/;\s*/).find(c => c.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1) || '';

  async function requireUser({ req }) {
    const [scheme, token] = (req.headers.get('authorization') || '').split(' ');
    const claims = scheme === 'Bearer' && token ? auth.verify(token) : null;
    if (!claims) throw unauthorized();
    if (req.method !== 'GET') await limit('write:' + claims.sub, LIMITS.writesPerMinute);
    return { id: claims.sub, email: claims.email };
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
  const usage = async userId => {
    const list = await store.listItems(userId);
    return { items: list.length, bytes: sum(list) };
  };
  const chunkList = async (userId, id) => (await store.listChunks(userId, id)).map(({ seq, bytes }) => ({ seq, bytes }));
  const accountLimits = { items: LIMITS.items, bytes: LIMITS.accountBytes, itemBytes: LIMITS.itemBytes, chunkBytes: LIMITS.chunkBytes };

  /* ---- auth ---- */
  async function authInput(ctx) {
    await limit('auth:' + clientIp(ctx.req), LIMITS.authPerMinutePerIp);
    return (await readJson(ctx.req, LIMITS.jsonBytes)).value;
  }
  async function sendOtp(ctx) {
    const body = await authInput(ctx);
    if (body.type !== 'sign-in') throw bad('Campo "type" deve ser "sign-in".');
    auth.sendOtp(email(body.email));
    return json(200, { success: true });
  }
  async function signIn(ctx) {
    const body = await authInput(ctx);
    const { token, user } = auth.signIn(email(body.email), String(body.otp ?? ''));
    return json(200, { user }, { 'Set-Cookie': cookie(ctx, token, LIMITS.sessionTtlS) });
  }
  async function getSession({ req }) {
    return json(200, auth.session(sessionToken(req)));
  }
  async function getToken({ req }) {
    const t = auth.jwt(sessionToken(req));
    if (!t) throw unauthorized();
    return json(200, t);
  }
  async function signOut(ctx) {
    auth.signOut(sessionToken(ctx.req));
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
    await store.putConsent(user.id, consent);
    return json(200, { consent });
  }
  async function account(ctx) {
    const user = await requireUser(ctx);
    return json(200, { user, usage: await usage(user.id), limits: accountLimits, consent: await store.getConsent(user.id) });
  }
  // Só metadados: a resposta de uma Function tem teto, os pedaços o cliente baixa um a um
  async function exportAccount(ctx) {
    const user = await requireUser(ctx);
    const items = [];
    for (const item of await store.listItems(user.id)) items.push({ ...item, chunks: await chunkList(user.id, item.id) });
    const shares = (await store.listShares(user.id)).map(publicShare);
    return json(200, { exportedAt: iso(), user, consent: await store.getConsent(user.id), items, shares });
  }
  async function deleteAccount(ctx) {
    const user = await requireUser(ctx);
    const { value } = await readJson(ctx.req, LIMITS.jsonBytes);
    if (value.confirm !== 'APAGAR') throw bad('Confirme com {"confirm":"APAGAR"}.', 'confirm_required');
    await store.deleteUser(user.id);
    auth.deleteUser(user.id);
    return json(200, { success: true }, { 'Set-Cookie': cookie(ctx, '', 0) });
  }

  /* ---- itens e pedaços ---- */
  async function listItems(ctx) {
    const user = await requireUser(ctx);
    return json(200, { items: await store.listItems(user.id), usage: await usage(user.id), limits: accountLimits });
  }
  async function createItem(ctx) {
    const user = await requireUser(ctx);
    const consent = await requireConsent(user.id);
    const input = itemInput((await readJson(ctx.req, LIMITS.jsonBytes)).value);
    if (!consent.vin && (input.vin || containsVin([input.title, input.carLabel]))) {
      throw new ApiError(422, 'vin_not_allowed', 'VIN sem consentimento.');
    }
    const existing = await store.findByClientId(user.id, input.clientId);
    if (existing) return json(200, { item: existing });
    if ((await usage(user.id)).items >= LIMITS.items) throw new ApiError(413, 'item_quota', 'Limite de envios da conta atingido.');
    const item = { id: randomUUID(), ...input, createdAt: iso() };
    await store.insertItem(user.id, item);
    return json(201, { item: { ...item, bytes: 0 } });
  }
  async function getItem(ctx, id) {
    const user = await requireUser(ctx);
    const item = await ownItem(user.id, id);
    return json(200, { item, chunks: await chunkList(user.id, id) });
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
    const body = await store.getChunk(user.id, id, seq);
    if (body === null) throw notFound();
    return json(200, { seq, body });
  }
  async function putChunk(ctx, id, seqText) {
    const user = await requireUser(ctx);
    const consent = await requireConsent(user.id);
    const seq = Number(seqText);
    if (seq > LIMITS.maxSeq) throw bad('Número do pedaço inválido.');
    const item = await ownItem(user.id, id);
    const { value, bytes } = await readJson(ctx.req, LIMITS.chunkBytes);
    if (!consent.gps && containsGps(value)) throw new ApiError(422, 'gps_not_allowed', 'GPS sem consentimento.');
    if (!consent.vin && containsVin(value)) throw new ApiError(422, 'vin_not_allowed', 'VIN sem consentimento.');

    // Reenviar o mesmo seq substitui: a conta usa só a diferença
    const others = (await store.listChunks(user.id, id)).filter(c => c.seq !== seq);
    const delta = sum(others) + bytes - item.bytes;
    if (item.bytes + delta > LIMITS.itemBytes) throw new ApiError(413, 'item_too_large', 'Este envio passou do tamanho máximo.');
    if ((await usage(user.id)).bytes + delta > LIMITS.accountBytes) throw new ApiError(413, 'account_quota', 'Sua conta está cheia.');
    const lines = item.kind === 'log' && Array.isArray(value.linhas) ? value.linhas.length : 0;
    if (others.reduce((a, c) => a + c.lines, lines) > LIMITS.logLines) throw new ApiError(413, 'log_too_long', 'Log com linhas demais.');
    await store.putChunk(user.id, id, seq, { body: value, bytes, lines });
    return json(200, { seq, bytes });
  }

  /* ---- compartilhamento ---- */
  async function createShare(ctx, itemId) {
    const user = await requireUser(ctx);
    await ownItem(user.id, itemId);
    const { value } = await readJson(ctx.req, LIMITS.jsonBytes);
    if (!LIMITS.shareDays.includes(value.days)) throw bad('Validade deve ser 1, 7 ou 30 dias.');
    const token = randomBytes(32).toString('base64url');
    const share = {
      id: sha256(token), itemId, userId: user.id,
      hideGps: bool(value.hideGps ?? true, 'hideGps'), hideVin: bool(value.hideVin ?? true, 'hideVin'),
      expiresAt: new Date(now() + value.days * 86400_000).toISOString(),
      revokedAt: null, createdAt: iso(), views: 0,
    };
    await store.insertShare(share);
    return json(201, { token, share: publicShare(share) });
  }
  async function listShares(ctx) {
    const user = await requireUser(ctx);
    return json(200, { shares: (await store.listShares(user.id)).map(publicShare) });
  }
  async function revokeShare(ctx, id) {
    const user = await requireUser(ctx);
    if (!(await store.revokeShare(user.id, id, iso()))) throw notFound();
    return json(200, { success: true });
  }
  async function openShare({ req }) {
    await limit('open:' + clientIp(req), LIMITS.opensPerMinutePerIp);
    const { value } = await readJson(req, LIMITS.jsonBytes);
    if (typeof value.token !== 'string' || !/^[\w-]{43}$/.test(value.token)) throw notFound();
    const share = await store.getShare(sha256(value.token));
    if (!share || share.revokedAt || Date.parse(share.expiresAt) <= now()) throw notFound();
    const item = await store.getItem(share.userId, share.itemId);
    if (!item) throw notFound();
    const hide = { gps: share.hideGps, vin: share.hideVin };

    if (value.seq !== undefined) {
      const body = Number.isInteger(value.seq) ? await store.getChunk(share.userId, item.id, value.seq) : null;
      if (body === null) throw notFound();
      return json(200, { seq: value.seq, body: scrub(body, hide) });
    }
    await store.countView(share.id);
    const { kind, title, carLabel, vin, startedAt, createdAt, bytes } = item;
    return json(200, {
      item: { ...scrub({ kind, title, carLabel, startedAt, createdAt, bytes }, hide), vin: hide.vin ? null : vin },
      chunks: await chunkList(share.userId, item.id),
      expiresAt: share.expiresAt,
    });
  }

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
        return await handler({ req, https }, ...match.slice(1));
      }
      throw notFound();
    } catch (e) {
      if (e instanceof ApiError) return errorResponse(e);
      console.error('api:', e?.name);   // nunca registrar corpo, VIN, GPS ou token
      return errorResponse(new ApiError(500, 'internal_error', 'Erro interno.'));
    }
  };
}
