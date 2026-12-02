"""MAD's OCR service: PaddleOCR behind a tiny HTTP server, for the OR and CR photos (Docs/OCR_READER_DESIGN.md).

  GET  /health  -> 200 {"ok": true} once the models are loaded
  POST /read    -> the image bytes as the body (image/jpeg, image/png or image/webp, at most 8 MB)
                   200 {"lines": [{"text": str, "score": float, "box": [x0, y0, x1, y1]}]}
                   400 {"error": "..."} for an empty or unreadable image

It knows nothing about papers: the app finds the values. One photo at a time (a single-threaded server), so it never takes more than the
one CPU it is given. It logs the size, the number of lines and the time of each photo, never the text it read.
"""
import json
import sys
import time
from http.server import BaseHTTPRequestHandler, HTTPServer

MAX_BYTES = 8 * 1024 * 1024
TYPES = {"image/jpeg", "image/png", "image/webp"}
# The settings from the 2026-12-02 test: the lower thresholds found the CR owner's line under the LTO seal; the default (medium) models,
# because the faster mobile ones dropped the OR's "RECEIVED FROM" label.
SETTINGS = dict(lang="en", use_doc_orientation_classify=True, use_doc_unwarping=False, use_textline_orientation=True,
                text_det_thresh=0.2, text_det_box_thresh=0.4, text_det_unclip_ratio=2.0)

_ocr = None


def engine():
    global _ocr
    if _ocr is None:
        from paddleocr import PaddleOCR  # imported here so the tests run without PaddleOCR
        _ocr = PaddleOCR(**SETTINGS)
    return _ocr


def to_lines(result) -> list[dict]:
    """One PaddleOCR result as the lines the app reads. The boxes come as int16: made floats before any arithmetic (squaring overflowed)."""
    out = []
    for text, score, poly in zip(result["rec_texts"], result["rec_scores"], result["rec_polys"]):
        xs = [float(p[0]) for p in poly]
        ys = [float(p[1]) for p in poly]
        out.append({"text": str(text), "score": float(score), "box": [min(xs), min(ys), max(xs), max(ys)]})
    return out


def read_image(data: bytes) -> list[dict]:
    import cv2
    import numpy as np
    img = cv2.imdecode(np.frombuffer(data, dtype=np.uint8), cv2.IMREAD_COLOR)
    if img is None:
        raise ValueError("That is not a picture that can be opened.")
    return to_lines(next(iter(engine().predict(img))))


class Handler(BaseHTTPRequestHandler):
    def _send(self, status: int, body: dict) -> None:
        raw = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        if self.path == "/health":
            self._send(200, {"ok": True})
        else:
            self._send(404, {"error": "not found"})

    def do_POST(self):
        if self.path != "/read":
            return self._send(404, {"error": "not found"})
        kind = (self.headers.get("Content-Type") or "").split(";")[0].strip().lower()
        size = int(self.headers.get("Content-Length") or 0)
        if kind not in TYPES:
            return self._send(400, {"error": "Send a JPEG, PNG or WebP picture."})
        if size <= 0 or size > MAX_BYTES:
            return self._send(400, {"error": "The picture is empty or larger than 8 MB."})
        started = time.time()
        try:
            lines = read_image(self.rfile.read(size))
        except ValueError as err:
            return self._send(400, {"error": str(err)})
        print(f"[ocr] read bytes={size} lines={len(lines)} seconds={time.time() - started:.1f}", flush=True)
        self._send(200, {"lines": lines})

    def log_message(self, *_):  # the default logs every request line; the one line above is enough
        pass


def main() -> None:
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
    engine()  # load the models before saying healthy
    print(f"[ocr] ready on {port}", flush=True)
    HTTPServer(("0.0.0.0", port), Handler).serve_forever()


if __name__ == "__main__":
    main()
