-- MAD's own copy of the Buy and Sell Google Sheets, one clean row for each row of the sheet: the purchases of the monthly tabs and the HOLD tab of the 2026 MAD BUYING
-- CONSOLIDATED; the Sold ledger and the Entries (leads) of MAD CONSOLIDATED 2026. Money is a number, dates are dates, names are lists. Copied when the button on the Buy or
-- Sell dashboard is pressed: each tab's rows are replaced by what the sheet shows now. The sheets stay the master while the team moves to MAD; nobody edits these rows here.
-- Staff do not always type things the same way, so no row is dropped for it: every row also keeps its cells exactly as typed (`raw`, under the column headers), and
-- `problems` says what could not be read for sure ("no plate", "price has a note: ...", "release date not understood: ..."), so those rows can be found and checked.
-- Written and read by the server only: RLS stays on, no policies.

-- Buy: one row for each unit in a monthly purchase tab ("NOVEMBER 2026")
create table public.sheet_purchases (
  tab text not null,
  row_no integer not null,             -- the row in that tab
  purchase_date date,
  unit text not null default '',       -- "2019 TOYOTA VIOS"
  plate_no text not null default '',   -- blank when the row has none yet (a brand new unit) or it could not be read: see problems
  price numeric(14, 2),                -- the real buying price (what was paid for the car)
  price_text text not null default '', -- as typed, when it is not a plain number
  agent_fee numeric(14, 2),            -- the BUYING AGENT column, or what was added after a "+" in the price ("510K + 45K")
  source text not null default '',
  appraiser text not null default '',
  team text[] not null default '{}',   -- who bought it
  bank text not null default '',
  payoff text not null default '',
  hold_amount numeric(14, 2),
  color text not null default '',
  mileage text not null default '',
  fuel text not null default '',
  transmission text not null default '',
  reservation text not null default '',
  raw jsonb not null default '{}'::jsonb,        -- every filled cell of the row as typed, under its column header
  problems text[] not null default '{}',         -- what could not be read for sure; empty when all is well
  synced_at timestamptz not null default now(),
  primary key (tab, row_no)
);
alter table public.sheet_purchases enable row level security;
create index sheet_purchases_problems on public.sheet_purchases (synced_at) where cardinality(problems) > 0;
create index sheet_purchases_plate on public.sheet_purchases (plate_no);
create index sheet_purchases_date on public.sheet_purchases (purchase_date);

-- Buy: the HOLD tab, money held on a unit while papers, a bank payoff or a balance are settled
create table public.sheet_holds (
  row_no integer primary key,
  since date,
  unit text not null default '',
  plate_no text not null default '',
  purchaser text[] not null default '{}',
  hold_amount numeric(14, 2),
  lacking text not null default '',
  bank text not null default '',
  out_date date,
  agreed_price numeric(14, 2),
  payoff numeric(14, 2),
  balance_to_client numeric(14, 2),
  remarks text not null default '',
  settled boolean not null default false, -- "X" in the first column
  raw jsonb not null default '{}'::jsonb,        -- every filled cell of the row as typed, under its column header
  problems text[] not null default '{}',         -- what could not be read for sure; empty when all is well
  synced_at timestamptz not null default now()
);
alter table public.sheet_holds enable row level security;
create index sheet_holds_problems on public.sheet_holds (synced_at) where cardinality(problems) > 0;
create index sheet_holds_plate on public.sheet_holds (plate_no);

-- Sell: one row for each row of a Sold tab ("Nov2026_Sold", and the year's "Jan-Sept2026_Sold" ledger, which repeats the early months).
-- Like the sheet, a car can have several rows (reserved, then fully paid, then released): the dashboard takes the furthest one.
create table public.sheet_sold_rows (
  tab text not null,
  row_no integer not null,
  plate_no text not null,
  unit text not null default '',
  transmission text not null default '',
  salesman text[] not null default '{}',
  marketing text[] not null default '{}',
  listing_price numeric(14, 2),
  target_price numeric(14, 2),
  price_range text not null default '',  -- the sheet's RANGE label (ASP / BT)
  agreed_price numeric(14, 2),
  reservation numeric(14, 2),
  reservation_date date,
  reservation_date_text text not null default '', -- as typed ("October 14")
  partial numeric(14, 2),
  partial_date text not null default '',
  full_payment numeric(14, 2),
  full_date text not null default '',
  financing_firm text not null default '',
  financing_amount numeric(14, 2),
  trade_in_unit text not null default '',
  trade_in_amount numeric(14, 2),
  balance numeric(14, 2),
  release_date date,
  source text not null default '',
  status text not null default '',       -- RESERVATION, FULLY PAID, CANCELLED…
  buyer text not null default '',
  contact text not null default '',
  deadline date,                         -- the cleaning date, when one is written
  note text not null default '',
  kind text not null default '',         -- Cash, Financing (BDO), + trade-in
  raw jsonb not null default '{}'::jsonb,        -- every filled cell of the row as typed, under its column header
  problems text[] not null default '{}',         -- what could not be read for sure; empty when all is well
  synced_at timestamptz not null default now(),
  primary key (tab, row_no)
);
alter table public.sheet_sold_rows enable row level security;
create index sheet_sold_rows_problems on public.sheet_sold_rows (synced_at) where cardinality(problems) > 0;
create index sheet_sold_rows_plate on public.sheet_sold_rows (plate_no);
create index sheet_sold_rows_release on public.sheet_sold_rows (release_date);

-- Sell: the leads of the Entries tabs ("Nov2026_Entries")
create table public.sheet_sale_entries (
  tab text not null,
  row_no integer not null,
  entry_date date,                     -- null when it could not be read: see problems
  status text not null default '',
  client text not null default '',
  unit text not null default '',
  plate_no text not null default '',
  source text not null default '',
  salesman text[] not null default '{}',
  raw jsonb not null default '{}'::jsonb,        -- every filled cell of the row as typed, under its column header
  problems text[] not null default '{}',         -- what could not be read for sure; empty when all is well
  synced_at timestamptz not null default now(),
  primary key (tab, row_no)
);
alter table public.sheet_sale_entries enable row level security;
create index sheet_sale_entries_problems on public.sheet_sale_entries (synced_at) where cardinality(problems) > 0;
create index sheet_sale_entries_date on public.sheet_sale_entries (entry_date);

-- when each tab of the two sheets was last copied, and how it went
create table public.sheet_copy_tabs (
  sheet text not null check (sheet in ('buy', 'sell')),
  tab text not null,
  kind text not null check (kind in ('purchases', 'hold', 'sold', 'entries')),
  rows_copied integer not null default 0,
  synced_at timestamptz,
  error text,
  cells_hash text,                     -- a fingerprint of the tab as last copied: a tab that has not changed is not written again
  primary key (sheet, tab)
);
alter table public.sheet_copy_tabs enable row level security;

-- The payments sheet (migration 78) keeps every row the same way: a bank line with money but no date that can be read is kept (and says so), and each row keeps its cells.
alter table public.sheet_bank_lines alter column line_date drop not null;
alter table public.sheet_bank_lines add column raw jsonb not null default '{}'::jsonb, add column problems text[] not null default '{}';
alter table public.sheet_sale_payments add column raw jsonb not null default '{}'::jsonb, add column problems text[] not null default '{}';
create index sheet_bank_lines_problems on public.sheet_bank_lines (synced_at) where cardinality(problems) > 0;
create index sheet_sale_payments_problems on public.sheet_sale_payments (synced_at) where cardinality(problems) > 0;
alter table public.sheet_sync_tabs add column cells_hash text;

-- Replaces the rows of one tab in one step: the old rows go and the new ones come in together, or (on any error) nothing changes, so a tab is never left half copied.
-- p_rows is a JSON list of rows whose keys are the table's columns (the app sends every row with the same keys); a column no row has takes its default.
-- Only the sheet copy tables, and only the server, may use it.
create function public.replace_sheet_rows(p_table text, p_tab text, p_rows jsonb) returns integer
language plpgsql set search_path = '' as $$
declare
  cols text;
  n integer := 0;
begin
  if p_table not in ('sheet_purchases', 'sheet_holds', 'sheet_sold_rows', 'sheet_sale_entries', 'sheet_bank_lines', 'sheet_sale_payments') then
    raise exception 'not a sheet copy table: %', p_table;
  end if;
  if jsonb_typeof(p_rows) <> 'array' then raise exception 'rows must be a list'; end if;
  if p_table = 'sheet_holds' then
    delete from public.sheet_holds where row_no is not null; -- one HOLD tab: its rows are all the rows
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
