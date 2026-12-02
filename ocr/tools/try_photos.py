"""The 2026-12-02 test, kept for the accuracy gate (ocr/README.md). Usage: python -I ocr/tools/try_photos.py <photo folder> [out folder]
For each photo: a quality check (blur, dark, small), the OCR text with its confidence, and a guess at plate / chassis / motor / make / owner.
Writes results.md (one table) and <photo>.txt (every line read) to the out folder."""
import re
import sys
from pathlib import Path

import cv2
import numpy as np

# shortcut: thresholds picked by eye, tune them on the real photos
BLUR_MIN = 120      # Laplacian variance on a 1200px-wide copy; lower = blurry
DARK_MAX = 70       # mean brightness 0-255; lower = too dark
CONTRAST_MIN = 90   # ink-to-paper difference; lower = faded, text hard to tell from paper
GLARE_MAX = 0.08    # share of pure-white pixels; higher = flash or light reflection
SIDE_MIN = 900      # shortest side in pixels
UNSURE = 0.90       # a field read below this confidence counts as unsure

FIELDS = {  # label words -> pattern the value must match (spaces removed, uppercase)
    "plate": (("PLATE",), re.compile(r"^[A-Z]{3}\d{3,4}$|^[A-Z]{2}\d{4}$|^\d{4}[A-Z]{2}$")),
    "chassis": (("CHASSIS",), re.compile(r"^[A-Z0-9]{10,17}$")),
    "motor": (("MOTOR", "ENGINE"), re.compile(r"^[A-Z0-9\-]{5,20}$")),
    "make": (("MAKE",), re.compile(r"^[A-Z\-]{2,20}$")),
    "owner": (("OWNER", "RECEIVED FROM"), re.compile(r"^[A-Z ,.\-Ñ]{5,60}$")),
}


LABEL_WORDS = ("PLATE", "MAKE", "SERIES", "MOTOR", "ENGINE", "CHASSIS", "OWNER", "YEAR", "MODEL", "NAME", "CERTIFICATE", "ENCUMBERED", "ADDRESS", "DETAILS")


def quality(img: np.ndarray) -> tuple[list[str], dict]:
    h, w = img.shape[:2]
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    small = cv2.normalize(cv2.resize(gray, (1200, int(h * 1200 / w))), None, 0, 255, cv2.NORM_MINMAX)
    blur = float(cv2.Laplacian(small, cv2.CV_64F).var())
    light = float(gray.mean())
    lo, hi = np.percentile(gray, [1, 99]); contrast = float(hi - lo)  # darkest ink vs lightest paper; a page is mostly paper, so not the spread of all pixels
    glare = float((gray >= 252).mean())
    problems = []
    if blur < BLUR_MIN: problems.append("blurry")
    if light < DARK_MAX: problems.append("dark")
    if contrast < CONTRAST_MIN: problems.append("faded / low contrast")
    if glare > GLARE_MAX: problems.append("glare")
    if min(h, w) < SIDE_MIN: problems.append("too small")
    return problems, {"blur": round(blur), "light": round(light), "contrast": round(contrast), "size": f"{w}x{h}"}


def boxes(res) -> list[dict]:
    texts, scores, polys = res["rec_texts"], res["rec_scores"], res["rec_polys"]
    out = []
    for t, s, p in zip(texts, scores, polys):
        p = np.asarray(p, dtype=float)  # the boxes come as int16: squaring them overflowed
        out.append({"text": t, "score": float(s), "x0": p[:, 0].min(), "x1": p[:, 0].max(), "y0": p[:, 1].min(), "y1": p[:, 1].max()})
    return out


def clean(t: str) -> str:
    return re.sub(r"\s+", "", t.upper())


def find(field: str, bs: list[dict]) -> tuple[str, float] | None:
    """The value next to the field's label: the rest of the label's own line, else the nearest box to its right or just below."""
    labels, pattern = FIELDS[field]
    for lab in bs:
        up = lab["text"].upper()
        hit = next((l for l in labels if l in up), None)
        if not hit:
            continue
        rest = up.split(hit, 1)[1].lstrip(" :.-NO")
        if field == "owner":
            if pattern.match(rest.strip()) and not any(w in rest for w in LABEL_WORDS): return rest.strip(), lab["score"]
        elif rest and pattern.match(clean(rest)):
            return clean(rest), lab["score"]
        hgt = lab["y1"] - lab["y0"]
        near = []
        for b in bs:
            if b is lab or any(w in b["text"].upper() for w in LABEL_WORDS): continue
            right = abs((b["y0"] + b["y1"]) / 2 - (lab["y0"] + lab["y1"]) / 2) < hgt and b["x0"] > lab["x0"]
            below = (lab["y1"] - hgt * 0.5 < (b["y0"] + b["y1"]) / 2 < lab["y1"] + hgt * 3  # by its middle: the wider boxes overlap the label
                     and b["x1"] > lab["x0"] - hgt * 2 and b["x0"] < lab["x1"] + hgt * 8)
            if right or below:
                near.append(((b["y0"] - lab["y0"]) ** 2 + (b["x0"] - lab["x0"]) ** 2, b))
        for _, b in sorted(near, key=lambda n: n[0]):
            v = b["text"].upper().strip() if field == "owner" else clean(b["text"])
            if pattern.match(v):
                return v, b["score"]
    if field == "chassis":  # no label found: any 17-character VIN on the page
        for b in bs:
            v = clean(b["text"])
            if re.fullmatch(r"[A-HJ-NPR-Z0-9]{17}", v): return v, b["score"]
    return None


def main() -> None:
    src = Path(sys.argv[1]).expanduser()
    out = Path(sys.argv[2] if len(sys.argv) > 2 else "results").expanduser()
    out.mkdir(parents=True, exist_ok=True)
    photos = sorted(p for p in src.iterdir() if p.suffix.lower() in {".jpg", ".jpeg", ".png", ".webp", ".heic"})
    from paddleocr import PaddleOCR
    ocr = PaddleOCR(lang="en", use_doc_orientation_classify=True, use_doc_unwarping=False, use_textline_orientation=True,
                    # lower thresholds: the default missed the CR owner's line under the seal; the faster mobile models dropped the OR's RECEIVED FROM label, so the default (medium) models stay
                    text_det_thresh=0.2, text_det_box_thresh=0.4, text_det_unclip_ratio=2.0)
    rows = ["| Photo | Quality | Avg conf | Plate | Chassis | Motor | Make | Owner |", "|---|---|---|---|---|---|---|---|"]
    for p in photos:
        img = cv2.imread(str(p))
        if img is None:
            rows.append(f"| {p.name} | could not open | | | | | | |"); continue
        problems, q = quality(img)
        bs = boxes(next(iter(ocr.predict(str(p)))))
        avg = sum(b["score"] for b in bs) / len(bs) if bs else 0
        if avg < 0.85: problems.append("unclear text")
        (out / f"{p.stem}.txt").write_text("\n".join(f"{b['score']:.2f}  {b['text']}" for b in bs))
        cells = []
        for f in FIELDS:
            r = find(f, bs)
            cells.append("—" if not r else f"{r[0]}" + (" ⚠️" if r[1] < UNSURE else ""))
        qual = ("❌ " + ", ".join(problems) if problems else "✅ ok") + f" <br>blur {q['blur']}, light {q['light']}, {q['size']}"
        rows.append(f"| {p.name} | {qual} | {avg:.2f} | " + " | ".join(cells) + " |")
        print(p.name, problems or "ok", cells, flush=True)
    (out / "results.md").write_text("\n".join(rows) + "\n\n⚠️ = read with confidence below %.2f. — = not found.\n" % UNSURE)
    print("written", out / "results.md")


if __name__ == "__main__":
    main()
