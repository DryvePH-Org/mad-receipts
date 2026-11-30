-- The SOLD INFORMATION sheet's SOLD - FOR TRANSFER tab, copied into MAD by the button on the Sold Information page (sheet to MAD only: the
-- sheet grokbot writes the sheet, MAD never does). One clean row for each car row of the tab, with the month block it sits under, the row's
-- colour (yellow: the transferred CR is back; green: released to the client), every filled cell as typed (`raw`) and what could not be read
-- (`problems`). Nothing in a car or sale record is changed by the copy. Written and read by the server only. Needs migrations 80 and 81.

create table public.sheet_sold_info_rows (
  row_no integer primary key,              -- the row in the tab
  month_block text,                        -- the month heading the row sits under: "November 2026"
  row_color text not null default '',      -- the row's fill as the sheet shows it (#ffff00...), '' when white or unknown
  state text not null default 'open' check (state in ('open', 'transferred', 'released')), -- from the colour: yellow transferred, green released
  plate_no text not null default '',
  sales_agent text not null default '',    -- A
  year text not null default '',           -- B
  make text not null default '',           -- C
  model text not null default '',          -- D
  fuel text not null default '',           -- F
  trans text not null default '',          -- G
  color text not null default '',          -- I
  chassis_no text not null default '',     -- J
  engine_no text not null default '',      -- K
  price numeric(14, 2),                    -- L
  target_price numeric(14, 2),             -- M
  spare_key text not null default '',      -- O
  registered_owner text not null default '', -- P: the CR owner
  owner_address text not null default '',  -- Q: the CR address
  cr_office text not null default '',      -- R: the CR field office
  latest_or text not null default '',      -- S: the OR's valid-until, as typed
  registry_of_deeds text not null default '', -- T
  status text not null default '',         -- U
  agreed_price numeric(14, 2),             -- V
  date_sold date,                          -- W
  buyer text not null default '',          -- X
  buyer_contact text not null default '',  -- Y
  buyer_address text not null default '',  -- Z
  doc_status text not null default '',     -- AA
  liaison text not null default '',        -- AB
  liaison_coordination text not null default '', -- AC
  liaison_status text not null default '', -- AD
  timeline text not null default '',       -- AE
  remarks text not null default '',        -- AF
  need_to_do text not null default '',     -- AG
  daily_remarks text not null default '',  -- AH ("11/20/2026 DOCS ON HAND BY HAN")
  next_procedure text not null default '', -- AI ("11/25/2026 RELEASE TO CLIENT")
  raw jsonb not null default '{}'::jsonb,
  problems text[] not null default '{}',
  synced_at timestamptz not null default now()
);
alter table public.sheet_sold_info_rows enable row level security;
create index sheet_sold_info_rows_plate on public.sheet_sold_info_rows (plate_no);
create index sheet_sold_info_rows_problems on public.sheet_sold_info_rows (synced_at) where cardinality(problems) > 0;

alter table public.sheet_copy_tabs drop constraint if exists sheet_copy_tabs_sheet_check;
alter table public.sheet_copy_tabs add constraint sheet_copy_tabs_sheet_check check (sheet in ('buy', 'sell', 'pricelist', 'soldinfo'));
alter table public.sheet_copy_tabs drop constraint if exists sheet_copy_tabs_kind_check;
alter table public.sheet_copy_tabs add constraint sheet_copy_tabs_kind_check check (kind in ('purchases', 'hold', 'sold', 'entries', 'inventory', 'for_transfer'));

-- the one-step replace (migrations 80 and 81) may now replace this tab's rows too
create or replace function public.replace_sheet_rows(p_table text, p_tab text, p_rows jsonb) returns integer
language plpgsql set search_path = '' as $$
declare
  cols text;
  n integer := 0;
begin
  if p_table not in ('sheet_purchases', 'sheet_holds', 'sheet_sold_rows', 'sheet_sale_entries', 'sheet_bank_lines', 'sheet_sale_payments', 'sheet_inventory_rows', 'sheet_sold_info_rows') then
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
