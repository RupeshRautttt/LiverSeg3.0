"""Build the saved demo cases for the Try it page.

Crops the CT panels out of assets/test_predictions.webp, sends each one to a
running server once, and saves the answer as a static file. The site then
replays these saved answers, so a demo needs no model run.

Run with the project venv:
    .venv\\Scripts\\python.exe tools\\make_demo_cases.py [--port 8000]
"""

import argparse
import json
import urllib.request
from pathlib import Path

import numpy as np
from PIL import Image

BASE = Path(__file__).resolve().parent.parent
FIGURE = BASE / "assets" / "test_predictions.webp"
OUT = BASE / "assets" / "demo"

# (case id, slice number, panel row) for the four rows of the figure
CASES = [(13, 363, 0), (49, 151, 1), (53, 64, 2), (90, 440, 3)]

ROW_BOXES = [(42, 394), (437, 790), (834, 1186), (1229, 1582)]
COL_CT = (36, 389)


def crop_ct(row, pad=24):
    """Take the CT panel, then trim the empty black frame around the body."""
    src = np.asarray(Image.open(FIGURE).convert("RGB"))
    r0, r1 = ROW_BOXES[row]
    c0, c1 = COL_CT
    img = src[r0 + 3:r1 - 2, c0 + 3:c1 - 2]
    grey = img.max(axis=2)
    rows = np.where((grey > 20).any(axis=1))[0]
    cols = np.where((grey > 20).any(axis=0))[0]
    top = max(0, rows.min() - pad)
    bottom = min(img.shape[0], rows.max() + pad)
    left = max(0, cols.min() - pad)
    right = min(img.shape[1], cols.max() + pad)
    return Image.fromarray(img[top:bottom, left:right])


def post(port, path, name):
    data = path.read_bytes()
    req = urllib.request.Request(
        f"http://127.0.0.1:{port}/api/segment",
        data=data,
        headers={"Content-Type": "application/octet-stream",
                 "X-File-Name": name},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=300) as resp:
        return json.loads(resp.read().decode("utf-8"))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8000)
    args = ap.parse_args()

    OUT.mkdir(parents=True, exist_ok=True)
    for case, slice_no, row in CASES:
        img = crop_ct(row)
        name = f"case{case}_slice{slice_no}.png"
        tmp = OUT / name
        img.save(tmp)
        print("crop", name, img.size)
        payload = post(args.port, tmp, name)
        payload["case_id"] = case
        payload["slice_no"] = slice_no
        payload["demo"] = True
        dest = OUT / f"case{case}.json"
        dest.write_text(json.dumps(payload), encoding="utf-8")
        print("saved", dest.name, f"{dest.stat().st_size / 1024:.0f} KB",
              "pixels", payload.get("pixels"))


if __name__ == "__main__":
    main()
