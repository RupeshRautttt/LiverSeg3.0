"""LiverSeg 3.0 web server.

Serves the static site and adds two endpoints:
    GET  /api/info                  -> server and model status
    POST /api/segment               -> raw NIfTI volume or CT picture
    GET  /api/mask/<job>.nii.gz     -> the predicted mask (NIfTI input only)

A NIfTI volume gives volumes in mL. A single picture (PNG, JPEG, WebP)
that passes the CT checks gives a 2D mask with pixel counts.

No framework needed. Run:
    python server.py
"""

import base64
import gzip
import importlib.util
import json
import os
import struct
import subprocess
import sys
import tempfile
import threading
import time
import traceback
import uuid
import zlib
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import ctcheck

BASE = Path(__file__).resolve().parent
MODEL_PATH = BASE / "liver_segmentation_unet.keras"
MAX_UPLOAD = 200 * 1024 * 1024
MAX_IMAGE = 20 * 1024 * 1024
MAX_DIM = 8192
MIN_DIM = 4
MAX_SPACING = 20.0
MASK_TTL = 30 * 60
# Normalized entropy above this counts as "the model is not sure".
UNCERTAIN_ENTROPY = 0.35

MODEL = None
CONFIG = None
MODEL_ERROR = None

JOBS = {}
JOBS_LOCK = threading.Lock()

CT_BY_SUFFIX = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".webp": "image/webp",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".txt": "text/plain; charset=utf-8",
}


# --------------------------------------------------------------------------
# NIfTI validation (mirrors the browser checks)
# --------------------------------------------------------------------------

def gunzip_head(raw, want=1024):
    try:
        return zlib.decompressobj(16 + zlib.MAX_WBITS).decompress(raw, want)
    except zlib.error:
        try:
            return gzip.decompress(raw)[:want]
        except Exception:
            return b""


def parse_header(head):
    if len(head) < 348:
        return None
    for endian in ("<", ">"):
        if struct.unpack(endian + "i", head[:4])[0] in (348, 540):
            v2 = struct.unpack(endian + "i", head[:4])[0] == 540
            if v2:
                dims = list(struct.unpack(endian + "8q", head[16:80]))
                pixdim = list(struct.unpack(endian + "8d", head[104:168]))
                datatype = struct.unpack(endian + "h", head[12:14])[0]
                bitpix = struct.unpack(endian + "h", head[14:16])[0]
            else:
                dims = list(struct.unpack(endian + "8h", head[40:56]))
                pixdim = list(struct.unpack(endian + "8f", head[76:108]))
                datatype = struct.unpack(endian + "h", head[70:72])[0]
                bitpix = struct.unpack(endian + "h", head[72:74])[0]
            return {"version": 2 if v2 else 1, "dims": dims, "pixdim": pixdim,
                    "datatype": datatype, "bitpix": bitpix}
    return None


def validate_nifti(path, name):
    """Return (ok, detail, info). Never raises for bad input."""
    lower = name.lower()
    if not (lower.endswith(".nii") or lower.endswith(".nii.gz")):
        return False, "Only .nii and .nii.gz files are accepted.", {}
    size = path.stat().st_size
    if size == 0:
        return False, "The file is empty.", {}
    if size > MAX_UPLOAD:
        return False, "The file is larger than 200 MB.", {}

    with path.open("rb") as fh:
        raw = fh.read(2 * 1024 * 1024)

    is_gz = raw[:2] == b"\x1f\x8b"
    if lower.endswith(".gz") and not is_gz:
        return False, "The .nii.gz file is not gzip data.", {}
    if not lower.endswith(".gz") and is_gz:
        return False, "The file is gzip data but is not named .nii.gz.", {}

    head = gunzip_head(raw) if is_gz else raw
    hdr = parse_header(head)
    if hdr is None:
        return False, "Not a NIfTI-1 or NIfTI-2 volume.", {}
    if hdr["datatype"] <= 0 or hdr["bitpix"] <= 0:
        return False, "The header has an unknown voxel type.", {}

    dims = hdr["dims"]
    ndim = dims[0]
    if ndim != 3 and not (ndim == 4 and dims[4] == 1):
        return False, f"The header reports a {ndim}D image. A 3D volume is required.", {}
    x, y, z = dims[1], dims[2], dims[3]
    if not all(MIN_DIM <= d <= MAX_DIM for d in (x, y, z)):
        return False, f"Volume size {x} x {y} x {z} is not plausible.", {}

    spacing = [abs(v) for v in hdr["pixdim"][1:4]]
    if any((not (0 < v <= MAX_SPACING)) for v in spacing):
        return False, "Voxel spacing is not usable (must be 0-20 mm).", {}

    info = {"kind": "volume", "shape": [z, y, x], "spacing_xyz": spacing,
            "version": hdr["version"], "bytes": size}
    return True, "", info


def validate_picture(path, name, kind):
    """A PNG, JPEG or WebP picture must pass the CT slice checks."""
    size = path.stat().st_size
    if size == 0:
        return False, "The file is empty.", {}
    if size > MAX_IMAGE:
        return False, f"The picture is larger than {MAX_IMAGE // (1024 * 1024)} MB.", {}

    with path.open("rb") as fh:
        head = fh.read(16)
    found = ctcheck.sniff(head)
    if found is None:
        return False, "This is not a real PNG, JPEG or WebP picture. Convert the scan to one of these formats.", {}
    if found != kind:
        return False, (f"The file is named .{kind} but holds {found.upper()} data. "
                       "Rename it with the right suffix, or export it again."), {}

    try:
        ok, detail, st = ctcheck.analyse(path)
    except ModuleNotFoundError as exc:
        return False, (f"This Python cannot read pictures because the package '{exc.name}' is missing. "
                       "Stop the server, then run this in the project folder: "
                       ".venv\\Scripts\\python.exe -m pip install pillow"), {}
    if not ok:
        return False, detail, {}
    st["kind"] = "image"
    st["bytes"] = size
    return True, "", st


def validate_upload(path, name):
    """Pick the checker from the name. Returns (ok, detail, info)."""
    lower = name.lower()
    if lower.endswith(".nii") or lower.endswith(".nii.gz"):
        return validate_nifti(path, name)
    kind = ctcheck.ext_kind(name)
    if kind is None:
        return False, ("Only NIfTI volumes (.nii, .nii.gz) and CT pictures "
                       "(.png, .jpg, .jpeg, .webp) are accepted."), {}
    return validate_picture(path, name, kind)


# --------------------------------------------------------------------------
# Model
# --------------------------------------------------------------------------

def load_model():
    global MODEL, CONFIG, MODEL_ERROR
    if not MODEL_PATH.exists():
        MODEL_ERROR = f"{MODEL_PATH.name} not found next to server.py"
        return
    try:
        import predict

        MODEL, CONFIG = predict.load_model(BASE)
        print("[model] loaded", MODEL_PATH.name)
    except Exception as exc:  # noqa: BLE001
        MODEL_ERROR = f"{type(exc).__name__}: {exc}"
        print("[model] failed to load:", MODEL_ERROR)


def uncertainty_stats(mask, unc):
    """Plain numbers for the workbench, from the uint8 entropy map."""
    import numpy as np

    u = unc.astype(np.float32) / 255.0
    liver = mask > 0
    tumor = mask == 2
    out = {
        "mean": round(float(u.mean()), 3),
        "max": round(float(u.max()), 3),
        "liver_mean": round(float(u[liver].mean()), 3) if liver.any() else 0.0,
        "tumor_mean": round(float(u[tumor].mean()), 3) if tumor.any() else None,
        "uncertain_share": round(float((u[liver] > UNCERTAIN_ENTROPY).mean()), 3) if liver.any() else 0.0,
        "threshold": UNCERTAIN_ENTROPY,
    }
    return out


def build_preview(ct, mask, unc=None, max_slices=12, width=256):
    """Downsampled CT, mask and entropy slices as base64 uint8 arrays."""
    import numpy as np

    h, w = ct.shape[1], ct.shape[2]
    step = max(1, int(round(max(h, w) / width)))
    ct_small = ct[:, ::step, ::step]
    mask_small = mask[:, ::step, ::step]
    unc_small = unc[:, ::step, ::step] if unc is not None else None

    lo, hi = (CONFIG or {}).get("hu_window", [-100, 250])
    ct_small = np.clip((ct_small - lo) / (hi - lo), 0, 1)
    ct_u8 = (ct_small * 255).round().astype(np.uint8)

    n = ct.shape[0]
    if n <= max_slices:
        picks = list(range(n))
    else:
        picks = [int(round(i * (n - 1) / (max_slices - 1))) for i in range(max_slices)]

    slices = []
    for z in picks:
        item = {
            "ct": base64.b64encode(ct_u8[z].tobytes()).decode("ascii"),
            "mask": base64.b64encode(mask_small[z].tobytes()).decode("ascii"),
        }
        if unc_small is not None:
            item["unc"] = base64.b64encode(unc_small[z].tobytes()).decode("ascii")
        slices.append(item)

    return {
        "width": int(ct_small.shape[2]),
        "height": int(ct_small.shape[1]),
        "slices": slices,
    }


def run_job(job_id, ct_path, orig_name, kind="volume"):
    mask_path = JOBS[job_id]["mask_path"]
    try:
        import numpy as np

        import predict

        if kind == "image":
            sl = ctcheck.load_slice(ct_path)
            ct_small, mask, unc = predict.predict_slice(MODEL, sl, CONFIG,
                                                        want_uncertainty=True)
            return finish_slice_job(job_id, ct_small, mask, unc, orig_name)

        import nifti

        image = nifti.read_nifti(ct_path)
        mask, unc = predict.predict_volume(MODEL, image.data, CONFIG,
                                           want_uncertainty=True)
        nifti.write_mask(mask_path, mask, image)

        spacing = [round(float(v), 4) for v in image.spacing]
        voxel_ml = spacing[0] * spacing[1] * spacing[2] / 1000.0
        import morphology

        morph = morphology.analyze_tumor_3d(mask, image.spacing)
        payload = {
            "job_id": job_id,
            "volumes": {
                "liver_ml": round(float(np.count_nonzero(mask == 1)) * voxel_ml, 1),
                "tumor_ml": round(float(np.count_nonzero(mask == 2)) * voxel_ml, 1),
                "whole_liver_ml": round(float(np.count_nonzero(mask > 0)) * voxel_ml, 1),
            },
            "shape": [int(v) for v in reversed(image.dims)],
            "voxel_ml": round(voxel_ml, 6),
            "spacing_xyz": spacing,
            "mask_url": f"/api/mask/{job_id}.nii.gz",
            "preview": build_preview(image.data, mask, unc),
            "uncertainty": uncertainty_stats(mask, unc),
            "morphology": morph,
            "source_file": orig_name,
        }
        JOBS[job_id]["status"] = "done"
        JOBS[job_id]["result"] = payload
    except Exception as exc:  # noqa: BLE001
        traceback.print_exc()
        JOBS[job_id]["status"] = "error"
        JOBS[job_id]["error"] = f"{type(exc).__name__}: {exc}"
    finally:
        try:
            ct_path.unlink(missing_ok=True)
        except OSError:
            pass
        JOBS[job_id]["finished"] = time.time()


def finish_slice_job(job_id, ct_small, mask, unc, orig_name):
    """One picture in, one mask slice out. No spacing, so no mL."""
    import numpy as np

    import morphology

    morph = morphology.analyze_tumor_2d(mask[0] if np.asarray(mask).ndim == 3 else mask)
    payload = {
        "job_id": job_id,
        "kind": "slice",
        "pixels": {
            "liver": int(np.count_nonzero(mask == 1)),
            "tumor": int(np.count_nonzero(mask == 2)),
            "whole": int(np.count_nonzero(mask > 0)),
            "total": int(mask.size),
        },
        "shape": [int(v) for v in reversed(ct_small.shape)],
        "preview": build_preview(ct_small, mask, unc),
        "uncertainty": uncertainty_stats(mask, unc),
        "morphology": morph,
        "source_file": orig_name,
    }
    JOBS[job_id]["status"] = "done"
    JOBS[job_id]["result"] = payload


def cleanup_jobs():
    now = time.time()
    with JOBS_LOCK:
        for job_id, job in list(JOBS.items()):
            if job.get("finished") and now - job["finished"] > MASK_TTL:
                Path(job["mask_path"]).unlink(missing_ok=True)
                JOBS.pop(job_id, None)


# --------------------------------------------------------------------------
# HTTP
# --------------------------------------------------------------------------

class Handler(SimpleHTTPRequestHandler):
    server_version = "LiverSeg/3.0"

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(BASE), **kwargs)

    def end_headers(self):
        self.send_header("X-Content-Type-Options", "nosniff")
        super().end_headers()

    def guess_type(self, path):
        suffix = Path(path).suffix.lower()
        if suffix == ".gz":
            return "application/gzip"
        return CT_BY_SUFFIX.get(suffix, super().guess_type(path))

    def log_message(self, fmt, *args):
        sys.stderr.write("[%s] %s\n" % (self.log_date_time_string(), fmt % args))

    def send_json(self, status, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    # ---------------- GET ----------------

    def do_GET(self):
        if self.path.startswith("/api/info"):
            return self.send_json(200, {
                "model_loaded": MODEL is not None,
                "model_error": MODEL_ERROR,
                "classes": {"0": "background", "1": "liver", "2": "tumor"},
                "max_upload_mb": MAX_UPLOAD // (1024 * 1024),
                "max_image_mb": MAX_IMAGE // (1024 * 1024),
                "extensions": [".nii", ".nii.gz"],
                "image_extensions": list(ctcheck.IMAGE_EXTS),
                "uncertainty": {
                    "metric": "normalized Shannon entropy of the 3-class softmax",
                    "range": [0, 1],
                    "threshold": UNCERTAIN_ENTROPY,
                    "colormap": "blue -> yellow -> red",
                },
            })

        if self.path.startswith("/api/mask/"):
            return self.send_mask()

        return super().do_GET()

    def send_mask(self):
        cleanup_jobs()
        name = self.path.split("/api/mask/", 1)[1].split("?")[0]
        job_id = name.replace(".nii.gz", "")
        job = JOBS.get(job_id)
        if not job or not Path(job["mask_path"]).exists():
            return self.send_json(404, {"detail": "Mask not found or expired."})
        data = Path(job["mask_path"]).read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", "application/gzip")
        self.send_header("Content-Disposition", 'attachment; filename="liver_mask.nii.gz"')
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    # ---------------- POST ----------------

    def do_POST(self):
        if not self.path.startswith("/api/segment"):
            return self.send_json(404, {"detail": "Unknown endpoint."})

        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            return self.send_json(400, {"detail": "Bad Content-Length."})
        if length <= 0:
            return self.send_json(400, {"detail": "Empty request body."})
        if length > MAX_UPLOAD:
            return self.send_json(413, {"detail": "File is larger than 200 MB."})

        from urllib.parse import unquote
        raw_name = self.headers.get("X-File-Name") or "upload.nii.gz"
        name = Path(unquote(raw_name)).name

        suffix = ".nii.gz" if name.lower().endswith(".gz") else Path(name).suffix
        tmp_dir = Path(tempfile.mkdtemp(prefix="liverseg_"))
        ct_path = tmp_dir / ("upload" + suffix)

        try:
            remaining = length
            with ct_path.open("wb") as out:
                while remaining > 0:
                    chunk = self.rfile.read(min(1024 * 1024, remaining))
                    if not chunk:
                        break
                    out.write(chunk)
                    remaining -= len(chunk)
        except Exception as exc:  # noqa: BLE001
            return self.send_json(400, {"detail": f"Upload interrupted: {exc}"})

        ok, detail, info = validate_upload(ct_path, name)
        if not ok:
            ct_path.unlink(missing_ok=True)
            return self.send_json(400, {"detail": detail})
        kind = info.get("kind", "volume")

        if MODEL is None:
            ct_path.unlink(missing_ok=True)
            msg = ("The file passed server checks, but the model is not loaded: "
                   + (MODEL_ERROR or "unknown reason"))
            return self.send_json(503, {"detail": msg})

        job_id = uuid.uuid4().hex[:12]
        mask_path = tmp_dir / f"{job_id}.nii.gz"
        with JOBS_LOCK:
            JOBS[job_id] = {"mask_path": str(mask_path), "status": "running",
                            "name": name, "finished": None}

        thread = threading.Thread(target=run_job, args=(job_id, ct_path, name, kind), daemon=True)
        thread.start()
        thread.join()

        job = JOBS[job_id]
        if job["status"] == "error":
            return self.send_json(500, {"detail": "Segmentation failed: " + job.get("error", "")})
        return self.send_json(200, job["result"])

    # ---------------- static fallback ----------------

    def send_head(self):
        # pretty URLs: /try -> try.html
        path = self.translate_path(self.path)
        if not Path(path).exists() and not self.path.startswith("/api/"):
            if Path(path + ".html").exists():
                self.path = self.path.rstrip("/") + ".html"
        return super().send_head()


def open_server(port, tries=20):
    """Bind 127.0.0.1:port, or the next free port if that one is blocked."""
    last = None
    for candidate in range(port, port + tries):
        try:
            return ThreadingHTTPServer(("127.0.0.1", candidate), Handler), candidate
        except OSError as exc:  # port in use, or reserved by Windows
            last = exc
            print(f"[server] port {candidate} is not free: {exc}")
    raise SystemExit(f"No free port between {port} and {port + tries - 1}. "
                     f"Last error: {last}")


def ensure_runtime():
    """If this Python has no Keras, restart the server with the project venv."""
    if os.environ.get("LIVERSEG_RELAUNCHED") == "1":
        return
    if importlib.util.find_spec("keras") and importlib.util.find_spec("tensorflow"):
        return
    venv_py = BASE / ".venv" / "Scripts" / "python.exe"
    if not venv_py.exists():
        return
    try:
        same = Path(sys.executable).resolve() == venv_py.resolve()
    except OSError:
        same = False
    if same:
        return
    print(f"[python] {sys.executable} has no Keras/TensorFlow.")
    print(f"[python] Restarting with the project environment: {venv_py}")
    env = dict(os.environ, LIVERSEG_RELAUNCHED="1")
    sys.stdout.flush()
    try:
        code = subprocess.call([str(venv_py), str(BASE / "server.py"), *sys.argv[1:]], env=env)
    except KeyboardInterrupt:
        code = 0
    raise SystemExit(code)


def main():
    ensure_runtime()
    raw_port = os.environ.get("PORT", "")
    port = int(raw_port) if raw_port.isdigit() and int(raw_port) > 0 else 8000
    cleanup_jobs()
    try:
        import PIL  # noqa: F401
    except ModuleNotFoundError:
        print("[warn] Pillow is not installed for this Python, so picture uploads will fail.")
        print("[warn] Fix: " + sys.executable + " -m pip install pillow")
    print("Loading model ...")
    load_model()
    if MODEL is None:
        print(f"[model] not available: {MODEL_ERROR}")
        print("[model] the site still works; live inference will return 503")
    server, port = open_server(port)
    if port != 8000 and not raw_port:
        print(f"[server] port 8000 was blocked, so this run uses {port}")
    print(f"LiverSeg running at http://127.0.0.1:{port}")
    print("Open that address in your browser. Press Ctrl+C to stop.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nstopping")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
