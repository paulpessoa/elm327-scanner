-- 003_ai.sql: paid AI assistant subscription (entitlements, usage caps, in-flight requests, billing deduplication).
--
-- Idempotent like 001 and 002: safe to run more than once. Apply AFTER 001 and 002, over the DIRECT connection,
-- as the owner (neondb_owner).
-- Same rules as 001/002: ENABLE + FORCE ROW LEVEL SECURITY on every table; functions run with the caller's rights
-- (SECURITY INVOKER, the default) so RLS filters every row they touch.
--
-- Role separation:
--   * app_rw (API routes, with app.user_id set) can read its own entitlement and accept terms (terms_version,
--     terms_accepted_at only); it can never create, extend or change a plan.
--   * app_billing (manual grant script today, payment webhook later) is the only role that creates/updates
--     entitlements and calls app.ai_grant().
--   * app_maint (retention cron) purges old usage counters, request logs and billing events via app.purge_stale().
-- Neither prompts nor answers are stored here.
--
-- Purely additive: nothing of 001 or 002 is dropped or narrowed. The only redefinition is app.purge_stale()
-- (same 3-column signature, adding app.purge_ai() after app.purge_live()). If 001 or 002 is ever re-run alone,
-- re-run 003 right after it so AI retention stays active.

begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';
set local client_min_messages = warning;

-- ---------------------------------------------------------------------------
-- Role (NOLOGIN here; login and password are set outside SQL, see db/README.md)
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'app_billing') then
    create role app_billing nologin nobypassrls;
  end if;
end
$$;

grant usage on schema app to app_billing;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table if not exists app.ai_entitlement (
  user_id             text primary key references app.account (user_id) on delete cascade,
  plan                text not null check (plan in ('mecanico')),
  source              text not null check (source in ('manual', 'gateway')),
  status              text not null check (status in ('active', 'canceled', 'past_due')),
  valid_until         timestamptz not null,
  questions_per_month int not null check (questions_per_month between 0 and 500),
  external_ref        text check (length(external_ref) <= 200),
  terms_version       int,
  terms_accepted_at   timestamptz,
  updated_at          timestamptz not null default now()
);

-- Usage counters per UTC day ('d:YYYY-MM-DD') and UTC month ('m:YYYY-MM'), per user and global ('*').
-- Opaque counters, same trust model as rate_limit and live_usage.
create table if not exists app.ai_usage (
  period    text not null check (period ~ '^(m:[0-9]{4}-[0-9]{2}|d:[0-9]{4}-[0-9]{2}-[0-9]{2})$'),
  user_id   text not null check (length(user_id) between 1 and 128),
  questions int not null default 0 check (questions >= 0),
  in_tok    bigint not null default 0 check (in_tok >= 0),
  out_tok   bigint not null default 0 check (out_tok >= 0),
  micro_usd bigint not null default 0 check (micro_usd >= 0),
  primary key (period, user_id)
);

-- Accounting record for each AI question (no prompt or answer text).
create table if not exists app.ai_request (
  id             uuid primary key default gen_random_uuid(),
  user_id        text not null references app.account (user_id) on delete cascade,
  created_at     timestamptz not null default now(),
  settled_at     timestamptz,
  reserved_micro bigint not null check (reserved_micro >= 0),
  cost_micro     bigint check (cost_micro >= 0),
  in_tok         int check (in_tok >= 0),
  out_tok        int check (out_tok >= 0),
  model          text not null check (length(model) between 1 and 120),
  stop_reason    text check (length(stop_reason) <= 120)
);
-- At most one in-flight request per user.
create unique index if not exists ai_request_open_idx on app.ai_request (user_id) where settled_at is null;
create index if not exists ai_request_created_idx on app.ai_request (created_at);

-- Payment webhook deduplication.
create table if not exists app.ai_billing_event (
  event_id    text primary key check (length(event_id) between 1 and 200),
  received_at timestamptz not null default now()
);
create index if not exists ai_billing_event_received_idx on app.ai_billing_event (received_at);

-- ---------------------------------------------------------------------------
-- Functions (SECURITY INVOKER: RLS still applies)
-- ---------------------------------------------------------------------------

-- Reserves budget for one question of app.uid() in a single transaction.
-- Always returns exactly one row:
--   status: 'ok' | 'no_plan' | 'terms' | 'busy' | 'quota' | 'global'
create or replace function app.ai_reserve(
  p_model text,
  p_reserve_micro bigint,
  p_user_day_q int,
  p_user_month_micro bigint,
  p_glob_day_micro bigint,
  p_glob_month_micro bigint,
  p_terms_version int)
returns table(status text, request_id uuid, questions_left int, resets_at timestamptz)
language plpgsql volatile
as $$
declare
  v_uid          text := app.uid();
  v_now          timestamptz := now();
  v_utc          timestamp := v_now at time zone 'utc';
  v_day          text := 'd:' || to_char(v_utc, 'YYYY-MM-DD');
  v_month        text := 'm:' || to_char(v_utc, 'YYYY-MM');
  v_next_day     timestamptz := (date_trunc('day', v_utc) + interval '1 day') at time zone 'utc';
  v_next_month   timestamptz := (date_trunc('month', v_utc) + interval '1 month') at time zone 'utc';
  v_ent          app.ai_entitlement;
  v_user_m_q     int := 0;
  v_user_m_micro bigint := 0;
  v_user_d_q     int := 0;
  v_glob_m_micro bigint := 0;
  v_glob_d_micro bigint := 0;
  v_req_id       uuid;
begin
  if v_uid is null then
    raise exception 'no user context' using errcode = '42501';
  end if;
  if p_reserve_micro is null or p_reserve_micro < 0 then
    raise exception 'invalid reserve amount' using errcode = '22023';
  end if;

  -- Serialize concurrent calls for the same user.
  perform 1 from app.account a where a.user_id = v_uid for update;

  -- Settle stale open requests (> 5 min) by charging the reserved amount (usage already holds it).
  update app.ai_request r
     set settled_at  = v_now,
         cost_micro  = r.reserved_micro,
         stop_reason = 'stale'
   where r.user_id = v_uid
     and r.settled_at is null
     and r.created_at < v_now - interval '5 minutes';

  -- 1. Entitlement check (canceled stays usable until valid_until).
  select * into v_ent from app.ai_entitlement e where e.user_id = v_uid;
  if not found
     or v_ent.status not in ('active', 'canceled')
     or v_ent.valid_until <= v_now then
    return query select 'no_plan'::text, null::uuid, null::int, null::timestamptz;
    return;
  end if;

  -- 2. Terms version check.
  if v_ent.terms_version is distinct from p_terms_version then
    return query select 'terms'::text, null::uuid, null::int, null::timestamptz;
    return;
  end if;

  -- 3. In-flight check (at most one open request per user).
  if exists (select 1 from app.ai_request r where r.user_id = v_uid and r.settled_at is null) then
    return query select 'busy'::text, null::uuid, null::int, null::timestamptz;
    return;
  end if;

  -- 4. Per-user quotas (monthly checked before daily so resets_at reflects the longer block).
  select u.questions, u.micro_usd into v_user_m_q, v_user_m_micro
    from app.ai_usage u
   where u.period = v_month and u.user_id = v_uid;
  if not found then
    v_user_m_q := 0;
    v_user_m_micro := 0;
  end if;

  select u.questions into v_user_d_q
    from app.ai_usage u
   where u.period = v_day and u.user_id = v_uid;
  if not found then
    v_user_d_q := 0;
  end if;

  if v_user_m_q >= v_ent.questions_per_month
     or v_user_m_micro + p_reserve_micro > p_user_month_micro then
    return query select 'quota'::text, null::uuid,
                        greatest(v_ent.questions_per_month - v_user_m_q, 0), v_next_month;
    return;
  end if;

  if v_user_d_q >= p_user_day_q then
    return query select 'quota'::text, null::uuid,
                        greatest(v_ent.questions_per_month - v_user_m_q, 0), v_next_day;
    return;
  end if;

  -- 5. Global cap check: serialize across all users so concurrent calls cannot overshoot '*'.
  perform pg_advisory_xact_lock(hashtextextended('app.ai_usage:*', 0));

  select u.micro_usd into v_glob_m_micro
    from app.ai_usage u
   where u.period = v_month and u.user_id = '*';
  if not found then
    v_glob_m_micro := 0;
  end if;

  select u.micro_usd into v_glob_d_micro
    from app.ai_usage u
   where u.period = v_day and u.user_id = '*';
  if not found then
    v_glob_d_micro := 0;
  end if;

  if v_glob_m_micro + p_reserve_micro > p_glob_month_micro then
    return query select 'global'::text, null::uuid,
                        greatest(v_ent.questions_per_month - v_user_m_q, 0), v_next_month;
    return;
  end if;

  if v_glob_d_micro + p_reserve_micro > p_glob_day_micro then
    return query select 'global'::text, null::uuid,
                        greatest(v_ent.questions_per_month - v_user_m_q, 0), v_next_day;
    return;
  end if;

  -- Record request and reserve counters in deterministic order (user day/month, then global day/month).
  insert into app.ai_request (user_id, created_at, reserved_micro, model)
  values (v_uid, v_now, p_reserve_micro, p_model)
  returning id into v_req_id;

  insert into app.ai_usage as u (period, user_id, questions, micro_usd)
  values (v_day, v_uid, 1, p_reserve_micro)
  on conflict (period, user_id) do update
    set questions = u.questions + 1,
        micro_usd = u.micro_usd + excluded.micro_usd;

  insert into app.ai_usage as u (period, user_id, questions, micro_usd)
  values (v_month, v_uid, 1, p_reserve_micro)
  on conflict (period, user_id) do update
    set questions = u.questions + 1,
        micro_usd = u.micro_usd + excluded.micro_usd;

  insert into app.ai_usage as u (period, user_id, questions, micro_usd)
  values (v_day, '*', 1, p_reserve_micro)
  on conflict (period, user_id) do update
    set questions = u.questions + 1,
        micro_usd = u.micro_usd + excluded.micro_usd;

  insert into app.ai_usage as u (period, user_id, questions, micro_usd)
  values (v_month, '*', 1, p_reserve_micro)
  on conflict (period, user_id) do update
    set questions = u.questions + 1,
        micro_usd = u.micro_usd + excluded.micro_usd;

  return query select 'ok'::text, v_req_id,
                      greatest(v_ent.questions_per_month - (v_user_m_q + 1), 0), v_next_month;
end
$$;

-- Settles an open reservation belonging to app.uid() (idempotent: already-settled or foreign ids are no-ops).
-- Adjusts the UTC day and month counters from when the request was created, never letting any counter go negative.
create or replace function app.ai_settle(
  p_id uuid,
  p_in_tok int,
  p_out_tok int,
  p_cost_micro bigint,
  p_stop text,
  p_refund_question boolean)
returns void
language plpgsql volatile
as $$
declare
  v_uid      text := app.uid();
  v_in_tok   int := greatest(coalesce(p_in_tok, 0), 0);
  v_out_tok  int := greatest(coalesce(p_out_tok, 0), 0);
  v_cost     bigint := greatest(coalesce(p_cost_micro, 0), 0);
  v_q_delta  int := case when coalesce(p_refund_question, false) then -1 else 0 end;
  v_created  timestamptz;
  v_reserved bigint;
  v_utc      timestamp;
  v_day      text;
  v_month    text;
  v_delta    bigint;
begin
  if v_uid is null then
    raise exception 'no user context' using errcode = '42501';
  end if;

  update app.ai_request
     set settled_at  = now(),
         in_tok      = v_in_tok,
         out_tok     = v_out_tok,
         cost_micro  = v_cost,
         stop_reason = p_stop
   where id = p_id
     and user_id = v_uid
     and settled_at is null
  returning created_at, reserved_micro into v_created, v_reserved;

  if not found then
    return;
  end if;

  v_utc   := v_created at time zone 'utc';
  v_day   := 'd:' || to_char(v_utc, 'YYYY-MM-DD');
  v_month := 'm:' || to_char(v_utc, 'YYYY-MM');
  v_delta := v_cost - v_reserved;

  -- Same row lock order as ai_reserve (user day/month, then global day/month) to avoid deadlocks.
  update app.ai_usage
     set questions = greatest(questions + v_q_delta, 0),
         in_tok    = greatest(in_tok + v_in_tok, 0),
         out_tok   = greatest(out_tok + v_out_tok, 0),
         micro_usd = greatest(micro_usd + v_delta, 0)
   where period = v_day and user_id = v_uid;

  update app.ai_usage
     set questions = greatest(questions + v_q_delta, 0),
         in_tok    = greatest(in_tok + v_in_tok, 0),
         out_tok   = greatest(out_tok + v_out_tok, 0),
         micro_usd = greatest(micro_usd + v_delta, 0)
   where period = v_month and user_id = v_uid;

  update app.ai_usage
     set questions = greatest(questions + v_q_delta, 0),
         in_tok    = greatest(in_tok + v_in_tok, 0),
         out_tok   = greatest(out_tok + v_out_tok, 0),
         micro_usd = greatest(micro_usd + v_delta, 0)
   where period = v_day and user_id = '*';

  update app.ai_usage
     set questions = greatest(questions + v_q_delta, 0),
         in_tok    = greatest(in_tok + v_in_tok, 0),
         out_tok   = greatest(out_tok + v_out_tok, 0),
         micro_usd = greatest(micro_usd + v_delta, 0)
   where period = v_month and user_id = '*';
end
$$;

-- Grants or updates an AI entitlement without erasing terms acceptance. Executable only by app_billing.
-- Returns: 'ok' | 'duplicate' (event_id already processed) | 'no_user' (user_id not in app.account).
create or replace function app.ai_grant(
  p_user text,
  p_plan text,
  p_status text,
  p_valid_until timestamptz,
  p_questions int,
  p_source text,
  p_external_ref text,
  p_event_id text)
returns text
language plpgsql volatile
as $$
begin
  if p_event_id is not null
     and exists (select 1 from app.ai_billing_event where event_id = p_event_id) then
    return 'duplicate';
  end if;

  if p_user is null then
    return 'no_user';
  end if;

  -- Subtransaction ensures a missing account rolls back the billing event insert too.
  begin
    if p_event_id is not null then
      insert into app.ai_billing_event (event_id)
      values (p_event_id)
      on conflict (event_id) do nothing;
      if not found then
        return 'duplicate';
      end if;
    end if;

    insert into app.ai_entitlement (
      user_id, plan, source, status, valid_until, questions_per_month, external_ref, updated_at
    )
    values (
      p_user, p_plan, p_source, p_status, p_valid_until, p_questions, p_external_ref, now()
    )
    on conflict (user_id) do update
      set plan                = excluded.plan,
          source              = excluded.source,
          status              = excluded.status,
          valid_until         = excluded.valid_until,
          questions_per_month = excluded.questions_per_month,
          external_ref        = excluded.external_ref,
          updated_at          = now();
  exception
    when foreign_key_violation then
      return 'no_user';
  end;

  return 'ok';
end
$$;

-- Retention. app.purge_ai() holds the AI rules; purge_stale() keeps the exact 3-column signature of 001/002.
-- Daily usage counters go after 3 UTC days; monthly usage, requests and billing events after 13 months.
create or replace function app.purge_ai(
  out ai_usage_deleted int, out ai_requests_deleted int, out ai_billing_events_deleted int)
language plpgsql volatile
as $$
begin
  delete from app.ai_usage
   where (period like 'd:%' and period < 'd:' || to_char((now() at time zone 'utc')::date - 3, 'YYYY-MM-DD'))
      or (period like 'm:%' and period < 'm:' || to_char((date_trunc('month', now() at time zone 'utc') - interval '13 months')::date, 'YYYY-MM'));
  get diagnostics ai_usage_deleted = row_count;
  delete from app.ai_request where created_at < now() - interval '13 months';
  get diagnostics ai_requests_deleted = row_count;
  delete from app.ai_billing_event where received_at < now() - interval '13 months';
  get diagnostics ai_billing_events_deleted = row_count;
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
  perform app.purge_ai();   -- added by 003
end
$$;

revoke all on function
  app.ai_reserve(text, bigint, int, bigint, bigint, bigint, int),
  app.ai_settle(uuid, int, int, bigint, text, boolean),
  app.ai_grant(text, text, text, timestamptz, int, text, text, text),
  app.purge_ai(),
  app.purge_stale()
  from public;

grant execute on function
  app.ai_reserve(text, bigint, int, bigint, bigint, bigint, int),
  app.ai_settle(uuid, int, int, bigint, text, boolean)
  to app_rw;

grant execute on function
  app.ai_grant(text, text, text, timestamptz, int, text, text, text)
  to app_billing;

grant execute on function
  app.purge_ai(),
  app.purge_stale()
  to app_maint;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
revoke all on app.ai_entitlement, app.ai_usage, app.ai_request, app.ai_billing_event from public;

grant select on app.ai_entitlement to app_rw;
grant update (terms_version, terms_accepted_at) on app.ai_entitlement to app_rw;
grant select, insert, update, delete on app.ai_usage to app_rw; -- delete: deleting the account takes the counters
grant select, insert, update, delete on app.ai_request to app_rw;

grant select, insert, update on app.ai_entitlement to app_billing;
grant select, insert on app.ai_billing_event to app_billing;

grant select, delete on app.ai_usage, app.ai_request, app.ai_billing_event to app_maint;

-- ---------------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------------
alter table app.ai_entitlement   enable row level security;
alter table app.ai_usage         enable row level security;
alter table app.ai_request       enable row level security;
alter table app.ai_billing_event enable row level security;
alter table app.ai_entitlement   force row level security;
alter table app.ai_usage         force row level security;
alter table app.ai_request       force row level security;
alter table app.ai_billing_event force row level security;

-- ai_entitlement: owner reads own row and may only update terms columns (enforced by column grant);
-- app_billing manages grants/renewals/status changes.
drop policy if exists ai_entitlement_read on app.ai_entitlement;
create policy ai_entitlement_read on app.ai_entitlement for select to app_rw
  using (user_id = (select app.uid()));

drop policy if exists ai_entitlement_update_terms on app.ai_entitlement;
create policy ai_entitlement_update_terms on app.ai_entitlement for update to app_rw
  using (user_id = (select app.uid()))
  with check (user_id = (select app.uid()));

drop policy if exists ai_entitlement_billing on app.ai_entitlement;
create policy ai_entitlement_billing on app.ai_entitlement for all to app_billing
  using (true) with check (true);

-- ai_usage: opaque counters (same trust model as rate_limit and live_usage).
drop policy if exists ai_usage_rw on app.ai_usage;
create policy ai_usage_rw on app.ai_usage for all to app_rw using (true) with check (true);

drop policy if exists ai_usage_maint on app.ai_usage;
create policy ai_usage_maint on app.ai_usage for all to app_maint using (true);

-- ai_request: owner only.
drop policy if exists ai_request_own on app.ai_request;
create policy ai_request_own on app.ai_request for all to app_rw
  using (user_id = (select app.uid())) with check (user_id = (select app.uid()));

drop policy if exists ai_request_maint on app.ai_request;
create policy ai_request_maint on app.ai_request for all to app_maint using (true);

-- ai_billing_event: only app_billing (dedup writes) and app_maint (retention purge).
drop policy if exists ai_billing_event_billing on app.ai_billing_event;
create policy ai_billing_event_billing on app.ai_billing_event for all to app_billing
  using (true) with check (true);

drop policy if exists ai_billing_event_maint on app.ai_billing_event;
create policy ai_billing_event_maint on app.ai_billing_event for all to app_maint using (true);

insert into app.schema_migrations (version) values ('003_ai') on conflict (version) do nothing;

commit;

-- ===========================================================================
-- DOWN (destroys every AI row and app_billing; 001 and 002 stay).
-- ===========================================================================
-- begin;
-- drop function if exists
--   app.ai_reserve(text, bigint, int, bigint, bigint, bigint, int),
--   app.ai_settle(uuid, int, int, bigint, text, boolean),
--   app.ai_grant(text, text, text, timestamptz, int, text, text, text);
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
--   perform app.purge_live(); -- added by 002
-- end
-- $$;
-- drop function if exists app.purge_ai();
-- drop table if exists app.ai_request, app.ai_usage, app.ai_entitlement, app.ai_billing_event;
-- do $$
-- begin
--   if exists (select 1 from pg_roles where rolname = 'app_billing') then
--     revoke all on schema app from app_billing;
--     drop role app_billing;
--   end if;
-- end
-- $$;
-- delete from app.schema_migrations where version = '003_ai';
-- commit;
