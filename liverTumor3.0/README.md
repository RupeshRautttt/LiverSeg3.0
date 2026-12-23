# LiverSeg 3.0 — website

Static site plus a small Python server. No build step, no npm, no framework.

Version 3 keeps the v2 model and its preprocessing exactly as they are. The
website changed: a new look, a "What is new in v3" section on the overview, an
anchor list on the model card, and a "What the output means" panel on the
workbench. The workbench also gained an uncertainty view, which uses the
softmax scores the model already produces.

## Look at it

Open `index.html` directly, or start the server (needed for uploads):

```bash
cd C:/Users/Acer/OneDrive/Desktop/liverTumor3.0
python server.py
```

The server prints `LiverSeg running at http://127.0.0.1:<port>`. Open that
address. The server uses only the Python standard library, so the pages work
with any Python 3.

Port 8000 is the default. If that port is busy or blocked by Windows (error
10013), the server tries 8001, 8002 and so on, and prints the port it got. You
can also choose one yourself:

```bash
PORT=8081 python server.py
```

## Live inference

The model file must sit next to `server.py`:

```
liverTumor3.0/liver_segmentation_unet.keras
```

The ready environment is at `C:\\Users\\Acer\\.liverseg-venv` (Python 3.11,
TensorFlow 2.21, Keras 3.15). Start the server with it:

```bash
C:/Users/Acer/.liverseg-venv/Scripts/python.exe server.py
```

`/api/info` reports whether the model loaded. The "Try it" page enables the
Run button only when the file is valid **and** the model is loaded.

A new environment must live on a short path (long paths break the TensorFlow
install):

```bash
py -3.11 -m venv C:/Users/Acer/.liverseg-venv
C:/Users/Acer/.liverseg-venv/Scripts/python.exe -m pip install -r requirements.txt
```

No SimpleITK is needed: `nifti.py` reads and writes `.nii` / `.nii.gz` with
numpy only.

## Pages

| File | Content |
| --- | --- |
| `index.html` | overview, what is new in v3, pipeline, headline metrics |
| `try.html` | upload with input validation, volumes, slice viewer, output guide |
| `results.html` | training curves, per-patient Dice, tables, prediction figure |
| `about.html` | model card with anchor list, preprocessing, limits, run steps |

## Input validation

The browser and the server both check the same rules. A NIfTI volume must:

1. end in `.nii` or `.nii.gz`;
2. be between 0 bytes and 200 MB;
3. start with a NIfTI-1 (348) or NIfTI-2 (540) header, with or without gzip;
4. report a 3D volume, with each axis between 4 and 8192 voxels, and hold
   enough bytes for the dimensions it claims;
5. report voxel spacing above 0 and at most 20 mm.

A picture of one axial slice must:

1. end in `.png`, `.jpg`, `.jpeg` or `.webp`;
2. be between 0 bytes and 20 MB;
3. hold a real PNG, JPEG or WebP signature that matches the name;
4. be 64 to 4096 pixels on each side, and no more than 3 times wider than tall;
5. look like a CT slice: greyscale, a dark edge and dark air around the body,
   real contrast, and some bright tissue or bone.

Rules 3 to 5 use `ctcheck.py` on the server and the same numbers in
`js/try.js` in the browser. Colour pictures, page screenshots, flat grey
squares, tiny crops and files with a fake suffix are rejected.

A picture gives one 2D mask and pixel counts. The model wants 5 slices, so the
slice is repeated. Only a NIfTI volume gives volumes in mL.

Each failed rule shows a plain sentence that says what to fix.

## Data

`data/project-data.js` is generated from the project JSON files:

```bash
python tools/build_data.py
```

Edit `tools/build_data.py` if the file names change, then run it again.

## Endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/info` | model status, limits and the uncertainty rule |
| POST | `/api/segment` | raw body + `X-File-Name` header → volumes (NIfTI) or pixels (picture), preview, uncertainty map, mask URL |
| GET | `/api/mask/<job>.nii.gz` | predicted mask, kept 30 minutes |

## Uncertainty map

`predict.py` keeps the softmax scores instead of only taking the argmax. For
every voxel it computes the normalized Shannon entropy of the three class
scores: 0 means the model is sure of one class, 1 means all three classes look
equal. The value goes to the browser as a uint8 map, next to the CT and the
mask, and the workbench draws it as a heatmap (blue sure, red unsure).

Each result also reports plain numbers: mean entropy over the scan, mean
entropy inside the predicted liver and inside the predicted tumor, and the
share of liver voxels above the threshold of 0.35. A tumor mean that is much
higher than the liver mean means the tumor mask is less reliable.

## Tumor morphology

After segmentation, `morphology.py` measures the predicted tumor shape: number
of separate lesions, total tumor volume, surface area, largest diameter,
sphericity, compactness, and centroid. Volumes and lengths use the NIfTI
voxel spacing; a single picture gives the same numbers in pixels. These are
quantitative shape descriptors, not cancer-grade predictions.

## Note

Research and education only. Not a medical device. Tumor segmentation is weak
(mean Dice 0.537) and must not be read as a measurement.
