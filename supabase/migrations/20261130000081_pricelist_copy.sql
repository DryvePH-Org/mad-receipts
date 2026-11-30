-- The MAD PRICE LIST's INVENTORY 2026 tab, copied into MAD by the button on Car Inventory (sheet to MAD only; nothing is written to the sheet), and compared with
-- the car records. Nothing in a car record is changed by the copy: every place where the sheet and MAD disagree, every plate only one of them has, and every value that
-- could not be read goes to the Data check, where a person chooses (use the sheet's value, keep MAD's, or note it). Needs migration 80.

-- One clean row for each car row of the tab (the body-type headings are not rows: they are each car's group). Written and read by the server only.
create table public.sheet_inventory_rows (
  row_no integer primary key,              -- the row in the tab
  car_group text,                          -- the heading the car sits under: HATCHBACK, SEDAN, SUV/MPV...
  car_order integer not null default 0,    -- its place in the list
  plate_no text not null default '',
  plate_display text not null default '',
  docs_code text not null default '',      -- the DOCS column (C, K, L:ORCR JUSTINE...)
  spare_key text not null default '',
  year text not null default '',
  brand text not null default '',
  model text not null default '',
  color text not null default '',
  mileage text not null default '',
  trans text not null default '',
  fuel text not null default '',
  or_expiry date,
  or_expiry_text text not null default '',
  arrival_date date,
  list_price numeric(14, 2),
  target_price numeric(14, 2),
  reprice numeric(14, 2),
  retarget numeric(14, 2),
  encumbrance text not null default '',
  tools text not null default '',
  location text not null default '',
  repair_status text not null default '',
  remarks text not null default '',
  raw jsonb not null default '{}'::jsonb,  -- every filled cell of the row as typed, under its column header
  problems text[] not null default '{}',   -- what could not be read for sure; empty when all is well
  synced_at timestamptz not null default now()
);
alter table public.sheet_inventory_rows enable row level security;
create index sheet_inventory_rows_plate on public.sheet_inventory_rows (plate_no);

-- the copy state of the price list sits with the Buy and Sell ones
alter table public.sheet_copy_tabs drop constraint if exists sheet_copy_tabs_sheet_check;
alter table public.sheet_copy_tabs add constraint sheet_copy_tabs_sheet_check check (sheet in ('buy', 'sell', 'pricelist'));
alter table public.sheet_copy_tabs drop constraint if exists sheet_copy_tabs_kind_check;
alter table public.sheet_copy_tabs add constraint sheet_copy_tabs_kind_check check (kind in ('purchases', 'hold', 'sold', 'entries', 'inventory'));

-- The Data check gets the price list's stock details (price, target, reprice, re-target, location, tools, remarks) and the cars MAD has in stock that the sheet
-- does not list. `source` says which run made an item: the copy button closes its own items by itself once the sheet and MAD agree again.
do $$
declare c record;
begin
  for c in select conname from pg_constraint where conrelid = 'public.car_sync_items'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%arrival_date%' loop
    execute format('alter table public.car_sync_items drop constraint %I', c.conname);
  end loop;
end $$;
alter table public.car_sync_items add constraint car_sync_items_field_check check (field in (
  'arrival_date', 'model', 'color', 'mileage', 'fuel', 'encumbrance', 'year', 'brand', 'trans', 'spare_key', 'status', 'docs_code', 'unmatched', 'odd_value', 'or_expiry',
  'list_price', 'target_price', 'reprice', 'retarget', 'location', 'tools', 'stock_note', 'not_on_list'));
alter table public.car_sync_items add column if not exists source text not null default 'import' check (source in ('import', 'pricelist_copy'));
create index if not exists car_sync_items_source_open on public.car_sync_items (source, status);

-- the one-step replace of migration 80 may now replace the price list's rows too (one tab: its rows are all the rows)
create or replace function public.replace_sheet_rows(p_table text, p_tab text, p_rows jsonb) returns integer
language plpgsql set search_path = '' as $$
declare
  cols text;
  n integer := 0;
begin
  if p_table not in ('sheet_purchases', 'sheet_holds', 'sheet_sold_rows', 'sheet_sale_entries', 'sheet_bank_lines', 'sheet_sale_payments', 'sheet_inventory_rows') then
    raise exception 'not a sheet copy table: %', p_table;
  end if;
  if jsonb_typeof(p_rows) <> 'array' then raise exception 'rows must be a list'; end if;
  if p_table in ('sheet_holds', 'sheet_inventory_rows') then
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
