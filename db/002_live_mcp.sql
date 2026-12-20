-- 002_live_mcp.sql: live mode (phone -> server, the "now" of a trip) and personal tokens for a read-only MCP.
-- Design and contract: docs/ao-vivo-mcp.md (sections 4 to 7).
--
-- Idempotent like 001: safe to run more than once. Apply AFTER 001, over the DIRECT connection, as the owner.
-- Same rules as 001: ENABLE + FORCE ROW LEVEL SECURITY on every table, the API connects as app_rw and sets
-- app.user_id (or app.token_hash) with set_config(..., true) inside the same transaction as the queries.
--
-- Two writes need logic that the HTTP driver cannot branch on, so they are plpgsql functions that run with the
-- caller's rights (SECURITY INVOKER, the default): RLS still filters every row they touch.
--   app.live_open()   one live session per user, consent and daily minutes checked, previous session closed
--   app.live_append() rate limit, consent, session owner, frames, events and the state, in one call
-- They return a status instead of raising, so the rate-limit hit and the "session ended" update still commit.
--
-- Token context (MCP): the API sets app.token_hash first, then app.user_id from the token row:
--   select set_config('app.token_hash', $hex, true);
--   select set_config('app.user_id', coalesce((select user_id from app.agent_token
--     where token_hash = app.token_hash() and revoked_at is null and expires_at > now()), ''), true);
-- and runs the reads as that user inside `set transaction read only`. With app.token_hash set, agent_token
-- shows only that one valid row and refuses every write, even though app.user_id is set.
--
-- Purely additive: nothing of 001 is dropped or narrowed, so the code deployed before this file keeps working.
-- The only redefinition is app.purge_stale() (same signature, one extra line). Re-running 001 after this file
-- puts the old body back (live data would stop being purged): re-run 002 right after it.

begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';
set local client_min_messages = warning;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table if not exists app.live_session (
  id          uuid primary key default gen_random_uuid(),
  user_id     text not null references app.account (user_id) on delete cascade,
  client_id   text not null check (length(client_id) between 1 and 128),
  car_label   text check (length(car_label) <= 60),
  keys        jsonb not null default '{}' check (octet_length(keys::text) <= 16384), -- name and unit of each key
  include_gps boolean not null default false,           -- consent.gps when the session opened
  started_at  timestamptz not null default now(),       -- server clock: the 4 h cap counts from here
  last_at     timestamptz not null default now(),       -- last batch received (idle after 120 s)
  ended_at    timestamptz,
  end_reason  text check (end_reason in ('trip_end','disconnected','user','max','idle','quota','server')),
  last_seq    int not null default -1,
  state       jsonb not null default '{}',              -- {key: {v, t}}: last value of each key
  last_gps    jsonb,                                    -- [lat, lon, acc] of the newest frame that had one
  constraint live_session_client_uniq unique (user_id, client_id),
  constraint live_session_end_pair check ((ended_at is null) = (end_reason is null))
);
-- One open session per user
create unique index if not exists live_session_open_idx on app.live_session (user_id) where ended_at is null;
create index if not exists live_session_user_idx on app.live_session (user_id, started_at desc);

create table if not exists app.live_frame (
  session_id uuid not null references app.live_session (id) on delete cascade,
  seq        int not null check (seq between 0 and 100000),
  t          timestamptz not null,
  body       jsonb not null check (octet_length(body::text) <= 16384), -- {v: {key: value}, g?: [lat, lon, acc]}
  primary key (session_id, seq)
);

create table if not exists app.live_event (
  id         bigint generated always as identity primary key,
  session_id uuid not null references app.live_session (id) on delete cascade,
  t          timestamptz not null,
  kind       text not null check (kind in ('acc','brk','crv','alert','dtc','link','trip')),
  body       jsonb not null check (octet_length(body::text) <= 2048)
);
create index if not exists live_event_session_idx on app.live_event (session_id, id);

-- Minutes of live streaming per UTC day, per user and global ('*'). Opaque counters, like rate_limit.
create table if not exists app.live_usage (
  day     date not null,
  user_id text not null check (length(user_id) between 1 and 128),
  minutes int  not null default 0,
  primary key (day, user_id)
);

create table if not exists app.agent_token (
  token_hash   bytea primary key check (length(token_hash) = 32), -- sha256(token), token never stored
  id           uuid not null unique default gen_random_uuid(),
  user_id      text not null references app.account (user_id) on delete cascade,
  name         text not null check (length(name) between 1 and 60),
  include_gps  boolean not null default false,
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null,
  revoked_at   timestamptz,
  last_used_at timestamptz,                             -- updated at most once a minute
  constraint agent_token_max_90_days check (expires_at <= created_at + interval '90 days'),
  constraint agent_token_future check (expires_at > created_at)
);
create index if not exists agent_token_user_idx on app.agent_token (user_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Context helper (like app.share_hash)
-- ---------------------------------------------------------------------------
create or replace function app.token_hash() returns bytea
language sql stable
as $$ select decode(nullif(current_setting('app.token_hash', true), ''), 'hex') $$;

-- ---------------------------------------------------------------------------
-- Limits
--   QT006 more than 5 active agent tokens -> 409 token_limit
-- ---------------------------------------------------------------------------
create or replace function app.agent_token_before_insert() returns trigger
language plpgsql
as $$
declare
  n int;
begin
  perform 1 from app.account where user_id = new.user_id for update; -- serialize concurrent creates
  select count(*) into n from app.agent_token
   where user_id = new.user_id and revoked_at is null and expires_at > now();
  if n >= 5 then
    raise exception 'token limit reached (5 active per account)' using errcode = 'QT006';
  end if;
  return new;
end
$$;

drop trigger if exists agent_token_before_insert on app.agent_token;
create trigger agent_token_before_insert before insert on app.agent_token
  for each row execute function app.agent_token_before_insert();

-- Adds the current minute to the user's and the global counter. Called once per (session, minute).
create or replace function app.live_count_minute(p_user text) returns void
language sql volatile
as $$
  insert into app.live_usage as u (day, user_id, minutes)
  values ((now() at time zone 'utc')::date, p_user, 1), ((now() at time zone 'utc')::date, '*', 1)
  on conflict (day, user_id) do update set minutes = u.minutes + 1
$$;

-- true when the user or everybody together already used the minutes of the day.
create or replace function app.live_over_quota(p_user text, p_user_max int, p_global_max int) returns boolean
language sql stable
as $$
  select coalesce((select minutes from app.live_usage
                    where day = (now() at time zone 'utc')::date and user_id = p_user), 0) >= p_user_max
      or coalesce((select minutes from app.live_usage
                    where day = (now() at time zone 'utc')::date and user_id = '*'), 0) >= p_global_max
$$;

-- Why an open session no longer counts as live (null = still live). Same rule in the reads of the API.
create or replace function app.live_stale_reason(s app.live_session, p_idle_s int, p_max_s int) returns text
language sql stable
as $$
  select case
    when s.ended_at is not null then null
    when s.started_at + make_interval(secs => p_max_s) <= now() then 'max'
    when s.last_at + make_interval(secs => p_idle_s) <= now() then 'idle'
  end
$$;

-- Opens (or returns) the live session of app.uid().
-- status: created | existing | ended (client_id already used by a session that ended) | consent | quota
create or replace function app.live_open(
  p_client_id text, p_car_label text, p_keys jsonb, p_consent_version int,
  p_user_max int, p_global_max int, p_idle_s int, p_max_s int)
returns jsonb
language plpgsql volatile
as $$
declare
  v_uid text := app.uid();
  v_gps boolean;
  v_s app.live_session;
begin
  if v_uid is null then
    raise exception 'no user context' using errcode = '42501';
  end if;
  select gps into v_gps from app.consent where user_id = v_uid and version = p_consent_version;
  if not found then
    return jsonb_build_object('status', 'consent');
  end if;
  perform 1 from app.account where user_id = v_uid for update; -- serialize opens of the same user

  -- Stale open sessions are closed for real now (reads only treat them as ended)
  update app.live_session s set ended_at = now(), end_reason = app.live_stale_reason(s, p_idle_s, p_max_s)
   where s.user_id = v_uid and s.ended_at is null and app.live_stale_reason(s, p_idle_s, p_max_s) is not null;

  select * into v_s from app.live_session where user_id = v_uid and client_id = p_client_id;
  if found then
    return jsonb_build_object('status', case when v_s.ended_at is null then 'existing' else 'ended' end);
  end if;

  if app.live_over_quota(v_uid, p_user_max, p_global_max) then
    return jsonb_build_object('status', 'quota');
  end if;

  update app.live_session set ended_at = now(), end_reason = 'server'
   where user_id = v_uid and ended_at is null;
  insert into app.live_session (user_id, client_id, car_label, keys, include_gps)
  values (v_uid, p_client_id, p_car_label, coalesce(p_keys, '{}'), v_gps);
  perform app.live_count_minute(v_uid);
  return jsonb_build_object('status', 'created');
end
$$;

-- Appends a batch to a session of app.uid(). p_frames: [{seq, t (ms), v: {key: value}, g?: [..], e?: [[t, kind, value]]}].
-- status: ok (ack) | rate (retry, seconds) | consent | gps | not_found | ended (reason) | quota
-- A repeated seq is ignored, its events too (idempotent retries).
create or replace function app.live_append(
  p_session uuid, p_frames jsonb, p_consent_version int, p_rate_key text, p_rate_max int,
  p_user_max int, p_global_max int, p_idle_s int, p_max_s int)
returns jsonb
language plpgsql volatile
as $$
declare
  v_uid text := app.uid();
  v_consent_gps boolean;
  v_s app.live_session;
  v_stale text;
  v_retry int;
  v_state_keys int;
begin
  if v_uid is null then
    raise exception 'no user context' using errcode = '42501';
  end if;
  if not app.rate_hit(p_rate_key, p_rate_max, interval '1 minute') then
    select greatest(1, ceil(extract(epoch from window_start + interval '1 minute' - now()))::int) into v_retry
      from app.rate_limit where key = p_rate_key;
    return jsonb_build_object('status', 'rate', 'retry', coalesce(v_retry, 60));
  end if;

  select gps into v_consent_gps from app.consent where user_id = v_uid and version = p_consent_version;
  if not found then
    return jsonb_build_object('status', 'consent');
  end if;

  select * into v_s from app.live_session where id = p_session and user_id = v_uid for update;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;
  if v_s.ended_at is not null then
    return jsonb_build_object('status', 'ended', 'reason', v_s.end_reason);
  end if;
  v_stale := app.live_stale_reason(v_s, p_idle_s, p_max_s);
  if v_stale is not null then
    update app.live_session set ended_at = now(), end_reason = v_stale where id = p_session;
    return jsonb_build_object('status', 'ended', 'reason', v_stale);
  end if;

  if (not v_consent_gps or not v_s.include_gps)
     and exists (select 1 from jsonb_array_elements(p_frames) f where f ? 'g') then
    return jsonb_build_object('status', 'gps');
  end if;

  if app.live_over_quota(v_uid, p_user_max, p_global_max) then
    update app.live_session set ended_at = now(), end_reason = 'quota' where id = p_session;
    return jsonb_build_object('status', 'quota');
  end if;

  -- state holds at most ~200 keys (new keys stop being added past that; known keys keep updating)
  select count(*) into v_state_keys from jsonb_object_keys(v_s.state);

  with input as ( -- a seq repeated inside the batch counts once (the first one)
    select distinct on ((f ->> 'seq')::int)
           (f ->> 'seq')::int as seq, to_timestamp((f ->> 't')::double precision / 1000) as t,
           jsonb_build_object('v', coalesce(f -> 'v', '{}'))
             || case when jsonb_typeof(f -> 'g') = 'array' then jsonb_build_object('g', f -> 'g') else '{}' end as body,
           f -> 'e' as e
      from jsonb_array_elements(p_frames) with ordinality as x (f, ord)
     order by (f ->> 'seq')::int, ord
  ), fresh as (
    insert into app.live_frame (session_id, seq, t, body)
    select p_session, seq, t, body from input
    on conflict (session_id, seq) do nothing
    returning seq
  ), events as (
    insert into app.live_event (session_id, t, kind, body)
    select p_session, to_timestamp((ev ->> 0)::double precision / 1000), ev ->> 1, coalesce(ev -> 2, 'null')
      from input i join fresh using (seq), jsonb_array_elements(coalesce(i.e, '[]')) ev
     order by i.seq
    returning 1
  ), newer as ( -- only frames after the last one applied move the state
    select i.* from input i join fresh using (seq) where i.seq > v_s.last_seq
  ), latest as (
    select distinct on (kv.key) kv.key, jsonb_build_object('v', kv.value, 't', (extract(epoch from n.t) * 1000)::bigint) as cell
      from newer n, jsonb_each(n.body -> 'v') kv
     where v_s.state ? kv.key or v_state_keys < 200
     order by kv.key, n.seq desc
  )
  update app.live_session s
     set state    = s.state || coalesce((select jsonb_object_agg(key, cell) from latest), '{}'),
         last_gps = coalesce((select n.body -> 'g' from newer n where n.body ? 'g' order by n.seq desc limit 1), s.last_gps),
         last_seq = greatest(s.last_seq, coalesce((select max(seq) from newer), -1)),
         last_at  = now()
   where s.id = p_session; -- the events CTE runs to completion even though nothing reads it

  if date_trunc('minute', now()) > date_trunc('minute', v_s.last_at) then
    perform app.live_count_minute(v_uid);
  end if;
  select last_seq into v_s.last_seq from app.live_session where id = p_session;
  return jsonb_build_object('status', 'ok', 'ack', v_s.last_seq);
end
$$;

-- Retention. app.purge_live() holds the live rules; purge_stale() keeps the exact signature of 001 (the cron code
-- already deployed reads its 3 columns) and calls it, so this file stays purely additive.
-- Everything live goes 48 h after the session ended or went quiet (frames and events cascade);
-- usage counters after 2 days; tokens 30 days after they expired or were revoked.
create or replace function app.purge_live(out live_sessions_deleted int, out live_usage_deleted int, out tokens_deleted int)
language plpgsql volatile
as $$
begin
  delete from app.live_session where coalesce(ended_at, last_at) < now() - interval '48 hours';
  get diagnostics live_sessions_deleted = row_count;
  delete from app.live_usage where day < (now() at time zone 'utc')::date - 2;
  get diagnostics live_usage_deleted = row_count;
  delete from app.agent_token
   where expires_at < now() - interval '30 days'
      or revoked_at < now() - interval '30 days';
  get diagnostics tokens_deleted = row_count;
end
$$;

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
  perform app.purge_live(); -- added by 002
end
$$;

revoke all on function app.token_hash(), app.agent_token_before_insert(), app.live_count_minute(text),
  app.live_over_quota(text, int, int), app.live_stale_reason(app.live_session, int, int),
  app.live_open(text, text, jsonb, int, int, int, int, int),
  app.live_append(uuid, jsonb, int, text, int, int, int, int, int), app.purge_live(), app.purge_stale() from public;
grant execute on function app.token_hash(), app.live_count_minute(text), app.live_over_quota(text, int, int),
  app.live_stale_reason(app.live_session, int, int), app.live_open(text, text, jsonb, int, int, int, int, int),
  app.live_append(uuid, jsonb, int, text, int, int, int, int, int) to app_rw;
grant execute on function app.token_hash(), app.purge_live(), app.purge_stale() to app_maint;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
revoke all on app.live_session, app.live_frame, app.live_event, app.live_usage, app.agent_token from public;
grant select, insert, update, delete on app.live_session, app.live_frame, app.live_event to app_rw;
grant select, insert, update, delete on app.live_usage to app_rw; -- delete: deleting the account takes the counters
grant select, insert on app.agent_token to app_rw;
grant update (revoked_at, last_used_at) on app.agent_token to app_rw;
grant select, delete on app.live_session, app.live_frame, app.live_event, app.live_usage, app.agent_token to app_maint;

-- ---------------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------------
alter table app.live_session enable row level security;
alter table app.live_frame   enable row level security;
alter table app.live_event   enable row level security;
alter table app.live_usage   enable row level security;
alter table app.agent_token  enable row level security;
alter table app.live_session force row level security;
alter table app.live_frame   force row level security;
alter table app.live_event   force row level security;
alter table app.live_usage   force row level security;
alter table app.agent_token  force row level security;

-- live_session: owner only. No share-link path.
drop policy if exists live_session_own on app.live_session;
create policy live_session_own on app.live_session for all to app_rw
  using (user_id = (select app.uid())) with check (user_id = (select app.uid()));

-- live_frame / live_event: visible and writable only through a session of the owner
drop policy if exists live_frame_own on app.live_frame;
create policy live_frame_own on app.live_frame for all to app_rw
  using (exists (select 1 from app.live_session s where s.id = live_frame.session_id and s.user_id = (select app.uid())))
  with check (exists (select 1 from app.live_session s where s.id = live_frame.session_id and s.user_id = (select app.uid())));

drop policy if exists live_event_own on app.live_event;
create policy live_event_own on app.live_event for all to app_rw
  using (exists (select 1 from app.live_session s where s.id = live_event.session_id and s.user_id = (select app.uid())))
  with check (exists (select 1 from app.live_session s where s.id = live_event.session_id and s.user_id = (select app.uid())));

-- live_usage: opaque counters (same trust model as rate_limit)
drop policy if exists live_usage_rw on app.live_usage;
create policy live_usage_rw on app.live_usage for all to app_rw using (true) with check (true);

-- agent_token: the owner (no token context) reads, creates and revokes. With app.token_hash set, only
-- select of that one valid row: the owner branches require app.token_hash() is null, so a token context
-- cannot list, create or revoke tokens even though app.user_id is set from the token.
drop policy if exists agent_token_read on app.agent_token;
create policy agent_token_read on app.agent_token for select to app_rw
  using ((user_id = (select app.uid()) and (select app.token_hash()) is null)
         or (token_hash = (select app.token_hash()) and revoked_at is null and expires_at > now()));

drop policy if exists agent_token_insert on app.agent_token;
create policy agent_token_insert on app.agent_token for insert to app_rw
  with check (user_id = (select app.uid()) and (select app.token_hash()) is null);

drop policy if exists agent_token_update on app.agent_token;
create policy agent_token_update on app.agent_token for update to app_rw
  using (user_id = (select app.uid()) and (select app.token_hash()) is null)
  with check (user_id = (select app.uid()) and (select app.token_hash()) is null);

-- maintenance (retention cron)
drop policy if exists live_session_maint on app.live_session;
create policy live_session_maint on app.live_session for all to app_maint using (true);
drop policy if exists live_frame_maint on app.live_frame;
create policy live_frame_maint on app.live_frame for all to app_maint using (true);
drop policy if exists live_event_maint on app.live_event;
create policy live_event_maint on app.live_event for all to app_maint using (true);
drop policy if exists live_usage_maint on app.live_usage;
create policy live_usage_maint on app.live_usage for all to app_maint using (true);
drop policy if exists agent_token_maint on app.agent_token;
create policy agent_token_maint on app.agent_token for all to app_maint using (true);

insert into app.schema_migrations (version) values ('002_live_mcp') on conflict (version) do nothing;

commit;

-- ===========================================================================
-- DOWN (destroys every live row and token; 001 stays). Same text in db/README.md.
-- ===========================================================================
-- begin;
-- drop function if exists app.live_open(text, text, jsonb, int, int, int, int, int),
--   app.live_append(uuid, jsonb, int, text, int, int, int, int, int), app.live_count_minute(text),
--   app.live_over_quota(text, int, int), app.live_stale_reason(app.live_session, int, int);
-- drop table if exists app.live_event, app.live_frame, app.live_session, app.live_usage, app.agent_token;
-- drop function if exists app.agent_token_before_insert(), app.token_hash();
-- create or replace function app.purge_stale(
--   out items_deleted int, out shares_deleted int, out rate_rows_deleted int)
-- language plpgsql volatile
-- as $$
-- begin
--   delete from app.item where last_access_at < now() - interval '12 months';
--   get diagnostics items_deleted = row_count;
--   delete from app.share
--    where expires_at < now() - interval '30 days'
--       or revoked_at < now() - interval '30 days';
--   get diagnostics shares_deleted = row_count;
--   delete from app.rate_limit where window_start < now() - interval '1 day';
--   get diagnostics rate_rows_deleted = row_count;
-- end
-- $$;
-- drop function if exists app.purge_live();
-- delete from app.schema_migrations where version = '002_live_mcp';
-- commit;
