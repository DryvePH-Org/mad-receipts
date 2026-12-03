-- The Hannah bot (a Grok assistant Hannah of Documentation drives in Telegram): the account its papers back from the transfer and its handoffs
-- are filed under. uploaded_by, the audit log, car_sales and docs_handoff_events.created_by are a user id, so a name cannot be written there.
-- This row's name is "Grokbot for Hannah" (HANNAHBOT_ACTOR_ID in src/lib/docs/bot-hannah.ts), role Documentation. It is switched off and, on the
-- live database, banned, and it has no password, so it cannot sign in. Do not enable it. Same pattern as DocsBot (migration 82).

do $$
declare
  v_id constant uuid := '00000000-0000-4000-8000-00000000a4a1';
  v_email constant text := 'hannahbot@users.mad.invalid';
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
          when 'raw_user_meta_data' then quote_literal('{"full_name":"Grokbot for Hannah"}') || '::jsonb'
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
  values (v_id, 'Grokbot for Hannah', 'documentation', true)
  on conflict (id) do update set full_name = 'Grokbot for Hannah', role = 'documentation', disabled = true;

  if exists (
    select 1 from information_schema.columns
    where table_schema = 'auth' and table_name = 'users' and column_name = 'banned_until'
  ) then
    execute 'update auth.users set banned_until = $1 where id = $2' using timestamptz '2099-01-01', v_id;
  end if;
end $$;

-- What a finished Hannah bot request answered, by its Idempotency-Key, so a retry with the same key gets the same answer and writes nothing new.
-- Kept 24 hours (the app ignores older rows and writes over them). Read and written by the server only.
create table if not exists public.hannahbot_idempotency (
  route text not null check (route in ('transfer', 'handoff')),
  key text not null,
  plate_no text not null,
  status integer not null,
  body jsonb not null,
  created_at timestamptz not null default now(),
  primary key (route, key)
);
alter table public.hannahbot_idempotency enable row level security;
