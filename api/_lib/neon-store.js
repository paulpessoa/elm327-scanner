// Store do Neon: mesma interface do store em memória (store.js), sobre o schema de db/001_init.sql.
// Contrato em db/README.md: conecta como app_rw (DATABASE_URL_APP), cada operação é UMA transação
// HTTP (`sql.transaction([...])`) que começa com set_config(..., true), e toda consulta ainda filtra por
// user_id. O link público entra só com app.share_hash, nunca com o contexto do dono.
// O driver é carregado com import() dinâmico: os testes rodam sem npm install, com um `sql` de mentira.
import { ApiError } from './http.js';
import { quotaError } from './store.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX64 = /^[0-9a-f]{64}$/;
const notFound = () => new ApiError(404, 'not_found', 'Não encontrado.');

// SQLSTATE -> erro da API (db/README.md, item 6). A mensagem do banco nunca sai daqui: pode ter VIN ou título.
const SQLSTATE = {
  QT001: quotaError.chunk,
  QT002: quotaError.item,
  QT003: quotaError.account,
  QT004: quotaError.items,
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

/**
 * @param {{sql?: Function, url?: string}} opts `sql` é a função do `neon()` (ou um dublê com a mesma forma:
 *   tag de template + `.transaction([...])`). Sem ele, conecta em `url` (DATABASE_URL_APP).
 */
export async function createNeonStore({ sql, url } = {}) {
  if (!sql) {
    const { neon } = await import('@neondatabase/serverless');
    sql = neon(url);
  }

  async function run(queries) {
    try { return await sql.transaction(queries); } catch (e) { throw mapDbError(e); }
  }
  const asUser = (userId, queries) => run([sql`select set_config('app.user_id', ${userId}, true)`, ...queries]);
  const asShare = (hash, queries) => run([sql`select set_config('app.share_hash', ${hash}, true)`, ...queries]);
  const touchAccount = userId =>
    sql`insert into app.account (user_id) values (${userId}) on conflict (user_id) do update set last_seen_at = now()`;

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

    /** Uma transação só (sem N+1): consentimento, itens com a lista de pedaços e links. */
    async exportUser(userId) {
      const [, consent, items, shares] = await asUser(userId, [
        sql`select vin, gps, version, accepted_at from app.consent where user_id = ${userId}`,
        sql`select i.id, i.client_id, i.kind, i.title, i.car_label, i.vin, i.started_at, i.created_at, i.bytes,
                 coalesce((select json_agg(json_build_object('seq', c.seq, 'bytes', c.bytes) order by c.seq)
                             from app.chunk c where c.item_id = i.id), '[]'::json) as chunks
            from app.item i where i.user_id = ${userId} order by i.created_at desc`,
        sql`select encode(s.token_hash, 'hex') as id, s.item_id, s.hide_gps, s.hide_vin, s.expires_at, s.revoked_at, s.created_at, s.views from app.share s where s.user_id = ${userId} order by s.created_at desc`,
      ]);
      return {
        consent: toConsent(consent[0]),
        items: items.map(row => ({ ...toItem(row), chunks: row.chunks.map(c => ({ seq: Number(c.seq), bytes: Number(c.bytes) })) })),
        shares: shares.map(toShare),
      };
    },
    /** Apaga em cascata: consentimento, itens, pedaços e links. */
    async deleteUser(userId) {
      await asUser(userId, [sql`delete from app.account where user_id = ${userId}`]);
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
