-- DocsBot's "scan finished" notice (Docs/DOCSBOT_UPLOAD_API.md, Scan finished notice). When DocsBot finishes an upload batch the car's notice is due;
-- once every IN photo of the car is read or failed and no scan job is waiting, MAD posts one JSON notice to DocsBot (DOCSBOT_NOTIFY_URL), and DocsBot
-- tells the Buying New Arrivals group to review. Delivered: due_at is cleared and sent_at set. A failed post is retried by the 5-minute sync, 6 times at most.
-- Numbered 086: 084 and 085 are the SOLD INFORMATION migrations.

alter table public.unit_workflow add column if not exists docsbot_notice_due_at timestamptz;
alter table public.unit_workflow add column if not exists docsbot_notice_sent_at timestamptz;
alter table public.unit_workflow add column if not exists docsbot_notice_attempts int not null default 0 check (docsbot_notice_attempts between 0 and 20);
alter table public.unit_workflow add column if not exists docsbot_notice_error text check (docsbot_notice_error is null or char_length(docsbot_notice_error) <= 300);
create index if not exists unit_workflow_docsbot_notice_idx on public.unit_workflow (docsbot_notice_due_at) where docsbot_notice_due_at is not null;
