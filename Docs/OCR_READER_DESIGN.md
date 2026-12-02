# Design: OCR fills the OR/CR details, the uploader checks them live

Status: draft for the owner's approval (2026-12-02). Nothing is built yet. Replaces the earlier "OCR first, AI as backup" draft, which the owner did not approve.

## Why

The details of the car itself (plate, chassis, motor, make, model, year model, colour, …) are what the owner cares about most: reports are built on them and must not go wrong. Today the AI reads every photo and nobody is required to check what it read, and every photo costs an AI call.

The owner wants:
- **The OR and CR read by free OCR (PaddleOCR), the details filled in for the uploader, and the uploader checks every value against the paper in their hand before it is saved.** A live audit, by name.
- **Every other paper (IDs, deeds, chattel, AR, …) just uploaded:** the uploader says exactly what it is, and nothing reads or checks it.
- **No AI cost for car documents.**

## What the tests showed (2026-12-02, this Mac)

PaddleOCR 3.7 (`PP-OCRv6_medium` models) on one real LTMS OR and one real old-format CR: every unit detail read right (plate, CR/OR number, chassis, engine, make, series, year model, colour, fuel, body type, owner, amount, dates).
- The default thresholds missed the CR owner's line under the LTO seal; `text_det_thresh=0.2, text_det_box_thresh=0.4, text_det_unclip_ratio=2.0` fixed it. The faster mobile models dropped a label: keep the medium models.
- **35–60 seconds per photo** on CPU.
- OCR can be wrong and still "sure" (a blurry plate read NKF→NXF at 91%). That is why a person checks every value.
- Two deeds were also tried (typed: read well; filled in by hand: names and chassis misread). Deeds are out of scope now: they are no longer read.

## Goals

1. Every upload screen asks, **per photo, exactly what paper it is** (the list MAD already uses for "Change what this is": `CHOOSABLE` in `src/lib/docs/types.ts`, limited to the stage's papers).
2. **A photo check in the browser** (blur, dark, faded, glare, too small) **warns** about a bad photo and says why; the uploader retakes it or uploads it as it is.
3. **An OR or CR is read by OCR and opens for the uploader to check**: the photo beside the filled-in details. The uploader corrects anything wrong, types anything missing, ticks Original or Photocopy, and confirms. Only confirmed details count.
4. **The confirmed details are compared with the car's record** (Car Inventory) and with each other (OR against CR). A difference is flagged for a person; nothing changes the car record by itself.
5. **Other papers are saved as the uploader said**, with no reading: the checklist counts them by the uploader's pick.
6. **No AI is called for car documents.**

## Non-goals (this build)

- Reading or checking any paper other than the OR and CR.
- Changing papers already read; they keep their readings.
- Changing the Add a car scan (`src/lib/cars/car-scan.ts`, AI). It reads the same LTO papers, so it could move to this OCR later.
- The sold-sheet grokbot: it is not a document reader and is not touched.

## Anti-goals (a failure even if it "works")

- An OR/CR detail saved without a person confirming it.
- The car record changed by a reading without a person deciding.
- OCR slowing the owner's other projects on the shared server.
- A rigid system: staff stuck waiting on someone above them to let a photo or a value through.
- The notarized closed deed shown to Sales because of how it was picked.

## Decisions the owner made

| Question | Decision |
|---|---|
| What is read | **Only the OR and CR**, for the car's details. |
| Who checks the reading | **The uploader, right after upload**, against the paper. Nothing counts until they confirm. |
| Other papers | **Uploaded as picked, never read or checked.** |
| How detailed the pick is | **Exactly what it is** (owner's ID, secretary's ID, buyer's ID, open deed, notarized deed, …), so the checklist and the notarized deed's privacy keep working without a reading. |
| OR/CR details differ from the car record | **Flagged for a person** with edit rights to the car, who decides. |
| Which OCR | PaddleOCR (free, no billing account). |
| Where OCR runs | **A second container in the `mad-receipts` project**, capped to **1 CPU and 1.5 GB**. |
| DocsBot photos and files added straight to Drive (no type) | **Saved, and counted only once someone picks each photo's type** on the car page. Buying and Documentation are reminded. |
| A bad photo at upload | **A warning, not a block**: Retake, or upload it as it is (the paper itself may be faded). The system stays flexible; Buying fills the details by hand when OCR can't read it. |
| Empty boxes in Car Inventory | **Filled from a confirmed OR/CR** (only empty ones), with the change in the car's history. |
| Who settles a difference with Car Inventory | **Buying and Documentation**, with one click: use the paper's value, or keep Car Inventory's. |
| A real paper that breaks MAD's format rules | **Allowed**: the box is marked, the uploader ticks "This is how it is printed", and it is saved exactly as printed. |

## Approaches considered

1. **OCR fills, the uploader confirms (chosen).** A person audits every detail that matters; no AI cost. Costs the uploader a minute per OR/CR.
2. OCR first with the AI as backup and automatic cross-checks (the earlier draft). Not approved: nobody checked the result.
3. AI told the type. Saves almost nothing and still unchecked.

## How it works

### 1. Upload: what it is, and the photo check

Every uploader goes through `useUploadQueue` / `UploadDropzone` (`src/app/(app)/documents/[plate]/bulk-upload.tsx`): IN (`upload-button.tsx`, `documents/add/add-flow.tsx` → `/api/docs/add`), OUT (`stage-uploaders.tsx` → `/api/docs/upload`), transfer (`stage-uploaders.tsx` → `/api/docs/archive`).

- Each queued photo gets a **required picker**: exactly what it is, from `CHOOSABLE`, limited to the stage (IN: the car's papers; OUT: buyer's ID, deed to the buyer, AR; transfer: OR, CR, PNP clearance, macro-etching).
- The pick is saved as `doc_types` with `doc_types_source = 'manual'` (what "Change what this is" already does), so the checklist (`REQUIRED_BY_CASE`) and `PRIVATE_DOCS` work from it.
- One photo = one paper ("If the OR and CR are in one photo, take one photo of each").
- **The photo check** runs in the browser on every photo (a canvas, nothing sent): blur, dark, faded, glare, too small, on a 1200-px copy, the same measures as the test script. A failing photo shows why, with **Retake** and **Upload as it is** (for a paper that is itself faded or stained). A photo uploaded as it is is marked, so whoever checks it knows. PDFs skip the check.
- Papers other than the OR and CR are done here: saved, `read_status = 'done'`, no reading.

### 2. OR and CR: OCR fills, the uploader checks

1. After upload, an OR or CR photo goes to the OCR container (one at a time) and its screen shows "Reading…".
2. App code (TypeScript, `src/lib/docs/ocr/`, one file per layout: old CR, LTMS CR, big OR, small OR) finds each detail by its label and puts it through the same format rules as typing it (`src/lib/cars/standards.ts`; a chassis of 17 characters with no I, O or Q).
3. As soon as a photo is read, **its check form opens** (the uploader can check the first photo while the next are read). Built on the existing photo viewer (`paper-viewer.tsx`, which already shows the photo beside its values and has an edit form, `editReading`).
   - **CR:** CR number, MV file number, plate (may be blank on the paper), make, series, year model, body type, fuel, chassis, engine/motor, registered owner, encumbered to.
   - **OR:** OR number, date, plate, MV file number, colour, year model, fuel, vehicle type, registered owner (RECEIVED FROM), valid until.
   - Each box shows what OCR read. Values OCR was unsure of (confidence below 0.90, or failing their format) are marked so the eye goes there first; boxes it could not fill are empty.
   - The uploader ticks **Original or Photocopy** and presses **Confirm**.
   - Required to confirm: on the CR, make, series, year model, chassis, engine and registered owner (the plate may be blank, as on many CRs); on the OR, plate, colour, year model, registered owner and valid until. The other boxes may stay empty.
   - A value that breaks MAD's format rules (a chassis that isn't 17 characters on an older or imported car, a body type or fuel not on MAD's list) is marked; the uploader ticks "This is how it is printed" and it is saved exactly as printed. The new chassis rule only marks, never blocks.
4. Confirmed → the reading is saved with `read_by = 'person'`, who confirmed it and when. Until then the photo shows on the car as "Waiting for <name> to check", and the details do not count.
5. If the uploader leaves, the check waits on the car page and they get a Telegram reminder (a new notify category, `paper_to_check`, every role). Anyone in Buying or Documentation can also check it: nobody has to wait for one person.
6. Photos with no uploader in the app (DocsBot, or files put straight into the car's Drive folder and found by the folder sync) wait on the car page as "Say what this is". Buying and Documentation get the `paper_to_check` reminder for them; whoever picks the type of an OR/CR checks it.
7. If OCR is down or slow, or the photo was uploaded as it is and can't be read, the form opens empty and the uploader types the details from the paper: the upload never fails because of OCR.

### 3. Comparing

After a confirm, plain code compares and adds flags on the car (the existing flags, `analyze.ts`, reviewed with `reviewFlag`):
- **OR against CR:** plate, MV file number, year model, fuel, registered owner (`sameName`, `src/lib/docs/names.ts`).
- **Against the car record** (`src/lib/cars/sections.ts`): plate, make, model, year model, colour, body type, fuel, chassis, engine, registered owner, OR expiry. "OR/CR says WHITE, Car Inventory says SILVER."
- **Empty boxes** in the car record (often chassis, engine, registered owner, OR expiry) are filled from the confirmed OR/CR, with the change in the car's history. Boxes that already hold a value are never overwritten.
- **A difference** is a warning on the car. Anyone in Buying or Documentation settles it with one click: "Use the paper's value" (writes it to the car record, in the car's history) or "Keep Car Inventory's". Like today's warnings, open ones are counted before the IN papers are approved (`approveUnit`), and the same people who approve can settle them, so nothing waits on another team.
- For the transfer papers (the new OR and CR), the registered owner is compared with the buyer on MAD's sale instead.

### 4. The AI readers

The document readers (the grokbot IN, OUT and transfer scanners, and the direct Groq/xAI reader) are no longer called for uploads. Photos already pending when this goes live are offered for a pick and, for OR/CR, a check like a new upload. The reader code is removed once the new flow has run for a month.

### 5. The OCR container

- A small Python HTTP service in this repo (`ocr/`): PaddleOCR 3.x, the medium models baked into the image, the thresholds above.
- `POST /read` with the image bytes → the lines (text, confidence, box). It knows nothing about papers; the app does that.
- In `compose.yaml` as a second service of `mad-receipts`: no published ports, `cpus: 1.0`, `memory: 1.5g`, one photo at a time, a healthcheck, logs capped.
- The app finds it through `OCR_URL`. Unset → every OR/CR form opens empty for typing.
- Built on the server by `deploy/update.sh` like the app; the layer cache rebuilds it only when `ocr/` changes. The first build (a few minutes of CPU, about 2–3 GB of disk) at a quiet hour, after checking free disk. It touches only `mad-receipts`.

### 6. Data

A new migration in `supabase/migrations/` (the owner applies it):
- `folder_files.read_by text null check (read_by in ('ocr','ai','person'))`, `checked_by uuid null`, `checked_at timestamptz null`.
- `folder_files.copy_chosen text null check (copy_chosen in ('original','photocopy'))`.
- The OR/CR details are kept in the reading (`details`), with the unit details beside the existing ones; the original OCR values are kept so the audit shows what the person changed.
- Columns named in the sections file as the repo's test requires.

## Accuracy gate before go-live

- About 30 real OR and CR photos collected by staff (old and new CRs, big and small ORs, clear and poor), true values typed once.
- Run on this Mac in the OCR container capped to 1 CPU; photos deleted afterwards.
- Measure how often each detail is filled right, so the uploader's work is small. A wrong value is acceptable here (the person checks it), but it must show.
- The same photos tune the photo check, so it warns about bad photos and rarely about good ones.
- The test script from 2026-12-02 (PaddleOCR settings, the photo-check measures, the label-finding rule) is copied into `ocr/` as the starting point. Unit-test fixtures are OCR output with names, addresses and phone numbers replaced; no real photo is committed.

## Tests

- Unit (vitest): layout code per OR/CR layout on anonymized OCR fixtures; format rules; the comparisons and their flags; the photo-check measures.
- DB (PGlite): the migration.
- Screens: a photo can't be sent without a pick or past a failed check; an OR/CR can't be confirmed with a required box empty or invalid.

## Left to the builder

- Label words per layout; how the layout is told apart.
- Picker and check-form look, within the house components.
- The Python framework, image base and how models are baked in.
- How the OCR queue is kept, as long as one photo at a time reaches the container.
