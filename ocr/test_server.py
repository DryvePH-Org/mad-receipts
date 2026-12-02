"""Run from the repo root: python3 -I -m unittest ocr/test_server.py (no PaddleOCR needed)."""
import sys
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from server import to_lines  # noqa: E402


def poly(x0, y0, x1, y1):
    return np.array([[x0, y0], [x1, y0], [x1, y1], [x0, y1]], dtype=np.int16)


class ToLines(unittest.TestCase):
    def test_to_lines_boxes(self):
        result = {"rec_texts": ["PLATE NO.", "ZZT4821"], "rec_scores": [0.99, 0.97], "rec_polys": [poly(10, 20, 110, 40), poly(12, 50, 90, 70)]}
        lines = to_lines(result)
        self.assertEqual(lines, [
            {"text": "PLATE NO.", "score": 0.99, "box": [10.0, 20.0, 110.0, 40.0]},
            {"text": "ZZT4821", "score": 0.97, "box": [12.0, 50.0, 90.0, 70.0]},
        ])
        self.assertIsInstance(lines[0]["box"][0], float)

    def test_to_lines_big_coordinates(self):
        lines = to_lines({"rec_texts": ["MAKE"], "rec_scores": [0.9], "rec_polys": [poly(1000, 900, 1200, 950)]})
        self.assertEqual(lines[0]["box"][2], 1200.0)
        x0, y0 = lines[0]["box"][0], lines[0]["box"][1]
        self.assertEqual((1200.0 - x0) ** 2 + (950.0 - y0) ** 2, 200.0 ** 2 + 50.0 ** 2)  # no int16 wrap


if __name__ == "__main__":
    unittest.main()
