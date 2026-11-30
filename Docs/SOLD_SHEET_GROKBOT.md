# The sheet grokbot and MAD: how a sold car gets into SOLD INFORMATION

Today staff send photos to the sheet grokbot in Telegram and it writes the **SOLD - FOR TRANSFER** tab of the SOLD INFORMATION sheet
(`1wL7-ZeCPwu_BXRg16nhlODwNKIhDTa7Q5xq1GY5Tyo4`). From now on staff upload the same photos **in MAD** (the car's Sale and transfer tab, or
Sold information). MAD keeps them (a private store, not the car's Drive folder) and sends the grokbot **one job**; the grokbot writes the sheet exactly as it does now
(the row rules, the CHANGELOG tab, the colours) and answers MAD with what it did. MAD then copies the tab again and shows the staff the answer.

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
  "note": "corporate buyer, see Secretary's Certificate",
  "requested_by": "Ella Santos",

  "files": [
    { "file_id": "6d1f…", "name": "20261130064221_cr.jpg", "doc": "cr", "url": "https://<project>.supabase.co/storage/v1/object/sign/sold-sheet/NKF4771/…?token=…" },
    { "file_id": "8a2e…", "name": "20261130064222_or.jpg", "doc": "or", "url": "https://<project>.supabase.co/storage/v1/object/sign/sold-sheet/NKF4771/…?token=…" },
    { "file_id": "91c4…", "name": "20261130064223_id.jpg", "doc": "buyer_id", "url": "https://<project>.supabase.co/storage/v1/object/sign/sold-sheet/NKF4771/…?token=…" }
  ]
}
```

| Field | Meaning |
|---|---|
| `kind` | What happened, the same events staff send in Telegram today: `new_sale` (a sold car: fill A–K, P–S, V, W, X, Z), `transferred_cr` (the transferred CR is back: check its owner against X, highlight yellow or flag), `transferred_orcr` (write "MM/DD/YYYY DOCS ON HAND BY HAN" in AH), `release` (write "MM/DD/YYYY RELEASE TO CLIENT" in AI and highlight green). |
| `plate` | The car, letters and digits only. For `new_sale` it is the plate MAD knows; read the CR's own plate too and flag a difference. |
| `row`, `between`, `replace` | Optional: "write in row N", "insert between rows X and Y" (`[x, y]`), "you may overwrite". Null means: follow your rules (the next empty row of the month, never overwrite, never delete). |
| `sales_agent`, `date_sold`, `transmission`, `agreed_price`, `buyer_address` | What staff tell you today in the chat. `date_sold` is `YYYY-MM-DD` (write it as MM/DD/YYYY). `agreed_price` is a number of pesos or null (then use the amount written on the CR/OR, or flag it). `buyer_address` null means: use the buyer's ID. |
| `note` | Anything else the staff typed. |
| `files[].doc` | What staff said the photo is: `cr`, `or`, `buyer_id`, `deed`, `secretary_certificate`, `release_note`, `other`. Read every photo anyway; a mislabelled one is fine. |
| `files[].url` | A signed link to the photo as a JPEG of at most 2400 px (HEIC is converted in the browser). No login or header is needed; each link works for **90 minutes**, so download them early. A job that waited longer than that has stale links: answer `ok: false` with "links expired" and the person sends it again. |

## 2. grokbot → MAD: the answer

When the sheet is written (or when you stop), `POST <callback_url>` with `Authorization: Bearer <callback_token>` (the token of this job, not the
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

Everything in the sheet stays as the grokbot does it today: which row, inserting instead of overwriting, never deleting, the column formats
(₱x,xxx.00, MM/DD/YYYY), AA–AF untouched, the CHANGELOG, the yellow and green highlights, and leaving hand edits alone.
MAD reads the tab **by column letter (A–AI)** and the row colour (yellow: transferred CR back; green: released), so please keep those places.
