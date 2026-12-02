# The OCR service

PaddleOCR behind a small HTTP server (`server.py`), for the OR and CR photos. The design is `Docs/OCR_READER_DESIGN.md`.

- **On the server** it is the `ocr` service in `compose.yaml` (container `mad-receipts-ocr`), built by `deploy/update.sh` with the app. Only the app reaches it (`OCR_URL`, default `http://ocr:8000`). It is capped to 1 CPU and 1.5 GB and reads one photo at a time (35–60 s each).
- **The first build** downloads PaddlePaddle and the models (about 2–3 GB of disk, a few minutes of CPU). Check the server's free disk first and deploy at a quiet hour. Later deploys reuse Docker's cache unless this folder changes.
- **Turning it off:** `OCR_URL=` (empty) in `/opt/mad-receipts/.env`. The OR/CR check form then opens empty and staff type the details.

## Running it on a Mac (no Docker)

```bash
uv venv --python 3.12 /tmp/ocr-venv && uv pip install --python /tmp/ocr-venv/bin/python -r ocr/requirements.txt
/tmp/ocr-venv/bin/python -I ocr/server.py 8000
curl -s --data-binary @photo.jpg -H 'Content-Type: image/jpeg' http://localhost:8000/read
```

Tests: `/tmp/ocr-venv/bin/python -I ocr/test_server.py` (needs only numpy).

## The accuracy gate (before go-live, and after changing a version or a setting)

1. Staff collect about 30 real OR and CR photos (old and new CRs, the big and the small OR, clear and poor) and type the true values once in a sheet.
2. Keep the photos in a folder **outside** this repository. Run `python -I ocr/tools/try_photos.py <folder> <out folder>` and the app's reader tests on them, and compare with the sheet.
3. Tune the photo-check limits (`src/lib/docs/photo-check.ts`) and the label words (`src/lib/docs/ocr/orcr.ts`) until good photos pass and each detail is filled right most of the time. A wrong value is acceptable (a person checks every value), but it must show.
4. Delete the photos. Never commit a real photo, name, address, phone, plate or chassis number.
