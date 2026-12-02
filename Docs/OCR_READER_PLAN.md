# OR/CR live check Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Uploaders say exactly what each paper is; OR and CR photos are read by PaddleOCR and checked by a person before their car details count; no AI reads car documents.

**Architecture:** A small Python OCR service (a second container in `mad-receipts`) returns text lines with boxes. App code (TypeScript) turns the lines into OR/CR values per layout, queues one photo at a time, and opens a check form for the uploader. Confirmed values are compared with Car Inventory (`docs_units`) and fill its empty boxes; differences become warnings Buying and Documentation settle.

**Tech Stack:** Next.js 16 (App Router, server actions), Supabase, TypeScript, Vitest + PGlite, Python 3.12 + PaddleOCR 3.7, Docker Compose.

**Spec:** `Docs/OCR_READER_DESIGN.md` (approved 2026-12-02). Read it with this plan.

## Global Constraints

- Work on a branch (`ocr-orcr-check`). A push or merge to `main` deploys to the live server: never push to `main` without the owner's word.
- Only the `mad-receipts` project. No ssh, no server-wide Docker commands. The migration is a new file in `supabase/migrations/`; the owner applies it.
- Never compare role strings: use `src/lib/roles.ts` (`editsPapers`, `editsTransfer`).
- No real photo, name, address, phone, plate or chassis number is committed. Fixtures are anonymized (Task 4).
- PaddleOCR: `paddlepaddle==3.3.1`, `paddleocr==3.7.0`, `lang="en"`, `use_doc_orientation_classify=True`, `use_doc_unwarping=False`, `use_textline_orientation=True`, `text_det_thresh=0.2`, `text_det_box_thresh=0.4`, `text_det_unclip_ratio=2.0`, default (medium, `PP-OCRv6_medium_det` / `PP-OCRv6_medium_rec`) models, baked into the image.
- OCR container: no published ports, `cpus: 1.0`, `memory: 1.5g`, one photo at a time. App timeout per photo: 5 minutes.
- Photo-check thresholds (from the 2026-12-02 test; tune at the accuracy gate): blur < 120, dark < 70, faded (p99−p1) < 90, glare (share of pixels ≥ 252) > 0.08, shortest side < 900, all on a 1200-px-wide grayscale copy.
- Checks: `NODE_OPTIONS=--max-old-space-size=4096 npx tsc --noEmit`, `npx vitest run <file>`, `npm run lint` last. One heavy job at a time (8 GB Mac).
- Copy: plain words, sentence case, like the rest of the app.

## Review Focus

- **The OCR container is down, slow or unset (`OCR_URL` empty).** The upload still succeeds and the check form opens empty for typing. → Task 8 test `opens the form empty when OCR is unavailable`.
- **A photo picked as CR is really an OR (no CR labels).** The reader must not invent values: layout `unknown`, required boxes empty. → Task 4 test `finds no CR values on an OR`.
- **Two uploads or two app processes reach the same photo at once.** Only one reads it. → Task 8 test `does not read a photo another run already claimed`.
- **Confirm pressed twice, or on a photo someone already checked.** The second is refused, nothing is written twice. → Task 9 test `refuses a second confirm`.
- **A car with no Car Inventory row yet.** Confirm and the comparison skip it without failing. → Task 9 test `confirms when the car has no record` and Task 10 test `compares nothing without a record`.

---

### Task 1: Database: the check columns

**Files:**
- Create: `supabase/migrations/20261203000097_orcr_check.sql`
- Modify: `src/lib/supabase/database.types.ts` (the `folder_files` Row / Insert / Update)
- Test: `tests/db/orcr-check.test.ts`

**Interfaces:**
- Produces: `folder_files.read_status` also allows `'reading'` (claimed by the OCR queue) and `'to_check'` (read, waiting for a person); new nullable columns `read_by text check (read_by in ('ocr','ai','person'))`, `checked_by uuid`, `checked_at timestamptz`, `copy_chosen text check (copy_chosen in ('original','photocopy'))`, `photo_note text`.

- [ ] **Step 1: Create the branch**

Run: `git switch -c ocr-orcr-check`

- [ ] **Step 2: Write the failing test**

`tests/db/orcr-check.test.ts`, using `createDb` from `./harness` and inserting a minimal `folder_files` row (look at `tests/db/documentation.test.ts` for the required columns):
- `accepts the new read states`: `read_status` `'reading'` and `'to_check'` insert without error.
- `refuses an unknown read state`: `'bogus'` throws.
- `keeps the tick and who checked`: insert with `copy_chosen: 'original'`, `read_by: 'person'`, `checked_at: now()`, `photo_note: 'faded paper'` and read them back.
- `refuses a wrong tick`: `copy_chosen: 'xerox'` throws.

- [ ] **Step 3: Run it to see it fail**

Run: `npx vitest run tests/db/orcr-check.test.ts`
Expected: FAIL on the `'reading'` insert (check constraint).

- [ ] **Step 4: Write the migration**

Drop `folder_files_read_status_check` (`if exists`) and add it back with `('pending','reading','to_check','done','failed','unreadable')`; add the five columns. Header comment in the repo's style: what it is for, in plain words. Update the `folder_files` types in `database.types.ts` by hand.

- [ ] **Step 5: Run it to see it pass**

Run: `npx vitest run tests/db/orcr-check.test.ts tests/db/column-guard.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add supabase/migrations/20261203000097_orcr_check.sql src/lib/supabase/database.types.ts tests/db/orcr-check.test.ts
git commit -m "OR/CR check: read states and the check columns on folder_files (migration 97)"
```

---

### Task 2: The OCR container

**Files:**
- Create: `ocr/server.py`, `ocr/test_server.py`, `ocr/requirements.txt`, `ocr/Dockerfile`, `ocr/tools/try_photos.py` (the 2026-12-02 test script, copied from the scratch folder `ocr-test/ocr_test.py` if it still exists, else rewritten from the design), `ocr/README.md` (how to run it and the accuracy gate, short)
- Modify: `compose.yaml`, `.env.example` (`OCR_URL=` with a one-line comment), `.dockerignore` if the app image would copy `ocr/`

**Interfaces:**
- Produces: `GET /health` → `200 {"ok": true}` once the models are loaded. `POST /read` with the image bytes as the body (`Content-Type: image/jpeg|image/png|image/webp`) → `200 {"lines": [{"text": str, "score": float, "box": [x0, y0, x1, y1]}]}` (pixels, floats); `400 {"error": ...}` for an empty or unreadable image; at most 8 MB.
- `to_lines(result) -> list[dict]` in `server.py`: turns one PaddleOCR result (`rec_texts`, `rec_scores`, `rec_polys`) into the list above. Boxes as `float` (the polys come as int16: squaring them overflowed in the test).

- [ ] **Step 1: Write the failing test**

`ocr/test_server.py` (stdlib `unittest`; `server.py` must import PaddleOCR lazily so the test runs without it):
- `test_to_lines_boxes`: a fake result `{"rec_texts": ["PLATE NO.", "ZZT4821"], "rec_scores": [0.99, 0.97], "rec_polys": [int16 array of 4 points each]}` → two lines with `box == [x0, y0, x1, y1]` as floats.
- `test_to_lines_big_coordinates`: polys with x = 1200 → `box[2] == 1200.0` (no int16 wrap).

- [ ] **Step 2: Run it to see it fail**

Run: `python3 -I -m unittest ocr/test_server.py` (from the repo root)
Expected: FAIL (`server` not found).

- [ ] **Step 3: Implement `ocr/server.py`**

Stdlib `http.server.HTTPServer` (single-threaded, so one photo at a time), port 8000, the PaddleOCR settings from Global Constraints created once at start-up. Decode with OpenCV from the bytes. Logs: one line per request (size, line count, seconds), never the text read.

- [ ] **Step 4: Run it to see it pass**

Run: `python3 -I -m unittest ocr/test_server.py`
Expected: PASS.

- [ ] **Step 5: Dockerfile, requirements and compose**

`python:3.12-slim`, the system libraries OpenCV needs, the pinned packages, and a build step that creates the `PaddleOCR(...)` once so the models download into the image. `compose.yaml` service `ocr`: `build: ./ocr`, `image: mad-receipts/ocr:latest`, `container_name: mad-receipts-ocr`, `restart: unless-stopped`, `expose: ["8000"]` only on the project's default network (not `proxy`), healthcheck on `/health`, logging like `app`, `deploy.resources.limits: { cpus: "1.0", memory: 1.5g }`, `security_opt: [no-new-privileges:true]`. The `app` service gets `environment: OCR_URL: http://ocr:8000` (an `.env` value still wins if set).

- [ ] **Step 6: Try it**

If Docker runs on this Mac: `docker compose build ocr && docker compose up -d ocr`, then `curl -s --data-binary @<a test image> -H 'Content-Type: image/jpeg' http://localhost:8000/read` through `docker compose exec`. Otherwise run `server.py` in the scratch venv (`.venv/bin/python -I ocr/server.py`) and curl `localhost:8000`. Expected: `/health` ok, `/read` returns lines. Stop it afterwards (`docker compose stop ocr` / Ctrl-C). Never touch other containers.

- [ ] **Step 7: Commit**

```bash
git add ocr compose.yaml .env.example .dockerignore
git commit -m "OCR container: PaddleOCR behind /read, one photo at a time, capped to 1 CPU and 1.5 GB"
```

---

### Task 3: The app's OCR client

**Files:**
- Create: `src/lib/docs/ocr/client.ts`
- Test: `tests/ocr-client.test.ts`

**Interfaces:**
- Produces:
  - `interface OcrLine { text: string; score: number; x0: number; y0: number; x1: number; y1: number }`
  - `class OcrUnavailable extends Error {}`
  - `readLines(image: { base64: string; mime: string }, opts?: { url?: string; timeoutMs?: number; fetchImpl?: typeof fetch }): Promise<OcrLine[]>`. `url` defaults to `process.env.OCR_URL`; empty → throws `OcrUnavailable`. `timeoutMs` defaults to `300_000`. Network error, timeout or non-200 → `OcrUnavailable`.

- [ ] **Step 1: Write the failing tests**

- `returns the lines`: fake fetch answers `{"lines":[{"text":"MAKE","score":0.99,"box":[1,2,3,4]}]}` → `[{ text: "MAKE", score: 0.99, x0: 1, y0: 2, x1: 3, y1: 4 }]`; the request is `POST <url>/read` with the decoded bytes and the mime.
- `is unavailable without OCR_URL`: `url: ""` → rejects with `OcrUnavailable`.
- `is unavailable on a server error`: fake fetch 500 → `OcrUnavailable`.
- `drops malformed lines`: a line with no text or a non-number box is left out.

- [ ] **Step 2: Run them to see them fail**

Run: `npx vitest run tests/ocr-client.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `readLines` in `src/lib/docs/ocr/client.ts`**

`import "server-only"` like the other server modules; `AbortSignal.timeout(timeoutMs)`.

- [ ] **Step 4: Run them to see them pass**

Run: `npx vitest run tests/ocr-client.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/docs/ocr/client.ts tests/ocr-client.test.ts
git commit -m "OCR client: the lines from the OCR container, OcrUnavailable when it is off or down"
```

---

### Task 4: Reading the OR and CR from the lines

**Files:**
- Create: `src/lib/docs/ocr/fields.ts`, `src/lib/docs/ocr/labels.ts`, `src/lib/docs/ocr/orcr.ts`, `tests/fixtures/ocr/cr-old.json`, `tests/fixtures/ocr/or-ltms.json`, `ocr/tools/dump_lines.py`
- Modify: `src/lib/docs/types.ts` (`Detection` gains optional `fileNo`, `make`, `series`, `yearModel`, `bodyType`, `fuel`, `color`, `vehicleType`, all `string | null`; `lender` is reused for the CR's "Encumbered to"), `src/lib/cars/standards.ts` (`checkChassis`)
- Test: `tests/ocr-orcr.test.ts`

**Interfaces:**
- Consumes: `OcrLine` (Task 3); `formatPlate`, `isStandardPlate`, `checkYear`, `checkBody`, `checkFuel` from `standards.ts`.
- Produces (in `fields.ts`):
  - `type OrcrKind = "or" | "cr"`
  - `type OrcrField = "documentNumber" | "fileNo" | "plate" | "make" | "series" | "yearModel" | "bodyType" | "fuel" | "chassisNo" | "motorNo" | "ownerName" | "lender" | "color" | "vehicleType" | "documentDate" | "validUntil"` (the `Detection` keys)
  - `CR_FIELDS: OrcrField[]` = documentNumber, fileNo, plate, make, series, yearModel, bodyType, fuel, chassisNo, motorNo, ownerName, lender
  - `OR_FIELDS: OrcrField[]` = documentNumber, documentDate, plate, fileNo, color, yearModel, fuel, vehicleType, ownerName, validUntil
  - `REQUIRED: Record<OrcrKind, OrcrField[]>` = cr: make, series, yearModel, chassisNo, motorNo, ownerName; or: plate, color, yearModel, ownerName, validUntil
  - `FIELD_LABEL: Record<OrcrField, string>` (screen names: "CR number"/"OR number" via a `(kind, field)` helper `orcrLabel(kind, field)` (not `labelOf`: `analyze.ts` has its own), "MV file number", "Plate", "Make", "Series", "Year model", "Body type", "Fuel", "Chassis number", "Engine / motor number", "Registered owner", "Encumbered to", "Colour", "Vehicle type", "Date", "Valid until")
  - `checkOrcrValue(field: OrcrField, value: string): { ok: true; value: string } | { ok: false; reason: string }`: plate through `formatPlate`/`isStandardPlate`; yearModel `checkYear`; bodyType `checkBody`; fuel `checkFuel`; chassisNo `checkChassis`; dates `YYYY-MM-DD`; the rest trimmed, upper-cased, 1–80 characters.
- Produces (in `standards.ts`): `checkChassis(raw: unknown): Checked`: upper-cases, removes spaces; ok when 17 characters with no I, O or Q; otherwise `{ ok: false, error: "A chassis number is 17 letters and digits, without I, O or Q." }`.
- Produces (in `labels.ts`): `valueNear(lines: OcrLine[], labels: string[], fits: (v: string) => boolean, labelWords: string[]): { value: string; score: number } | null`: the rule from the test: the rest of the label's own line, else the nearest line to its right (same row: centres within one label height) or just below (centre between label bottom − 0.5 height and label bottom + 3 heights, overlapping horizontally), nearest first, skipping lines that contain any of `labelWords`; the first that `fits`.
- Produces (in `orcr.ts`):
  - `interface OrcrReading { layout: "cr_old" | "or_ltms" | "unknown"; values: Partial<Record<OrcrField, string>>; unsure: OrcrField[] }`
  - `readOrcr(kind: OrcrKind, lines: OcrLine[]): OrcrReading`. Layout by title words (CR: "CERTIFICATE OF REGISTRATION"; OR: "OFFICIAL RECEIPT" with "PAYMENT DETAILS" for the LTMS one). Unknown layout → `values: {}`. A value goes in `values` only when `checkOrcrValue` accepts it; it is in `unsure` when its score < 0.90, or when the label was found but its value failed the check (then the raw text goes in `values` so the person sees it). `validUntil` from the OR's "valid until MM/YYYY" → the first day of that month (`2027-05-01`), as the AI reader does today. Dates as `YYYY-MM-DD`.

- [ ] **Step 1: Make the anonymized fixtures**

`ocr/tools/dump_lines.py <photo>` prints the `/read` JSON for a photo (runs PaddleOCR directly, same settings). Run it on the 2026-12-02 OR and CR photos if the scratch folder still has them (`ocr-test/real/or.jpg`, `cr.jpg`); if not, ask the owner for one OR and one CR photo. Save as the two fixture files, converted to `OcrLine` objects, then replace by hand every personal or identifying value with a fake of the same shape, keeping each box: owner → `JUAN P DELA CRUZ` (OR: `DELA CRUZ, JUAN P`), address → `123 SAMPLE ST, CEBU CITY`, phone → `09170000000`, plate → `ZZT4821`, chassis → `MNCUMFF80HW000001`, engine → `P4AT0000001`, CR number → `100000001`, OR number → `0760-000000000001`, file numbers → `0701-00000000001` / `070100000000001`, TIN and client ID → zeros. Check the files with `grep` for the real names before committing.

- [ ] **Step 2: Write the failing tests**

`tests/ocr-orcr.test.ts`:
- `reads the old CR`: `readOrcr("cr", crOld)` → `layout: "cr_old"`, values `{ documentNumber: "100000001", fileNo: "0701-00000000001", make: "FORD", series: "RANGER DBL 2.2L", yearModel: "2017", bodyType: "PICK-UP", fuel: "DIESEL", chassisNo: "MNCUMFF80HW000001", motorNo: "P4AT0000001", ownerName: "JUAN P DELA CRUZ" }`, no `plate` (blank on this CR), `unsure` empty.
- `reads the LTMS OR`: `readOrcr("or", orLtms)` → `layout: "or_ltms"`, values include `plate: "ZZT4821"`, `color: "COOL WHITE"`, `yearModel: "2017"`, `fuel: "DIESEL"`, `ownerName: "DELA CRUZ, JUAN P"`, `documentNumber: "0760-000000000001"`, `documentDate: "2026-05-13"`, `validUntil: "2027-05-01"`.
- `finds no CR values on an OR`: `readOrcr("cr", orLtms)` → `layout: "unknown"`, `values` has none of `REQUIRED.cr`.
- `marks a low-confidence value`: the CR fixture with the chassis line's score set to 0.85 → `chassisNo` in `unsure`.
- `keeps a value that breaks the format, marked`: the CR fixture with the chassis text `MNCUMFF80HW00001` (16) → `values.chassisNo === "MNCUMFF80HW00001"` and `"chassisNo"` in `unsure`.
- `never takes a label as a value`: lines `["COMPLETE OWNERS NAME", "ENCUMBERED TO"]` stacked → `valueNear(..., ["OWNER"], ...)` is `null`.
- `checkChassis`: `"MNCUMFF80HW000001"` ok; `"JMYXTGA2WPTCO0950"` not ok (has O); 16 characters not ok.

- [ ] **Step 3: Run them to see them fail**

Run: `npx vitest run tests/ocr-orcr.test.ts`
Expected: FAIL (modules not found).

- [ ] **Step 4: Implement `fields.ts`, `labels.ts`, `orcr.ts`, `checkChassis` and the `Detection` fields**

Label words per layout in `orcr.ts` (CR: "MV FILE NO", "PLATE NO", "ENGINE NO", "CHASSIS NO", "MAKE", "SERIES", "BODY TYPE", "YEAR MODEL", "FUEL", "COMPLETE OWNERS NAME", "ENCUMBERED TO", "CR NO" or the red number after "CR"; OR: "OFFICIAL RECEIPT" (the number after it), "Date", "RECEIVED FROM", "Plate No", "File No", "Vehicle Type", "Fuel Type", "Color", "Year Model", "valid until").

- [ ] **Step 5: Run them to see them pass**

Run: `npx vitest run tests/ocr-orcr.test.ts tests/car-standards.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/lib/docs/ocr/fields.ts src/lib/docs/ocr/labels.ts src/lib/docs/ocr/orcr.ts src/lib/docs/types.ts src/lib/cars/standards.ts tests/ocr-orcr.test.ts tests/fixtures/ocr ocr/tools/dump_lines.py
git commit -m "OR/CR reader: the car details from the OCR lines, per layout, low-confidence and odd values marked"
```

---

### Task 5: The photo check

**Files:**
- Create: `src/lib/docs/photo-check.ts`, `src/app/(app)/documents/photo-check-browser.ts`
- Test: `tests/photo-check.test.ts`

**Interfaces:**
- Produces (`photo-check.ts`, pure, no DOM):
  - `interface Gray { width: number; height: number; data: Uint8ClampedArray }` (one byte per pixel)
  - `interface PhotoMeasures { blur: number; light: number; contrast: number; glare: number; shortSide: number }`
  - `type PhotoProblem = "blurry" | "dark" | "faded" | "glare" | "small"`
  - `PHOTO_PROBLEM_TEXT: Record<PhotoProblem, string>` ("This photo is blurry.", "This photo is too dark.", "The writing is faint: hard to tell from the paper.", "There is a glare on the paper.", "This photo is too small.")
  - `measurePhoto(g: Gray, originalShortSide: number): PhotoMeasures`: blur = variance of the 4-neighbour Laplacian on the contrast-stretched (min–max to 0–255) image; light = mean; contrast = p99 − p1; glare = share of pixels ≥ 252.
  - `photoProblems(m: PhotoMeasures): PhotoProblem[]` with the thresholds in Global Constraints.
- Produces (`photo-check-browser.ts`, client only): `checkPhoto(file: File): Promise<PhotoProblem[]>`: draws the file on a canvas 1200 px wide, converts to `Gray`, measures. A file it can't draw (PDF, a broken image) → `[]`.

- [ ] **Step 1: Write the failing tests**

Build `Gray` images in the test (300×200 is enough for the measures; pass `originalShortSide` separately):
- `passes a sharp page`: black text-like stripes on white → `photoProblems` is `[]`.
- `finds a blurry page`: the same stripes box-blurred to a smooth ramp → includes `"blurry"`.
- `finds a dark page`: everything scaled to 20% → includes `"dark"`, and not `"blurry"` (the stretch keeps the edges).
- `finds a faded page`: values between 180 and 230 only → includes `"faded"`.
- `finds glare`: 20% of pixels at 255 → includes `"glare"`.
- `finds a small photo`: `originalShortSide` 600 → includes `"small"`.

- [ ] **Step 2: Run them to see them fail**

Run: `npx vitest run tests/photo-check.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement both files**

- [ ] **Step 4: Run them to see them pass**

Run: `npx vitest run tests/photo-check.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/docs/photo-check.ts "src/app/(app)/documents/photo-check-browser.ts" tests/photo-check.test.ts
git commit -m "Photo check: blur, dark, faint, glare and size, measured in the browser"
```

---

### Task 6: Upload screens: pick, tick, check

**Files:**
- Create: `src/lib/docs/picks.ts`
- Modify: `src/app/(app)/documents/[plate]/bulk-upload.tsx`, `src/app/(app)/documents/[plate]/upload-button.tsx`, `src/app/(app)/documents/add/add-flow.tsx`, `src/app/(app)/documents/[plate]/stage-uploaders.tsx`
- Test: `tests/docs-picks.test.ts`

**Interfaces:**
- Consumes: `checkPhoto`, `PHOTO_PROBLEM_TEXT` (Task 5); `CHOOSABLE`, `DOC_LABELS` (`types.ts`); `TRANSFER_TAGS` (`transfer-papers.ts`); `prepareImage` (`upload-photos.ts`).
- Produces (`picks.ts`):
  - `type Screen = "in" | "out" | "transfer"`
  - `picksFor(screen: Screen): { value: string; label: string }[]`: in = `CHOOSABLE` without `buyer_id`, `deed_to_buyer`, `acknowledgement_receipt`; out = `buyer_id`, `deed_to_buyer`, `acknowledgement_receipt`, `other`; transfer = `TRANSFER_TAGS`.
  - `isPick(screen: Screen, value: unknown): value is string`
  - `isOrcrPick(screen: Screen, value: string): OrcrKind | null`: in: `official_receipt` → `"or"`, `certificate_of_registration` → `"cr"`; transfer: `"OR"`/`"CR"`; else null.
- Produces (`bulk-upload.tsx`): `QueueItem` gains `pick?: string`, `copy?: "original" | "photocopy"`, `problems?: PhotoProblem[]`, `asIs?: boolean`, and status `"needs_pick"`. `useUploadQueue({ process, screen?, ... })`: with `screen`, new items start `"needs_pick"` and only go to `"queued"` when picked (and, for an OR/CR pick, ticked), and the photo has no problems or `asIs`. `process(file: File, item: QueueItem)` (the item carries the pick, tick and `asIs`).

- [ ] **Step 1: Write the failing tests**

`tests/docs-picks.test.ts`:
- `offers the IN papers`: `picksFor("in")` has `official_receipt`, `certificate_of_registration`, `owner_id`, `deed_closed`; not `buyer_id`.
- `offers the OUT papers`: values are exactly `buyer_id`, `deed_to_buyer`, `acknowledgement_receipt`, `other`.
- `offers the transfer papers`: values equal `TRANSFER_TAGS`.
- `knows the OR and CR`: `isOrcrPick("in", "certificate_of_registration") === "cr"`, `isOrcrPick("transfer", "OR") === "or"`, `isOrcrPick("in", "owner_id") === null`.
- `refuses a pick from another screen`: `isPick("out", "owner_id") === false`.

- [ ] **Step 2: Run them to see them fail**

Run: `npx vitest run tests/docs-picks.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `picks.ts`, then the queue and the screens**

In `UploadDropzone`, each `"needs_pick"` item shows: a `NativeSelect` (house component) "What is this paper?"; for an OR/CR pick, **Original / Photocopy** (two buttons, one pressed); the photo check result run on the prepared file (after `prepareImage`, so iPhone HEIC photos are checked too) with **Retake** (removes the item and opens the camera input) and **Upload as it is** (sets `asIs`); a line "One photo per paper: if the OR and CR are in one photo, take one photo of each". A **Send** button per item and **Send all that are ready**. Each screen passes `screen` and sends `type`, `copy` (OR/CR only) and `photo_note` (`"uploaded as it is: blurry, glare"` when `asIs`) in the form. The transfer screen sends the pick as `tag` (replacing the fixed `"Other"`). Update the help lines that say the scanner places each paper.

- [ ] **Step 4: Run the tests and the type check**

Run: `npx vitest run tests/docs-picks.test.ts && NODE_OPTIONS=--max-old-space-size=4096 npx tsc --noEmit`
Expected: PASS, no type errors.

- [ ] **Step 5: Commit**

```bash
git add src/lib/docs/picks.ts tests/docs-picks.test.ts "src/app/(app)/documents"
git commit -m "Upload: say what each paper is, Original or Photocopy for the OR and CR, and the photo check"
```

---

### Task 7: Saving uploads without the AI

**Files:**
- Modify: `src/lib/docs/service.ts` (`uploadPhoto`, `setFileTypes`, `readPending`, `readSomePending`, `defaultDocsDeps`), `src/app/api/docs/add/route.ts`, `src/app/api/docs/upload/route.ts`, `src/app/api/docs/archive/route.ts`, `src/lib/docs/archive.ts` (`uploadArchive`), `src/lib/docs/bot-add.ts`, `src/app/api/sync/run/route.ts`, `src/app/(app)/documents/actions.ts` (the Read / Scan actions), `src/app/(app)/documents/add/page.tsx`, `src/app/(app)/documents/[plate]/page.tsx` (`botMode`)
- Test: `tests/docs-add.test.ts`, `tests/docsbot-add.test.ts`, `tests/docs-upload-pick.test.ts`

**Interfaces:**
- Consumes: `isPick`, `isOrcrPick` (Task 6); `runOcrQueue` (Task 8; until Task 8 lands, call nothing).
- Produces:
  - `uploadPhoto(input: { plate; actor; bytes; mime; label?; area?: "in" | "out"; type: DocType; copy?: "original" | "photocopy" | null; photoNote?: string | null }, deps)`: saves `doc_types: [type]`, `doc_types_source: "manual"`, `copy_chosen`, `photo_note`; `read_status: "pending"` when `type` is `official_receipt` or `certificate_of_registration`, else `"done"` with `details: null`. Never calls `deps.read`. `deferRead` is removed.
  - `setFileTypes(fileId, types, actor, deps)`: when the file is not an archive file, a pick that is exactly one OR or CR on a file not yet `to_check`/checked sets `read_status: "pending"`; any other pick on a `pending` file sets `read_status: "done"`.
  - `uploadArchive(...)` for `kind: "transfer"`: `tag` `OR`/`CR` → `read_status: "pending"` and `copy_chosen`; other tags → `"done"`.
  - DocsBot (`bot-add.ts`) and the Drive folder sync (`scanFolder`) keep saving new files as `pending` with no `doc_types`: they wait for a pick. No AI scan is started. When either adds such files, Buying and Documentation are told once per car per day (`notify` with `category: "paper_to_check"` from Task 8, no `userIds`, `dedupe: "pick:<plate>:<YYYY-MM-DD>"`, text `"📎 Say what these papers are: <n> new on <car name>\n<link>"`). Add the test `tells Buying and Documentation about papers with no type` to `tests/docsbot-add.test.ts` (Task 8 adds the category; if Task 8 is not done yet, do this step right after it).
  - `readSomePending` and `readPending` no longer read anything (return `{ read: 0, remaining }`); the sync run drops the "background read" part. The AI reader code stays in place for one month (design §4), unused.

- [ ] **Step 1: Write the failing tests**

`tests/docs-upload-pick.test.ts` with the fakes in `tests/fakes.ts`:
- `saves an OR to be read`: `uploadPhoto({ ..., type: "official_receipt", copy: "original" })` → row `read_status: "pending"`, `doc_types: ["official_receipt"]`, `doc_types_source: "manual"`, `copy_chosen: "original"`; the fake `read` is never called.
- `saves an ID as it is`: `type: "owner_id"` → `read_status: "done"`, `doc_types: ["owner_id"]`.
- `keeps the photo note`: `photoNote: "uploaded as it is: blurry"` is saved.
- `reads a CR picked later`: a `pending` DocsBot file, `setFileTypes(id, ["certificate_of_registration"])` → still `pending`; `setFileTypes(id, ["owner_id"])` → `done`.
Update `tests/docs-add.test.ts` and `tests/docsbot-add.test.ts` where they expected a reading or a bot scan.
Route test (in the same file, calling the route's `POST` with a fake user as the other route tests do, or the shared check if routes are not tested directly): a form without `type`, or with `type` from another screen, → 400 "Say what this paper is."

- [ ] **Step 2: Run them to see them fail**

Run: `npx vitest run tests/docs-upload-pick.test.ts tests/docs-add.test.ts tests/docsbot-add.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

The routes validate `type` with `isPick(screen, ...)` (trust boundary: never save a type the screen does not offer) and `copy` as `original|photocopy|null`; `photo_note` trimmed to 200 characters. Remove the `scheduleScan` / `readerMode()` calls in the three routes, `bot-add.ts`, `actions.ts` and the pages; the "Read"/"Scan" buttons go (or, if a page needs them, they run the OCR queue after Task 8).

- [ ] **Step 4: Run them to see them pass, and the whole docs suite**

Run: `npx vitest run tests/docs-upload-pick.test.ts tests/docs-add.test.ts tests/docsbot-add.test.ts tests/docs-bot-scan.test.ts tests/docs-workflow.test.ts tests/docs-folder-sync.test.ts`
Expected: PASS (update any test that asserted the old AI reading, with a one-line reason in the commit).

- [ ] **Step 5: Commit**

```bash
git add -A src tests
git commit -m "Uploads keep what the uploader said; only the OR and CR wait to be read; no AI scan"
```

---

### Task 8: The OCR queue and the "to check" message

**Files:**
- Create: `src/lib/docs/ocr/queue.ts`
- Modify: `src/lib/notify/categories.ts` (`paper_to_check`), `src/app/api/docs/add/route.ts`, `src/app/api/docs/archive/route.ts`, `src/app/api/sync/run/route.ts`, `src/lib/docs/service.ts` (`setFileTypes` calls the queue after a pick)
- Test: `tests/ocr-queue.test.ts`

**Interfaces:**
- Consumes: `readLines`, `OcrUnavailable` (Task 3); `readOrcr` (Task 4); `DocsDeps["bridge"].preview(driveFileId, size)`; `notify` (`src/lib/notify`).
- Produces:
  - `interface OcrDeps { admin: ReturnType<typeof createAdminClient>; bridge: Pick<DocsBridge, "preview">; lines: (image: { base64: string; mime: string }) => Promise<OcrLine[]>; tell: (input: NotifyInput) => Promise<unknown>; now?: () => Date }`, `defaultOcrDeps()`.
  - `runOcrQueue(deps?: OcrDeps): Promise<{ read: number }>`: one loop per app process (a module-level promise; a second call while it runs returns that promise). Each round: put back `reading` rows older than 10 minutes to `pending`; pick the oldest `pending` file whose `doc_types_source = 'manual'` and `doc_types` is exactly `official_receipt` or `certificate_of_registration`, or whose `archive = 'transfer'` and `archive_tag` is `OR`/`CR`; claim it (`update read_status = 'reading' where id = ? and read_status = 'pending'`, returning the row; no row → someone else has it, next round); preview at 1600 px; `readOrcr`; save `read_status: "to_check"`, `read_by: "ocr"`, `details: { detections: [{ type, confidence: 1, ...values }], ocr: { layout, values, unsure } }`; then tell. `OcrUnavailable` → save `to_check` with `ocr: { layout: "unknown", values: {}, unsure: [], unavailable: true }`. Stops when nothing is pending.
  - Notify category `paper_to_check`: label "An OR or CR is waiting for me to check", roles `["buying", "documentation"]`, right away. Sent with `userIds: [uploaded_by]` when the uploader is a person in the app; without `userIds` (the roles) when there is no uploader or it is the DocsBot profile; `dedupe: "check:<fileId>"`. Text: `"🔎 Check the <OR|CR> of <car name>\n<n> details read, <m> to look at\n<link to the car page>"`.

- [ ] **Step 1: Write the failing tests**

`tests/ocr-queue.test.ts` with a fake admin (as in `tests/fakes.ts`), a fake bridge and fake `lines`:
- `reads a waiting CR and asks the uploader to check it`: one pending manual CR row → `read: 1`, row `to_check`, `read_by: "ocr"`, `details.ocr.layout === "cr_old"` (fixture lines from Task 4), `tell` called once with `userIds: [uploader]` and `category: "paper_to_check"`.
- `opens the form empty when OCR is unavailable`: `lines` throws `OcrUnavailable` → row `to_check`, `details.ocr.unavailable === true`, `tell` still called.
- `leaves papers that are not an OR or CR`: a pending row with no manual type → untouched.
- `does not read a photo another run already claimed`: the claim update returns no row → `lines` not called, `read: 0`.
- `puts back a stuck photo`: a `reading` row 11 minutes old → read in the same run.
- `tells Buying and Documentation for a DocsBot photo`: uploader is the DocsBot profile → `tell` without `userIds`.

- [ ] **Step 2: Run them to see them fail**

Run: `npx vitest run tests/ocr-queue.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement the queue and the category; call it**

`after(() => runOcrQueue())` in the add and archive routes after an OR/CR is saved, in `setFileTypes` after an OR/CR pick, and in the sync run (every 5 minutes) for anything left.

- [ ] **Step 4: Run them to see them pass**

Run: `npx vitest run tests/ocr-queue.test.ts tests/notify.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/docs/ocr/queue.ts src/lib/notify/categories.ts src/app/api src/lib/docs/service.ts tests/ocr-queue.test.ts
git commit -m "OCR queue: one OR/CR at a time, then the uploader is asked to check it"
```

---

### Task 9: Confirming an OR/CR and filling Car Inventory

**Files:**
- Create: `src/lib/docs/ocr/confirm.ts`, `src/lib/docs/ocr/car-record.ts`
- Modify: `src/app/(app)/documents/actions.ts` (`confirmOrcrAction`, `applyPaperValueAction`)
- Test: `tests/ocr-confirm.test.ts`

**Interfaces:**
- Consumes: `REQUIRED`, `CR_FIELDS`, `OR_FIELDS`, `checkOrcrValue`, `OrcrField`, `OrcrKind` (Task 4); `recompute` (`service.ts`); `editsPapers`, `editsTransfer` (`roles.ts`).
- Produces:
  - `interface ConfirmInput { values: Partial<Record<OrcrField, string>>; asPrinted: OrcrField[]; copy: "original" | "photocopy" }`
  - `confirmOrcr(fileId: string, input: ConfirmInput, actor: string, deps?: Pick<DocsDeps, "admin">): Promise<{ ok: true } | { ok: false; error?: string; fields?: Partial<Record<OrcrField, string>> }>`: refuses unless the file is `to_check` ("Someone already checked this paper." otherwise); every `REQUIRED[kind]` field filled; each value through `checkOrcrValue` unless in `asPrinted` (then saved trimmed, as printed). Saves `details.detections[0]` = the confirmed values + `copy`, keeps `details.ocr`, adds `details.asPrinted`; `read_status: "done"`, `read_by: "person"`, `checked_by`, `checked_at`, `copy_chosen`. Audit log `docs.check_orcr` with the fields the person changed (`{ field, ocr, confirmed }`). Then, for an IN paper (not a transfer one), `fillEmptyCarFields`, then `recompute`. For a transfer OR/CR (the new owner), the car record is not touched; if `ownerName` is not `sameName` with the buyer from `saleOfPlate`, the row's `flags` get `` `The new owner on the ${OR|CR} is ${owner}, but the buyer is ${buyer}.` `` (transfer rows are archive rows, which `recompute` does not rewrite).
  - `CAR_COLUMN: Partial<Record<OrcrField, string>>` = make→`make`, series→`model_variant`, yearModel→`year_model`, color→`color`, bodyType→`body_type`, fuel→`fuel`, chassisNo→`chassis_no`, motorNo→`engine_no`, ownerName→`reg_owner_name`, validUntil→`or_expiry` (plate is never written: it is the car's identity).
  - `carRecordOf(admin, plate): Promise<{ id: string; values: Record<string, string | null> } | null>`: the car's `docs_units` row for this plate, not archived, newest.
  - `fillEmptyCarFields(admin, plate, values, actor): Promise<string[]>`: writes only columns that are empty, only values that fit the car record's own standards (`checkDetails` / `checkYear` etc.; a value that doesn't fit is left for a person), with `updated_by: actor`, `last_change_source: "orcr"` (the history trigger records it). Returns the columns filled. No record → `[]`.
  - `applyPaperValue(plate, field: OrcrField, value: string, actor, deps): Promise<void>`: overwrites one `CAR_COLUMN` with the paper's value (same standards check, `last_change_source: "orcr"`), then `recompute`.
  - Actions: `confirmOrcrAction(fileId, input)` and `applyPaperValueAction(plate, field, value)`, zod-validated, allowed for `editsPapers(role)` (and `editsTransfer(role)` for transfer files).

- [ ] **Step 1: Write the failing tests**

`tests/ocr-confirm.test.ts` (fake admin):
- `confirms a CR and fills the empty boxes`: a `to_check` CR file; car record with `chassis_no: null`, `color: "WHITE"` → after confirm the file is `done`, `read_by: "person"`, `checked_by` set; the record update sets `chassis_no` and `engine_no`, does not touch `color`, uses `last_change_source: "orcr"`.
- `refuses a missing required box`: no `chassisNo` → `{ ok: false, fields: { chassisNo: ... } }`, nothing written.
- `refuses a value that breaks the format unless ticked`: chassis of 16 characters → refused; with `asPrinted: ["chassisNo"]` → saved as printed, and not written to the car record.
- `refuses a second confirm`: file already `done` → `{ ok: false, error: "Someone already checked this paper." }`, nothing written.
- `confirms when the car has no record`: no `docs_units` row → `ok: true`, no record update.
- `logs what the person changed`: OCR `motorNo: "P4AT000000I"`, confirmed `"P4AT0000001"` → the audit entry lists that change.
- `flags a transfer CR whose new owner is not the buyer`: transfer `to_check` CR, `ownerName: "PEDRO SANTOS"`, sale buyer `"JUAN DELA CRUZ"` → row `flags` has the new-owner text; no car record update.
- `writes the paper's value when asked`: `applyPaperValue(plate, "color", "COOL WHITE", ...)` → `color` updated with `last_change_source: "orcr"`.

- [ ] **Step 2: Run them to see them fail**

Run: `npx vitest run tests/ocr-confirm.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run them to see them pass**

Run: `npx vitest run tests/ocr-confirm.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/docs/ocr/confirm.ts src/lib/docs/ocr/car-record.ts "src/app/(app)/documents/actions.ts" tests/ocr-confirm.test.ts
git commit -m "OR/CR confirm: a person checks the details; empty Car Inventory boxes are filled from it"
```

---

### Task 10: Comparing with Car Inventory and between the OR and CR

**Files:**
- Modify: `src/lib/docs/analyze.ts`, `src/lib/docs/car.ts` (`toInput`, `buildCar`), `src/lib/docs/service.ts` (`loadCar` loads the car record with `carRecordOf`)
- Test: `tests/docs-analyze.test.ts`

**Interfaces:**
- Consumes: `carRecordOf`, `CAR_COLUMN` (Task 9); `orcrLabel`/`FIELD_LABEL` (Task 4); `sameName`.
- Produces:
  - `FileInput.readStatus` adds `"reading" | "to_check"`; `FileInput.checked: boolean` (`read_by === "person"`).
  - `FolderContext.unit?: Record<string, string | null> | null` (the car record's values by column).
  - `FileResult.differences: { field: OrcrField; paper: string; record: string }[]`.
  - In `analyze`: a `to_check` file gets the flag "Waiting for someone to check the details read from this paper."; a `reading` file counts like `pending`. For a checked OR/CR (not a transfer paper), each `CAR_COLUMN` field present on both sides and different (case and spacing ignored; names with `sameName`) → a `differences` entry and the flag `` `The ${OR|CR} says ${label} ${paper}, Car Inventory says ${record}.` ``. Between a checked OR and a checked CR: plate, file number (digits only), year model, fuel, owner (`sameName`) → `` `The OR and the CR do not agree on the ${label} (${or} and ${cr}).` ``. Flags reviewed with the existing `reviewFlag` stay hidden ("Keep Car Inventory's").
  - `Car.pending` also counts `reading` and `to_check` IN files, so `approveUnit` lists them as not done.

- [ ] **Step 1: Write the failing tests**

Add to `tests/docs-analyze.test.ts`:
- `flags a paper waiting to be checked`: a `to_check` CR → its flags include the waiting text.
- `flags a difference with Car Inventory`: checked OR `color: "COOL WHITE"`, `unit.color: "SILVER"` → flag "The OR says Colour COOL WHITE, Car Inventory says SILVER." and a `differences` entry `{ field: "color", paper: "COOL WHITE", record: "SILVER" }`.
- `ignores case and spacing`: `"cool  white"` vs `"COOL WHITE"` → no flag.
- `matches the owner by name`: `"DELA CRUZ, JUAN P"` vs `"JUAN P DELA CRUZ"` → no flag.
- `flags an OR and CR that disagree`: checked OR `yearModel: "2017"`, checked CR `yearModel: "2018"` → the "do not agree" flag on both.
- `compares nothing without a record`: `unit: null` → no Car Inventory flags.
- `hides a difference someone kept`: the flag text in `reviewedFlags` → not raised.

- [ ] **Step 2: Run them to see them fail**

Run: `npx vitest run tests/docs-analyze.test.ts`
Expected: FAIL on the new tests.

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run them to see them pass, with the docs suite**

Run: `npx vitest run tests/docs-analyze.test.ts tests/docs-workflow.test.ts tests/docs-notarized.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/docs/analyze.ts src/lib/docs/car.ts src/lib/docs/service.ts tests/docs-analyze.test.ts
git commit -m "OR/CR compare: differences with Car Inventory and between the OR and CR become warnings"
```

---

### Task 11: The check form on the car page

**Files:**
- Create: `src/app/(app)/documents/[plate]/orcr-check.tsx`
- Modify: `src/app/(app)/documents/[plate]/paper-viewer.tsx`, `src/app/(app)/documents/[plate]/files-card.tsx`, `src/app/(app)/documents/[plate]/stage-panel.tsx` (transfer papers), `src/lib/page-notes.ts` (the car page's note: papers are picked at upload; the OR and CR are checked)

**Interfaces:**
- Consumes: `confirmOrcrAction`, `applyPaperValueAction` (Task 9); `CR_FIELDS`, `OR_FIELDS`, `REQUIRED`, `orcrLabel`, `checkOrcrValue` (Task 4); `FileResult.differences` (Task 10); `reviewFlagAction` (exists).
- Produces: `OrcrCheck({ fileId, kind, ocr, copy, onDone }: { fileId: string; kind: OrcrKind; ocr: { values: Partial<Record<OrcrField, string>>; unsure: OrcrField[]; unavailable?: boolean }; copy: "original" | "photocopy" | null; onDone: () => void })`.

- [ ] **Step 1: Build `OrcrCheck`**

One box per field of the kind (house `Input` + `Label`), filled from `ocr.values`; boxes in `ocr.unsure` or failing `checkOrcrValue` get an amber border and "Check this one"; a failing value shows its reason and a "This is how it is printed" checkbox; required boxes marked `*`; **Original / Photocopy**; **Confirm** (disabled while saving; shows field errors from the action). When `ocr.unavailable`: "The reader is off. Type the details from the paper."

- [ ] **Step 2: Use it**

In `PaperViewer`: an OR/CR file `to_check` shows `OrcrCheck` in place of "What the bot saw"; `reading` shows "Reading the paper…"; a checked one shows its values with "Checked by <name>, <date>". In `files-card.tsx`: a line at the top "N papers waiting to be checked" with **Check now** (opens the viewer on the first), and the "Say what this is" list for pending files with no type (the existing picker). Each difference warning gets two buttons: **Use the paper's value** (`applyPaperValueAction`) and **Keep Car Inventory's** (`reviewFlagAction(..., accept: true)`). Same in `stage-panel.tsx` for the transfer OR/CR.

- [ ] **Step 3: Type check and lint**

Run: `NODE_OPTIONS=--max-old-space-size=4096 npx tsc --noEmit && npm run lint`
Expected: no errors.

- [ ] **Step 4: Look at it**

Start the dev server with `preview_start` (`.claude/launch.json`), open a test car (`ZZT…`) in the browser pane, upload an OR with `OCR_URL` unset: the form opens empty; type the values, confirm; the warning for a difference shows both buttons. Screenshot for the owner.

- [ ] **Step 5: Commit**

```bash
git add "src/app/(app)/documents/[plate]" src/lib/page-notes.ts
git commit -m "Car page: the OR/CR check form, papers waiting to be checked, and settling a difference in one click"
```

---

### Task 12: Docs, the browser test and the full check

**Files:**
- Create: `e2e/orcr-check.spec.ts`
- Modify: `Docs/FEATURES.md` (the documents part: pick at upload, OR/CR check, no AI), `README.md` (the OCR container and `OCR_URL` in setup and deploy), `Docs/GO_LIVE.md` (before go-live: apply migration 97, check the server's free disk, first OCR build at a quiet hour, the accuracy gate)

- [ ] **Step 1: Write the browser test**

`e2e/orcr-check.spec.ts` on a `ZZT` test car, with OCR off: upload a photo without a pick → it can't be sent; pick "Certificate of registration (CR)", Original → sent; the car shows "1 paper waiting to be checked"; Check now → empty form; Confirm with a box empty → refused; fill the required boxes → confirmed, "Checked by"; a colour different from the car record → the warning with both buttons; **Keep Car Inventory's** → gone.

- [ ] **Step 2: Run it**

Run: `NODE_OPTIONS=--max-old-space-size=4096 E2E_PROD=1 ALLOW_HOSTED_TESTS=yes npx playwright test e2e/orcr-check.spec.ts`, then `rm -rf .next-e2e`.
Expected: PASS. (Connection refused mid-run is memory: run it again alone.)

- [ ] **Step 3: The whole suite**

Run: `NODE_OPTIONS=--max-old-space-size=4096 npx tsc --noEmit && npx vitest run && npm run lint`
Expected: all pass.

- [ ] **Step 4: Commit**

```bash
git add e2e/orcr-check.spec.ts Docs/FEATURES.md README.md Docs/GO_LIVE.md
git commit -m "OR/CR check: browser test and docs"
```

---

## After the plan (the owner)

1. Read the branch, then merge it to `main` when ready (that deploys).
2. Apply migration 97 to the live database **before** merging.
3. Check the server's free disk (about 3 GB for the OCR image); the first deploy builds it.
4. The accuracy gate (`ocr/README.md`): about 30 real OR/CR photos with their true values, run on this Mac; tune the photo-check thresholds and the label words; delete the photos.
