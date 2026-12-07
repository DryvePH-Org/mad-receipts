-- The OUT bot (a Grok assistant in the Sales Telegram group): staff send the photos of a sold car's OUT documents (the buyer's ID, the deed signed
-- with the buyer, the physical AR) in the group, the bot files them in MAD, and MAD tells the bot what the OUT scanner found so it can post it there.
-- When the three papers are in and nothing is wrong, MAD approves the OUT documents by itself (any OUT upload, the page's too).
--
-- 1. The account its uploads, approvals and confirmations are filed under: "OUT bot" (OUTBOT_ACTOR_ID in src/lib/docs/bot-out.ts), role Sales.
--    Switched off, banned on the live database, no password: it cannot sign in. Do not enable it. Same pattern as the Hannah bot (migration 97).
do $$
declare
  v_id constant uuid := '00000000-0000-4000-8000-0000000000b7';
  v_email constant text := 'outbot@users.mad.invalid';
  v_cols text[] := array[]::text[];
  v_vals text[] := array[]::text[];
  c text;
  wanted text[] := array[
    'id', 'instance_id', 'aud', 'role', 'email', 'encrypted_password', 'email_confirmed_at',
    'raw_app_meta_data', 'raw_user_meta_data', 'created_at', 'updated_at',
    'confirmation_token', 'recovery_token', 'email_change_token_new', 'email_change',
    'email_change_token_current', 'phone_change', 'phone_change_token', 'reauthentication_token',
    'is_sso_user', 'is_anonymous'
  ];
begin
  if not exists (select 1 from auth.users where id = v_id) then
    foreach c in array wanted loop
      if exists (
        select 1 from information_schema.columns
        where table_schema = 'auth' and table_name = 'users' and column_name = c
      ) then
        v_cols := v_cols || quote_ident(c);
        v_vals := v_vals || case c
          when 'id' then quote_literal(v_id::text)
          when 'instance_id' then quote_literal('00000000-0000-0000-0000-000000000000')
          when 'aud' then quote_literal('authenticated')
          when 'role' then quote_literal('authenticated')
          when 'email' then quote_literal(v_email)
          when 'encrypted_password' then quote_literal('!')
          when 'email_confirmed_at' then 'now()'
          when 'raw_app_meta_data' then quote_literal('{"provider":"email","providers":["email"]}') || '::jsonb'
          when 'raw_user_meta_data' then quote_literal('{"full_name":"OUT bot"}') || '::jsonb'
          when 'created_at' then 'now()'
          when 'updated_at' then 'now()'
          when 'confirmation_token' then quote_literal('')
          when 'recovery_token' then quote_literal('')
          when 'email_change_token_new' then quote_literal('')
          when 'email_change' then quote_literal('')
          when 'email_change_token_current' then quote_literal('')
          when 'phone_change' then quote_literal('')
          when 'phone_change_token' then quote_literal('')
          when 'reauthentication_token' then quote_literal('')
          when 'is_sso_user' then 'false'
          when 'is_anonymous' then 'false'
          else 'null'
        end;
      end if;
    end loop;
    execute 'insert into auth.users (' || array_to_string(v_cols, ', ') || ') values (' || array_to_string(v_vals, ', ') || ')';
  end if;

  insert into public.profiles (id, full_name, role, disabled)
  values (v_id, 'OUT bot', 'sales', true)
  on conflict (id) do update set full_name = 'OUT bot', role = 'sales', disabled = true;

  if exists (
    select 1 from information_schema.columns
    where table_schema = 'auth' and table_name = 'users' and column_name = 'banned_until'
  ) then
    execute 'update auth.users set banned_until = $1 where id = $2' using timestamptz '2099-01-01', v_id;
  end if;
end $$;


-- 2. The job MAD sends the bot after the OUT scan (action out_result): the bot posts it in the group.
alter table public.grokbot_jobs drop constraint if exists grokbot_jobs_bot_check;
alter table public.grokbot_jobs add constraint grokbot_jobs_bot_check check (bot in ('scan', 'scan_out', 'scan_transfer', 'sheet', 'sold_sheet', 'out_bot'));

-- 3. Where the last photos of a car came from in Telegram (the chat and message the bot gave, who sent them and their note), so MAD's answer
--    goes back to that conversation. One row per car, written over by each new batch. Read and written by the server only.
create table if not exists public.out_bot_threads (
  plate_no text primary key,
  chat_ref text,
  sender text,
  notes text,
  updated_at timestamptz not null default now(),
  -- the last result sent for this batch: the same result is not posted twice
  told text
);
alter table public.out_bot_threads enable row level security;

-- 4. Its retries are answered once (by Idempotency-Key), in the Hannah bot's table.
alter table public.hannahbot_idempotency drop constraint if exists hannahbot_idempotency_route_check;
alter table public.hannahbot_idempotency add constraint hannahbot_idempotency_route_check check (route in ('transfer', 'handoff', 'out', 'out_confirm'));
