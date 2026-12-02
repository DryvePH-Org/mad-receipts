-- The OR/CR check (Docs/OCR_READER_DESIGN.md). Staff say what each paper is when they upload it; only the OR and the CR are read, by OCR,
-- and a person checks what was read before it counts:
--   read_status 'reading'  : the OCR queue has taken this photo
--   read_status 'to_check' : read, waiting for a person to check the details against the paper
--   read_by                : who read the values: 'ocr', 'ai' (the old scanner) or 'person' (checked and confirmed by someone)
--   checked_by, checked_at : who confirmed the details, and when
--   copy_chosen            : the uploader's tick: the original paper or a photocopy
--   photo_note             : why a photo was uploaded although the photo check warned (blurry, faded paper, glare...)
alter table public.folder_files drop constraint if exists folder_files_read_status_check;
alter table public.folder_files add constraint folder_files_read_status_check
  check (read_status in ('pending', 'reading', 'to_check', 'done', 'failed', 'unreadable'));

alter table public.folder_files add column if not exists read_by text check (read_by in ('ocr', 'ai', 'person'));
alter table public.folder_files add column if not exists checked_by uuid;
alter table public.folder_files add column if not exists checked_at timestamptz;
alter table public.folder_files add column if not exists copy_chosen text check (copy_chosen in ('original', 'photocopy'));
alter table public.folder_files add column if not exists photo_note text;

-- the OCR queue looks for the next photo to read, and the car page for the papers waiting to be checked
create index if not exists folder_files_ocr_waiting on public.folder_files (created_at) where read_status in ('pending', 'reading');
create index if not exists folder_files_to_check on public.folder_files (plate_no) where read_status = 'to_check';
