-- The passbook's monthly SALES MONITORING rows read as a whole (owner, 2 Dec 2026: "study how the sheet works"): each row's split status, financing approval,
-- trade-in, the tab's own BALANCE, its remarks and its fill. Red: the sale did not happen; yellow: it goes on in a later month's tab (which writes its earlier
-- payments again, so the latest row of a sale is the whole sale); orange: paid, something to check; green: done. Copied sheet to MAD only, server only.
create table if not exists public.sheet_sale_rows (
  tab text not null,
  row_no integer not null,
  plate_no text not null default '',
  buyer text not null default '',
  sale_type text not null default '',
  split_status text not null default '',
  approval text not null default '',
  agreed_price numeric(14, 2),
  trade_in_value numeric(14, 2),
  trade_in_car text not null default '',
  trade_in_date date,
  sheet_balance numeric(14, 2),
  remarks text not null default '',
  fill text not null default '',
  state text not null default 'open' check (state in ('cancelled', 'carried', 'verify', 'done', 'open')),
  raw jsonb not null default '{}',
  problems text[] not null default '{}',
  synced_at timestamptz not null default now(),
  primary key (tab, row_no)
);
alter table public.sheet_sale_rows enable row level security;
create index if not exists sheet_sale_rows_plate on public.sheet_sale_rows (plate_no);

-- a trade-in is part of what the buyer paid
do $$
declare c record;
begin
  for c in select conname from pg_constraint where conrelid = 'public.car_sale_payments'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%stage%' loop
    execute format('alter table public.car_sale_payments drop constraint %I', c.conname);
  end loop;
end $$;
alter table public.car_sale_payments add constraint car_sale_payments_stage_check check (stage in ('reservation', 'additional', 'full', 'financing', 'split', 'trade_in'));

-- what the passbook's latest row of the sale says: its BALANCE wins over MAD's own sum, and which row it is
alter table public.car_sales add column if not exists passbook_balance numeric(14, 2);
alter table public.car_sales add column if not exists passbook_row text;
alter table public.car_sales add column if not exists passbook_state text;

-- the one-step replace (migrations 80 to 93) may now replace these rows too
create or replace function public.replace_sheet_rows(p_table text, p_tab text, p_rows jsonb) returns integer
language plpgsql set search_path = '' as $$
declare
  cols text;
  n integer := 0;
begin
  if p_table not in ('sheet_purchases', 'sheet_holds', 'sheet_sold_rows', 'sheet_sale_entries', 'sheet_bank_lines', 'sheet_sale_payments', 'sheet_inventory_rows', 'sheet_sold_info_rows', 'sheet_in_lieu', 'sheet_sale_rows') then
    raise exception 'not a sheet copy table: %', p_table;
  end if;
  if jsonb_typeof(p_rows) <> 'array' then raise exception 'rows must be a list'; end if;
  if p_table in ('sheet_holds', 'sheet_inventory_rows', 'sheet_sold_info_rows') then
    execute format('delete from public.%I where row_no is not null', p_table); -- one tab: its rows are all the rows
  else
    execute format('delete from public.%I where tab = $1', p_table) using p_tab;
  end if;
  if jsonb_array_length(p_rows) > 0 then
    select string_agg(quote_ident(k), ', ') into cols from (select distinct jsonb_object_keys(r) as k from jsonb_array_elements(p_rows) as r) as keys;
    execute format('insert into public.%I (%s) select %s from jsonb_populate_recordset(null::public.%I, $1)', p_table, cols, cols, p_table) using p_rows;
    get diagnostics n = row_count;
  end if;
  return n;
end $$;
revoke all on function public.replace_sheet_rows(text, text, jsonb) from public, anon, authenticated;
grant execute on function public.replace_sheet_rows(text, text, jsonb) to service_role;
