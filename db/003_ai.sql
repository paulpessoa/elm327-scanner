-- 003_ai.sql: paid AI assistant subscription (entitlements, billing customer binding, usage caps,
-- in-flight requests, billing deduplication, conversation history).
--
-- Idempotent like 001 and 002: safe to run more than once. Apply AFTER 001 and 002, over the DIRECT connection,
-- as the owner (neondb_owner).
-- Same rules as 001/002: ENABLE + FORCE ROW LEVEL SECURITY on every table; functions run with the caller's rights
-- (SECURITY INVOKER, the default) so RLS filters every row they touch.
--
-- Role separation:
--   * app_rw (API routes, with app.user_id set) can read its own entitlement, accept terms (terms_version,
--     terms_accepted_at only), manage its own conversations/messages (including app.ai_save_turn()) and
--     reserve/settle AI usage; it can never create, extend or change a plan, nor read/write billing_customer.
--   * app_billing (manual grant script today, payment webhook later) is the only role that manages
--     ai_entitlement/billing_customer and calls app.ai_grant(), app.ai_bind() and app.ai_revoke().
--   * app_maint (retention cron) purges old usage counters, request logs, billing events and conversations
--     via app.purge_stale().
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

-- Gateway customer and active subscription binding per user (app_billing only).
create table if not exists app.billing_customer (
  user_id      text primary key references app.account (user_id) on delete cascade,
  customer     text unique check (length(customer) between 1 and 200),
  subscription text unique check (length(subscription) between 1 and 200),
  updated_at   timestamptz not null default now()
);

-- Saved AI mechanic conversations per user (snapshot scrubbed of VIN/GPS before saving).
create table if not exists app.ai_conversation (
  id         uuid primary key default gen_random_uuid(),
  user_id    text not null references app.account (user_id) on delete cascade,
  title      text not null check (length(title) between 1 and 120),
  snapshot   jsonb not null check (octet_length(snapshot::text) <= 65536),
  questions  int not null default 0 check (questions >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint ai_conversation_id_user_uniq unique (id, user_id) -- target of ai_message's composite FK
);
create index if not exists ai_conversation_user_updated_idx on app.ai_conversation (user_id, updated_at desc, id desc);
create index if not exists ai_conversation_updated_idx on app.ai_conversation (updated_at);

-- Ordered user/assistant messages inside an AI conversation.
create table if not exists app.ai_message (
  conversation_id uuid not null,
  user_id         text not null,
  seq             smallint not null check (seq >= 0),
  role            text not null check (role in ('user', 'assistant')),
  text            text not null check (length(text) between 1 and 8000),
  created_at      timestamptz not null default now(),
  primary key (conversation_id, seq),
  -- Composite FK: a message can only point to a conversation of the same user.
  constraint ai_message_conv_fk foreign key (conversation_id, user_id)
    references app.ai_conversation (id, user_id) on delete cascade
);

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

-- Saves a question/answer turn for app.uid(). Creates the conversation when p_conv is null
-- (dropping the oldest ones past p_max_conv). Always returns one row:
--   status: 'ok' | 'not_found' | 'full'
create or replace function app.ai_save_turn(
  p_conv uuid,
  p_title text,
  p_snapshot jsonb,
  p_question text,
  p_answer text,
  p_max_conv int,
  p_max_q int)
returns table(status text, conversation_id uuid)
language plpgsql volatile
as $$
declare
  v_uid       text := app.uid();
  v_now       timestamptz := clock_timestamp();
  v_conv_id   uuid;
  v_questions int;
  v_seq       int;
  v_title     text;
  v_q         text;
  v_a         text;
begin
  if v_uid is null then
    raise exception 'no user context' using errcode = '42501';
  end if;
  if p_max_conv is null or p_max_conv < 1 or p_max_q is null or p_max_q < 1 then
    raise exception 'invalid conversation limit' using errcode = '22023';
  end if;

  -- Serialize concurrent conversation writes for the same user.
  perform 1 from app.account a where a.user_id = v_uid for update;

  if p_conv is null then
    -- Keep at most (p_max_conv - 1) existing conversations so inserting the new one stays within p_max_conv.
    delete from app.ai_conversation c
     where c.user_id = v_uid
       and c.id in (
         select x.id
           from app.ai_conversation x
          where x.user_id = v_uid
          order by x.updated_at desc, x.created_at desc, x.id desc
         offset (p_max_conv - 1)
       );

    v_title := left(coalesce(nullif(btrim(p_title), ''), left(btrim(coalesce(p_question, '')), 120), 'Conversa'), 120);

    insert into app.ai_conversation (user_id, title, snapshot, questions, created_at, updated_at)
    values (v_uid, v_title, coalesce(p_snapshot, '{}'::jsonb), 0, v_now, v_now)
    returning id into v_conv_id;
  else
    select c.id, c.questions
      into v_conv_id, v_questions
      from app.ai_conversation c
     where c.id = p_conv
       and c.user_id = v_uid
       for update;

    if not found then
      return query select 'not_found'::text, null::uuid;
      return;
    end if;

    if v_questions >= p_max_q then
      return query select 'full'::text, v_conv_id;
      return;
    end if;
  end if;

  v_q := left(p_question, 8000);
  v_a := left(p_answer, 8000);

  select coalesce(max(m.seq), -1)::int + 1
    into v_seq
    from app.ai_message m
   where m.conversation_id = v_conv_id;

  insert into app.ai_message (conversation_id, user_id, seq, role, text, created_at)
  values (v_conv_id, v_uid, v_seq::smallint,       'user',      v_q, v_now),
         (v_conv_id, v_uid, (v_seq + 1)::smallint, 'assistant', v_a, v_now);

  update app.ai_conversation
     set questions  = questions + 1,
         updated_at = v_now
   where id = v_conv_id
     and user_id = v_uid;

  return query select 'ok'::text, v_conv_id;
end
$$;

-- Grants or updates an AI entitlement without erasing terms acceptance. Executable only by app_billing.
-- Source 'gateway' never shortens valid_until (greatest); 'manual' overwrites.
-- A 'gateway' grant never reactivates the same subscription once terminated (canceled and expired): no-op ('ok').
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
          valid_until         = case
                                  when excluded.source = 'gateway'
                                    then greatest(app.ai_entitlement.valid_until, excluded.valid_until)
                                  else excluded.valid_until
                                end,
          questions_per_month = excluded.questions_per_month,
          external_ref        = excluded.external_ref,
          updated_at          = now()
      where not (excluded.source = 'gateway'
                 and app.ai_entitlement.status = 'canceled'
                 and app.ai_entitlement.valid_until <= now()
                 and app.ai_entitlement.external_ref is not distinct from excluded.external_ref);
  exception
    when foreign_key_violation then
      return 'no_user';
  end;

  return 'ok';
end
$$;

-- Binds a gateway customer/subscription to a user. Executable only by app_billing.
-- Returns: 'ok' | 'duplicate' (event_id already processed) | 'no_user' (user_id not in app.account) |
--          'conflict' (nothing rebound: the user still pays for another subscription, or the customer or
--          subscription belongs to another user).
create or replace function app.ai_bind(
  p_user text,
  p_customer text,
  p_subscription text,
  p_event_id text)
returns text
language plpgsql volatile
as $$
declare
  v_cur_sub text;
begin
  if p_event_id is not null
     and exists (select 1 from app.ai_billing_event where event_id = p_event_id) then
    return 'duplicate';
  end if;

  if p_user is null then
    return 'no_user';
  end if;

  select b.subscription
    into v_cur_sub
    from app.billing_customer b
   where b.user_id = p_user
     for update;

  if v_cur_sub is distinct from p_subscription and v_cur_sub is not null
     and exists (select 1 from app.ai_entitlement e
                  where e.user_id = p_user and e.source = 'gateway'
                    and e.status = 'active' and e.valid_until > now()) then
    return 'conflict';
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

    insert into app.billing_customer (user_id, customer, subscription, updated_at)
    values (p_user, p_customer, p_subscription, now())
    on conflict (user_id) do update
      set customer     = coalesce(excluded.customer, app.billing_customer.customer),
          subscription = coalesce(excluded.subscription, app.billing_customer.subscription),
          updated_at   = now();
  exception
    when foreign_key_violation then
      return 'no_user';
    when unique_violation then
      return 'conflict';
  end;

  return 'ok';
end
$$;

-- Revokes or downgrades an entitlement for the user's current subscription. Executable only by app_billing.
-- Never extends valid_until (least); no-op ('ok') when p_subscription is not the user's current subscription.
-- Returns: 'ok' | 'duplicate' (event_id already processed) | 'no_user'.
create or replace function app.ai_revoke(
  p_user text,
  p_subscription text,
  p_status text,
  p_until timestamptz,
  p_event_id text)
returns text
language plpgsql volatile
as $$
declare
  v_cur_sub  text;
  v_has_bind boolean := false;
  v_has_ent  boolean := false;
begin
  if p_event_id is not null
     and exists (select 1 from app.ai_billing_event where event_id = p_event_id) then
    return 'duplicate';
  end if;

  if p_user is null then
    return 'no_user';
  end if;

  select b.subscription
    into v_cur_sub
    from app.billing_customer b
   where b.user_id = p_user
     for update;
  v_has_bind := found;

  perform 1
     from app.ai_entitlement e
    where e.user_id = p_user
      for update;
  v_has_ent := found;

  if not v_has_bind and not v_has_ent then
    return 'no_user';
  end if;

  if p_event_id is not null then
    insert into app.ai_billing_event (event_id)
    values (p_event_id)
    on conflict (event_id) do nothing;
    if not found then
      return 'duplicate';
    end if;
  end if;

  if p_subscription is null or v_cur_sub is distinct from p_subscription then
    return 'ok';
  end if;

  update app.ai_entitlement
     set status      = p_status,
         valid_until = least(valid_until, coalesce(p_until, valid_until)),
         updated_at  = now()
   where user_id = p_user;

  return 'ok';
end
$$;

-- Retention. app.purge_ai() holds the AI rules; purge_stale() keeps the exact 3-column signature of 001/002.
-- Daily usage counters go after 3 UTC days; monthly usage, requests and billing events after 13 months;
-- conversations after 12 months without updates (messages cascade).
drop function if exists app.purge_ai();
create or replace function app.purge_ai(
  out ai_usage_deleted int,
  out ai_requests_deleted int,
  out ai_billing_events_deleted int,
  out ai_conversations_deleted int)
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
  delete from app.ai_conversation where updated_at < now() - interval '12 months';
  get diagnostics ai_conversations_deleted = row_count;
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
  app.ai_save_turn(uuid, text, jsonb, text, text, int, int),
  app.ai_grant(text, text, text, timestamptz, int, text, text, text),
  app.ai_bind(text, text, text, text),
  app.ai_revoke(text, text, text, timestamptz, text),
  app.purge_ai(),
  app.purge_stale()
  from public;

grant execute on function
  app.ai_reserve(text, bigint, int, bigint, bigint, bigint, int),
  app.ai_settle(uuid, int, int, bigint, text, boolean),
  app.ai_save_turn(uuid, text, jsonb, text, text, int, int)
  to app_rw;

grant execute on function
  app.ai_grant(text, text, text, timestamptz, int, text, text, text),
  app.ai_bind(text, text, text, text),
  app.ai_revoke(text, text, text, timestamptz, text)
  to app_billing;

grant execute on function
  app.purge_ai(),
  app.purge_stale()
  to app_maint;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
revoke all on
  app.ai_entitlement,
  app.ai_usage,
  app.ai_request,
  app.ai_billing_event,
  app.billing_customer,
  app.ai_conversation,
  app.ai_message
  from public;

grant select on app.ai_entitlement to app_rw;
grant update (terms_version, terms_accepted_at) on app.ai_entitlement to app_rw;
grant select, insert, update, delete on app.ai_usage to app_rw; -- delete: deleting the account takes the counters
grant select, insert, update, delete on app.ai_request to app_rw;
grant select, insert, update, delete on app.ai_conversation, app.ai_message to app_rw;

grant select, insert, update on app.ai_entitlement, app.billing_customer to app_billing;
grant select, insert on app.ai_billing_event to app_billing;

grant select, delete on
  app.ai_usage,
  app.ai_request,
  app.ai_billing_event,
  app.ai_conversation,
  app.ai_message
  to app_maint;

-- ---------------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------------
alter table app.ai_entitlement   enable row level security;
alter table app.ai_usage         enable row level security;
alter table app.ai_request       enable row level security;
alter table app.ai_billing_event enable row level security;
alter table app.billing_customer enable row level security;
alter table app.ai_conversation  enable row level security;
alter table app.ai_message       enable row level security;
alter table app.ai_entitlement   force row level security;
alter table app.ai_usage         force row level security;
alter table app.ai_request       force row level security;
alter table app.ai_billing_event force row level security;
alter table app.billing_customer force row level security;
alter table app.ai_conversation  force row level security;
alter table app.ai_message       force row level security;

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

-- billing_customer: app_billing only (app_rw has no grant and no policy).
drop policy if exists billing_customer_billing on app.billing_customer;
create policy billing_customer_billing on app.billing_customer for all to app_billing
  using (true) with check (true);

-- ai_conversation / ai_message: owner only (composite FK enforces message -> own conversation);
-- app_maint purges conversations older than 12 months.
drop policy if exists ai_conversation_own on app.ai_conversation;
create policy ai_conversation_own on app.ai_conversation for all to app_rw
  using (user_id = (select app.uid())) with check (user_id = (select app.uid()));

drop policy if exists ai_conversation_maint on app.ai_conversation;
create policy ai_conversation_maint on app.ai_conversation for all to app_maint using (true);

drop policy if exists ai_message_own on app.ai_message;
create policy ai_message_own on app.ai_message for all to app_rw
  using (user_id = (select app.uid())) with check (user_id = (select app.uid()));

drop policy if exists ai_message_maint on app.ai_message;
create policy ai_message_maint on app.ai_message for all to app_maint using (true);

insert into app.schema_migrations (version) values ('003_ai') on conflict (version) do nothing;

commit;

-- ===========================================================================
-- DOWN (destroys every AI row and app_billing; 001 and 002 stay).
-- ===========================================================================
-- begin;
-- drop function if exists
--   app.ai_reserve(text, bigint, int, bigint, bigint, bigint, int),
--   app.ai_settle(uuid, int, int, bigint, text, boolean),
--   app.ai_save_turn(uuid, text, jsonb, text, text, int, int),
--   app.ai_grant(text, text, text, timestamptz, int, text, text, text),
--   app.ai_bind(text, text, text, text),
--   app.ai_revoke(text, text, text, timestamptz, text);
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
-- drop table if exists
--   app.ai_message,
--   app.ai_conversation,
--   app.billing_customer,
--   app.ai_request,
--   app.ai_usage,
--   app.ai_entitlement,
--   app.ai_billing_event;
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
