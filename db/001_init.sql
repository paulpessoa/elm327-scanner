-- 001_init.sql: schema "app" for the optional cloud account (logs, trips, reports, share links).
--
-- Idempotent: safe to run more than once (IF NOT EXISTS, CREATE OR REPLACE, DROP POLICY IF EXISTS).
-- Target: Neon Postgres 17 (tested on Postgres 18). Run over the DIRECT connection (no "-pooler"),
-- as the database owner (neondb_owner). The down script is at the end of this file and in db/README.md.
--
-- Users live in Neon Auth (neon_auth schema) or, in plan B, in a self-managed Better Auth table.
-- That is why user_id is plain text with NO foreign key to any auth table.
--
-- Row Level Security is real here, not decorative:
--   * every table has ENABLE + FORCE ROW LEVEL SECURITY (the owner is filtered too);
--   * the API connects as app_rw (no BYPASSRLS, not the owner) via DATABASE_URL_APP;
--   * the API sets app.user_id (from the JWT) or app.share_hash with set_config(..., true)
--     INSIDE the same transaction as the queries (sql.transaction([...]) or a Pool client);
--   * the retention cron connects as app_maint via DATABASE_URL_MAINT.
-- The API still filters every query by user_id. RLS is the second layer.

begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';
set local client_min_messages = warning; -- hide "already exists, skipping" notices on re-runs

-- ---------------------------------------------------------------------------
-- Roles (NOLOGIN here; login and password are set outside SQL, see README)
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'app_rw') then
    create role app_rw nologin nobypassrls;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'app_maint') then
    create role app_maint nologin nobypassrls;
  end if;
end
$$;

create schema if not exists app;
revoke all on schema app from public;
grant usage on schema app to app_rw, app_maint;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table if not exists app.schema_migrations (
  version    text primary key,
  applied_at timestamptz not null default now()
);

-- One row per user that ever used the cloud. Parent of everything else, so
-- "delete my account" is a single DELETE that cascades.
create table if not exists app.account (
  user_id      text primary key check (length(user_id) between 1 and 128),
  created_at   timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);

create table if not exists app.consent (
  user_id     text primary key references app.account (user_id) on delete cascade,
  vin         boolean not null default false,
  gps         boolean not null default false,
  version     int not null check (version >= 1),
  accepted_at timestamptz not null default now()
);

create table if not exists app.item (
  id             uuid primary key default gen_random_uuid(),
  user_id        text not null references app.account (user_id) on delete cascade,
  kind           text not null check (kind in ('log', 'trip', 'report')),
  title          text not null check (length(title) between 1 and 120),
  car_label      text check (length(car_label) <= 60),
  vin            text check (vin ~ '^[A-HJ-NPR-Z0-9]{17}$'),
  started_at     timestamptz,
  bytes          int not null default 0 check (bytes between 0 and 20971520), -- maintained by trigger
  client_id      text not null check (length(client_id) between 1 and 128),  -- local id, idempotency
  created_at     timestamptz not null default now(),
  last_access_at timestamptz not null default now(),                         -- retention clock
  constraint item_user_client_uniq unique (user_id, client_id),
  constraint item_id_user_uniq unique (id, user_id) -- target of share's composite FK
);

create table if not exists app.chunk (
  item_id uuid not null references app.item (id) on delete cascade,
  seq     int not null check (seq >= 0),
  body    jsonb not null,
  bytes   int not null default 0 check (bytes <= 512000), -- set by trigger from body
  primary key (item_id, seq)
);

create table if not exists app.share (
  token_hash bytea primary key check (length(token_hash) = 32), -- sha256(token), token never stored
  item_id    uuid not null,
  user_id    text not null references app.account (user_id) on delete cascade,
  hide_gps   boolean not null default true,
  hide_vin   boolean not null default true,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  views      int not null default 0,
  constraint share_max_30_days check (expires_at <= created_at + interval '30 days'),
  -- Composite FK: a share can only point to an item of the same user. This also keeps the
  -- share policies free of references to app.item (item policies read app.share: no recursion).
  constraint share_item_fk foreign key (item_id, user_id)
    references app.item (id, user_id) on delete cascade
);

-- Fixed-window counters: 'u:<user_id>' for uploads, 'ip:<sha256 hex>' for public share opens.
create table if not exists app.rate_limit (
  key          text primary key check (length(key) <= 200),
  window_start timestamptz not null,
  hits         int not null
);

create index if not exists item_user_created_idx on app.item (user_id, created_at desc);
create index if not exists item_last_access_idx  on app.item (last_access_at);
create index if not exists share_item_idx        on app.share (item_id);
create index if not exists share_user_idx        on app.share (user_id, created_at desc);
create index if not exists share_expires_idx     on app.share (expires_at);

-- ---------------------------------------------------------------------------
-- Context helpers (read what the API set with set_config(..., true))
-- ---------------------------------------------------------------------------
create or replace function app.uid() returns text
language sql stable
as $$ select nullif(current_setting('app.user_id', true), '') $$;

create or replace function app.share_hash() returns bytea
language sql stable
as $$ select decode(nullif(current_setting('app.share_hash', true), ''), 'hex') $$;

-- ---------------------------------------------------------------------------
-- Limits (enforced in the database; the API maps the SQLSTATE to HTTP)
--   QT001 chunk > 500 KB            -> 413
--   QT002 item  > 20 MB             -> 413
--   QT003 account > 100 MB          -> 413
--   QT004 account > 200 items       -> 422
--   QT005 chunk moved to another item (API bug) -> 500
-- ---------------------------------------------------------------------------
create or replace function app.item_before_insert() returns trigger
language plpgsql
as $$
declare
  n int;
begin
  -- An idempotent retry of an existing (user_id, client_id) does not count.
  if exists (select 1 from app.item where user_id = new.user_id and client_id = new.client_id) then
    return new;
  end if;
  -- Serialize concurrent uploads of the same user.
  perform 1 from app.account where user_id = new.user_id for update;
  select count(*) into n from app.item where user_id = new.user_id;
  if n >= 200 then
    raise exception 'item limit reached (200 per account)' using errcode = 'QT004';
  end if;
  return new;
end
$$;

create or replace function app.chunk_before_write() returns trigger
language plpgsql
as $$
declare
  v_owner text;
  v_item_bytes int;
  v_prev int;
  v_total bigint;
  v_delta int;
begin
  new.bytes := octet_length(new.body::text);
  if new.bytes > 512000 then
    raise exception 'chunk too large (max 500 KB)' using errcode = 'QT001';
  end if;

  select user_id, bytes into v_owner, v_item_bytes from app.item where id = new.item_id;
  if v_owner is null then
    return new; -- not visible: RLS / FK reject the row right after
  end if;

  perform 1 from app.account where user_id = v_owner for update;

  if tg_op = 'UPDATE' then
    if new.item_id <> old.item_id then
      raise exception 'a chunk cannot move to another item' using errcode = 'QT005';
    end if;
    v_prev := old.bytes;
  else
    -- INSERT ... ON CONFLICT DO UPDATE fires this first: count only the difference.
    select bytes into v_prev from app.chunk where item_id = new.item_id and seq = new.seq;
  end if;
  v_delta := new.bytes - coalesce(v_prev, 0);

  if v_item_bytes + v_delta > 20971520 then
    raise exception 'item too large (max 20 MB)' using errcode = 'QT002';
  end if;
  select coalesce(sum(bytes), 0) into v_total from app.item where user_id = v_owner;
  if v_total + v_delta > 104857600 then
    raise exception 'account storage full (max 100 MB)' using errcode = 'QT003';
  end if;

  -- Account here, not in an AFTER trigger: AFTER ROW triggers fire only at the end of the
  -- statement, so a multi-row INSERT would check every row against stale totals.
  -- An INSERT that hits an existing (item_id, seq) is either ON CONFLICT DO UPDATE (the
  -- BEFORE UPDATE that follows does the accounting), DO NOTHING, or a unique violation:
  -- in all three cases it must not be counted here.
  if tg_op = 'UPDATE' or v_prev is null then
    update app.item set bytes = bytes + v_delta, last_access_at = now() where id = new.item_id;
  end if;
  return new;
end
$$;

-- Gives the bytes back when a chunk is deleted (inserts and updates are counted above).
create or replace function app.chunk_after_write() returns trigger
language plpgsql
as $$
begin
  update app.item set bytes = greatest(bytes - old.bytes, 0) where id = old.item_id;
  return null;
end
$$;

drop trigger if exists item_before_insert on app.item;
create trigger item_before_insert before insert on app.item
  for each row execute function app.item_before_insert();

drop trigger if exists chunk_before_write on app.chunk;
create trigger chunk_before_write before insert or update on app.chunk
  for each row execute function app.chunk_before_write();

drop trigger if exists chunk_after_write on app.chunk;
create trigger chunk_after_write after delete on app.chunk
  for each row execute function app.chunk_after_write();

-- Rate limit: returns true when the hit is allowed. Example: app.rate_hit('u:'||app.uid(), 60, '1 minute').
create or replace function app.rate_hit(p_key text, p_max int, p_window interval) returns boolean
language sql volatile
as $$
  insert into app.rate_limit as r (key, window_start, hits)
  values (p_key, now(), 1)
  on conflict (key) do update
    set window_start = case when r.window_start <= now() - p_window then now() else r.window_start end,
        hits         = case when r.window_start <= now() - p_window then 1 else r.hits + 1 end
  returning hits <= p_max
$$;

-- Retention (run daily by the Vercel cron as app_maint).
create or replace function app.purge_stale(
  out items_deleted int, out shares_deleted int, out rate_rows_deleted int)
language plpgsql volatile
as $$
begin
  delete from app.item where last_access_at < now() - interval '12 months';
  get diagnostics items_deleted = row_count;
  delete from app.share
   where expires_at < now() - interval '30 days'
      or revoked_at < now() - interval '30 days';
  get diagnostics shares_deleted = row_count;
  delete from app.rate_limit where window_start < now() - interval '1 day';
  get diagnostics rate_rows_deleted = row_count;
end
$$;

revoke all on function app.uid(), app.share_hash(), app.rate_hit(text, int, interval), app.purge_stale(),
  app.item_before_insert(), app.chunk_before_write(), app.chunk_after_write() from public;
grant execute on function app.uid(), app.share_hash(), app.rate_hit(text, int, interval) to app_rw;
grant execute on function app.uid(), app.share_hash(), app.purge_stale() to app_maint;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
revoke all on all tables in schema app from public;
grant select, insert, update, delete on app.account, app.consent, app.item, app.chunk, app.rate_limit to app_rw;
grant select, insert, delete on app.share to app_rw;
grant update (views, revoked_at) on app.share to app_rw;
grant select, delete on app.item, app.share, app.rate_limit to app_maint;

-- ---------------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------------
alter table app.account    enable row level security;
alter table app.consent    enable row level security;
alter table app.item       enable row level security;
alter table app.chunk      enable row level security;
alter table app.share      enable row level security;
alter table app.rate_limit enable row level security;
alter table app.schema_migrations enable row level security;
alter table app.account    force row level security;
alter table app.consent    force row level security;
alter table app.item       force row level security;
alter table app.chunk      force row level security;
alter table app.share      force row level security;
alter table app.rate_limit force row level security;

-- account / consent: own row only
drop policy if exists account_own on app.account;
create policy account_own on app.account for all to app_rw
  using (user_id = (select app.uid())) with check (user_id = (select app.uid()));

drop policy if exists consent_own on app.consent;
create policy consent_own on app.consent for all to app_rw
  using (user_id = (select app.uid())) with check (user_id = (select app.uid()));

-- item: owner does everything; a valid share link can only read
drop policy if exists item_own on app.item;
create policy item_own on app.item for all to app_rw
  using (user_id = (select app.uid())) with check (user_id = (select app.uid()));

drop policy if exists item_shared_read on app.item;
create policy item_shared_read on app.item for select to app_rw
  using (exists (
    select 1 from app.share s
     where s.item_id = item.id
       and s.token_hash = (select app.share_hash())
       and s.revoked_at is null
       and s.expires_at > now()));

drop policy if exists item_maint on app.item;
create policy item_maint on app.item for all to app_maint using (true);

-- chunk: read if the item is visible (owner or share); write only by the item owner
drop policy if exists chunk_read on app.chunk;
create policy chunk_read on app.chunk for select to app_rw
  using (exists (select 1 from app.item i where i.id = chunk.item_id));

drop policy if exists chunk_insert on app.chunk;
create policy chunk_insert on app.chunk for insert to app_rw
  with check (exists (select 1 from app.item i where i.id = chunk.item_id and i.user_id = (select app.uid())));

drop policy if exists chunk_update on app.chunk;
create policy chunk_update on app.chunk for update to app_rw
  using (exists (select 1 from app.item i where i.id = chunk.item_id and i.user_id = (select app.uid())))
  with check (exists (select 1 from app.item i where i.id = chunk.item_id and i.user_id = (select app.uid())));

drop policy if exists chunk_delete on app.chunk;
create policy chunk_delete on app.chunk for delete to app_rw
  using (exists (select 1 from app.item i where i.id = chunk.item_id and i.user_id = (select app.uid())));

-- share: owner manages; a holder of the token sees only that valid link and can
-- bump views, but cannot revoke it (WITH CHECK keeps revoked_at null on that path).
drop policy if exists share_read on app.share;
create policy share_read on app.share for select to app_rw
  using (user_id = (select app.uid())
         or (token_hash = (select app.share_hash()) and revoked_at is null and expires_at > now()));

drop policy if exists share_insert on app.share;
create policy share_insert on app.share for insert to app_rw
  with check (user_id = (select app.uid())); -- item ownership is guaranteed by share_item_fk

drop policy if exists share_update on app.share;
create policy share_update on app.share for update to app_rw
  using (user_id = (select app.uid())
         or (token_hash = (select app.share_hash()) and revoked_at is null and expires_at > now()))
  with check (user_id = (select app.uid())
              or (token_hash = (select app.share_hash()) and revoked_at is null));

drop policy if exists share_delete on app.share;
create policy share_delete on app.share for delete to app_rw
  using (user_id = (select app.uid()));

drop policy if exists share_maint on app.share;
create policy share_maint on app.share for all to app_maint using (true);

-- rate_limit: holds only opaque keys and counters
drop policy if exists rate_limit_rw on app.rate_limit;
create policy rate_limit_rw on app.rate_limit for all to app_rw using (true) with check (true);

drop policy if exists rate_limit_maint on app.rate_limit;
create policy rate_limit_maint on app.rate_limit for all to app_maint using (true);

-- schema_migrations: RLS on but not forced and no grants, so only the owner (migrations) uses it.
insert into app.schema_migrations (version) values ('001_init') on conflict (version) do nothing;

commit;

-- ===========================================================================
-- DOWN (destroys every cloud row; take a Neon branch or pg_dump first)
-- ===========================================================================
-- The roles own nothing; dropping the schema removes every grant they had.
-- begin;
-- drop schema if exists app cascade;
-- drop role if exists app_rw;
-- drop role if exists app_maint;
-- commit;
