# DocsBot upload API

A token-protected route so the DocsBot can add IN document photos for a plate the same way a staff member does on Add Documents (`/documents/add`). This change is not deployed. The owner applies the database migration and sets the token.

## Summary

`POST /api/bot/docs/add` accepts `multipart/form-data`: the plate, the car's details when the plate is new, and one or more JPEG, PNG, or WebP photos.

It does the staff sequence with the existing functions:

1. If the plate is not already a car in MAD, `addUnit` inserts the `docs_units` row (`source = 'app'`, `last_change_source = 'add'`, `stock_state = 'Onhand'`, then `in_stock` and the next `stock_order`). The database trigger writes the history row. `carAdded` queues the "new car" notice.
2. `ensureCarFolder` finds the Drive folder or makes one under Available Units, and writes `unit_folders`.
3. `uploadPhoto` files each photo (`source = 'upload'`, `stage = 'in'`, `read_status = 'pending'` when the grokbot is the reader) and writes the `docs.upload` audit row.
4. The same finish as `finishAddAction`: clear `scan_notified_at`, then either `startBotScan` (a `docs_scan` job, bot `scan`) or `afterReading` when the picture API is the reader.

A plate that is already in MAD only receives photos. Saved car fields are not written again.

Auth is `Authorization: Bearer <DOCSBOT_API_TOKEN>`, compared in constant time. If that variable is missing or blank, the route answers 503 and writes nothing. The login session is not used for this one path. Every other `/api` route is unchanged.

Actions are attributed to a switched-off profile named **DocsBot** (`00000000-0000-4000-8000-00000000d0c5`). Those columns are user ids, so a bare name cannot be stored. See [Actor](#actor).

## Files changed and added

### Added

| File | What and why |
|---|---|
| `src/app/api/bot/docs/add/route.ts` | The HTTP entry. It only calls `handleBotAdd`. |
| `src/lib/docs/bot-add.ts` | Token check, input checks, and the sequence above. The staff page does not import it. |
| `supabase/migrations/20261130000082_docsbot_actor.sql` | Inserts the DocsBot auth user and profile so the foreign keys accept the actor id. The owner applies this. It is not applied to the live database by this change. |
| `tests/docsbot-add.test.ts` | Token, session exemption, photo rules, new-car checks, create vs existing plate, partial upload. |
| `tests/db/docsbot-actor.test.ts` | The migration produces a disabled profile named DocsBot, and that id can be `created_by`, `uploaded_by`, and an audit `actor_id`. |
| `Docs/DOCSBOT_UPLOAD_API.md` | This report. |

### Changed

| File | What and why |
|---|---|
| `src/proxy.ts` | Adds the exact path `/api/bot/docs/add` to the list of routes that authenticate themselves. Exports `sessionNotRequired` so a test can lock that list. |
| `src/lib/docs/service.ts` | Moves the "folder link is stale" test into `staleFolderError` (the same regular expression). `uploadPhoto` now also returns `driveFileId`, which is the Drive id it already saved. |
| `src/app/api/docs/add/route.ts` | Calls `staleFolderError` instead of inlining the same expression. No other change. |
| `src/lib/docs/bot-scan.ts` | `startBotScan` also returns `jobId` (or null when it did not start a job). Callers that only read `started` and `message` are unchanged. |
| `src/lib/docsbible/add-unit.ts` | `checkNewUnit` takes an optional required-field list. The default is still the form's list (brand, make, year, color). |
| `src/lib/docsbible/add-unit-server.ts` | `addUnit` passes that list through. The default is the form's list. The page still calls it with four arguments. |
| `.env.example` | `DOCSBOT_API_TOKEN=` with a comment. Empty means the route stays off. |

Not changed: `src/app/(app)/documents/add/add-flow.tsx`, the upload queue, `finishAddAction`, and the staff route's checks (login, documents module, one file, 6 MB, JPEG/PNG/WebP, `deferRead` when `DOCS_READER=grokbot`).

## How Add Documents works today

The page is `src/app/(app)/documents/add/add-flow.tsx`.

**Look up the plate.** As it is typed, the page calls `previewAddAction` and `unitStatusAction` (`src/app/(app)/documents/actions.ts`). Those call `previewCarFolder` and `unitStatus`. Nothing is written.

**Save a new car.** `addUnitAction` requires the documents module, checks the payload with zod, then `addUnit(plate, details, user.id, secondArrival)` in `src/lib/docsbible/add-unit-server.ts`.

`addUnit`:

- Normalizes the plate with `plateKey` (uppercase, letters and digits only). Fewer than 5 characters is refused.
- `checkNewUnit` (`src/lib/docsbible/add-unit.ts`) requires brand (`make`), make (`model_variant`), year (`year_model`), and color. The year is stored as two digits (`2019` and `19` both become `19`). Transmission, fuel, body type, and mileage are checked when present and may be empty. Category defaults to `NORMAL`. Arrival date defaults to today in Manila.
- If `docs_units_current` already has this plate and this is not "arrived again", it returns without inserting. "Arrived again" is the page's explicit second-arrival button. That path keeps the earlier row and opens a duplicate-plate review item. DocsBot never uses it.
- Inserts `docs_units` with `source: 'app'`, `last_change_source: 'add'`, `created_by` / `updated_by` set to the person's id, `stock_state: 'Onhand'`, plus the checked columns and `arrival_raw`.
- Then sets `in_stock` on the new row (and clears it on an older row of the same plate) and sets `stock_order` to one more than the current maximum.

The trigger in `supabase/migrations/20261117000030_docs_register.sql` inserts `docs_unit_history` with `field = '(created)'`, `source = last_change_source` (`add`), and `actor = created_by`. There is no history field literally named `add`. The source of that row is `add`.

`classification` is not set by `addUnit`. The column defaults to `Not classified (legacy)`. The page chooses the case later (`setCaseAction`).

On success, `addUnitAction` revalidates `/documents` and, via `after()`, calls `carAdded` (`src/lib/notify/events.ts`), which writes a `car_added` notice: "New car added by {profile name}".

**Upload each photo.** The browser runs `prepareImage` (`src/app/(app)/documents/upload-photos.ts`): HEIC becomes JPEG, then the photo is compressed (longest side 2400, about 3 MB). It POSTs one photo at a time to `/api/docs/add` with `plate`, `file`, and `label` `doc1`, `doc2`, … A counter in the page starts at 0 on each load. It does not look at files already in the folder.

`src/app/api/docs/add/route.ts`:

- Requires a logged-in user with the documents module.
- JPEG, PNG, or WebP, at most 6 MB (`MAX_BYTES`).
- `ensureCarFolder(plate, deps, unitForFolder)` with `deps.after` set to `undefined`, so one photo does not send the "scan finished" notice.
- `uploadPhoto({ area: 'in', actor: user.id, deferRead: readerMode() === 'grokbot', label })`.
- If Drive says the saved folder is gone (`not inside`, `not found`, `not allowed`, `permission`, `access`), it clears the `unit_folders` link and tries once more. That test is now `staleFolderError`. The expression is the same.

`ensureCarFolder` (`src/lib/docs/service.ts`):

- Plate must match `^[A-Z0-9]{5,8}$`.
- Uses a linked `unit_folders` row, or one Drive folder found by plate, or creates a folder in Available.
- The name comes from `folderNameFor` and `unitForFolder` (`src/lib/docsbible/unit-lookup.ts`): the inventory sheet first, otherwise the Docs Bible row (`make` + `model_variant`, `year_model`). Shape: `19 Toyota Vios 1.3 E (NKF4771)`. With no make known: `(NKF4771)`.
- Upserts `unit_folders` with `match_status: 'linked'`, `location` from the folder (`available` for a new one), `folder_id`, `folder_url`. `case_type` stays null and `case_source` stays `auto` until someone chooses a case.

`uploadPhoto`:

- Name: `{UTC yyyyMMddHHmmss}_{label}.jpg` from `toISOString()`, so the stamp is UTC, including for staff uploads. The extension is `.jpg` even when the bytes are PNG or WebP. `mime_type` keeps the real type.
- Inserts `folder_files`: `source: 'upload'`, `stage: 'in'`, `uploaded_by: actor`, `drive_file_id`, `read_status: 'pending'` when `deferRead` is set.
- Writes `audit_logs`: `action: 'docs.upload'`, `actor_id: actor`, `after.plate`, `after.file`, `after.area: 'in'`.
- With the grokbot reader, it does not read the photo itself.

**Finish the batch.** `finishAddAction` clears `unit_workflow.scan_notified_at` for the plate. If `DOCS_READER` is `grokbot`, `scheduleScan(plate, 0)` calls `startBotScan`, which enqueues one `docs_scan` job (`bot = 'scan'`) for up to 6 waiting IN photos (`SCAN_BATCH` in `src/lib/docs/bot-scan.ts`). The answer comes back to `/api/grokbot/callback`, and `applyScanAnswer` starts the next batch if photos remain. Otherwise `afterReading` runs (the picture API already read each photo during upload). `grokbot_jobs.created_by` is left null.

The session gate is `src/proxy.ts` (Next.js proxy, the file that used to be called middleware). A request with no session to `/api/*` gets `401` `{"error":"Not logged in"}` unless the path is in `CRON_PATHS` or under `/api/docs/scan-file/`.

## How the new route reuses that

`handleBotAdd` does not reimplement Drive, the register insert, or the scan queue.

| Staff step | DocsBot call |
|---|---|
| `addUnitAction` → `addUnit(..., user.id, false)` | `addUnit(..., DOCSBOT_ACTOR_ID, false, BOT_REQUIRED)` only when `unitStatus` says the plate is not in MAD |
| `carAdded(plate, name, user.id)` | `carAdded(plate, name, DOCSBOT_ACTOR_ID)` via `after()`, same as the action |
| `POST /api/docs/add` per photo | `ensureCarFolder` + `uploadPhoto` with the same options: `area: 'in'`, `deferRead` when the reader is the grokbot, `after: undefined`, one stale-folder retry |
| `setCaseAction` (only if `case_type` was sent, and only for a car this request created) | `setCase` and, when no classification was sent, `setRegisterClassification` |
| `finishAddAction` | clear `scan_notified_at`, then `startBotScan` (awaited, so the response can include `jobId`) or `afterReading` |

`BOT_REQUIRED` is brand, make, year, and transmission. Color is optional for the bot. The staff form is unchanged and still requires color. `checkNewUnit` and `addUnit` take that list as a last argument that defaults to the form's list. `addUnitAction` still calls `addUnit` with four arguments.

Doc numbers: `nextDocNo` reads filenames already on the plate and continues `_docN`. The first photo of an empty folder is `doc1`, which matches a fresh page. A later request for the same plate continues (`_doc4.jpg` already there means the next file is `doc5`). The page's counter does not do that; it restarts when the page is opened. The bot requirement is to continue, so this route does.

## Refactors, and why the page behaves the same

- **Required fields.** `checkNewUnit(input, today)` still uses `REQUIRED_DETAILS` (brand, make, year, color). `tests/docsbible-add-unit.test.ts` still covers that. The bot passes a different list only from `addDocumentsForBot`.
- **Stale folder.** `staleFolderError` is the same expression the staff route used. The retry (clear the link, `ensureCarFolder` again, upload once more) is copied into `uploadStaffPhoto` and left in the staff route. The staff route was not restructured.
- **`driveFileId`.** `uploadPhoto` already had the Drive id. The return value now includes it. `POST /api/docs/add` still returns `{ result, folder }`. The page reads `result.types`, `result.flags`, and `result.readStatus` only (`add-flow.tsx`). An extra field on `result` does not change what the page does.
- **`jobId`.** `startBotScan` returns it in addition to `started`, `sent`, and `message`. `scanStageAction` and the queue still look at `started` and `message`. The staff finish still uses `scheduleScan`, which ignores the return value. DocsBot awaits `startBotScan` so the HTTP response can carry the id. That is the same function `scheduleScan(..., 0)` runs. There is one call, after every photo in the request is in, so the debounce the page uses (photos arrive as separate requests) is not needed.
- **`add-flow.tsx` is not in the diff.**

## Auth

`docsBotAuth` in `src/lib/docs/bot-add.ts`:

- `DOCSBOT_API_TOKEN` missing or blank (including whitespace only) → `"disabled"` → **503** `{"ok":false,"error":"DocsBot upload is not set up on this server."}` No database or Drive work.
- Header must be `Authorization: Bearer <token>`. The token is the first run of non-space characters after `Bearer`. `Bearer` is case-insensitive.
- Both the presented value and the secret are SHA-256 hashed, then compared with `timingSafeEqual`, so a wrong length does not skip the compare.
- Missing header and wrong token both return **401** `{"ok":false,"error":"The DocsBot token was missing or wrong."}`

`src/proxy.ts` lists `/api/bot/docs/add` next to the other self-authenticated routes (`/api/grokbot/callback`, `/api/repairs`, the cron paths, and so on). The match is exact. `/api/bot/docs/add/extra` still requires a session. `/api/docs/add` still requires a session. No other auth check was removed or widened.

The route does not call `getCurrentUser`. A logged-in browser session is not enough, and is not required.

## Actor

`uploaded_by`, `audit_logs.actor_id`, `docs_units.created_by` / `updated_by`, and `docs_unit_history.actor` are `uuid` references to `profiles(id)`, and `profiles.id` references `auth.users`. The string `DocsBot` cannot be stored in those columns. A null actor shows as "The system" or "Someone", not as DocsBot.

The actor is a real switched-off profile:

- Id: `00000000-0000-4000-8000-00000000d0c5` (`DOCSBOT_ACTOR_ID`).
- Name: `DocsBot` (`profiles.full_name`). The car page (`uploadedBy`), the activity list (`loadCarActivity`), and `nameOf` all read that column, so they show DocsBot without a special case in the UI.
- Role: `sales`, because `profiles.role` must be one of the real roles. The account is not used as a person.
- `profiles.disabled = true`, so `getCurrentUser` treats it as signed out.
- On the live database, `auth.users.banned_until` is `2099-01-01`, so the Users page shows it as disabled. The test database's stub `auth.users` has no `banned_until` column; the migration skips that update there.
- `encrypted_password` is `!`, which is not a bcrypt hash, so password login does not succeed.
- Email: `docsbot@users.mad.invalid` (not a mailbox).

`carAdded` is called with this id. The notice text is "New car added by DocsBot" once the profile exists. `except` is that id, so DocsBot is not a recipient (it has no Telegram link anyway).

`grokbot_jobs.created_by` stays null. That is what `finishAddAction` does today: `startBotScan` does not set `createdBy`. The scan job is still `action = 'docs_scan'`, `bot = 'scan'`.

Do not enable this user, do not set a password on it, and do not delete it. After it has cars in its name, delete is refused because of that history. Enabling it and then setting a password would make a Sales login. Leave it disabled.

The migration builds the `auth.users` insert from columns that exist, so the small `auth.users` in the database tests and the full Supabase table can both take the row. It was run by `tests/db/docsbot-actor.test.ts` (every migration, including this one, on PGlite). Migration `20261130000082_docsbot_actor.sql` is the one that creates the profile (081 is the price-list copy).

## Duplicate plate

The plate is normalized with `plateKey` / `normalizePlate`: uppercase, spaces and punctuation removed. `NKF 4771` and `nkf4771` are `NKF4771`.

`unitStatus` reads `docs_units_current` (latest non-archived row). If that row exists:

- `created` is false.
- `addUnit` is not called.
- `make`, `year_model`, `classification`, `case_type`, and the other core car fields in the request are ignored, even if they are invalid (`fuel=steam` does not fail the request). About the car fields that are sent are saved (see below).
- Photos are added to the existing folder (Available or Sold, whichever `ensureCarFolder` already uses — the page does the same).
- The next `_docN` continues from filenames already recorded for the plate.

If it does not exist, the new-car fields are required and `addUnit` is called with `secondArrival = false`. A second arrival is never created by this route.

If two requests race and the second `addUnit` reports that the plate now exists, the route treats it as an existing plate and still uploads the photos. It does not update fields.

## Request and response

`POST https://mad.dryveph.io/api/bot/docs/add`

`Content-Type: multipart/form-data`

| Field | Required | Notes |
|---|---|---|
| `plate` | always | 5–8 letters and digits after removing spaces. Example: `NKF 4771`. |
| `year_model` | new plate | `2019` or `19`. Stored as `19`. |
| `make` | new plate | Brand. Stored in capitals. |
| `model_variant` | new plate | The model line (the form's "Make"). Stored in capitals. |
| `trans` | new plate | `AT`, `MT`, `CVT`. `automatic` / `auto` / `manual` are accepted and stored as `AT` or `MT`. |
| `fuel` | no | `GAS`, `DIESEL`, `GAS - HYBRID`, `ELECTRIC`, `PH EV`, plus the usual synonyms (`gasoline`, `hybrid`, …). |
| `color` | no | Capitals. The staff form requires it; this route does not. |
| `mileage` | no | Same rules as the form (`45000`, `45,000`, `45k` → `45,000 KM`). |
| `body_type` | no | `SUV`, `SEDAN`, `MPV`, `HATCHBACK`, `PICK-UP`, `VAN`. |
| `category` | no | Capitals. Default `NORMAL` when omitted. |
| `classification` | no | `Clean`, `Repo (bank)`, or `Encumbered (Indiv)`. Applied only when this request creates the car. |
| `case_type` | no | `clean`, `encumbered`, `encumbered_bank`, `encumbered_financing`, `repo_bank`, `company`. Applied only when this request creates the car, after the folder exists. |
| `arrival_date` | no | Default is today in Manila. `2026-11-30` or `11/30/2026`. |
| `file` | at least one | Repeat the part for each photo. `files` is also accepted. JPEG, PNG, WebP or HEIC/HEIF (iPhone), whatever the part's label says. |
| About the car | no | Optional. See [About the car](#about-the-car). A blank or missing part is left as it is. |

**Photos are turned into the page's JPEG on the server** (`src/lib/docs/photo-convert.ts`): the type is read from the bytes (a bot often sends a photo as `application/octet-stream`); HEIC is decoded with `heic-decode` (libheif); every photo is turned upright, brought down to at most 2400 px on its longest side and saved as a JPEG at quality 82, which is what the page's browser step makes (about 1 MB each). All photos of a request are checked and converted before anything is saved, so a photo that cannot be opened stops the request with nothing written (415).

**Sizes.** At most **20** photos in one request, each at most **30 MB** as sent (a full-size phone photo or HEIC), and at most **95 MB** for the whole request (Cloudflare refuses bodies over 100 MB). The route is left out of the session proxy (`src/proxy.ts`, the matcher skips `api/bot/`), because Next's proxy cuts any request body over 10 MB; the route checks its own token. At most **2** requests are handled at the same time; a third gets **429** with `Retry-After: 30`. Send big batches as a few requests for the same plate: the doc numbers continue.

New car:

```bash
curl -sS -X POST https://mad.dryveph.io/api/bot/docs/add \
  -H "Authorization: Bearer YOUR_DOCSBOT_API_TOKEN" \
  -F "plate=NKF 4771" \
  -F "year_model=2019" \
  -F "make=Toyota" \
  -F "model_variant=Vios 1.3 E" \
  -F "trans=AT" \
  -F "color=White" \
  -F "fuel=GAS" \
  -F "file=@cr.jpg;type=image/jpeg" \
  -F "file=@or.png;type=image/png"
```

Plate already in MAD (details are ignored):

```bash
curl -sS -X POST https://mad.dryveph.io/api/bot/docs/add \
  -H "Authorization: Bearer YOUR_DOCSBOT_API_TOKEN" \
  -F "plate=NKF4771" \
  -F "file=@deed.jpg;type=image/jpeg"
```

Success, **200**:

```json
{
  "ok": true,
  "plate": "NKF4771",
  "created": true,
  "unit_url": "https://mad.dryveph.io/documents/NKF4771",
  "folder_url": "https://drive.google.com/drive/folders/…",
  "files": [
    { "name": "20261130054900_doc1.jpg", "drive_file_id": "…" }
  ],
  "scan_job_id": "docs_scan-…",
  "details_saved": ["spare_key", "battery_when"]
}
```

`unit_url` uses `APP_URL`, else `APP_BASE_URL`, else `https://mad.dryveph.io`, then `/documents/{PLATE}` with the normalized plate (no spaces). `created` is false when the plate was already in MAD. `scan_job_id` is null when no job was started (reader is not the grokbot, the grokbot is not configured, a scan is already running, or nothing was left pending). `name` is the Drive filename, not the bot's original filename. `details_saved` is the About the car fields this request wrote, in form order, or `[]` when none were sent.

## About the car

The car page's **About the car** card (`src/app/(app)/documents/[plate]/about-card.tsx`) is saved by **Save the details**, which calls `saveDetailsAction` → `saveDetails` (`src/lib/docs/workflow.ts`). That writes the car's own columns (`columnsFromDetails` in `src/lib/docs/details-record.ts`), maps the spare key to `W/SPAREKEY` or `W/O SPAREKEY` when the answer changed, sets `last_change_source` to `about` and `updated_by` to the person, and writes one `docs.upload`-style audit row `docs.save_details`. The history trigger records only the columns that actually changed.

DocsBot calls that same `saveDetails`, with the DocsBot actor, after the car row exists and before the photos are filed. The page is unchanged: it still sends the whole form.

`saveDetails` writes every box, and an empty answer clears it. A part the bot does not send is therefore filled from the row first (`loadAbout` → `mergeAbout`) and passed back in, so it is not cleared. A blank multipart part is treated as not sent.

Yes/no selects store `yes` or `no`. `yes`/`y` and `no`/`n` are accepted in any case. Anything else, including "not answered", is **400** and names the field. Leaving the part out leaves the stored answer (the form's "Not answered" is the empty value; the bot does not send it in order to clear).

Electric car? stores `ev`, `phev`, or null. The form's labels are No, EV and PH EV. Accepted: `No`, `EV`, `PH EV`, and the stored values `ev` and `phev` (any case, spaces collapsed). `No` is an explicit write: the four charger boxes are cleared, which is what the form does when Electric car? is set to No and saved. The charger boxes are refused with **400** unless the car is, or this request makes it, an EV or PH EV.

Setting Electric to No, or a charger on a car that is not electric, is checked before any insert or upload.

| API field | Form label | Accepted | Stored |
|---|---|---|---|
| `spare_key` | Spare key | `yes`, `y`, `no`, `n` | `W/SPAREKEY` or `W/O SPAREKEY` on `spare_key`, only when the answer changed (same as the form) |
| `casa_maintained` | Maintained at the casa (dealer) | `yes`, `y`, `no`, `n` | `yes` or `no` |
| `casa_when` | Casa maintenance: when | text, 60 characters (shown on the form when casa is yes) | text, or null if later cleared by a full form save |
| `casa_where` | Casa maintenance: where | text, 100 characters | text |
| `battery_when` | Battery: when it was changed | text, 60 characters, e.g. `June 2026` | text |
| `bought_from` | Dealership the car was bought from | text, 120 characters | text |
| `owner_no` | Which owner is this? | whole number 1–30 (`1` is the first owner) | smallint |
| `ev_type` | Electric car? | `No`, `EV`, `PH EV` (also `ev`, `phev`) | `ev`, `phev`, or null for No |
| `wall_charger` | Wall charger | `yes`, `y`, `no`, `n` | `yes` or `no`, only when the car is EV or PH EV |
| `portable_charger` | Portable charger | `yes`, `y`, `no`, `n` | `yes` or `no`, only when the car is EV or PH EV |
| `key_card` | Key card | `yes`, `y`, `no`, `n` | `yes` or `no`, only when the car is EV or PH EV |
| `charging_card` | Charging card | `yes`, `y`, `no`, `n` | `yes` or `no`, only when the car is EV or PH EV |
| `note` | Note | text, 300 characters | `condition_note` |

A new plate and an existing plate both take these fields. Core car fields (`make`, `year_model`, `trans`, and the rest of Add a car) are still written only when the plate is new, and are still ignored when it already exists.

```bash
curl -sS -X POST https://mad.dryveph.io/api/bot/docs/add \
  -H "Authorization: Bearer YOUR_DOCSBOT_API_TOKEN" \
  -F "plate=NKF4771" \
  -F "spare_key=yes" \
  -F "battery_when=June 2026" \
  -F "owner_no=1" \
  -F "ev_type=PH EV" \
  -F "wall_charger=yes" \
  -F "file=@cr.jpg;type=image/jpeg"
```

`details_saved` on that response is `["spare_key","battery_when","owner_no","ev_type","wall_charger"]`. A bad `spare_key` returns 400 `{"ok":false,"error":"spare_key must be yes or no.","fields":{"spare_key":"spare_key must be yes or no."}}` and writes nothing.

What was checked in the database against the request's notes:

- The history row's **source** is `add`. Its **field** is `(created)`, written by the trigger, not by this route.
- `classification` is the default `Not classified (legacy)` unless this request sends `classification` or a `case_type` (which sets the register classification the same way the case button does: company → Clean, encumbered / encumbered_bank / encumbered_financing → Encumbered (Indiv), repo_bank → Repo (bank), clean → Clean).
- `case_type` on `unit_folders` stays null unless this request sends `case_type`. Then `case_source` becomes `manual`, same as `setCase`.
- `in_stock` and `stock_order` are set by `addUnit` after the insert, same as the page.
- The folder is under Available only when `ensureCarFolder` creates it. An existing Sold folder stays Sold.

If `classification` and `case_type` are both sent, both are stored and the case does not overwrite the classification. If they disagree, they stay in disagreement. Omit one of them if they should match.

## Scan finished notice

When the scan of a car DocsBot uploaded is **finished** (no IN photo waiting and no `docs_scan` job queued or sent for that plate), MAD posts one
JSON notice to DocsBot, so it can tell the Buying New Arrivals group to review. It is per **car**, not per job: the scanner reads 6 photos a job, so an
upload of 8 photos is 2 jobs and the upload's `scan_job_id` is only the first; the notice comes once, after the last.

Settings (server only, `/opt/mad-receipts/.env`; both empty = no notice, no error):

```bash
DOCSBOT_NOTIFY_URL=      # DocsBot's webhook
DOCSBOT_NOTIFY_SECRET=   # sent as Authorization: Bearer <secret>
```

`POST <DOCSBOT_NOTIFY_URL>`, `Content-Type: application/json`, `Authorization: Bearer <DOCSBOT_NOTIFY_SECRET>`, 10-second timeout, body under 8 KB:

```json
{
  "event": "docs_scan_finished", "version": 1,
  "plate": "ZZT0002", "car_name": "20 Toyota Vios 1.3 E MT (ZZT0002)", "unit_url": "https://mad.dryveph.io/documents/ZZT0002", "stage": "in",
  "photos_total": 8, "photos_read": 7, "photos_failed": 1, "files_to_check": 2, "lookalikes": 0,
  "papers_missing": ["Deed of Sale", "Seller ID"], "papers_found": ["OR", "CR"],
  "scan_job_ids": ["docs_scan-f27840542b", "docs_scan-0a1b2c3d4e"], "finished_at": "2026-11-30T08:00:00.000Z"
}
```

Counts and paper names only: no photo links, no names of people, no ID or document numbers. `car_name` is the Drive folder's name.
`photos_failed == photos_total` means the scan failed (DocsBot says to open the unit and press Scan again).

When it fires: DocsBot's upload marks the car's notice due (`unit_workflow.docsbot_notice_due_at`, migration 86; the row is created for a new car).
After each IN scan batch is applied (all read, all failed, or the job given up after 15 minutes without an answer), MAD checks the car; while another
batch is queued or running it waits. The check claims the notice before posting (`docsbot_notice_attempts`), so two callers never both send.
A 2xx answer clears the due mark (`docsbot_notice_sent_at` is set). Anything else keeps it due with a short error (the HTTP status, never the address
or the secret); the 5-minute sync (`/api/sync/run`, part "docsbot notices") tries again, 20 cars a run, and gives up after **6** tries (the Super
Admin gets one "something is broken" alert). The existing scan messages (the webapp's group message and the personal ones) are unchanged.
Staff uploads on Add Documents never make a notice due. Code: `src/lib/docs/docsbot-notice.ts`.

## Scan status (read only)

`GET /api/bot/docs/status?plate=ZZT0002` or `?scan_job_id=docs_scan-f27840542b` (the job's car), with the same `Authorization: Bearer <DOCSBOT_API_TOKEN>`
as the upload: 503 when the token is not set, 401 when wrong, 400 for a bad plate or job id, 404 when the car has no folder or the job is unknown,
429 after 30 requests a minute. `Cache-Control: no-store`. Code: `src/lib/docs/bot-status.ts`.

```json
{ "ok": true, "plate": "ZZT0002", "unit_url": "https://mad.dryveph.io/documents/ZZT0002",
  "finished": true, "photos_total": 8, "photos_pending": 0, "photos_read": 8, "photos_failed": 0,
  "files_to_check": 1, "lookalikes": 0, "papers_missing": ["Deed of Sale"],
  "jobs": [{ "id": "docs_scan-f27840542b", "status": "done", "created_at": "…", "completed_at": "…" }],
  "scan_notified_at": "…", "docsbot_notice_sent_at": "…", "approved": false }
```

`finished` = no IN photo waiting and no `docs_scan` job queued or sent for the car.

## Error codes

The body is always JSON `{ "ok": false, "error": "…" }`. Validation of car fields adds `fields` (`{ "trans": "Type the transmission." }`). A failure after the car or some photos were saved also includes `plate`, `created`, `unit_url`, `folder_url`, `files` (what did get filed), and `scan_job_id` when those photos were sent to the scanner.

Failures after the request is accepted are **422**, not 5xx. The staff upload does the same: Cloudflare replaces a 5xx body with its own page.

| Status | When |
|---|---|
| 503 | `DOCSBOT_API_TOKEN` is not set. Nothing is written. |
| 401 | Bearer token missing or wrong. Nothing is written. |
| 400 | Not multipart; plate missing or not 5–8 letters/digits; a field over its length cap; no photo; more than 20 photos; empty photo; new plate missing brand, model, year, or transmission; bad fuel, body, mileage, date, classification, or case. `fields` is set when a named detail is wrong. Nothing is written. |
| 413 | A photo is over 30 MB, or the request (or its photos together) is over 95 MB. Nothing is written. |
| 415 | The bytes are not a JPEG, PNG, WebP or HEIC photo, or the photo could not be opened. Nothing is written. |
| 429 | Two DocsBot requests are already running on this server. Try again after `Retry-After` seconds. Nothing is written. |
| 422 | Drive, the database, or `addUnit` failed. If the car was created or some photos were filed, the body says so. Send the remaining photos in a new request for the same plate. Do not send the car fields again; they will be ignored. |

`addUnit` messages are passed through (for example a database error on insert).

## Environment

In `.env` on the server (`/opt/mad-receipts/.env` only — not another project's env):

```bash
# openssl rand -hex 32
DOCSBOT_API_TOKEN=paste-the-secret-here
```

Also keep `DOCS_READER=grokbot` if the scan should go to the scanner bot (that is already how production reads photos). `APP_BASE_URL=https://mad.dryveph.io` is already what the callback uses; `unit_url` uses it too.

The token is a secret. It is not a user password and it is not `CRON_SECRET` or `REPAIRS_BOT_TOKEN`.

After editing that file, restart **only** this app so it reads the new variable:

```bash
cd /opt/mad-receipts && docker compose up -d
```

Do not run `docker compose` in another project folder, and do not run `docker system prune` or a server-wide restart. A code deploy (`deploy/update.sh`, which GitHub Actions runs on a push to `main`) also recreates the container and will pick up the variable if it is already in `.env`.

Until the variable is set, the route returns 503.

## Deploy steps

This pull request must not be merged as part of the implementation, and nothing here deploys the app. Pull requests run CI and do not deploy. A push to `main` that passes CI does deploy (`deploy/update.sh` for `mad-receipts` only).

Do this in order, after review:

1. **Apply the migration** `supabase/migrations/20261130000082_docsbot_actor.sql` to the live Supabase database (the owner applies migrations; this change does not). Confirm a profile named DocsBot exists and is disabled. If the insert into `auth.users` fails because the live table has a required column this script does not set, stop and adjust the migration. The script only writes columns that exist, and it is one transaction.
2. **Set `DOCSBOT_API_TOKEN`** in `/opt/mad-receipts/.env` as above.
3. **Merge to `main`** when the review is done. CI deploys this project. If the token was added after the container was already recreated, run `docker compose up -d` in `/opt/mad-receipts` so the process sees it.

If the code goes live before the migration, a valid token still fails at the foreign key (`created_by` / `uploaded_by`) with a 422, and no photo is kept. If the code goes live before the token is set, the route returns 503.

## Test steps

Already run on this branch: `npm test` (883 tests, including `tests/docsbot-add.test.ts` and `tests/db/docsbot-actor.test.ts`), `npx tsc --noEmit` after `npx next typegen`, and `npm run lint`.

Against a local app (not production), with `DOCSBOT_API_TOKEN` set and Drive either the Apps Script bridge or the development stand-in (`DOCS_MOCK=1` in non-production):

1. No header, and a wrong bearer: 401, and no new `docs_units` row.
2. Unset the token and restart: 503.
3. New plate plus two small JPEGs and the required fields: `created: true`, a `docs_units` row with `source = app` and `last_change_source = add`, a history row `(created)` / `add` whose actor is the DocsBot id, a folder under Available named from the year and the car, `folder_files` rows `…_doc1.jpg` and `…_doc2.jpg` with `source = upload`, `stage = in`, `uploaded_by` the DocsBot id, `read_status = pending` when `DOCS_READER=grokbot`, an audit row `docs.upload`, a `car_added` outbox line that says DocsBot, and a `grokbot_jobs` row `docs_scan` / `scan` whose id is `scan_job_id`.
4. The same plate again with one more photo and different car fields: `created: false`, the car's make and color unchanged, the new file `…_doc3.jpg`.
5. A plate of 3 characters, a text file labeled `image/jpeg`, a 31 MB photo, and a new plate with no `trans`: 400 / 415 / 413, and no row.
6. An iPhone HEIC sent as `application/octet-stream`: filed as `…_docN.jpg`, a JPEG of at most 2400 px.

Do not point the curl examples at production until the migration is applied and the token is set on purpose.

The Add Documents page was not exercised in a browser. Its files were not changed except the staff upload route calling `staleFolderError` and the extra `driveFileId` on the upload result, which the page does not read. There is no new screen.

## Risks and open questions

- **Live `auth.users` insert.** The migration was proven on the test stub, which has fewer columns than Supabase. It sets the columns Supabase usually requires, and only if they exist. A column we did not list, with no default, would fail the migration. Nothing else in that file would be committed. Fix the SQL and apply it again; the insert is skipped when the DocsBot id is already there.
- **DocsBot on the Users page.** `auth.admin.listUsers` will show DocsBot as a disabled Sales account, email `docsbot@users.mad.invalid`. That is visible to whoever can open Users. Hiding it would be a separate change. Do not enable it.
- **Role is `sales` only because a profile must have a role.** Disabled plus banned is what stops a login. Enabling the account and setting a password would create a real Sales user.
- **Folder name.** `unitForFolder` prefers the inventory sheet over the row just saved, same as the page. A sheet row with a different make wins the folder name.
- **Sold folder.** Photos for a plate whose folder is already in Sold go into that folder. The route does not move it back to Available.
- **Case on retry.** `classification` and `case_type` are written only when this request created the car. If the car is created and a later photo fails, a retry sees the plate and will not set the case. Set the case on the car page. If both fields are sent and they disagree, both are kept.
- **Scan batch.** One job includes at most 6 photos. Further pending photos are queued when that job's callback arrives, same as the page. `scan_job_id` is the first job only. If a scan is already running, the new photos stay `pending` and `scan_job_id` is null.
- **Reader.** With `DOCS_READER` not `grokbot`, each photo is read during upload by the picture API and `scan_job_id` is null. Production uses the grokbot.
- **Filename clock.** The stamp is UTC, because `uploadPhoto` uses `toISOString()`. Staff uploads are the same. It is not Manila local time.
- **`.jpg` suffix.** PNG and WebP are stored under a `.jpg` name, with the real `mime_type`. Same as the page.
- **Size and time.** Up to 95 MB per request is held in memory while it is converted (two requests at once at most, in a 1 GB container), and a long Drive sequence may hit Cloudflare's time limit. Send 5–10 photos per request; the doc numbers continue on the next request.
- **No second arrival.** The page can record "this car arrived again". This route will not. Say if DocsBot needs that, and it should be an explicit flag, not the default.
- **Overlapping requests** for a new plate can both pick the same `docN`. The timestamps differ, so the Drive names still differ. The page has the same kind of race across two browsers.
- **The route is on the public internet.** The bearer token is the only gate. Rotate it by changing `/opt/mad-receipts/.env` and recreating only the `mad-receipts` container. Old tokens stop working when the process restarts.
- **About the car.** An omitted part is left as stored. Sending `ev_type=No` clears the four charger answers, because Save the details writes the whole form and a car that is not electric has no charger boxes. A charger sent for a car that is not, and is not made, an EV or PH EV is rejected before any write. Core car fields are still not updated on a plate that already exists.
