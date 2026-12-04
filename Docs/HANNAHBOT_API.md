# Hannah bot API (Sale and transfer)

Three token-protected routes so the Hannah bot (a Grok assistant Hannah of Documentation drives in Telegram) can do on a sold car's **Sale and transfer** tab what a person does there. MAD has no Telegram code for this: the owner connects the bot to these routes.

Host: `https://mad.dryveph.io`. Every route needs `Authorization: Bearer <HANNAHBOT_API_TOKEN>` (not DocsBot's token). Send `User-Agent: MAD-grokbot/1.0` (never the default Python one: Cloudflare blocks it with 403). With the variable empty the routes answer **503** and write nothing. A login session is not used. The logic is in `src/lib/docs/bot-hannah.ts`; it calls the same functions as the staff tab.

Hannah still needs her own MAD login to open the links the routes return.

## Routes

### `GET /api/bot/docs/car?plate=NKF4771`

Looks a car up. Writes nothing. The plate is normalised (`NKF 4771` becomes `NKF4771`) and must be 5 to 8 letters or digits. **404** when MAD has neither a folder row nor a car record for it.

Returns `plate`, `unit_id` (the car record id, or `null` when there is only a folder row), `name`, `sold`, `recipient` (Settings, Transmittal receiver, default Jepthee Ramos), the links `sale_url` (`?tab=sale`), `handoff_url` (`#handoff`) and `transfer_url` (`#stage-transfer`), `folder` (linked, location, folder_url), `handoff` (dates, note, ticks, `next` step, `can_handoff` and the button's reason when it cannot be pressed) and `papers_back` (have, total, missing, pending, failed, scanning, approved, files).

### `POST /api/bot/docs/transfer`

Adds papers to **Papers back from the transfer**, like the uploader on the tab. `multipart/form-data`:

- `plate` (required)
- `file` (one or more; `files` also works): JPEG, PNG, WebP, HEIC or PDF. The bytes decide the type. Photos are turned into an upright JPEG (at most 2400 px) before anything is saved; PDFs are passed through.
- `tag` (optional, one for the whole request): `OR`, `CR`, `PNP clearance`, `Macro-etching` or `Other`. Without it the paper is `Other` and the transfer scanner places it, as on the tab.

Each file goes through `uploadArchive` with `kind: "transfer"`: filed in the car's Drive folder as `NEWOWNER_…`, a `folder_files` row, and the `docs.transfer_paper_add` audit line, all as **Grokbot for Hannah**. After the batch, when `DOCS_READER=grokbot`, the transfer scanner is scheduled once. MAD does not write the SOLD INFORMATION sheet here: the scanner's own callback queues that job when the new OR/CR are read.

The car must be in MAD (**404**) with its folder linked (**409**). Limits: 20 files, 30 MB a file as sent, 95 MB a request, 8 MB a file after conversion (**413**). A file that is not a photo or PDF, or a photo that cannot be opened, is **415**. Nothing is written when any of these fail.

If a later file fails after earlier ones were saved, the answer is **422** with the files already filed. Send only the rest.

### `POST /api/bot/docs/handoff`

Presses **Handed off to {recipient}**. JSON:

```json
{ "plate": "NKF4771", "note": "optional, 300 characters at most", "checked": ["or", "cr"], "confirm_incomplete": false }
```

`checked` are the paper keys the card ticks; leave it out to keep the ticks already saved. The same rule as the button applies first (the folder must be in Sold or the car sold, and the papers not already out: **409** with the reason). Then `handoffUnit` and `recordHandoff(..., "submitted")` run as **Grokbot for Hannah**. When papers are missing or not ticked, the answer is **409** with `needs_confirm: true` and the `missing` list; ask Hannah and send again with `confirm_incomplete: true`. A second handoff while the papers are out is **409**. `register_recorded: false` means the handoff stands but the register note failed (the button only logs that too). No Telegram message and no sheet job are sent; the 3-day reminders start as usual.

## Idempotency

Without a key, each transfer request adds its files, so a client retry can file a paper twice (the same as pressing upload twice).

Send `Idempotency-Key` (1 to 128 visible characters, for example the Telegram message id) to make a retry safe. A finished answer (a 200, or a transfer 422 that filed some files) is kept 24 hours per route and key: the same key and plate gets the same answer and writes nothing; the same key for another plate is **409**. A request that failed before writing anything is not kept.

## Errors

Every error is `{ "ok": false, "error": "…" }`. 400 bad input, 401 wrong token, 404 plate not in MAD, 409 conflict with the car's state, 413 too large, 415 wrong file, 422 Drive or database failure (not 5xx, so Cloudflare keeps the body), 429 busy (two requests at a time across the three routes; `Retry-After: 30`), 503 not set up.

## Setup (owner)

1. Apply `supabase/migrations/20261203000097_hannahbot.sql` in the Supabase SQL editor. It adds the switched-off Documentation account **Grokbot for Hannah** (`00000000-0000-4000-8000-00000000a4a1`, no password, banned) and the `hannahbot_idempotency` table. Do not enable the account. The Users page shows it as a disabled Documentation account, like DocsBot.
2. Put `HANNAHBOT_API_TOKEN=<openssl rand -hex 32>` in `/opt/mad-receipts/.env` only, then restart only the `mad-receipts` container.
