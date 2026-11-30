-- SOLD INFORMATION: a red row (light #ea9999 or darker) means the row needs attention. It gets its own state, so Sold information and the car's
-- Sale and transfer tab can show it with its latest remarks. Needs migration 83. The next "Copy from the sheet now" fills it.

alter table public.sheet_sold_info_rows drop constraint if exists sheet_sold_info_rows_state_check;
alter table public.sheet_sold_info_rows add constraint sheet_sold_info_rows_state_check check (state in ('open', 'transferred', 'released', 'attention'));
