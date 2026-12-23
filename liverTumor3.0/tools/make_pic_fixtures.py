"""Make picture fixtures to test the CT slice checks."""

import random
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

TMP = Path("C:/Users/Acer/AppData/Local/Temp/liverseg_pics")
TMP.mkdir(parents=True, exist_ok=True)
PROJ = Path("C:/Users/Acer/OneDrive/Desktop/liverTumor2.0")

# real axial slice: the top-left CT panel of the published figure
src = np.asarray(Image.open(PROJ / "assets/test_predictions.webp").convert("L"))
cell = src[60:440, 20:410]
rows = np.where((cell < 60).any(axis=1))[0]
cols = np.where((cell < 60).any(axis=0))[0]
ct = Image.fromarray(cell[rows.min() + 8:rows.max() - 8, cols.min() + 8:cols.max() - 8])
ct.save(TMP / "ct_slice.png")
ct.save(TMP / "ct_slice.jpg", quality=88)
ct.save(TMP / "ct_slice.webp", quality=88)
print("ct slice", ct.size)

# colour photo
random.seed(3)
im = Image.new("RGB", (400, 400))
d = ImageDraw.Draw(im)
for y in range(400):
    for x in range(0, 400, 4):
        d.rectangle([x, y, x + 3, y], fill=(x % 256, y % 256, (x + y) % 256))
im.save(TMP / "colour.png")

# page screenshot: white background, dark text bars
im = Image.new("L", (800, 800), 255)
d = ImageDraw.Draw(im)
for y in range(40, 760, 26):
    d.rectangle([40, y, 40 + random.randint(200, 700), y + 10], fill=30)
im.save(TMP / "page.png")

# flat grey square
Image.new("L", (300, 300), 128).save(TMP / "flat.png")

# tiny crop
ct.crop((0, 0, 32, 32)).save(TMP / "tiny.png")

# wide picture of the same slice (wrong shape)
ct.resize((900, 200)).save(TMP / "wide.png")

# not a picture at all
(TMP / "text.png").write_text("this is not a picture", encoding="utf-8")
print("wrote", sorted(p.name for p in TMP.iterdir()))
