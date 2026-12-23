# Liver / tumor segmentation inference for CT volumes (v2: native resolution, 5-slice context).
# Usage:  python inference.py --ct scan.nii.gz --out mask.nii.gz
# Needs next to this script: liver_segmentation_unet.keras, preprocessing_config.json
import argparse, json, os
from pathlib import Path
import numpy as np
os.environ.setdefault("KERAS_BACKEND", "tensorflow")
import keras
import SimpleITK as sitk
from scipy import ndimage

HERE = Path(__file__).resolve().parent


def load_model_and_config(model_dir=HERE):
    model_dir = Path(model_dir)
    cfg = json.loads((model_dir / "preprocessing_config.json").read_text())
    model = keras.saving.load_model(model_dir / "liver_segmentation_unet.keras", compile=False)
    return model, cfg


def window_to_uint8(ct_zyx, cfg):
    lo, hi = cfg["hu_window"]
    out = np.empty(ct_zyx.shape, np.uint8)
    for z in range(ct_zyx.shape[0]):                      # slice by slice keeps memory low
        sl = np.clip(ct_zyx[z].astype(np.float32), lo, hi)
        out[z] = ((sl - lo) / (hi - lo) * 255.0).round().astype(np.uint8)
    return out


def largest_component(mask):
    lab, n = ndimage.label(mask > 0)
    if n <= 1:
        return mask
    sizes = np.bincount(lab.ravel())
    sizes[0] = 0
    out = mask.copy()
    out[lab != sizes.argmax()] = 0
    return out


def predict_volume(model, ct_zyx, cfg, batch_size=8, postprocess=True):
    # ct_zyx: raw HU volume (Z, Y, X). Returns uint8 mask (Z, Y, X): 0 background, 1 liver, 2 tumor.
    vol = window_to_uint8(ct_zyx, cfg)
    n, h, w = vol.shape
    ctx, half, mult = cfg["context_slices"], cfg["context_slices"] // 2, cfg["pad_multiple"]
    hp, wp = -(-h // mult) * mult, -(-w // mult) * mult
    mask = np.zeros(vol.shape, np.uint8)
    for s in range(0, n, batch_size):
        zs = list(range(s, min(s + batch_size, n)))
        xb = np.zeros((len(zs), hp, wp, ctx), np.float32)
        for i, z in enumerate(zs):
            for k in range(ctx):
                xb[i, :h, :w, k] = vol[min(max(z + k - half, 0), n - 1)]
        xb /= 255.0
        probs = np.asarray(model.predict_on_batch(xb))
        mask[zs] = np.argmax(probs[:, :h, :w], axis=-1).astype(np.uint8)
    return largest_component(mask) if postprocess else mask


def segment_nifti(ct_path, out_path, model=None, cfg=None, postprocess=True):
    if model is None or cfg is None:
        model, cfg = load_model_and_config()
    img = sitk.ReadImage(str(ct_path))
    mask = predict_volume(model, sitk.GetArrayFromImage(img), cfg, postprocess=postprocess)
    out = sitk.GetImageFromArray(mask)
    out.CopyInformation(img)
    sitk.WriteImage(out, str(out_path))
    voxel_ml = float(np.prod(img.GetSpacing())) / 1000.0
    return dict(
        mask_path=str(out_path),
        liver_volume_ml=round(float((mask == 1).sum() * voxel_ml), 1),
        tumor_volume_ml=round(float((mask == 2).sum() * voxel_ml), 1),
        whole_liver_volume_ml=round(float((mask > 0).sum() * voxel_ml), 1),
        shape_zyx=list(mask.shape),
        spacing_xyz_mm=list(img.GetSpacing()),
    )


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--ct", required=True, help="input CT NIfTI (.nii/.nii.gz), values in Hounsfield units")
    ap.add_argument("--out", required=True, help="output mask NIfTI")
    ap.add_argument("--no-postprocess", action="store_true")
    a = ap.parse_args()
    print(json.dumps(segment_nifti(a.ct, a.out, postprocess=not a.no_postprocess), indent=2))
