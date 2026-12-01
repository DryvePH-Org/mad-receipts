-- One number per car that goes up whenever anything on its page changes (its photos and what was read, its folder, the approval, its record, the
-- bot's jobs, its sale and transfer, the OUT and transfer approvals, its repairs, its SOLD INFORMATION row and the talk with the sheet grokbot). The car's page asks for this one number every few seconds instead
-- of reading all of those tables, and reloads only when it changed. The app works without it (it then reads the tables as before).
create table if not exists public.car_versions (
  plate_no text primary key,
  version bigint not null default 0,
  changed_at timestamptz not null default now()
);
alter table public.car_versions enable row level security; -- read and written by the server only

create or replace function public.bump_car_version() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  p text := case when tg_op = 'DELETE' then old.plate_no else new.plate_no end;
begin
  if p is not null then
    insert into public.car_versions (plate_no, version, changed_at) values (p, 1, now())
    on conflict (plate_no) do update set version = public.car_versions.version + 1, changed_at = now();
  end if;
  -- a row moved to another plate changes both cars
  if tg_op = 'UPDATE' and old.plate_no is not null and old.plate_no is distinct from new.plate_no then
    insert into public.car_versions (plate_no, version, changed_at) values (old.plate_no, 1, now())
    on conflict (plate_no) do update set version = public.car_versions.version + 1, changed_at = now();
  end if;
  return null;
end $$;
revoke execute on function public.bump_car_version() from public, anon, authenticated;

do $$
declare t text;
begin
  foreach t in array array['folder_files', 'unit_folders', 'unit_workflow', 'docs_units', 'grokbot_jobs', 'car_sales', 'unit_stage_approvals', 'car_repairs', 'sold_sheet_requests', 'sheet_sold_info_rows'] loop
    execute format('drop trigger if exists bump_car_version on public.%I', t);
    execute format('create trigger bump_car_version after insert or update or delete on public.%I for each row execute function public.bump_car_version()', t);
  end loop;
end $$;
