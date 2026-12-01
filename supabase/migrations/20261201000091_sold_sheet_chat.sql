-- The SOLD INFORMATION sheet grokbot can be talked to from a car's Sale and transfer tab (Documentation and the Admins): a message in plain words
-- ("the date sold is 11/26, not 11/27"), or a correction of named cells (the sales agent, the date sold, the agreed price, the buyer) from MAD's
-- own records. Both are requests like the others: one grokbot job each, answered with a summary and the cells it changed.
alter table public.sold_sheet_requests drop constraint if exists sold_sheet_requests_kind_check;
alter table public.sold_sheet_requests add constraint sold_sheet_requests_kind_check
  check (kind in ('new_sale', 'transferred_cr', 'transferred_orcr', 'release', 'message', 'correction'));
