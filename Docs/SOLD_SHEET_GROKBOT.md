# The sheet grokbot and MAD: how a sold car gets into SOLD INFORMATION

Today staff send photos to the sheet grokbot in Telegram and it writes the **SOLD - FOR TRANSFER** tab of the SOLD INFORMATION sheet
(`1wL7-ZeCPwu_BXRg16nhlODwNKIhDTa7Q5xq1GY5Tyo4`). From now on **MAD sends them by itself**, from what staff already do in MAD, with nothing to type:

| In MAD | The job (`kind`) | What it carries |
|---|---|---|
| Sales approve a car's **OUT documents** | `new_sale` | the car's own OR and CR (its IN documents), the buyer's ID and the deed (OUT), and the sale from MAD's records (the 2026 Sales Passbook): date sold, agreed price, sales agent, buyer address; the transmission from the car record |
| The transfer scanner has read the **papers back from the transfer** (Sale and transfer tab) | `transferred_orcr` (the new OR and CR) or `transferred_cr` (the new CR alone) | the new OR and/or CR |
| Documentation marks the **originals released** | `release` | `released_on` and `released_to`; no photo |
| Documentation (or an Admin) **writes to you** on the car's Sale and transfer tab | `message` | `note`: what they ask, in their own words; `row`: the car's row as MAD last copied it; no photo |
| Documentation sets the **sales agent**, or settles a difference between the sheet and MAD | `correction` | `set`: the cells to write and their values; `note`: the same in words; `row` |

The same photos for the same event, or the same release day, are never sent twice. The grokbot writes the sheet exactly as it does now
(the row rules, the CHANGELOG tab, the colours) and answers MAD with what it did. MAD then copies the tab again and shows the answer on the car's
Sale and transfer tab.

MAD never writes the sheet. The grokbot never writes MAD's database.

This uses the same protocol as MAD's scanner bots (`src/lib/grokbot/client.ts`), so nothing new is needed on MAD's side except the bot's address.

## Setup

On MAD's server, in `/opt/mad-receipts/.env` (this project only):

```bash
GROKBOT_SOLD_SHEET_WEBHOOK_URL=https://…   # the grokbot's webhook for this job
GROKBOT_SOLD_SHEET_WEBHOOK_SECRET=…        # a long random secret both sides know (openssl rand -hex 32)
```

`GROKBOT_CALLBACK_SECRET` and `APP_BASE_URL` (already set for the scanners) sign and address the answers. Until the two lines above are set,
uploads are kept and the job waits.

## 1. MAD → grokbot: the job

`POST <GROKBOT_SOLD_SHEET_WEBHOOK_URL>`

Headers: `Content-Type: application/json`, `Authorization: Bearer <GROKBOT_SOLD_SHEET_WEBHOOK_SECRET>`. Check the secret; refuse anything else.
Answer this request at once with `200` (or `202`) and do the work after: MAD waits at most 30 seconds for this first answer. A `5xx` or no answer
makes MAD try again later; a `4xx` fails the job.

```json
{
  "job_id": "sold_sheet_update-3f9c1a2b7d",
  "action": "sold_sheet_update",
  "today": "2026-11-30",
  "callback_url": "https://mad.dryveph.io/api/grokbot/callback",
  "callback_token": "…",
  "sheet_id": "1wL7-ZeCPwu_BXRg16nhlODwNKIhDTa7Q5xq1GY5Tyo4",

  "kind": "new_sale",
  "plate": "NKF4771",
  "row": null,
  "between": null,
  "replace": false,

  "sales_agent": "DAVID",
  "date_sold": "2026-11-28",
  "transmission": "AT",
  "agreed_price": 460000,
  "buyer_address": null,
  "note": null,
  "requested_by": "Ella Santos",

  "files": [
    { "file_id": "6d1f…", "name": "20261130064221_cr.jpg", "doc": "cr", "url": "https://mad.dryveph.io/api/docs/scan-file/…" },
    { "file_id": "8a2e…", "name": "20261130064222_or.jpg", "doc": "or", "url": "https://mad.dryveph.io/api/docs/scan-file/…" },
    { "file_id": "91c4…", "name": "20261130064223_id.jpg", "doc": "buyer_id", "url": "https://mad.dryveph.io/api/docs/scan-file/…" }
  ]
}
```

| Field | Meaning |
|---|---|
| `kind` | What happened, the same events staff send in Telegram today: `new_sale` (a sold car: fill A–K, P–S, V, W, X, Z), `transferred_cr` and `transferred_orcr` (the transferred CR is back: AH "NER9658  11/27/26 DOCS ON HAND", AD "COMPLETED", row yellow; flag a CR owner that is not X), `release` (AI "11/27/26 RELEASE TO CLIENT" or "11/27/26 RELEASE TO GDFI STEFF", AD "COMPLETED", row green). The exact rules, the same as for photos sent in Telegram, are in `GROKBOT_SOLD_SHEET_ROUTINE.md`. |
| `plate` | The car, letters and digits only. For `new_sale` it is the plate MAD knows; read the CR's own plate too and flag a difference. |
| `row`, `between`, `replace` | For the events: null / false, follow your rules (the next empty row of the month, never overwrite, never delete). For `message` and `correction`: `row` is the car's row as MAD last copied it (check the plate in E before writing). |
| `sales_agent`, `date_sold`, `transmission`, `agreed_price`, `buyer_address` | What staff told you in the chat, now from MAD's records (null when MAD does not know it). `date_sold` is `YYYY-MM-DD` (write it as MM/DD/YYYY). `agreed_price` is a number of pesos or null (then use the amount written on the CR/OR, or flag it). `buyer_address` null means: use the buyer's ID. |
| `note` | `message`: what the person asks, in their words: do it, or say plainly why not. `correction`: the same request in words. Null for the other kinds. |
| `set` | `correction` only: `{ "sales_agent": "SWEET", "date_sold": "2026-11-26", "agreed_price": 1000000, "buyer": "EDGAR ARSONADO BUTON" }` (any of the four). Write each in the car's row (`row`; find the plate when it is null): A the sales agent, W the date sold (MM/DD/YYYY), V the agreed price (₱x,xxx.00), X the buyer. Answer `did: "updated"` with the cells in `changes`. |
| `released_on`, `released_to` | `release` only: the day the originals went out (`YYYY-MM-DD`) and to whom (the buyer, or the financing company). |
| `files[].doc` | What MAD's scanner found the photo to be: `cr`, `or`, `buyer_id`, `deed`, `secretary_certificate`. Read every photo anyway. |
| `files[].url` | A signed link to the photo as a JPEG (Google's preview of the file in the car's Drive folder, at most 1600 px). No login or header is needed; each link works for **90 minutes**, so download them early. A job that waited longer than that has stale links: answer `ok: false` with "links expired". |

### The test ping

The **Test: Sheet grokbot** button on MAD's Sync jobs page sends a job with `"action": "ping"` and no sheet fields. Do not touch the sheet:
answer the callback at once with exactly

```json
{ "job_id": "<the job's job_id>", "ok": true, "action": "ping", "pong": true }
```

MAD shows the test as passed only when `pong` is `true`. Any other answer (for example `"ok": false, "error": "unknown action"`) shows as
"The bot answered, but not with a pong".

## 2. grokbot → MAD: the answer

When the sheet is written (or when you stop), `POST <callback_url>` with `User-Agent: MAD-grokbot/1.0` (never the default Python one: Cloudflare blocks it with 403), `Authorization: Bearer <callback_token>` (the token of this job, not the
webhook secret) and a JSON body. Answer once per job: a second answer gets `409`.

Done:

```json
{
  "job_id": "sold_sheet_update-3f9c1a2b7d",
  "ok": true,
  "result": {
    "tab": "SOLD - FOR TRANSFER",
    "row": 377,
    "did": "added",
    "changes": [
      { "cell": "E377", "before": "", "after": "NKF4771", "source": "CR" },
      { "cell": "X377", "before": "", "after": "JUAN DELA CRUZ", "source": "buyer's ID" },
      { "cell": "V377", "before": "", "after": "₱460,000.00", "source": "agreed price from MAD" }
    ],
    "flags": ["The chassis number on the CR is hard to read: check J377 (\"MR2B…\")."],
    "summary": "Added NKF4771 in row 377 (November 2026), sold by DAVID to JUAN DELA CRUZ for ₱460,000.00 on 11/28/2026. One thing to check: the chassis number."
  }
}
```

`did` is `added` (an empty row), `inserted` (a new row between two), `updated` (cells of an existing row: `transferred_cr`, `transferred_orcr`,
`release`, or `replace`) or `nothing` (with a flag saying why). `changes` lists every cell you wrote, the same as the CHANGELOG lines.
`flags` are the things for a person to check (an unclear digit, a CR owner that does not match the buyer, a missing price). `summary` is
one or two plain sentences for the staff member; MAD shows it as it is.

Could not do it:

```json
{ "job_id": "sold_sheet_update-3f9c1a2b7d", "ok": false, "error": "The CR photo is too blurry to read the plate. Send a clearer photo.", "result": { "flags": ["CR: plate unreadable"] } }
```

MAD's answers to your callback: `200` received; `401` the token does not match this job; `404` unknown job; `409` already answered;
`413` over 512 KB; `400` not valid JSON.

## 3. What MAD does with the answer

It stores the answer on the request, copies the SOLD - FOR TRANSFER tab again (so Sold information and the car's Sale and transfer tab show the new
row), and shows the `summary` and the `flags` to the person who uploaded. A failed job is shown with its `error`; a job with no answer after 30 minutes is closed as failed.
The person sends it again from the same form.

## Rules that stay the grokbot's

A green row's LIAISON STATUS (AD) is always `COMPLETED`: the bot sets it after every change it makes (`GROKBOT_SOLD_SHEET_ROUTINE.md`, section 3).

Everything in the sheet stays as the grokbot does it today: which row, inserting instead of overwriting, never deleting, the column formats
(₱x,xxx.00, MM/DD/YYYY), AA–AF untouched, the CHANGELOG, the yellow and green highlights, and leaving hand edits alone.
MAD reads the tab **by column letter (A–AI)** and the row colour (yellow: transferred CR back; green: released), so please keep those places.
