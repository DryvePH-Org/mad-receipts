-- The Buy and Sell dashboards, as last built from the Google Sheets: the page shows this saved copy at once (no visit waits for Google, not even the
-- first one after a deploy), and the 5-minute run builds a fresh one during the day. "Refresh now" clears it. Read and written by the server only.
create table if not exists public.dashboard_snapshots (
  key text primary key,            -- the dashboard and the goals it was built with ("buy:{...}")
  data jsonb not null,
  built_at timestamptz not null default now()
);
alter table public.dashboard_snapshots enable row level security;
