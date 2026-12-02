"""Print what the OCR service would return for photos, as the app's OcrLine objects (one JSON file per photo).
Usage: python -I ocr/tools/dump_lines.py <out folder> <photo> [<photo> ...]
For making test fixtures: replace every name, address, phone and number in the output by hand before committing it (ocr/README.md)."""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from server import read_image  # noqa: E402

out = Path(sys.argv[1])
out.mkdir(parents=True, exist_ok=True)
for photo in sys.argv[2:]:
    lines = read_image(Path(photo).read_bytes())
    rows = [{"text": l["text"], "score": round(l["score"], 3), "x0": round(l["box"][0]), "y0": round(l["box"][1]), "x1": round(l["box"][2]), "y1": round(l["box"][3])} for l in lines]
    (out / f"{Path(photo).stem}.json").write_text(json.dumps(rows, indent=1) + "\n")
    print(photo, len(rows), "lines")
