-- The IN LIEU OF DOCS tab of the 2026 Sales Passbook: the part of a sale's price the buyer pays only once the documents are transferred to them. That part
-- is not a balance to chase in Transactions (owner, 2 Dec 2026: WOB609's ₱10,000 is in lieu of docs, so the sale is fully paid). Copied like the other
-- passbook tabs, sheet to MAD only. Read and written by the server only.
create table if not exists public.sheet_in_lieu (
  tab text not null,
  row_no integer not null,
  status text not null default '',       -- as on the sheet: Paid, Not Yet Paid, Partially Paid, For Verification
  released_on date,                      -- the sheet's Date Released
  buyer text not null default '',
  plate_no text not null default '',
  amount numeric(14, 2) not null,        -- Amount In Lieu
  paid numeric(14, 2) not null default 0, -- Actual Amount Paid
  notes text not null default '',
  raw jsonb not null default '{}',
  problems text[] not null default '{}',
  synced_at timestamptz not null default now(),
  primary key (tab, row_no)
);
alter table public.sheet_in_lieu enable row level security;
create index if not exists sheet_in_lieu_plate on public.sheet_in_lieu (plate_no);

alter table public.sheet_sync_tabs drop constraint if exists sheet_sync_tabs_kind_check;
alter table public.sheet_sync_tabs add constraint sheet_sync_tabs_kind_check check (kind in ('bank', 'sales', 'inlieu'));

-- the one-step replace (migrations 80, 81 and 83) may now replace this tab's rows too
create or replace function public.replace_sheet_rows(p_table text, p_tab text, p_rows jsonb) returns integer
language plpgsql set search_path = '' as $$
declare
  cols text;
  n integer := 0;
begin
  if p_table not in ('sheet_purchases', 'sheet_holds', 'sheet_sold_rows', 'sheet_sale_entries', 'sheet_bank_lines', 'sheet_sale_payments', 'sheet_inventory_rows', 'sheet_sold_info_rows', 'sheet_in_lieu') then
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
