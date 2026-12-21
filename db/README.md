# Database (optional cloud account)

The app works without any of this. These files only matter for the optional login on Vercel + Neon.

| File | What it is |
|---|---|
| `001_init.sql` | Schema `app`: accounts, consent, items (log/trip/report), chunks, share links, rate limits. Idempotent. Down script at the bottom. |
| `002_live_mcp.sql` | Live mode and personal tokens for the read-only MCP (`docs/ao-vivo-mcp.md`): `live_session`, `live_frame`, `live_event`, `live_usage`, `agent_token`. Additive and idempotent. Down script at the bottom. |
| `003_ai.sql` | Paid AI mechanic: `ai_entitlement`, `ai_usage`, `ai_request`, `ai_billing_event`, `billing_customer` (Stripe ids), `ai_conversation` / `ai_message` (history, VIN and GPS removed by the API), role `app_billing`. Additive and idempotent. Down script at the bottom. |

## AI mechanic (003)

Apply after 002 (`psql "$DATABASE_URL_UNPOOLED" -v ON_ERROR_STOP=1 -f db/003_ai.sql`). It redefines `app.purge_stale()`
again, so if 001 or 002 is ever re-run alone, re-run 003 after it.

The app role (`app_rw`) can never create or extend a plan. Only `app_billing` can, through `app.ai_grant()`.
Give it a password once (`alter role app_billing login password '...'`). The Stripe webhook
(`POST /api/webhooks/stripe`, setup in `docs/stripe.md`) needs its pooled URL in Vercel as `DATABASE_URL_BILLING`;
only that route uses it. It calls `ai_bind`, `ai_grant` and `ai_revoke` and reads `app.billing_customer`.
Manual grant from your machine. The user has to open the Mecânico IA screen once first, with the feature on (that creates
their account row and shows their ID); before that the grant answers `no_user`:

```bash
DATABASE_URL_BILLING=postgres://app_billing:...@.../neondb node scripts/grant-ai.mjs <user_id> 30 30
```

## Apply

Use the **direct** connection string (host without `-pooler`), as the database owner (`neondb_owner`).
Apply to a Neon branch first (`dev` or a throwaway branch), check it, then production.

```bash
psql "$DATABASE_URL_UNPOOLED" -v ON_ERROR_STOP=1 -f db/001_init.sql
psql "$DATABASE_URL_UNPOOLED" -v ON_ERROR_STOP=1 -f db/002_live_mcp.sql
psql "$DATABASE_URL_UNPOOLED" -c "select * from app.schema_migrations"
```

Order matters: 002 needs 001. 002 only adds tables, functions and grants, and redefines `app.purge_stale()` with the
same signature plus a call to `app.purge_live()`, so the API deployed before it keeps working. If you ever re-run
001 alone, re-run 002 right after it (001 would put back the old `purge_stale()` body and live data would stop
being purged).

Running it again is safe: tables and indexes use `IF NOT EXISTS`, functions `CREATE OR REPLACE`,
triggers and policies are dropped and recreated inside one transaction.

## Roles and connection strings

The migration creates two roles **without login and without password** (no secret goes into git):

| Role | Used by | Env var |
|---|---|---|
| `app_rw` | every API route (`api/**`) | `DATABASE_URL_APP` (pooled) |
| `app_maint` | only the retention cron | `DATABASE_URL_MAINT` (pooled) |
| `neondb_owner` | only migrations | `DATABASE_URL_UNPOOLED` (direct) |

Neither role has `BYPASSRLS` and neither owns the tables, so Row Level Security applies to them.
The marketplace `DATABASE_URL` connects as the owner. Do not use it in the API.

Enable login once per branch (Neon CLI 8.18+):

```bash
neon roles reset-password app_rw --branch <branch>     # prints the password
neon roles reset-password app_maint --branch <branch>
psql "$DATABASE_URL_UNPOOLED" -c "alter role app_rw login" -c "alter role app_maint login"
```

Then build the two URLs from the pooled host with those users and passwords. Child branches copy
roles and passwords from their parent: reset them on a branch that needs isolation.

**Phase 0 checks on the Neon `dev` branch (not verified locally):**

- `neon roles reset-password` works on roles created by SQL without a password. If it does not, use
  `alter role app_rw login password '<random, 60+ bits>'` instead (keep it out of git and shell history).
- `select rolname, rolbypassrls from pg_roles where rolname in (current_user, 'app_rw', 'app_maint')`:
  `app_rw` and `app_maint` must be `false`. If the owner is `true`, FORCE does not filter the owner,
  which is one more reason the API must never use the owner URL.

## Row Level Security

`ENABLE` + `FORCE ROW LEVEL SECURITY` on every data table. Policies read two transaction-local settings:

| Setting | Set by | Means |
|---|---|---|
| `app.user_id` | routes with a logged-in user, from the verified JWT `sub` | sees and writes only its own rows |
| `app.share_hash` | `POST /api/share/open` only, `hex(sha256(token))` | reads one valid shared item and its chunks, and may bump `views` |

With neither set, `app_rw` sees nothing. Thanks to FORCE the owner is filtered too, as long as the owner role
has no `BYPASSRLS` attribute (checked in Phase 0, see below).

## Contract for the API code

1. **Always set the context in the same transaction as the queries.** With the HTTP driver every loose
   `sql\`...\`` call is its own transaction, so use `sql.transaction([...])` or a `Pool` client:
   ```js
   await sql.transaction([
     sql`select set_config('app.user_id', ${userId}, true)`,
     sql`select id, kind, title from app.item where user_id = ${userId} order by created_at desc`,
   ]);
   ```
   The third argument `true` makes it transaction-local, which is what keeps pooled connections safe.
   Still filter by `user_id` in every query: RLS is the second layer, not the only one.
2. **`user_id` comes only from the JWT**, never from the body. It is `text` (1 to 128 chars) with no
   foreign key to `neon_auth`, so plan B (self-managed Better Auth) works unchanged.
3. **Create the account row first.** Every table references `app.account`. At the start of a write:
   `insert into app.account (user_id) values ($1) on conflict (user_id) do update set last_seen_at = now()`.
4. **Idempotent uploads.** Item: `insert ... on conflict (user_id, client_id) do nothing` then select it.
   Chunk: `insert ... on conflict (item_id, seq) do update set body = excluded.body`. Retries are not
   counted twice against the limits.
5. **Do not send `bytes`.** `chunk.bytes` is set by a trigger from `octet_length(body::text)` and
   `item.bytes` is kept in sync by triggers. The caps hold for multi-row inserts too. Show usage with `select sum(bytes), count(*) from app.item`.
6. **Map these SQLSTATEs to HTTP:**

   | SQLSTATE | Meaning | HTTP |
   |---|---|---|
   | `QT001` | chunk over 500 KB | 413 |
   | `QT002` | item over 20 MB | 413 |
   | `QT003` | account over 100 MB | 413 |
   | `QT004` | account already has 200 items | 413 `item_quota` (the HTTP contract in `docs/api.md` wins) |
   | `QT005` | update tried to move a chunk to another item (bug) | 500 |
   | `23514` | check failed (bad kind, title > 120, VIN format, share > 30 days...) | 422 |
   | `23503` | foreign key (item of another user, account row missing) | 404 / 500 |
   | `42501` | RLS refused the write | 404 |

7. **Rate limits.** `select app.rate_hit($key, $max, $window)` returns `true` when allowed. Uploads:
   `app.rate_hit('u:' || userId, 60, '1 minute')`. Public share open: key `'ip:' || hex(sha256(ip + salt))`,
   never the raw IP. Run it inside the same transaction as the rest.
8. **Share links.** Generate 32 random bytes on the server, return the base64url token once, store
   `sha256(token)` (32 bytes) in `token_hash`. `expires_at` must be at most 30 days after `created_at`
   (check constraint). The share insert needs `app.user_id`; the composite FK `(item_id, user_id)`
   guarantees the item belongs to the same user. Revoke with `update app.share set revoked_at = now()`.
   To open: `set_config('app.share_hash', $hex, true)`, then read `app.share`, `app.item` and
   `app.chunk`. Expired and revoked links simply return no rows, so "not found", "expired" and
   "revoked" all become the same 404. The database does not strip GPS or VIN: the route must apply
   `hide_gps` / `hide_vin` before responding.
9. **GPS and VIN consent are enforced in the API**: refuse `lat/lon` in chunks without `consent.gps`,
   store `vin = null` without `consent.vin`.
10. **Retention clock.** `item.last_access_at` moves on every chunk write. When the owner downloads or
    opens an item, the route also runs `update app.item set last_access_at = now() where id = $1`.
    Opening a share link does not count as access.
11. **Delete my account:** `delete from app.account where user_id = $1` (with `app.user_id` set)
    cascades to consent, items, chunks and shares. Then delete the user in Neon Auth.
12. **Retention cron** (daily, as `app_maint`): `select * from app.purge_stale()`. It deletes items with
    `last_access_at` older than 12 months (chunks and shares cascade), shares expired or revoked more
    than 30 days ago, and rate-limit rows older than one day. It returns the three counts.

## Live mode and agent tokens (002)

13. **Live writes go through two functions** (SECURITY INVOKER, so RLS still applies), each one call in the user's
    transaction. They return `{status, ...}` instead of raising, so the rate-limit hit and a "session ended" update
    still commit:
    - `app.live_open(client_id, car_label, keys, consent_version, user_max_min, global_max_min, idle_s, max_s)`:
      `created`, `existing` (same `client_id` still open), `ended` (that `client_id` already ended: 409
      `live_ended`), `consent`, `quota`. Opening a new one closes the previous open session with `server`
      (unique index: one open session per user). Stale sessions are closed as `idle` or `max` first.
    - `app.live_append(session, frames, consent_version, rate_key, rate_max, user_max_min, global_max_min, idle_s, max_s)`:
      `ok` (`ack` = highest seq), `rate` (`retry` seconds), `consent`, `gps` (a frame has `g` but the current consent
      or the consent the session opened with has no GPS), `not_found`, `ended`, `quota` (the session ends with
      `quota`). A repeated `seq` (also inside one batch) and its events are ignored.
14. **Minutes per UTC day** live in `app.live_usage` (`user_id` and the global row `'*'`): one minute is counted
    when a session opens and on the first batch of each new minute. Like `rate_limit`, any `app_rw` context can
    read and bump these counters (same trust model: they are opaque numbers, the gate is in the API).
15. **Agent tokens**: only `sha256(token)` is stored. At most 5 active per account (`QT006` -> 409 `token_limit`,
    trigger that locks the account row). The owner (no `app.token_hash` in the context) reads, creates and revokes.
16. **Token context (MCP), one read-only transaction:**
    ```sql
    set transaction read only;
    select set_config('app.token_hash', $hex, true);
    select set_config('app.user_id', coalesce((select user_id from app.agent_token
      where token_hash = app.token_hash() and revoked_at is null and expires_at > now()), ''), true);
    -- then the reads, filtered by user_id = app.uid()
    ```
    A revoked, expired or unknown token leaves `app.uid()` empty and every read returns nothing. With
    `app.token_hash` set, `agent_token` shows only that one valid row and refuses insert and update (even with
    `app.user_id` set); `set transaction read only` makes Postgres refuse every other write (`25006`). The only
    write of the MCP path, `last_used_at` (at most once a minute), runs in a separate transaction in the owner
    context. The database does not strip GPS or VIN: the store does (`agentSafe`, `agentMayGps`).
17. **Delete my account** also removes live sessions (frames and events cascade) and tokens through the
    `app.account` foreign keys; the store deletes the user's `live_usage` rows in the same transaction.
18. **Retention**: `app.purge_live()`, called by `purge_stale()`, deletes live sessions (with their frames and
    events) 48 h after they ended or went quiet, usage counters after 2 days, and tokens 30 days after they
    expired or were revoked.

## Down

Destroys every cloud row. Take a Neon branch (or `pg_dump`) first. Same text as the end of `001_init.sql`.

```sql
begin;
drop schema if exists app cascade;
drop role if exists app_rw;
drop role if exists app_maint;
commit;
```

Down for 002 only (keeps 001; destroys every live row and token): run the commented block at the end of
`002_live_mcp.sql`, uncommented, as a whole. It also puts back the 001 body of `app.purge_stale()` before dropping
`app.purge_live()`; skipping that part would leave the daily cron calling a function that no longer exists.

## How it was tested

The API side (`api/_lib/neon-store.js`) is checked against a real Postgres by `test/api/neon-pg.test.js`, connecting
as `app_rw` and `app_maint`. It is skipped unless `ELM_PG_*` are set; setup in `docs/fase0.md`.

On a throwaway local Postgres 18 cluster (no Docker), with an owner role that has `CREATEROLE` and no
`BYPASSRLS`, like `neondb_owner`:

- applied twice in a row, then the down, then applied again and down again;
- user A writes; user B and a session without context see 0 rows; B cannot insert rows for A;
- a valid share link reads the item and chunk, bumps `views`, and cannot revoke, extend, edit the item
  or add chunks; expired and revoked links see nothing;
- `QT001` to `QT005` fire at the right sizes, including a single 45-row insert into one item (`QT002`,
  nothing left behind), and idempotent retries do not count twice;
- after upserts, updates and deletes, `item.bytes` equals the sum of its chunks for every item;
- `rate_hit` allows exactly 60 of 61 calls in a minute;
- the owner sees 0 rows (FORCE); `app_maint` purges a stale item and its chunks and cannot insert;
- deleting the account cascades to everything.

002, on the same kind of throwaway cluster (Postgres 18, owner with `CREATEROLE` and no `BYPASSRLS`), with
`test/api/live-store.test.js` (same suite for the memory store and the Neon store):

- 001, then 002 twice in a row, then the 002 down, then 001 and 002 again; after the down the schema has exactly
  the 7 tables and 7 functions of 001 and `purge_stale()` still returns its 3 columns;
- another user and a context without `app.user_id` see 0 live rows and 0 tokens; another user cannot write frames;
- a token context sees the owner's live rows but only its own token row, cannot create or revoke tokens, and under
  `set transaction read only` every write (consent, item, live tables, `live_append`) fails with `25006`;
- revoked and expired tokens see nothing; the sixth active token fails with `token_limit`;
- `app_maint` cannot insert or update; `purge_stale()` removes sessions over 48 h and old tokens.
