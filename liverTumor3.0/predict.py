"""Model loading and sliding-window inference without SimpleITK.

Same preprocessing as preprocessing_config.json:
  clip HU to [-100, 250] -> scale to 0-255 -> 5 adjacent slices ->
  pad height/width to a multiple of 32 -> argmax -> largest component.

Every prediction can also return an uncertainty map. It comes from the
softmax output: normalized Shannon entropy per pixel, 0 = sure of one class,
1 = the three classes are equally likely.
"""

import json
from pathlib import Path

import numpy as np

MODEL_FILE = "liver_segmentation_unet.keras"


def load_model(base):
    import keras

    base = Path(base)
    cfg = json.loads((base / "preprocessing_config.json").read_text(encoding="utf-8"))
    model = keras.saving.load_model(str(base / MODEL_FILE), compile=False)
    return model, cfg


def window_to_uint8(ct, cfg):
    lo, hi = cfg["hu_window"]
    out = np.empty(ct.shape, np.uint8)
    for z in range(ct.shape[0]):
        sl = np.clip(ct[z].astype(np.float32), lo, hi)
        out[z] = ((sl - lo) / (hi - lo) * 255.0).round().astype(np.uint8)
    return out


def largest_component(mask):
    from scipy import ndimage

    lab, n = ndimage.label(mask > 0)
    if n <= 1:
        return mask
    sizes = np.bincount(lab.ravel())
    sizes[0] = 0
    out = mask.copy()
    out[lab != sizes.argmax()] = 0
    return out


def entropy(probs, eps=1e-8):
    """Normalized Shannon entropy of the class axis: 0 (sure) to 1 (unsure)."""
    p = np.clip(np.asarray(probs, np.float32), eps, 1.0)
    ent = -(p * np.log(p)).sum(axis=-1) / np.log(p.shape[-1])
    return np.clip(ent, 0.0, 1.0).astype(np.float32)


def to_uint8_confidence(ent):
    """Entropy 0-1 -> uint8 0-255, so it travels as a small byte array."""
    return np.clip(np.round(ent * 255.0), 0, 255).astype(np.uint8)


def predict_volume(model, ct, cfg, batch_size=4, postprocess=True,
                   want_uncertainty=False):
    """Mask for a CT volume. Optionally also a uint8 entropy map (0-255)."""
    vol = window_to_uint8(ct, cfg)
    n, h, w = vol.shape
    ctx = int(cfg.get("context_slices", 5))
    half = ctx // 2
    mult = int(cfg.get("pad_multiple", 32))
    hp = -(-h // mult) * mult
    wp = -(-w // mult) * mult

    mask = np.zeros(vol.shape, np.uint8)
    unc = np.zeros(vol.shape, np.uint8) if want_uncertainty else None
    for start in range(0, n, batch_size):
        zs = list(range(start, min(start + batch_size, n)))
        xb = np.zeros((len(zs), hp, wp, ctx), np.float32)
        for i, z in enumerate(zs):
            for k in range(ctx):
                xb[i, :h, :w, k] = vol[min(max(z + k - half, 0), n - 1)]
        xb /= 255.0
        probs = np.asarray(model.predict_on_batch(xb), np.float32)[:, :h, :w]
        mask[zs] = np.argmax(probs, axis=-1).astype(np.uint8)
        if want_uncertainty:
            unc[zs] = to_uint8_confidence(entropy(probs))
    if postprocess:
        mask = largest_component(mask)
    if want_uncertainty:
        return mask, unc
    return mask


def predict_slice(model, slice_u8, cfg, postprocess=True,
                  want_uncertainty=False):
    """Single picture -> one mask slice.

    The model wants 5 neighbouring slices. For a single picture the same
    slice is stacked, so the volume is 2D and the numbers are not mL.
    """
    ctx = max(1, int(cfg.get("context_slices", 5)))
    lo, hi = cfg["hu_window"]
    hu = slice_u8.astype(np.float32) / 255.0 * (hi - lo) + lo
    vol = np.repeat(hu[None, :, :], ctx, axis=0)
    if want_uncertainty:
        mask, unc = predict_volume(model, vol, cfg, postprocess=postprocess,
                                   want_uncertainty=True)
        mid = vol.shape[0] // 2
        return vol[mid:mid + 1], mask[mid:mid + 1], unc[mid:mid + 1]
    mask = predict_volume(model, vol, cfg, postprocess=postprocess)
    mid = vol.shape[0] // 2
    return vol[mid:mid + 1], mask[mid:mid + 1]
