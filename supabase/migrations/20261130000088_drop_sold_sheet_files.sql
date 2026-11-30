-- Clean-up of migration 85: staff no longer upload papers for the SOLD INFORMATION sheet through a form (30 Nov 2026). MAD sends the sheet grokbot the
-- car's own photos from its Drive folder, by itself (src/lib/soldinfo/auto.ts), so the table of uploaded photos is not used. It was empty.
-- The private storage bucket "sold-sheet" of migration 85 is removed through Supabase's storage API (it was empty), not here: Supabase does not let
-- SQL delete storage rows. sold_sheet_requests stays: it is the list of what MAD sent the grokbot and its answers.

drop table if exists public.sold_sheet_files;
