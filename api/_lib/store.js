// Store em memória (some quando o processo morre). O store do Neon (neon-store.js) tem a mesma interface:
// todo método de dados recebe o userId e só enxerga o que é dele; o link público entra só pelo hash do token.
// As cotas ficam no store porque no Neon quem as garante, de forma atômica, são os gatilhos do banco.
import { randomUUID } from 'node:crypto';
import { ApiError } from './http.js';
import { CONSENT_VERSION, LIMITS, LIVE, TOKENS } from './limits.js';
import { scrub } from './privacy.js';

export const quotaError = {
  chunk: () => new ApiError(413, 'payload_too_large', 'Envio grande demais.'),
  item: () => new ApiError(413, 'item_too_large', 'Este envio passou do tamanho máximo.'),
  account: () => new ApiError(413, 'account_quota', 'Sua conta está cheia.'),
  items: () => new ApiError(413, 'item_quota', 'Limite de envios da conta atingido.'),
  tokens: () => new ApiError(409, 'token_limit', `Você já tem ${TOKENS.maxActive} tokens ativos. Revogue um antes de criar outro.`),
};

/** Erros do ao vivo. O mesmo status do banco (app.live_open / app.live_append) vira o mesmo erro nos dois stores. */
export const liveError = {
  consent: () => new ApiError(403, 'consent_required', 'Aceite o termo antes de enviar.'),
  quota: () => new ApiError(429, 'live_quota', 'O tempo ao vivo de hoje acabou.'),
  ended: () => new ApiError(409, 'live_ended', 'Esta transmissão já terminou.'),
  gps: () => new ApiError(422, 'gps_not_allowed', 'GPS sem consentimento.'),
  not_found: () => new ApiError(404, 'not_found', 'Não encontrado.'),
  rate: retry => new ApiError(429, 'rate_limited', 'Muitos pedidos. Espere um pouco.', { 'Retry-After': String(retry) }),
};

/**
 * Situação efetiva de uma sessão: aberta no banco mas sem lote há `LIVE.idleS` (ou passada de 4 h) já não é ao vivo.
 * As leituras não gravam (o caminho do MCP é somente leitura): quem fecha de verdade é a próxima escrita.
 * @returns {{active: boolean, endReason: string|null}}
 */
export function liveStatus(s, nowMs) {
  if (s.endedAt) return { active: false, endReason: s.endReason };
  if (Date.parse(s.startedAt) + LIVE.maxSessionS * 1000 <= nowMs) return { active: false, endReason: 'max' };
  if (Date.parse(s.lastAt) + LIVE.idleS * 1000 <= nowMs) return { active: false, endReason: 'idle' };
  return { active: true, endReason: null };
}

/** GPS só sai para o agente se o token, o termo atual e o termo do início da sessão permitirem. */
export const agentMayGps = (token, session) => Boolean(token.includeGps && token.consentGps && session?.includeGps);

/**
 * Tudo o que sai por token passa por aqui: VIN nunca (campo vira null, texto vira "[VIN oculto]") e GPS fora do
 * canal aprovado também não (chaves lat/lon/'g:pos' dentro de `v`, do estado ou de eventos). O GPS liberado só sai
 * em `g` / `lastGps`, e só quando `agentMayGps`.
 */
export const agentSafe = data => scrub(data, { vin: true, gps: true });

const clampInt = (v, lo, hi, dflt) => (Number.isInteger(v) ? Math.min(hi, Math.max(lo, v)) : dflt);
/** Opções de paginação normalizadas igual nos dois stores. */
export function pageOpts({ afterSeq, afterId, sinceMs, limit, kinds } = {}, max) {
  return {
    afterSeq: clampInt(afterSeq, -1, LIVE.frameMaxSeq, -1),
    afterId: clampInt(afterId, 0, Number.MAX_SAFE_INTEGER, 0),
    sinceMs: Number.isFinite(sinceMs) ? sinceMs : null,
    limit: clampInt(limit, 1, max, max),
    kinds: Array.isArray(kinds) ? kinds.filter(k => LIVE.eventKinds.includes(k)) : null,
  };
}

/**
 * @param {{now?: () => number, liveQuota?: {user?: number, global?: number}}} opts `liveQuota` troca os minutos por dia
 *   (padrão LIVE.userMinutesPerDay / globalMinutesPerDay); só os testes mudam.
 */
export function createMemoryStore({ now = Date.now, liveQuota } = {}) {
  const quota = { user: LIVE.userMinutesPerDay, global: LIVE.globalMinutesPerDay, ...liveQuota };
  const consents = new Map();   // userId -> consent
  const items = new Map();      // itemId -> {userId, item, chunks: Map<seq, {body, bytes, lines}>}
  const shares = new Map();     // id (sha256 do token, hex) -> share
  const hits = new Map();       // chave -> {start, n}
  const plans = new Map();      // userId -> plano do Mecânico IA
  const chats = new Map();      // id -> conversa do Mecânico IA {id, userId, title, snapshot, messages, datas}
  const asks = new Map();       // id -> reserva de uma pergunta (sem conteúdo)
  const spending = new Map();   // 'm:2026-12|userId' -> {questions, micro}
  const periodKey = kind => kind + ':' + new Date(now()).toISOString().slice(0, kind === 'd' ? 10 : 7);
  const usageRow = (period, who) => {
    const k = period + '|' + who;
    if (!spending.has(k)) spending.set(k, { questions: 0, micro: 0 });
    return spending.get(k);
  };
  const spent = (kind, who) => spending.get(periodKey(kind) + '|' + who) ?? { questions: 0, micro: 0 };
  const sessions = new Map();   // id -> sessão ao vivo {..., userId, state, lastGps, frames: Map<seq, frame>}
  const events = [];            // {id, sessionId, t, kind, v}
  const usage = new Map();      // 'AAAA-MM-DD|userId' (ou '|*') -> minutos
  const tokens = new Map();     // hash hex -> token {..., userId}
  let eventSeq = 0;

  const own = (userId, id) => {
    const e = items.get(id);
    return e && e.userId === userId ? e : null;
  };
  const bytesOf = e => [...e.chunks.values()].reduce((a, c) => a + c.bytes, 0);
  const view = e => ({ ...e.item, bytes: bytesOf(e) });
  const mine = userId => [...items.values()].filter(e => e.userId === userId);
  const chunkList = e => [...e.chunks].map(([seq, c]) => ({ seq, bytes: c.bytes })).sort((a, b) => a.seq - b.seq);
  const publicShare = ({ userId, ...s }) => ({ ...s });
  const live = s => s && !s.revokedAt && Date.parse(s.expiresAt) > now();

  // ---- Ao vivo: as mesmas regras de app.live_open / app.live_append (db/002_live_mcp.sql) ----
  const iso = ms => new Date(ms).toISOString();
  const today = () => iso(now()).slice(0, 10);
  const countMinute = userId => {
    for (const k of [today() + '|' + userId, today() + '|*']) usage.set(k, (usage.get(k) ?? 0) + 1);
  };
  const overQuota = userId => (usage.get(today() + '|' + userId) ?? 0) >= quota.user
    || (usage.get(today() + '|*') ?? 0) >= quota.global;
  const endSession = (s, reason) => { s.endedAt = iso(now()); s.endReason = reason; };
  const userSessions = userId => [...sessions.values()].filter(s => s.userId === userId);
  const newestFirst = list => list.map((s, i) => [s, i])
    .sort((a, b) => Date.parse(b[0].startedAt) - Date.parse(a[0].startedAt) || b[1] - a[1]).map(([s]) => s);
  const sessionView = s => {
    const { userId, state, lastGps, frames, ...rest } = s;
    return { ...rest, keys: structuredClone(s.keys), maxEndsAt: iso(Date.parse(s.startedAt) + LIVE.maxSessionS * 1000), ...liveStatus(s, now()) };
  };
  const ownSession = (userId, id) => { const s = sessions.get(id); return s && s.userId === userId ? s : null; };
  const currentConsent = userId => { const c = consents.get(userId); return c && c.version === CONSENT_VERSION ? c : null; };
  const refused = () => new ApiError(422, 'invalid_request', 'Dados recusados.');
  const frameView = (f, gps) => (gps && f.g ? { seq: f.seq, t: f.t, v: structuredClone(f.v), g: [...f.g] } : { seq: f.seq, t: f.t, v: structuredClone(f.v) });
  const validToken = t => !t.revokedAt && Date.parse(t.expiresAt) > now();
  const tokenView = ({ userId, ...t }) => ({ ...t });

  const reads = {
    getLive(userId, gpsFor) {
      const [s] = newestFirst(userSessions(userId));
      if (!s) return { session: null, events: [] };
      const evs = events.filter(e => e.sessionId === s.id).slice(-LIVE.eventsInStatus).map(({ sessionId, ...e }) => structuredClone(e));
      return { session: { ...sessionView(s), state: structuredClone(s.state), lastGps: gpsFor(s) && s.lastGps ? [...s.lastGps] : null }, events: evs };
    },
    listLiveSessions(userId, opts) {
      return newestFirst(userSessions(userId)).slice(0, pageOpts(opts, LIVE.sessionsPage).limit).map(sessionView);
    },
    listLiveFrames(userId, sessionId, opts, gpsFor) {
      const s = ownSession(userId, sessionId);
      if (!s) return null;
      const o = pageOpts(opts, LIVE.framesPage);
      const frames = [...s.frames.values()].filter(f => f.seq > o.afterSeq && (o.sinceMs === null || f.t >= o.sinceMs))
        .sort((a, b) => a.seq - b.seq).slice(0, o.limit).map(f => frameView(f, gpsFor(s)));
      return { frames, last: s.lastSeq };
    },
    listLiveEvents(userId, sessionId, opts) {
      if (!ownSession(userId, sessionId)) return null;
      const o = pageOpts(opts, LIVE.eventsPage);
      const list = events.filter(e => e.sessionId === sessionId && e.id > o.afterId && (!o.kinds || o.kinds.includes(e.kind)))
        .slice(0, o.limit).map(({ sessionId: _, ...e }) => structuredClone(e));
      return { events: list, last: list.length ? list[list.length - 1].id : o.afterId };
    },
  };
  const ownerGps = () => true; // o dono vê o próprio GPS (só subiu com o termo permitindo)

  const ownChat = (userId, id) => { const c = chats.get(id); return c && c.userId === userId ? c : null; };
  const questionsIn = c => c.messages.filter(m => m.role === 'user').length;
  // Mais recente primeiro; no empate, a que entrou por último
  const userChats = userId => [...chats.values()].filter(c => c.userId === userId).reverse()
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));

  return {
    kind: 'memory',
    async getConsent(userId) { return consents.get(userId) ?? null; },
    async putConsent(userId, consent) { consents.set(userId, consent); return consent; },

    async usage(userId) {
      const list = mine(userId);
      return { items: list.length, bytes: list.reduce((a, e) => a + bytesOf(e), 0) };
    },
    async listItems(userId) { return mine(userId).map(view).reverse(); },
    async getItem(userId, id) { const e = own(userId, id); return e ? view(e) : null; },
    /** Devolve o item gravado; se o clientId já existe, o que já estava lá (sem atualizar). */
    async insertItem(userId, item) {
      const found = mine(userId).find(x => x.item.clientId === item.clientId);
      if (found) return view(found);
      if (mine(userId).length >= LIMITS.items) throw quotaError.items();
      const e = { userId, item, chunks: new Map() };
      items.set(item.id, e);
      return view(e);
    },
    async deleteItem(userId, id) {
      if (!own(userId, id)) return false;
      items.delete(id);
      for (const [key, s] of shares) if (s.itemId === id) shares.delete(key);
      return true;
    },

    async listChunks(userId, itemId) {
      const e = own(userId, itemId);
      return e ? [...e.chunks].map(([seq, c]) => ({ seq, bytes: c.bytes, lines: c.lines })).sort((a, b) => a.seq - b.seq) : [];
    },
    async getChunk(userId, itemId, seq) { return own(userId, itemId)?.chunks.get(seq)?.body ?? null; },
    /** Grava ou substitui; devolve os bytes contados. Lança 404 se o item não é do usuário. */
    async putChunk(userId, itemId, seq, chunk) {
      const e = own(userId, itemId);
      if (!e) throw new ApiError(404, 'not_found', 'Não encontrado.');
      if (chunk.bytes > LIMITS.chunkBytes) throw quotaError.chunk();
      const delta = chunk.bytes - (e.chunks.get(seq)?.bytes ?? 0);
      if (bytesOf(e) + delta > LIMITS.itemBytes) throw quotaError.item();
      if ((await this.usage(userId)).bytes + delta > LIMITS.accountBytes) throw quotaError.account();
      e.chunks.set(seq, chunk);
      return chunk.bytes;
    },

    async insertShare(userId, { id, itemId, hideGps, hideVin, days }) {
      if (!own(userId, itemId)) throw new ApiError(404, 'not_found', 'Não encontrado.');
      const share = {
        id, itemId, userId, hideGps, hideVin,
        expiresAt: new Date(now() + days * 86400_000).toISOString(),
        revokedAt: null, createdAt: new Date(now()).toISOString(), views: 0,
      };
      shares.set(id, share);
      return publicShare(share);
    },
    async listShares(userId) {
      return [...shares.values()].filter(s => s.userId === userId).reverse().map(publicShare);
    },
    async revokeShare(userId, id) {
      const s = shares.get(id);
      if (!s || s.userId !== userId) return false;
      s.revokedAt ??= new Date(now()).toISOString();
      return true;
    },
    /** Abre o link (conta uma visita). Nada aqui usa o contexto do dono. */
    async openShare(hash) {
      const s = shares.get(hash);
      const e = live(s) ? items.get(s.itemId) : null;
      if (!e) return null;
      s.views++;
      return { item: view(e), chunks: chunkList(e), hideGps: s.hideGps, hideVin: s.hideVin, expiresAt: s.expiresAt };
    },
    async sharedChunk(hash, seq) {
      const s = shares.get(hash);
      const body = live(s) ? items.get(s.itemId)?.chunks.get(seq)?.body : undefined;
      return body === undefined ? null : { body, hideGps: s.hideGps, hideVin: s.hideVin };
    },

    /** Tudo do usuário de uma vez (sem o conteúdo dos pedaços). */
    async exportUser(userId) {
      return {
        consent: consents.get(userId) ?? null,
        items: mine(userId).reverse().map(e => ({ ...view(e), chunks: chunkList(e) })),
        shares: await this.listShares(userId),
        liveSessions: newestFirst(userSessions(userId)).map(sessionView),
        agentTokens: await this.listAgentTokens(userId),
      };
    },
    async deleteUser(userId) {
      plans.delete(userId);
      for (const c of userChats(userId)) chats.delete(c.id);
      for (const [id, r] of asks) if (r.userId === userId) asks.delete(id);
      for (const k of spending.keys()) if (k.endsWith('|' + userId)) spending.delete(k);
      consents.delete(userId);
      for (const [id, e] of items) if (e.userId === userId) items.delete(id);
      for (const [key, s] of shares) if (s.userId === userId) shares.delete(key);
      for (const [id, s] of sessions) {
        if (s.userId !== userId) continue;
        sessions.delete(id);
        for (let i = events.length - 1; i >= 0; i--) if (events[i].sessionId === id) events.splice(i, 1);
      }
      for (const [hash, t] of tokens) if (t.userId === userId) tokens.delete(hash);
      for (const k of usage.keys()) if (k.endsWith('|' + userId)) usage.delete(k);
    },

    // ---- Ao vivo (o usuário do JWT) ----

    /**
     * Abre a sessão ao vivo (uma por usuário: abrir outra encerra a anterior com 'server').
     * Mesmo clientId aberto devolve a mesma sessão (`created: false`); clientId de sessão encerrada: 409 live_ended.
     */
    async openLiveSession(userId, { clientId, carLabel = null, keys = {} }) {
      const c = currentConsent(userId);
      if (!c) throw liveError.consent();
      for (const s of userSessions(userId)) {
        const st = liveStatus(s, now());
        if (!s.endedAt && !st.active) endSession(s, st.endReason);
      }
      const found = userSessions(userId).find(s => s.clientId === clientId);
      if (found) {
        if (found.endedAt) throw liveError.ended();
        return { created: false, session: sessionView(found) };
      }
      if (overQuota(userId)) throw liveError.quota();
      for (const s of userSessions(userId)) if (!s.endedAt) endSession(s, 'server');
      const t = iso(now());
      const s = {
        id: randomUUID(), userId, clientId, carLabel, keys: structuredClone(keys), includeGps: c.gps === true,
        startedAt: t, lastAt: t, endedAt: null, endReason: null, lastSeq: -1, state: {}, lastGps: null, frames: new Map(),
      };
      sessions.set(s.id, s);
      countMinute(userId);
      return { created: true, session: sessionView(s) };
    },

    /**
     * Um lote: limite 'l:<userId>', termo, dono da sessão, quadros, eventos e estado (no Neon, uma transação só).
     * `frames`: [{seq, t (ms), v: {chave: valor}, g?: [lat, lon, acc], e?: [[t, tipo, valor]]}]. seq repetido é ignorado.
     * @returns {Promise<{ack: number}>} maior seq aplicado
     */
    async appendLiveFrames(userId, sessionId, frames) {
      const retry = await this.hit('l:' + userId, LIVE.batchesPerMinute, 60_000);
      if (retry) throw liveError.rate(retry);
      const c = currentConsent(userId);
      if (!c) throw liveError.consent();
      const s = ownSession(userId, sessionId);
      if (!s) throw liveError.not_found();
      if (s.endedAt) throw liveError.ended();
      const st = liveStatus(s, now());
      if (!st.active) { endSession(s, st.endReason); throw liveError.ended(); }
      if (frames.some(f => Object.hasOwn(f, 'g')) && !(c.gps && s.includeGps)) throw liveError.gps();
      if (overQuota(userId)) { endSession(s, 'quota'); throw liveError.quota(); }

      const bySeq = new Map();
      for (const f of frames) if (!bySeq.has(f.seq)) bySeq.set(f.seq, f);
      const fresh = [...bySeq.values()].filter(f => !s.frames.has(f.seq)).sort((a, b) => a.seq - b.seq);
      // Mesmas recusas que as CHECK do banco (o lote inteiro volta)
      for (const f of fresh) {
        if (!Number.isInteger(f.seq) || f.seq < 0 || f.seq > LIVE.frameMaxSeq) throw refused();
        for (const e of f.e ?? []) if (!LIVE.eventKinds.includes(e[1])) throw refused();
      }
      for (const f of fresh) {
        const frame = { seq: f.seq, t: Math.round(f.t), v: structuredClone(f.v ?? {}), ...(Array.isArray(f.g) && { g: [...f.g] }) };
        s.frames.set(f.seq, frame);
        for (const e of f.e ?? []) events.push({ id: ++eventSeq, sessionId, t: Math.round(e[0]), kind: e[1], v: structuredClone(e[2] ?? null) });
        if (f.seq > s.lastSeq) {
          const room = Object.keys(s.state).length < LIVE.stateKeys;
          for (const [k, v] of Object.entries(frame.v)) if (room || Object.hasOwn(s.state, k)) s.state[k] = { v, t: frame.t };
          if (frame.g) s.lastGps = frame.g;
        }
      }
      s.lastSeq = Math.max(s.lastSeq, ...fresh.map(f => f.seq));
      const prev = Date.parse(s.lastAt);
      s.lastAt = iso(now());
      if (Math.floor(now() / 60_000) > Math.floor(prev / 60_000)) countMinute(userId);
      return { ack: s.lastSeq };
    },

    /** Encerra (o motivo não muda se já estava encerrada). null se a sessão não é do usuário. */
    async endLiveSession(userId, sessionId, reason) {
      if (!LIVE.endReasons.includes(reason)) throw refused();
      const s = ownSession(userId, sessionId);
      if (!s) return null;
      const already = Boolean(s.endedAt);
      if (!already) { const st = liveStatus(s, now()); endSession(s, st.active ? reason : st.endReason); }
      return { already, session: sessionView(s) };
    },

    /** Sessão mais recente (ativa ou não) com o estado atual e os últimos 50 eventos. */
    async getLive(userId) { return reads.getLive(userId, ownerGps); },
    async listLiveSessions(userId, opts) { return reads.listLiveSessions(userId, opts); },
    /** `{frames, last}` (last = maior seq da sessão) ou null se a sessão não é do usuário. */
    async listLiveFrames(userId, sessionId, opts) { return reads.listLiveFrames(userId, sessionId, opts, ownerGps); },
    /** `{events, last}` (last = id do último devolvido, o cursor) ou null. */
    async listLiveEvents(userId, sessionId, opts) { return reads.listLiveEvents(userId, sessionId, opts); },

    // ---- Tokens pessoais (só o hash fica guardado) ----

    async insertAgentToken(userId, { hash, name, days, includeGps = false }) {
      if (!TOKENS.days.includes(days)) throw refused();
      const active = [...tokens.values()].filter(t => t.userId === userId && validToken(t));
      if (active.length >= TOKENS.maxActive) throw quotaError.tokens();
      const t = {
        id: randomUUID(), userId, name, includeGps: includeGps === true, createdAt: iso(now()),
        expiresAt: iso(now() + days * 86400_000), lastUsedAt: null, revokedAt: null,
      };
      tokens.set(hash, t);
      return tokenView(t);
    },
    async listAgentTokens(userId) {
      return [...tokens.values()].filter(t => t.userId === userId).reverse().map(tokenView);
    },
    async revokeAgentToken(userId, id) {
      const t = [...tokens.values()].find(x => x.id === id && x.userId === userId);
      if (!t) return false;
      t.revokedAt ??= iso(now());
      return true;
    },
    /** A única escrita do caminho do MCP, separada das leituras: no máximo 1 vez por minuto. */
    async touchAgentToken(userId, hash) {
      const t = tokens.get(hash);
      if (!t || t.userId !== userId || !validToken(t)) return;
      if (!t.lastUsedAt || now() - Date.parse(t.lastUsedAt) >= TOKENS.touchEveryS * 1000) t.lastUsedAt = iso(now());
    },

    /**
     * Leituras com um token pessoal (MCP). Cada método devolve null se o token não vale (inexistente, revogado,
     * vencido), senão `{token: {id, userId, includeGps, consentGps}, data}`. Somente leitura; VIN nunca sai
     * (nem em texto livre: `agentSafe`); GPS só com `agentMayGps`.
     */
    agent(hash) {
      const resolve = () => {
        const t = tokens.get(hash);
        if (!t || !validToken(t)) return null;
        return { id: t.id, userId: t.userId, includeGps: t.includeGps, consentGps: currentConsent(t.userId)?.gps === true };
      };
      const wrap = fn => async (...args) => {
        const token = resolve();
        return token ? { token, data: agentSafe(fn(token, ...args)) } : null;
      };
      return {
        getLive: wrap(tok => reads.getLive(tok.userId, s => agentMayGps(tok, s))),
        listLiveSessions: wrap((tok, opts) => reads.listLiveSessions(tok.userId, opts)),
        listLiveFrames: wrap((tok, id, opts) => reads.listLiveFrames(tok.userId, id, opts, s => agentMayGps(tok, s))),
        listLiveEvents: wrap((tok, id, opts) => reads.listLiveEvents(tok.userId, id, opts)),
        listItems: wrap((tok, { kind, limit } = {}) => mine(tok.userId).reverse().map(view)
          .filter(i => !kind || i.kind === kind).slice(0, clampInt(limit, 1, 50, 50))),
      };
    },

    // ---- Mecânico IA: mesmas regras de app.ai_reserve / ai_settle / ai_grant (db/003_ai.sql) ----

    async aiStatus(userId) {
      const p = plans.get(userId);
      return {
        plan: p ? { status: p.status, source: p.source, validUntil: p.validUntil, questionsMax: p.questions } : null,
        termsVersion: p?.termsVersion ?? null,
        monthQuestions: spent('m', userId).questions,
        dayQuestions: spent('d', userId).questions,
      };
    },
    async aiAcceptTerms(userId, version) {
      const p = plans.get(userId);
      if (p) p.termsVersion = version;
      return Boolean(p);
    },
    async aiReserve(userId, o) {
      const no = (status, resetsAt = null) => ({ status, requestId: null, questionsLeft: null, resetsAt });
      for (const r of asks.values()) {
        if (r.userId === userId && !r.done && now() - r.at > 5 * 60_000) r.done = true;
      }
      const p = plans.get(userId);
      if (!p || !['active', 'canceled'].includes(p.status) || Date.parse(p.validUntil) <= now()) return no('no_plan');
      if (p.termsVersion !== o.termsVersion) return no('terms');
      if ([...asks.values()].some(r => r.userId === userId && !r.done)) return no('busy');
      const d = new Date(now());
      const nextDay = iso(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1));
      const nextMonth = iso(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
      const month = { ...spent('m', userId) }, day = spent('d', userId);
      if (month.questions >= p.questions || month.micro + o.reserveMicro > o.userMonthMicro) return no('quota', nextMonth);
      if (day.questions >= o.userDayQ) return no('quota', nextDay);
      if (spent('d', '*').micro + o.reserveMicro > o.globDayMicro) return no('global', nextDay);
      if (spent('m', '*').micro + o.reserveMicro > o.globMonthMicro) return no('global', nextMonth);
      const id = randomUUID();
      const periods = [periodKey('d'), periodKey('m')];
      asks.set(id, { userId, at: now(), periods, reserved: o.reserveMicro, done: false });
      for (const period of periods) for (const who of [userId, '*']) {
        const u = usageRow(period, who);
        u.questions++; u.micro += o.reserveMicro;
      }
      return { status: 'ok', requestId: id, questionsLeft: p.questions - month.questions - 1, resetsAt: null };
    },
    async aiSettle(userId, id, { costMicro, refundQuestion = false }) {
      const r = asks.get(id);
      if (!r || r.userId !== userId || r.done) return;
      r.done = true;
      for (const period of r.periods) for (const who of [userId, '*']) {
        const u = usageRow(period, who);
        u.micro = Math.max(0, u.micro + costMicro - r.reserved);
        if (refundQuestion) u.questions = Math.max(0, u.questions - 1);
      }
    },
    /** Só no store em memória (testes e stub). Em produção é app.ai_grant, pelo papel app_billing. */
    async aiGrant({ userId, status = 'active', validUntil, questions = 30, source = 'manual' }) {
      plans.set(userId, { ...plans.get(userId), status, validUntil, questions, source });
      return 'ok';
    },

    async aiConversations(userId) {
      return userChats(userId).map(c => ({ id: c.id, title: c.title, createdAt: c.createdAt, updatedAt: c.updatedAt, questions: questionsIn(c) }));
    },
    async aiConversation(userId, id) {
      const c = ownChat(userId, id);
      if (!c) return null;
      const { userId: _, ...view } = c;
      return structuredClone(view);
    },
    /** Grava pergunta e resposta (app.ai_save_turn). Sem conversationId, abre a conversa e tira as mais antigas. */
    async aiSaveTurn(userId, { conversationId, title, snapshot, question, answer, maxConversations, maxQuestions }) {
      const t = iso(now());
      let c = conversationId ? ownChat(userId, conversationId) : null;
      if (conversationId && !c) return { status: 'not_found', conversationId: null };
      if (c && questionsIn(c) >= maxQuestions) return { status: 'full', conversationId: c.id };
      if (!c) {
        c = { id: randomUUID(), userId, title, createdAt: t, updatedAt: t, snapshot: structuredClone(snapshot), messages: [] };
        chats.set(c.id, c);
        for (const old of userChats(userId).slice(maxConversations)) chats.delete(old.id);
      }
      c.messages.push({ role: 'user', text: question, at: t }, { role: 'assistant', text: answer, at: t });
      c.updatedAt = t;
      return { status: 'ok', conversationId: c.id };
    },
    async aiDeleteConversation(userId, id) { return Boolean(ownChat(userId, id)) && chats.delete(id); },
    async aiDeleteConversations(userId) {
      const list = userChats(userId);
      for (const c of list) chats.delete(c.id);
      return list.length;
    },

    /** Janela fixa. Devolve 0 se pode, ou os segundos até liberar. */
    async hit(key, limit, windowMs) {
      const t = now();
      let h = hits.get(key);
      if (!h || t - h.start >= windowMs) hits.set(key, h = { start: t, n: 0 });
      return ++h.n > limit ? Math.ceil((h.start + windowMs - t) / 1000) : 0;
    },
  };
}
