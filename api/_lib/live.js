// Rotas do ao vivo (contrato em docs/api.md, desenho em docs/ao-vivo-mcp.md). Cada rota faz, nesta ordem:
// login, portão (LIVE_ENABLED e LIVE_ALLOWED_USERS), validação e UMA chamada ao store. O termo, o dono da
// sessão, a cota e, nos lotes, o limite por minuto são conferidos dentro do store, na mesma transação.
import { ApiError, json, readJson } from './http.js';
import { LIVE } from './limits.js';
import { liveError } from './store.js';
import { liveEndReason, liveFramesInput, liveSessionInput } from './validate.js';

const SESSION_WRITES = { key: 's', max: LIVE.sessionWritesPerMinute };
const BODY_BYTES = LIVE.keysBytes + 2048;  // abrir a sessão: o dicionário de sensores mais os outros campos

/**
 * Entradas da tabela de rotas do app.js.
 * @param {{store: object, requireUser: Function, canLive: (userId: string) => boolean, ID: string}} deps
 */
export function liveRoutes({ store, requireUser, canLive, ID }) {
  /** Quem está fora da lista não chega no banco nem fica sabendo do termo. */
  async function liveUser(ctx, opts) {
    const user = await requireUser(ctx, opts);
    if (!canLive(user.id)) throw new ApiError(403, 'live_disabled', 'O ao vivo não está liberado para esta conta.');
    return user;
  }

  async function status(ctx) {
    const user = await liveUser(ctx);
    const { session, events } = await store.getLive(user.id);
    if (!session) return json(200, { session: null, state: {}, events });
    const { state, ...rest } = session;
    return json(200, { session: rest, state, events });
  }

  async function open(ctx) {
    const user = await liveUser(ctx, { bucket: SESSION_WRITES });
    const input = liveSessionInput((await readJson(ctx.req, BODY_BYTES)).value);
    const { created, session: { id, startedAt, maxEndsAt, lastSeq, includeGps } } = await store.openLiveSession(user.id, input);
    // lastSeq: quem reabre a mesma sessão (recarregou a página) continua dali, senão os primeiros quadros seriam
    // ignorados como repetidos e os eventos deles iriam junto. includeGps: fixo na abertura; o cliente só manda g com ele
    return json(created ? 201 : 200, {
      session: { id, startedAt, maxEndsAt, lastSeq, includeGps },
      policy: { batchMs: LIVE.batchMs, pulseS: LIVE.pulseS, maxS: LIVE.maxSessionS },
    });
  }

  // Sem balde aqui: o limite 'l:<userId>' é contado dentro de appendLiveFrames (um sql.transaction por lote)
  async function addFrames(ctx, id) {
    const user = await liveUser(ctx, { bucket: null });
    const frames = liveFramesInput((await readJson(ctx.req, LIVE.batchBytes)).value);
    const { ack } = await store.appendLiveFrames(user.id, id, frames);
    return json(200, { ack, nextInMs: LIVE.batchMs });
  }

  async function readFrames(ctx, id) {
    const user = await liveUser(ctx);
    const after = new URL(ctx.req.url).searchParams.get('after') ?? '';
    const page = await store.listLiveFrames(user.id, id, { afterSeq: /^\d{1,6}$/.test(after) ? Number(after) : -1 });
    if (!page) throw liveError.not_found();
    return json(200, page);
  }

  async function end(ctx, id) {
    const user = await liveUser(ctx, { bucket: SESSION_WRITES });
    const reason = liveEndReason((await readJson(ctx.req, BODY_BYTES)).value);
    if (!(await store.endLiveSession(user.id, id, reason))) throw liveError.not_found();
    return json(200, { success: true });
  }

  return [
    ['live', { GET: status }],
    ['live/sessions', { POST: open }],
    [`live/sessions/${ID}/frames`, { GET: readFrames, POST: addFrames }],
    [`live/sessions/${ID}/end`, { POST: end }],
  ];
}
