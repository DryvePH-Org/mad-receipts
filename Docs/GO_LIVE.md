# Going live

The Docs Bible lives in the database now, so going live no longer means pointing the app at real Google Sheets. What is left is the Drive folders, the scanner bot, the settings on the server, and one real car as a last check.

## Before the first real day
1. **Migrations 30, 31 and 32** are applied (Supabase SQL Editor; the files are in `supabase/migrations`). 
2. **The data was moved from the live sheet** with one-time scripts (removed on 1 Dec 2026; see `Docs/archive/docs-bible-migration-plan.md`, and git history for the scripts). If anyone typed in the live sheet since, take a fresh snapshot and run the apply script again with `--replace` (it deletes the earlier imported rows and loads again; changes made in the app to those rows would be lost, so do this only before staff start working in the app).
3. **The review list is cleared** (Car documents → Review list): duplicate plates, differing statuses, rows with no plate, cars with no classification.
4. **Settings on the server** (`/opt/mad-receipts/.env`, then recreate the container): `DOCS_READER=grokbot`, `GROKBOT_SCAN_WEBHOOK_URL`, `GROKBOT_SCAN_WEBHOOK_SECRET`, `GROKBOT_CALLBACK_SECRET`, `APP_BASE_URL`, `CRON_SECRET`, the Telegram settings, and for Car Inventory `CARS_SHEET_ID` (the MAD Pricelist, shared "Anyone with the link can view").
5. **Drive:** the Apps Script properties `DOC_AVAILABLE_ID` and `DOC_SOLD_ID` point at the real Available and Sold folders (the photos are read from and filed in Drive).
6. **The scanner bot** has the text of `Docs/GROKBOT_SCANNER_ROUTINE.md` saved as its instructions.
7. **Cloudflare:** if the bot's answer is refused with a 403, add a skip rule for the paths `/api/grokbot/callback` and `/api/docs/scan-file/`.
8. **Try one real car** through IN documents, OUT documents and the transfer.

## Switching from the test Drive to the live Drive
The app reads and files photos through the Apps Script, which only works inside the folders named in its script properties. To switch:
1. In the Apps Script editor: paste the updated `apps-script/Code.gs`, then **Deploy → Manage deployments → edit → New version**.
2. **Project settings → Script properties:** set `DOC_ROOT_ID` to the id of the live folder that holds the **Available units** and **Sold units** folders (the id is the last part of the folder's address, after `/folders/`). If those two folders are not inside one folder, set `DOC_AVAILABLE_ID` and `DOC_SOLD_ID` instead. Remove the old `DOC_AVAILABLE_ID` / `DOC_SOLD_ID` of the test Drive if you use `DOC_ROOT_ID`, because they take priority.
3. Run `inspectDocRoot` once in the editor (Run). The Execution log lists the folders it found for Available and Sold and how many car folders each has. Check the numbers look right.
4. Make sure the Google account that owns the script can open the live folders.
5. In the app: **Car documents → Refresh from Drive**. The live car folders appear (cars with a folder in the live Drive); open one and scan.

## After going live
- A copy of the whole Docs Bible is saved every day (Car documents → Saved copies, Admin) and can be downloaded as CSV in the old sheet's layout at any time.
- The old Google Sheet is kept as a read-only archive. Nobody types in it any more.
- `SHEETS_WRITES` still controls the receipts log and the inventory status (frozen by default); it has nothing to do with the Docs Bible any more.

## The cut-over: the old sheet becomes read only
The Docs Bible in the database is the one place to work. The old Google Sheet is kept as an archive that nobody types in.
1. **Check nobody typed in the old sheet since the move.** Admin → Sync jobs → Go-live check → "Cut-over" (needs `DOCS_BIBLE_SHEET_ID` set to the live sheet, shared by link). Or from your terminal (read only):
   `npx jiti scripts/docs-bible-sheet-check.ts <sheet id>`. It compares the typed columns with what was moved and lists any change and any row added. Copy those into the app first (Car documents, Add a car).
2. **Lock the old sheet** in Google, as the owner (the app cannot and never writes to it): open the sheet → **Data → Protect sheets and ranges** → for each tab (DOCS 2026, CHANGELOG, AUG, SEPT, OCT, NOV, 2026 NEW UNITS) choose **Sheet**, **Set permissions**, **Restrict who can edit this range: Only you**. Optionally put a note in cell A1 of DOCS 2026 first: "MOVED TO THE MAD APP: do not type here".
3. **Tell the staff** the date, and that Car documents (List and Table) replaces the sheet. The table has the sheet's columns and order; Download as CSV gives the sheet layout any time.
4. **Run the check again** a few days later: it should still say nothing changed.

## Personal Telegram messages
1. Run migration `20261118000034_telegram_notifications.sql` (Supabase → SQL Editor).
2. Push. Nothing else changes on the server: the bot token is the one already used for the team chats.
3. As Admin: **My Telegram → Set up the bot** (once). If it says the bot already sends its messages to another address, make a second bot in BotFather and put its token in `TELEGRAM_USER_BOT_TOKEN` in `/opt/mad-receipts/.env`, restart the app, then press Set up the bot again.
4. Each person: **My Telegram → Connect Telegram → Start** in Telegram, then **Send me a test**.
5. Admin sees who is connected on the same page.

## The price list in the database (migration 35)
1. Run `supabase/migrations/20261119000035_car_stock.sql` in the Supabase SQL Editor.
2. Export the MAD PRICE LIST workbook (File > Download > Microsoft Excel) and save it as `Docs/sheets-private/MAD-Pricelist.xlsx`.
3. Take the snapshot, dry-run the import and read what it reports (it becomes the **Data check** in Car Inventory); add cars that are missing from the Docs Bible with Add a car; then import with `--apply` (see `Docs/archive/pricelist-migration-plan.md`, section 6).
4. Car Inventory then shows **Download Excel (price list layout)** for the Super Admin and the Admins. Compare it with the sheet before anything else is switched.

## Car Inventory reads the database (no Google sheet)
Nothing about the price list is read from or written to Google any more: `CARS_SHEET_ID`, `CARS_SHEET_GID`, `INVENTORY_SHEET_ID` and the related settings are not used (they can be removed from `/opt/mad-receipts/.env`). Before the old workbook is locked: the one-time copy into the database was done (the script is removed), so check the Excel against the sheet. After that, changes are made in Car Inventory, not in the sheet.

## Papers with and the registry of deeds (migration 38)
1. Run `supabase/migrations/20261119000038_papers_registry.sql` in the Supabase SQL Editor **before** pushing the code that uses it.
2. Push.
3. The REMARKS values were copied once with a script (done, the script is removed); the codes of the price list's DOCS column are already copied to the cars by the migration.

## The OR/CR check (migration 97, `Docs/OCR_READER_DESIGN.md`)

1. Apply `supabase/migrations/20261203000097_orcr_check.sql` to the live database **before** the code is deployed (the uploads write its columns).
   Then **Admin → Sync jobs → Grokbot queue**: cancel the scan jobs still waiting (an old scan's answer is ignored now, but cancelling keeps the queue clear).
2. Check the server's free disk (`df -h`): the OCR image needs about 3 GB. Merge to `main` at a quiet hour: the first build of the `ocr` service takes a few minutes of CPU.
3. After the deploy: `docker ps` shows `mad-receipts-ocr` as healthy. Upload one OR on a test car (`ZZT…`), check that **Check now** shows the details read, confirm it.
4. The accuracy gate (`ocr/README.md`): about 30 real OR and CR photos with their true values; tune the photo-check limits and the label words; delete the photos.
5. Tell the staff: say what each paper is at upload; check the OR and CR details against the paper; photos from DocsBot wait for a type.
6. A month later, if all is well: remove the AI document reader code (`src/lib/docs/reader.ts`, the scanner routines, `bot-scan.ts`) and its settings (`DOCS_READER`, `GROKBOT_SCAN_*`).

## No AI, and three modules switched off (2 Dec 2026)

Nothing in MAD calls an AI service any more: the car papers are read by OCR (above) and Add a car's photo scan uses the same OCR reader.
The voice receipt, Repairs (with its Telegram bot) and the sold-sheet bot are switched off; each comes back with one setting (`.env.example`, end).

1. After the deploy, on the server: `bash /opt/mad-receipts/deploy/trim-env.sh --dry-run` lists the settings it would drop (names only, never values).
2. `bash /opt/mad-receipts/deploy/trim-env.sh` saves `.env.backup-<date-time>` (only root can read it), then removes the AI and switched-off settings
   (GROQ_, XAI_, DOCS_READER, GROKBOT_, ANTHROPIC_API_KEY, REPAIRS_, ELEVENLABS_). Every other line stays as it was.
3. Restart this project: `cd /opt/mad-receipts && docker compose up -d`.
4. Keep the backup: it holds the keys to bring a module back. To undo everything: `cp .env.backup-<date-time> .env` and restart.
5. Staff keep the SOLD INFORMATION sheet by hand again; MAD still copies it every few minutes and shows each car's row.

