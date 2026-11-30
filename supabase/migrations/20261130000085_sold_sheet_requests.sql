-- Staff send a sold car's papers to the SOLD INFORMATION sheet from MAD (instead of the grokbot's Telegram chat). One request is one event
-- (a new sale, the transferred CR back, the transferred OR/CR, a release) for one car: what the person typed, the photos (kept in the private
-- storage bucket sold-sheet, given to the grokbot as links that work for 90 minutes; not in the car's Drive folder), the job MAD sends the sheet grokbot (`sold_sheet_update`, bot `sold_sheet`) and its answer (what it wrote, what to check).
-- MAD never writes the sheet; the grokbot does. Written and read by the server only. Needs migration 83.

create table public.sold_sheet_requests (
  id uuid primary key default gen_random_uuid(),
  plate_no text not null check (plate_no ~ '^[A-Z0-9]{5,8}$'),
  kind text not null check (kind in ('new_sale', 'transferred_cr', 'transferred_orcr', 'release')),
  details jsonb not null default '{}'::jsonb,   -- sales agent, date sold, transmission, agreed price, buyer address, row / between / replace, note
  status text not null default 'draft' check (status in ('draft', 'waiting', 'sent', 'done', 'failed')),
  job_id text,                                  -- the grokbot job (grokbot_jobs.id)
  summary text,                                 -- the grokbot's plain summary for the person
  flags text[] not null default '{}',           -- what the grokbot says to check
  result jsonb,                                 -- its whole answer: row, did, changes
  error text,
  created_by uuid references public.profiles (id),
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  answered_at timestamptz
);
alter table public.sold_sheet_requests enable row level security;
create index sold_sheet_requests_plate on public.sold_sheet_requests (plate_no, created_at desc);
create unique index sold_sheet_requests_job on public.sold_sheet_requests (job_id) where job_id is not null;

create table public.sold_sheet_files (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.sold_sheet_requests (id) on delete cascade,
  plate_no text not null,
  doc text not null check (doc in ('cr', 'or', 'buyer_id', 'deed', 'secretary_certificate', 'release_note', 'other')),
  storage_path text not null unique,      -- in the sold-sheet bucket: <plate>/<request id>/<stamp>_<doc>.jpg
  filename text not null,
  mime_type text not null default 'image/jpeg',
  size_bytes integer not null default 0,
  uploaded_by uuid references public.profiles (id),
  created_at timestamptz not null default now()
);
alter table public.sold_sheet_files enable row level security;
create index sold_sheet_files_request on public.sold_sheet_files (request_id);

-- the job queue knows the sheet grokbot
alter table public.grokbot_jobs drop constraint if exists grokbot_jobs_bot_check;
alter table public.grokbot_jobs add constraint grokbot_jobs_bot_check check (bot in ('scan', 'scan_out', 'scan_transfer', 'sheet', 'sold_sheet'));

-- the photos: a private bucket (only the server reads it; the grokbot gets signed links)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('sold-sheet', 'sold-sheet', false, 15728640, array['image/jpeg'])
on conflict (id) do nothing;
