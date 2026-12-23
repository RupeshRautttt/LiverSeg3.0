"""Checks that an uploaded picture is a real axial CT slice.

The browser runs the same checks (see js/try.js) before anything is sent.

Rules:
  - the bytes match a real PNG, JPEG or WebP file;
  - the picture is a sane size and roughly square;
  - it is greyscale (a CT slice has no colour);
  - it has a dark border and dark background (air around the body);
  - it is not flat, and it holds bright structures (bone, contrast).
"""

import numpy as np

MIN_SIDE = 64
MAX_SIDE = 4096
MIN_ASPECT = 0.33
MAX_ASPECT = 3.0
MIN_CONTRAST = 12.0
MIN_DARK = 0.08
MIN_BRIGHT = 0.002
MAX_CHROMA = 14.0
MAX_BORDER = 110.0
SAMPLE = 192

IMAGE_EXTS = (".png", ".jpg", ".jpeg", ".webp")


def ext_kind(name):
    low = name.lower()
    if low.endswith(".png"):
        return "png"
    if low.endswith(".jpg") or low.endswith(".jpeg"):
        return "jpeg"
    if low.endswith(".webp"):
        return "webp"
    return None


def sniff(head):
    if head[:8] == b"\x89PNG\r\n\x1a\n":
        return "png"
    if head[:3] == b"\xff\xd8\xff":
        return "jpeg"
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "webp"
    return None


def load_slice(path):
    """The picture as a full size uint8 grey array."""
    from PIL import Image

    with Image.open(path) as im:
        im.load()
        return np.asarray(im.convert("L"), np.uint8)


def stats_of(gray):
    """Numbers used by the scan checks. `gray` is a 2D float array 0-255."""
    h, w = gray.shape
    band = max(1, int(round(min(h, w) * 0.05)))
    border = np.concatenate([
        gray[:band].ravel(), gray[-band:].ravel(),
        gray[:, :band].ravel(), gray[:, -band:].ravel(),
    ])
    return {
        "mean": float(gray.mean()),
        "contrast": float(gray.std()),
        "dark": float((gray < 40).mean()),
        "bright": float((gray > 180).mean()),
        "border": float(border.mean()),
        "size": [int(w), int(h)],
    }


def analyse(path):
    """Return (ok, detail, info). Never raises for a bad file."""
    from PIL import Image

    try:
        with Image.open(path) as im:
            im.load()
            w, h = im.size
            scale = SAMPLE / float(max(w, h))
            small = im.convert("RGB")
            if scale < 1:
                small = small.resize((max(1, int(round(w * scale))),
                                      max(1, int(round(h * scale)))), Image.LANCZOS)
            arr = np.asarray(small, np.float32)
    except Exception:  # noqa: BLE001
        return False, "The picture could not be opened. The file is damaged or the name is wrong.", {}

    chroma = float(np.mean(arr.max(axis=2) - arr.min(axis=2)))
    gray = arr @ np.array([0.299, 0.587, 0.114], np.float32)
    st = stats_of(gray)
    st["chroma"] = chroma
    st["size"] = [int(w), int(h)]

    if w < MIN_SIDE or h < MIN_SIDE:
        return False, f"The picture is {w} x {h} pixels. It must be at least {MIN_SIDE} x {MIN_SIDE}.", st
    if w > MAX_SIDE or h > MAX_SIDE:
        return False, f"The picture is {w} x {h} pixels. The limit is {MAX_SIDE} x {MAX_SIDE}.", st
    aspect = w / float(h)
    if aspect < MIN_ASPECT or aspect > MAX_ASPECT:
        return False, f"The picture is {w} x {h}, which is too wide or too tall for a CT slice.", st
    if chroma > MAX_CHROMA:
        return False, "This is a colour picture. A CT slice is greyscale.", st
    if st["border"] > MAX_BORDER:
        return False, "There is no dark edge around the picture. A CT slice has black air around the body, so a scan or a page screenshot is not accepted.", st
    if st["dark"] < MIN_DARK:
        return False, "The picture has almost no dark background. A CT slice is mostly black around the body.", st
    if st["contrast"] < MIN_CONTRAST:
        return False, "The picture is nearly one flat tone. A CT slice shows tissue, bone and air.", st
    if st["bright"] < MIN_BRIGHT:
        return False, "The picture is too dark and has no bright tissue or bone. It does not look like a CT slice.", st

    return True, "", st
