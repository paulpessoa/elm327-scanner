// Store do Neon: mesma interface do store em memória (store.js), sobre o schema de db/001_init.sql.
// Contrato em db/README.md: conecta como app_rw (DATABASE_URL_APP), cada operação é UMA transação
// HTTP (`sql.transaction([...])`) que começa com set_config(..., true), e toda consulta ainda filtra por
// user_id. O link público entra só com app.share_hash, nunca com o contexto do dono.
// O driver é carregado com import() dinâmico: os testes rodam sem npm install, com um `sql` de mentira.
import { ApiError } from './http.js';
import { CONSENT_VERSION, LIVE, TOKENS } from './limits.js';
import { agentMayGps, agentSafe, liveError, liveStatus, pageOpts, quotaError } from './store.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX64 = /^[0-9a-f]{64}$/;
const notFound = () => new ApiError(404, 'not_found', 'Não encontrado.');

// SQLSTATE -> erro da API (db/README.md, item 6). A mensagem do banco nunca sai daqui: pode ter VIN ou título.
const SQLSTATE = {
  QT001: quotaError.chunk,
  QT002: quotaError.item,
  QT003: quotaError.account,
  QT004: quotaError.items,
  QT006: quotaError.tokens,
  23503: notFound,   // item de outro usuário
  42501: notFound,   // RLS recusou a escrita
  '22P02': notFound, // id em formato inválido (os formatos já são conferidos antes)
  23514: () => new ApiError(422, 'invalid_request', 'Dados recusados.'),
};
const dataRefused = () => new ApiError(422, 'invalid_request', 'Dados recusados.');

export function mapDbError(e) {
  if (e instanceof ApiError) return e;
  const make = SQLSTATE[e?.code];
  if (make) return make();
  // Classe 22 (dado inválido: \u0000 no jsonb é 22P05, NUL em text é 22021): definitivo, não 500 (que o cliente repete)
  return typeof e?.code === 'string' && e.code.startsWith('22') ? dataRefused() : e;
}

const iso = v => (v === null || v === undefined ? null : new Date(v).toISOString());
const toItem = r => ({
  id: r.id, clientId: r.client_id, kind: r.kind, title: r.title, carLabel: r.car_label, vin: r.vin,
  startedAt: iso(r.started_at), createdAt: iso(r.created_at), bytes: Number(r.bytes),
});
const toShare = r => ({
  id: r.id, itemId: r.item_id, hideGps: r.hide_gps, hideVin: r.hide_vin,
  expiresAt: iso(r.expires_at), revokedAt: iso(r.revoked_at), createdAt: iso(r.created_at), views: Number(r.views),
});
const toConsent = r => (r ? { vin: r.vin, gps: r.gps, version: r.version, acceptedAt: iso(r.accepted_at) } : null);
const last = results => results[results.length - 1];
const ms = v => (v === null || v === undefined ? null : new Date(v).getTime());

// Ao vivo: colunas e conversões (mesma forma do store em memória)
const toSession = (r, nowMs) => {
  const s = {
    id: r.id, clientId: r.client_id, carLabel: r.car_label, keys: r.keys, includeGps: r.include_gps,
    startedAt: iso(r.started_at), lastAt: iso(r.last_at), endedAt: iso(r.ended_at), endReason: r.end_reason,
    lastSeq: Number(r.last_seq), maxEndsAt: iso(ms(r.started_at) + LIVE.maxSessionS * 1000),
  };
  return { ...s, ...liveStatus(s, nowMs) };
};
const toFrame = (r, gps) => ({ seq: Number(r.seq), t: ms(r.t), v: r.body.v, ...(gps && r.body.g && { g: r.body.g }) });
const toEvent = r => ({ id: Number(r.id), t: ms(r.t), kind: r.kind, v: r.body });
const toToken = r => ({
  id: r.id, name: r.name, includeGps: r.include_gps, createdAt: iso(r.created_at), expiresAt: iso(r.expires_at),
  lastUsedAt: iso(r.last_used_at), revokedAt: iso(r.revoked_at),
});
const OPEN_STATUS = { consent: liveError.consent, quota: liveError.quota, ended: liveError.ended };

/**
 * @param {{sql?: Function, url?: string, liveQuota?: {user?: number, global?: number}}} opts `liveQuota` como no store em memória. `sql` é a função do `neon()` (ou um dublê com a mesma forma:
 *   tag de template + `.transaction([...])`). Sem ele, conecta em `url` (DATABASE_URL_APP).
 */
export async function createNeonStore({ sql, url, liveQuota } = {}) {
  const quota = { user: LIVE.userMinutesPerDay, global: LIVE.globalMinutesPerDay, ...liveQuota };
  if (!sql) {
    const { neon } = await import('@neondatabase/serverless');
    sql = neon(url);
  }

  async function run(queries, opts) {
    try { return await (opts ? sql.transaction(queries, opts) : sql.transaction(queries)); } catch (e) { throw mapDbError(e); }
  }
  const asUser = (userId, queries) => run([sql`select set_config('app.user_id', ${userId}, true)`, ...queries]);
  const asShare = (hash, queries) => run([sql`select set_config('app.share_hash', ${hash}, true)`, ...queries]);
  const touchAccount = userId =>
    sql`insert into app.account (user_id) values (${userId}) on conflict (user_id) do update set last_seen_at = now()`;

  // Leituras do ao vivo, iguais para o dono (who = userId) e para o token (who = null: o dono vem de app.uid(),
  // que o caminho do token preencheu a partir da linha do token). Cada uma devolve {queries, shape} ou null.
  const reads = {
    getLive: who => ({
      queries: [
        sql`select s.id, s.client_id, s.car_label, s.keys, s.include_gps, s.started_at, s.last_at, s.ended_at, s.end_reason,
                   s.last_seq, s.state, s.last_gps, now() as db_now
              from app.live_session s where s.user_id = coalesce(${who}::text, app.uid()) order by s.started_at desc limit 1`,
        sql`select e.id, e.t, e.kind, e.body from app.live_event e
             where e.session_id = (select s.id from app.live_session s where s.user_id = coalesce(${who}::text, app.uid())
                                    order by s.started_at desc limit 1)
             order by e.id desc limit ${LIVE.eventsInStatus}::int`,
      ],
      shape: ([[r], evs], gpsFor) => {
        if (!r) return { session: null, events: [] };
        const session = toSession(r, ms(r.db_now));
        return { session: { ...session, state: r.state, lastGps: gpsFor(session) ? r.last_gps : null }, events: evs.reverse().map(toEvent) };
      },
    }),
    listLiveSessions: (who, opts) => ({
      queries: [sql`select s.id, s.client_id, s.car_label, s.keys, s.include_gps, s.started_at, s.last_at, s.ended_at, s.end_reason,
                           s.last_seq, now() as db_now
                      from app.live_session s where s.user_id = coalesce(${who}::text, app.uid())
                     order by s.started_at desc limit ${pageOpts(opts, LIVE.sessionsPage).limit}::int`],
      shape: ([rows]) => rows.map(r => toSession(r, ms(r.db_now))),
    }),
    listLiveFrames: (who, id, opts) => {
      if (!UUID.test(id)) return null;
      const o = pageOpts(opts, LIVE.framesPage);
      return {
        queries: [
          sql`select s.include_gps, s.last_seq from app.live_session s where s.id = ${id}::uuid and s.user_id = coalesce(${who}::text, app.uid())`,
          sql`select f.seq, f.t, f.body from app.live_frame f join app.live_session s on s.id = f.session_id
               where f.session_id = ${id}::uuid and s.user_id = coalesce(${who}::text, app.uid()) and f.seq > ${o.afterSeq}::int
                 and (${o.sinceMs === null ? null : iso(o.sinceMs)}::timestamptz is null or f.t >= ${o.sinceMs === null ? null : iso(o.sinceMs)}::timestamptz)
               order by f.seq limit ${o.limit}::int`,
        ],
        shape: ([[s], frames], gpsFor) => {
          if (!s) return null;
          const gps = gpsFor({ includeGps: s.include_gps });
          return { frames: frames.map(f => toFrame(f, gps)), last: Number(s.last_seq) };
        },
      };
    },
    listLiveEvents: (who, id, opts) => {
      if (!UUID.test(id)) return null;
      const o = pageOpts(opts, LIVE.eventsPage);
      return {
        queries: [
          sql`select 1 as ok from app.live_session s where s.id = ${id}::uuid and s.user_id = coalesce(${who}::text, app.uid())`,
          sql`select e.id, e.t, e.kind, e.body from app.live_event e join app.live_session s on s.id = e.session_id
               where e.session_id = ${id}::uuid and s.user_id = coalesce(${who}::text, app.uid()) and e.id > ${o.afterId}::bigint
                 and (${o.kinds}::text[] is null or e.kind = any(${o.kinds}::text[]))
               order by e.id limit ${o.limit}::int`,
        ],
        shape: ([[s], evs]) => {
          if (!s) return null;
          const events = evs.map(toEvent);
          return { events, last: events.length ? events[events.length - 1].id : o.afterId };
        },
      };
    },
    // Só pelo token: metadados, sem VIN (a coluna nem é lida)
    listItems: (who, { kind = null, limit } = {}) => ({
      queries: [sql`select i.id, i.client_id, i.kind, i.title, i.car_label, i.started_at, i.created_at, i.bytes from app.item i
                     where i.user_id = coalesce(${who}::text, app.uid()) and (${kind}::text is null or i.kind = ${kind}::text)
                     order by i.created_at desc limit ${Number.isInteger(limit) ? Math.min(50, Math.max(1, limit)) : 50}::int`],
      shape: ([rows]) => rows.map(r => toItem({ ...r, vin: null })),
    }),
  };
  const ownerGps = () => true;
  async function ownerRead(userId, built) {
    if (!built) return null;
    const r = await asUser(userId, built.queries);
    return built.shape(r.slice(1), ownerGps);
  }
  /**
   * Caminho do token: uma transação somente leitura (o Postgres recusa qualquer escrita, 25006). Primeiro o hash,
   * depois o dono a partir da linha válida do token; token inválido deixa app.uid() nulo e nada aparece.
   */
  async function agentRead(hash, built) {
    if (!HEX64.test(hash)) return null;
    const r = await run([
      sql`set transaction read only`,
      sql`select set_config('app.token_hash', ${hash}, true)`,
      sql`select set_config('app.user_id', coalesce((select t.user_id from app.agent_token t where t.token_hash = app.token_hash()
                    and t.revoked_at is null and t.expires_at > now()), ''), true)`,
      sql`select t.id, t.user_id, t.include_gps,
                 coalesce((select c.gps from app.consent c where c.user_id = t.user_id and c.version = ${CONSENT_VERSION}::int), false) as consent_gps
            from app.agent_token t where t.token_hash = app.token_hash() and t.revoked_at is null and t.expires_at > now()`,
      ...(built ? built.queries : []),
    ], { readOnly: true });
    const t = r[3][0];
    if (!t) return null;
    const token = { id: t.id, userId: t.user_id, includeGps: t.include_gps, consentGps: t.consent_gps };
    return { token, data: agentSafe(built ? built.shape(r.slice(4), s => agentMayGps(token, s)) : null) };
  }

  // Num banco ainda sem a 003 (42P01) não há conversa nenhuma: ler, exportar e apagar não podem quebrar
  async function chatQuery(userId, queries, none) {
    try { return await asUser(userId, queries); } catch (e) { if (e.code !== '42P01') throw e; return none; }
  }

  const store = {
    kind: 'neon',

    async getConsent(userId) {
      const r = await asUser(userId, [sql`select vin, gps, version, accepted_at from app.consent where user_id = ${userId}`]);
      return toConsent(last(r)[0]);
    },
    async putConsent(userId, c) {
      const r = await asUser(userId, [
        touchAccount(userId),
        sql`insert into app.consent (user_id, vin, gps, version, accepted_at)
            values (${userId}, ${c.vin}::boolean, ${c.gps}::boolean, ${c.version}::int, now())
            on conflict (user_id) do update
              set vin = excluded.vin, gps = excluded.gps, version = excluded.version, accepted_at = excluded.accepted_at
            returning vin, gps, version, accepted_at`,
      ]);
      return toConsent(last(r)[0]);
    },

    async usage(userId) {
      const r = await asUser(userId, [
        sql`select count(*)::int as items, coalesce(sum(bytes), 0)::bigint as bytes from app.item where user_id = ${userId}`,
      ]);
      const row = last(r)[0];
      return { items: Number(row.items), bytes: Number(row.bytes) };
    },
    async listItems(userId) {
      const r = await asUser(userId, [sql`select i.id, i.client_id, i.kind, i.title, i.car_label, i.vin, i.started_at, i.created_at, i.bytes from app.item i where i.user_id = ${userId} order by i.created_at desc`]);
      return last(r).map(toItem);
    },
    /** O dono abrir o item conta como acesso (relógio da retenção de 12 meses). */
    async getItem(userId, id) {
      if (!UUID.test(id)) return null;
      const r = await asUser(userId, [
        sql`update app.item i set last_access_at = now() where i.id = ${id}::uuid and i.user_id = ${userId} returning i.id, i.client_id, i.kind, i.title, i.car_label, i.vin, i.started_at, i.created_at, i.bytes`,
      ]);
      const row = last(r)[0];
      return row ? toItem(row) : null;
    },
    async insertItem(userId, item) {
      const r = await asUser(userId, [
        touchAccount(userId),
        sql`insert into app.item (id, user_id, client_id, kind, title, car_label, vin, started_at)
            values (${item.id}::uuid, ${userId}, ${item.clientId}, ${item.kind}, ${item.title}, ${item.carLabel},
                    ${item.vin}, ${item.startedAt}::timestamptz)
            on conflict (user_id, client_id) do nothing`,
        sql`select i.id, i.client_id, i.kind, i.title, i.car_label, i.vin, i.started_at, i.created_at, i.bytes from app.item i where i.user_id = ${userId} and i.client_id = ${item.clientId}`,
      ]);
      return toItem(last(r)[0]);
    },
    async deleteItem(userId, id) {
      if (!UUID.test(id)) return false;
      const r = await asUser(userId, [sql`delete from app.item where id = ${id}::uuid and user_id = ${userId} returning id`]);
      return last(r).length > 0;
    },

    async listChunks(userId, itemId) {
      if (!UUID.test(itemId)) return [];
      const r = await asUser(userId, [
        sql`select c.seq, c.bytes,
                   case when jsonb_typeof(c.body -> 'linhas') = 'array' then jsonb_array_length(c.body -> 'linhas') else 0 end as lines
              from app.chunk c join app.item i on i.id = c.item_id
             where c.item_id = ${itemId}::uuid and i.user_id = ${userId}
             order by c.seq`,
      ]);
      return last(r).map(x => ({ seq: Number(x.seq), bytes: Number(x.bytes), lines: Number(x.lines) }));
    },
    async getChunk(userId, itemId, seq) {
      if (!UUID.test(itemId)) return null;
      const r = await asUser(userId, [
        sql`select c.body from app.chunk c join app.item i on i.id = c.item_id
             where c.item_id = ${itemId}::uuid and c.seq = ${seq}::int and i.user_id = ${userId}`,
      ]);
      return last(r)[0]?.body ?? null;
    },
    /** Os gatilhos contam os bytes (do jsonb, não do corpo recebido) e garantem as cotas. */
    async putChunk(userId, itemId, seq, { body }) {
      if (!UUID.test(itemId)) throw notFound();
      const r = await asUser(userId, [
        sql`insert into app.chunk (item_id, seq, body)
            select i.id, ${seq}::int, ${JSON.stringify(body)}::jsonb from app.item i
             where i.id = ${itemId}::uuid and i.user_id = ${userId}
            on conflict (item_id, seq) do update set body = excluded.body
            returning bytes`,
      ]);
      const row = last(r)[0];
      if (!row) throw notFound();
      return Number(row.bytes);
    },

    async insertShare(userId, { id, itemId, hideGps, hideVin, days }) {
      if (!UUID.test(itemId) || !HEX64.test(id)) throw notFound();
      // Validade contada pelo relógio do banco, o mesmo da checagem de 30 dias
      const r = await asUser(userId, [
        sql`insert into app.share as s (token_hash, item_id, user_id, hide_gps, hide_vin, expires_at)
          select decode(${id}, 'hex'), i.id, i.user_id, ${hideGps}::boolean, ${hideVin}::boolean,
                 now() + make_interval(days => ${days}::int)
            from app.item i where i.id = ${itemId}::uuid and i.user_id = ${userId}
          returning encode(s.token_hash, 'hex') as id, s.item_id, s.hide_gps, s.hide_vin, s.expires_at, s.revoked_at, s.created_at, s.views`,
      ]);
      const row = last(r)[0];
      if (!row) throw notFound();
      return toShare(row);
    },
    async listShares(userId) {
      const r = await asUser(userId, [sql`select encode(s.token_hash, 'hex') as id, s.item_id, s.hide_gps, s.hide_vin, s.expires_at, s.revoked_at, s.created_at, s.views from app.share s where s.user_id = ${userId} order by s.created_at desc`]);
      return last(r).map(toShare);
    },
    async revokeShare(userId, id) {
      if (!HEX64.test(id)) return false;
      const r = await asUser(userId, [
        sql`update app.share set revoked_at = coalesce(revoked_at, now())
             where token_hash = decode(${id}, 'hex') and user_id = ${userId} returning 1 as ok`,
      ]);
      return last(r).length > 0;
    },

    // Link público: abrir não conta como acesso do dono (não mexe em last_access_at)
    async openShare(hash) {
      if (!HEX64.test(hash)) return null;
      const r = await asShare(hash, [
        sql`update app.share set views = views + 1
             where token_hash = decode(${hash}, 'hex') and revoked_at is null and expires_at > now()
            returning hide_gps, hide_vin, expires_at`,
        sql`select i.id, i.client_id, i.kind, i.title, i.car_label, i.vin, i.started_at, i.created_at, i.bytes from app.item i join app.share s on s.item_id = i.id
           where s.token_hash = decode(${hash}, 'hex') and s.revoked_at is null and s.expires_at > now()`,
        sql`select c.seq, c.bytes from app.chunk c join app.share s on s.item_id = c.item_id
             where s.token_hash = decode(${hash}, 'hex') and s.revoked_at is null and s.expires_at > now()
             order by c.seq`,
      ]);
      const [, share, [item], chunks] = r;
      if (!share[0] || !item) return null;
      return {
        item: toItem(item),
        chunks: chunks.map(c => ({ seq: Number(c.seq), bytes: Number(c.bytes) })),
        hideGps: share[0].hide_gps, hideVin: share[0].hide_vin, expiresAt: iso(share[0].expires_at),
      };
    },
    async sharedChunk(hash, seq) {
      if (!HEX64.test(hash)) return null;
      const r = await asShare(hash, [
        sql`select s.hide_gps, s.hide_vin, c.body from app.share s join app.chunk c on c.item_id = s.item_id
             where s.token_hash = decode(${hash}, 'hex') and s.revoked_at is null and s.expires_at > now()
               and c.seq = ${seq}::int`,
      ]);
      const row = last(r)[0];
      return row ? { body: row.body, hideGps: row.hide_gps, hideVin: row.hide_vin } : null;
    },

    /** Uma transação só (sem N+1): consentimento, itens com a lista de pedaços, links, sessões ao vivo e tokens. */
    async exportUser(userId) {
      const [, consent, items, shares, sessions, tokens] = await asUser(userId, [
        sql`select vin, gps, version, accepted_at from app.consent where user_id = ${userId}`,
        sql`select i.id, i.client_id, i.kind, i.title, i.car_label, i.vin, i.started_at, i.created_at, i.bytes,
                 coalesce((select json_agg(json_build_object('seq', c.seq, 'bytes', c.bytes) order by c.seq)
                             from app.chunk c where c.item_id = i.id), '[]'::json) as chunks
            from app.item i where i.user_id = ${userId} order by i.created_at desc`,
        sql`select encode(s.token_hash, 'hex') as id, s.item_id, s.hide_gps, s.hide_vin, s.expires_at, s.revoked_at, s.created_at, s.views from app.share s where s.user_id = ${userId} order by s.created_at desc`,
        sql`select s.id, s.client_id, s.car_label, s.keys, s.include_gps, s.started_at, s.last_at, s.ended_at, s.end_reason,
                   s.last_seq, now() as db_now
              from app.live_session s where s.user_id = ${userId} order by s.started_at desc`,
        sql`select t.id, t.name, t.include_gps, t.created_at, t.expires_at, t.last_used_at, t.revoked_at
              from app.agent_token t where t.user_id = ${userId} order by t.created_at desc`,
      ]);
      return {
        consent: toConsent(consent[0]),
        items: items.map(row => ({ ...toItem(row), chunks: row.chunks.map(c => ({ seq: Number(c.seq), bytes: Number(c.bytes) })) })),
        shares: shares.map(toShare),
        liveSessions: sessions.map(r => toSession(r, ms(r.db_now))),
        agentTokens: tokens.map(toToken),
      };
    },
    /** Apaga em cascata: consentimento, itens, pedaços, links, sessões ao vivo (quadros e eventos) e tokens. */
    async deleteUser(userId) {
      // Em separado e tolerante: num banco ainda sem a 003 (42P01), apagar a conta não pode quebrar
      try {
        await asUser(userId, [
          sql`delete from app.ai_usage where user_id = ${userId}`,
          sql`delete from app.ai_conversation where user_id = ${userId}`,   // as mensagens saem em cascata
        ]);
      }
      catch (e) { if (e.code !== '42P01') throw e; }
      await asUser(userId, [
        sql`delete from app.live_usage where user_id = ${userId}`, // contadores não têm chave estrangeira
        sql`delete from app.account where user_id = ${userId}`,
      ]);
    },

    // ---- Ao vivo (o usuário do JWT). Regras no banco: app.live_open e app.live_append (db/002_live_mcp.sql) ----

    async openLiveSession(userId, { clientId, carLabel = null, keys = {} }) {
      const r = await asUser(userId, [
        sql`select app.live_open(${clientId}, ${carLabel}, ${JSON.stringify(keys)}::jsonb, ${CONSENT_VERSION}::int,
                                 ${quota.user}::int, ${quota.global}::int, ${LIVE.idleS}::int, ${LIVE.maxSessionS}::int) as r`,
        sql`select s.id, s.client_id, s.car_label, s.keys, s.include_gps, s.started_at, s.last_at, s.ended_at, s.end_reason,
                   s.last_seq, now() as db_now
              from app.live_session s where s.user_id = ${userId} and s.client_id = ${clientId}`,
      ]);
      const { status } = r[1][0].r;
      if (OPEN_STATUS[status]) throw OPEN_STATUS[status]();
      const row = r[2][0];
      return { created: status === 'created', session: toSession(row, ms(row.db_now)) };
    },
    /** Uma transação só: limite 'l:<userId>', termo, dono, quadros, eventos e estado (app.live_append). */
    async appendLiveFrames(userId, sessionId, frames) {
      if (!UUID.test(sessionId)) throw liveError.not_found();
      const r = await asUser(userId, [
        sql`select app.live_append(${sessionId}::uuid, ${JSON.stringify(frames)}::jsonb, ${CONSENT_VERSION}::int, ${'l:' + userId},
                                   ${LIVE.batchesPerMinute}::int, ${quota.user}::int, ${quota.global}::int,
                                   ${LIVE.idleS}::int, ${LIVE.maxSessionS}::int) as r`,
      ]);
      const res = last(r)[0].r;
      if (res.status === 'ok') return { ack: Number(res.ack) };
      if (res.status === 'rate') throw liveError.rate(Number(res.retry));
      throw (liveError[res.status] ?? (() => new Error('live_append: ' + res.status)))();
    },
    async endLiveSession(userId, sessionId, reason) {
      if (!LIVE.endReasons.includes(reason)) throw dataRefused();
      if (!UUID.test(sessionId)) return null;
      const r = await asUser(userId, [
        sql`update app.live_session s
               set ended_at = coalesce(s.ended_at, now()),
                   end_reason = coalesce(s.end_reason, app.live_stale_reason(s, ${LIVE.idleS}::int, ${LIVE.maxSessionS}::int), ${reason}::text)
              from (select x.id, x.ended_at as was from app.live_session x where x.id = ${sessionId}::uuid and x.user_id = ${userId}) p
             where s.id = p.id and s.user_id = ${userId}
         returning s.id, s.client_id, s.car_label, s.keys, s.include_gps, s.started_at, s.last_at, s.ended_at, s.end_reason,
                   s.last_seq, p.was, now() as db_now`,
      ]);
      const row = last(r)[0];
      return row ? { already: row.was !== null, session: toSession(row, ms(row.db_now)) } : null;
    },
    async getLive(userId) { return ownerRead(userId, reads.getLive(userId)); },
    async listLiveSessions(userId, opts) { return ownerRead(userId, reads.listLiveSessions(userId, opts)); },
    async listLiveFrames(userId, sessionId, opts) { return ownerRead(userId, reads.listLiveFrames(userId, sessionId, opts)); },
    async listLiveEvents(userId, sessionId, opts) { return ownerRead(userId, reads.listLiveEvents(userId, sessionId, opts)); },

    // ---- Tokens pessoais: só o sha256 fica no banco; no máximo 5 ativos (gatilho, QT006) ----

    async insertAgentToken(userId, { hash, name, days, includeGps = false }) {
      if (!HEX64.test(hash) || !TOKENS.days.includes(days)) throw dataRefused();
      const r = await asUser(userId, [
        touchAccount(userId),
        sql`insert into app.agent_token as t (token_hash, user_id, name, include_gps, expires_at)
            values (decode(${hash}, 'hex'), ${userId}, ${name}, ${includeGps === true}::boolean, now() + make_interval(days => ${days}::int))
            returning t.id, t.name, t.include_gps, t.created_at, t.expires_at, t.last_used_at, t.revoked_at`,
      ]);
      return toToken(last(r)[0]);
    },
    async listAgentTokens(userId) {
      const r = await asUser(userId, [sql`select t.id, t.name, t.include_gps, t.created_at, t.expires_at, t.last_used_at, t.revoked_at
                                           from app.agent_token t where t.user_id = ${userId} order by t.created_at desc`]);
      return last(r).map(toToken);
    },
    async revokeAgentToken(userId, id) {
      if (!UUID.test(id)) return false;
      const r = await asUser(userId, [
        sql`update app.agent_token set revoked_at = coalesce(revoked_at, now())
             where id = ${id}::uuid and user_id = ${userId} returning 1 as ok`,
      ]);
      return last(r).length > 0;
    },
    /** Transação separada das leituras, no contexto do dono (sem app.token_hash): no máximo 1 vez por minuto. */
    async touchAgentToken(userId, hash) {
      if (!HEX64.test(hash)) return;
      await asUser(userId, [
        sql`update app.agent_token set last_used_at = now()
             where token_hash = decode(${hash}, 'hex') and user_id = ${userId} and revoked_at is null and expires_at > now()
               and (last_used_at is null or last_used_at <= now() - make_interval(secs => ${TOKENS.touchEveryS}::int))`,
      ]);
    },
    /** Leituras com token (MCP): null se o token não vale, senão {token, data}. Ver o store em memória. */
    agent(hash) {
      return {
        getLive: () => agentRead(hash, reads.getLive(null)),
        listLiveSessions: opts => agentRead(hash, reads.listLiveSessions(null, opts)),
        listLiveFrames: (id, opts) => agentRead(hash, reads.listLiveFrames(null, id, opts)),
        listLiveEvents: (id, opts) => agentRead(hash, reads.listLiveEvents(null, id, opts)),
        listItems: opts => agentRead(hash, reads.listItems(null, opts)),
      };
    },

    // ---- Mecânico IA. Regras no banco (db/003_ai.sql); o app nunca consegue se dar um plano ----

    async aiStatus(userId) {
      const month = new Date().toISOString().slice(0, 7), day = new Date().toISOString().slice(0, 10);
      const r = await asUser(userId, [
        touchAccount(userId),   // o plano referencia a conta: quem abriu esta tela já pode receber um
        sql`select status, source, valid_until, questions_per_month, terms_version from app.ai_entitlement where user_id = ${userId}`,
        sql`select period, questions from app.ai_usage where user_id = ${userId} and period in (${'m:' + month}, ${'d:' + day})`,
      ]);
      const p = r[2][0], used = Object.fromEntries(r[3].map(u => [u.period[0], Number(u.questions)]));
      return {
        plan: p ? { status: p.status, source: p.source, validUntil: iso(p.valid_until), questionsMax: Number(p.questions_per_month) } : null,
        termsVersion: p?.terms_version ?? null,
        monthQuestions: used.m ?? 0,
        dayQuestions: used.d ?? 0,
      };
    },
    async aiAcceptTerms(userId, version) {
      const r = await asUser(userId, [
        sql`update app.ai_entitlement set terms_version = ${version}::int, terms_accepted_at = now()
             where user_id = ${userId} returning 1 as ok`,
      ]);
      return last(r).length > 0;
    },
    async aiReserve(userId, o) {
      const r = await asUser(userId, [
        sql`select * from app.ai_reserve(${o.model}, ${o.reserveMicro}::bigint, ${o.userDayQ}::int, ${o.userMonthMicro}::bigint,
                                         ${o.globDayMicro}::bigint, ${o.globMonthMicro}::bigint, ${o.termsVersion}::int)`,
      ]);
      const row = last(r)[0];
      return { status: row.status, requestId: row.request_id, questionsLeft: row.questions_left === null ? null : Number(row.questions_left), resetsAt: iso(row.resets_at) };
    },
    async aiSettle(userId, id, { inTok = 0, outTok = 0, costMicro, stop, refundQuestion = false }) {
      await asUser(userId, [
        sql`select app.ai_settle(${id}::uuid, ${inTok}::int, ${outTok}::int, ${costMicro}::bigint, ${stop}, ${refundQuestion}::boolean)`,
      ]);
    },

    async aiConversations(userId) {
      const r = await chatQuery(userId, [
        sql`select c.id, c.title, c.created_at, c.updated_at, c.questions from app.ai_conversation c
             where c.user_id = ${userId} order by c.updated_at desc, c.created_at desc, c.id desc`,
      ], [[]]);
      return last(r).map(c => ({ id: c.id, title: c.title, createdAt: iso(c.created_at), updatedAt: iso(c.updated_at), questions: Number(c.questions) }));
    },
    async aiConversation(userId, id) {
      if (!UUID.test(id)) return null;
      const r = await chatQuery(userId, [
        sql`select c.id, c.title, c.snapshot, c.created_at, c.updated_at from app.ai_conversation c
             where c.id = ${id}::uuid and c.user_id = ${userId}`,
        sql`select m.role, m.text, m.created_at from app.ai_message m
             where m.conversation_id = ${id}::uuid and m.user_id = ${userId} order by m.seq`,
      ], null);
      const c = r?.[1][0];
      if (!c) return null;
      return {
        id: c.id, title: c.title, createdAt: iso(c.created_at), updatedAt: iso(c.updated_at), snapshot: c.snapshot,
        messages: r[2].map(m => ({ role: m.role, text: m.text, at: iso(m.created_at) })),
      };
    },
    /** As regras (limites, poda das antigas) são de app.ai_save_turn; o dono vem de app.uid(). */
    async aiSaveTurn(userId, { conversationId, title, snapshot, question, answer, maxConversations, maxQuestions }) {
      if (conversationId && !UUID.test(conversationId)) return { status: 'not_found', conversationId: null };
      const r = await asUser(userId, [
        sql`select * from app.ai_save_turn(${conversationId ?? null}::uuid, ${title}, ${snapshot ? JSON.stringify(snapshot) : null}::jsonb,
                                           ${question}, ${answer}, ${maxConversations}::int, ${maxQuestions}::int)`,
      ]);
      const row = last(r)[0];
      return { status: row.status, conversationId: row.conversation_id };
    },
    async aiDeleteConversation(userId, id) {
      if (!UUID.test(id)) return false;
      const r = await chatQuery(userId, [
        sql`delete from app.ai_conversation where id = ${id}::uuid and user_id = ${userId} returning id`,
      ], [[]]);
      return last(r).length > 0;
    },
    async aiDeleteConversations(userId) {
      const r = await chatQuery(userId, [sql`delete from app.ai_conversation where user_id = ${userId} returning id`], [[]]);
      return last(r).length;
    },

    /** Janela fixa no banco (atômica entre instâncias). Devolve 0 se pode, ou os segundos até liberar. */
    async hit(key, limit, windowMs) {
      const secs = Math.ceil(windowMs / 1000);
      const [[{ ok }], rows] = await run([
        sql`select app.rate_hit(${key}, ${limit}::int, make_interval(secs => ${secs}::int)) as ok`,
        sql`select ceil(extract(epoch from window_start + make_interval(secs => ${secs}::int) - now()))::int as retry
              from app.rate_limit where key = ${key}`,
      ]);
      return ok ? 0 : Math.max(1, Number(rows[0]?.retry ?? secs));
    },
  };
  return store;
}
