"""Quantitative shape descriptors for a predicted tumor mask.

These are geometry numbers only: volumes, surface area, diameters,
sphericity, compactness, lesion count and centroid. They are not a
diagnosis or a cancer grade.
"""

import numpy as np
from scipy import ndimage


def _surface_area_3d(mask_bool, spacing):
    sx, sy, sz = spacing
    m = np.asarray(mask_bool, bool)
    area = 0.0
    if m.shape[0] > 1:
        trans = np.logical_xor(m[1:, :, :], m[:-1, :, :])
        area += int(trans.sum()) * sx * sy
    if m.shape[1] > 1:
        trans = np.logical_xor(m[:, 1:, :], m[:, :-1, :])
        area += int(trans.sum()) * sx * sz
    if m.shape[2] > 1:
        trans = np.logical_xor(m[:, :, 1:], m[:, :, :-1])
        area += int(trans.sum()) * sy * sz
    return float(area)


def _max_diameter_3d(mask_bool, spacing):
    coords = np.argwhere(np.asarray(mask_bool, bool))
    if coords.shape[0] <= 1:
        return 0.0
    if coords.shape[0] > 50000:
        idx = np.random.choice(coords.shape[0], 50000, replace=False)
        coords = coords[idx]
    sx, sy, sz = spacing
    pts = np.column_stack((coords[:, 2] * sx, coords[:, 1] * sy, coords[:, 0] * sz))
    try:
        from scipy.spatial import ConvexHull

        hull = ConvexHull(pts)
        verts = pts[hull.vertices]
    except Exception:
        if pts.shape[0] > 2000:
            idx = np.random.choice(pts.shape[0], 2000, replace=False)
            verts = pts[idx]
        else:
            verts = pts
    if verts.shape[0] <= 1:
        return 0.0
    from scipy.spatial.distance import pdist

    d = pdist(verts)
    return float(d.max()) if d.size else 0.0


def analyze_tumor_3d(mask, spacing):
    mask = np.asarray(mask)
    binary = mask == 2
    sx, sy, sz = [float(v) for v in spacing]
    voxel_mm3 = sx * sy * sz

    if not binary.any():
        return {
            "lesions": 0,
            "total_volume_ml": 0.0,
            "surface_area_mm2": 0.0,
            "largest_diameter_mm": 0.0,
            "avg_sphericity": 0.0,
            "avg_compactness": 0.0,
            "centroid_zyx": None,
            "per_lesion": [],
        }

    labeled, n = ndimage.label(binary)
    sizes = np.bincount(labeled.ravel())
    sizes[0] = 0
    comp_ids = [i for i in range(1, n + 1) if sizes[i] >= 5]

    per = []
    total_vox = 0
    total_sa = 0.0
    all_coords = np.argwhere(binary)
    centroid = all_coords.mean(axis=0)

    for cid in comp_ids:
        comp = labeled == cid
        csize = int(sizes[cid])
        total_vox += csize
        sa = _surface_area_3d(comp, (sx, sy, sz))
        total_sa += sa
        diam = _max_diameter_3d(comp, (sx, sy, sz))
        vol_mm3 = csize * voxel_mm3
        sphericity = 0.0
        if sa > 0:
            sphericity = (np.pi ** (1.0 / 3.0) * (6.0 * vol_mm3) ** (2.0 / 3.0)) / sa
            sphericity = float(np.clip(sphericity, 0.0, 1.0))
        compactness = 0.0
        if diam > 0:
            compactness = vol_mm3 / (np.pi / 6.0 * diam ** 3)
            compactness = float(np.clip(compactness, 0.0, 1.0))
        cc = np.argwhere(comp).mean(axis=0)
        per.append({
            "voxels": csize,
            "volume_ml": round(csize * voxel_mm3 / 1000.0, 3),
            "surface_area_mm2": round(sa, 1),
            "diameter_mm": round(diam, 1),
            "sphericity": round(sphericity, 3),
            "compactness": round(compactness, 3),
            "centroid_zyx": [round(float(v), 1) for v in cc],
        })

    avg_sph = float(np.mean([p["sphericity"] for p in per])) if per else 0.0
    avg_comp = float(np.mean([p["compactness"] for p in per])) if per else 0.0
    largest_diam = max((p["diameter_mm"] for p in per), default=0.0)

    return {
        "lesions": len(comp_ids),
        "total_volume_ml": round(total_vox * voxel_mm3 / 1000.0, 3),
        "surface_area_mm2": round(total_sa, 1),
        "largest_diameter_mm": round(float(largest_diam), 1),
        "avg_sphericity": round(avg_sph, 3),
        "avg_compactness": round(avg_comp, 3),
        "centroid_zyx": [round(float(v), 1) for v in centroid],
        "per_lesion": per,
    }


def _perimeter_2d(mask_bool):
    m = np.asarray(mask_bool, bool)
    perim = 0
    if m.shape[0] > 1:
        perim += int(np.logical_xor(m[1:, :], m[:-1, :]).sum())
    if m.shape[1] > 1:
        perim += int(np.logical_xor(m[:, 1:], m[:, :-1]).sum())
    return perim


def _max_diameter_2d(mask_bool):
    coords = np.argwhere(np.asarray(mask_bool, bool))
    if coords.shape[0] <= 1:
        return 0.0
    if coords.shape[0] > 50000:
        idx = np.random.choice(coords.shape[0], 50000, replace=False)
        coords = coords[idx]
    # coords: (row=y, col=x) -> points (x, y)
    pts = np.column_stack((coords[:, 1].astype(float), coords[:, 0].astype(float)))
    try:
        from scipy.spatial import ConvexHull

        hull = ConvexHull(pts)
        verts = pts[hull.vertices]
    except Exception:
        if pts.shape[0] > 2000:
            idx = np.random.choice(pts.shape[0], 2000, replace=False)
            verts = pts[idx]
        else:
            verts = pts
    if verts.shape[0] <= 1:
        return 0.0
    from scipy.spatial.distance import pdist

    d = pdist(verts)
    return float(d.max()) if d.size else 0.0


def analyze_tumor_2d(mask):
    mask = np.asarray(mask)
    binary = mask == 2
    if not binary.any():
        return {
            "lesions": 0,
            "total_area_px": 0,
            "perimeter_px": 0,
            "largest_diameter_px": 0.0,
            "avg_circularity": 0.0,
            "avg_compactness": 0.0,
            "centroid_yx": None,
            "per_lesion": [],
        }

    labeled, n = ndimage.label(binary)
    sizes = np.bincount(labeled.ravel())
    sizes[0] = 0
    comp_ids = [i for i in range(1, n + 1) if sizes[i] >= 3]

    per = []
    total_area = 0
    total_perim = 0
    all_coords = np.argwhere(binary)
    centroid = all_coords.mean(axis=0)

    for cid in comp_ids:
        comp = labeled == cid
        csize = int(sizes[cid])
        total_area += csize
        perim = _perimeter_2d(comp)
        total_perim += perim
        diam = _max_diameter_2d(comp)
        circularity = 0.0
        if perim > 0:
            circularity = 4.0 * np.pi * csize / (perim * perim)
            circularity = float(np.clip(circularity, 0.0, 1.0))
        compactness = 0.0
        if diam > 0:
            compactness = csize / (np.pi / 4.0 * diam * diam)
            compactness = float(np.clip(compactness, 0.0, 1.0))
        cc = np.argwhere(comp).mean(axis=0)
        per.append({
            "pixels": csize,
            "area_px": csize,
            "perimeter_px": perim,
            "diameter_px": round(diam, 1),
            "circularity": round(circularity, 3),
            "compactness": round(compactness, 3),
            "centroid_yx": [round(float(v), 1) for v in cc],
        })

    avg_circ = float(np.mean([p["circularity"] for p in per])) if per else 0.0
    avg_comp = float(np.mean([p["compactness"] for p in per])) if per else 0.0
    largest_diam = max((p["diameter_px"] for p in per), default=0.0)

    return {
        "lesions": len(comp_ids),
        "total_area_px": int(total_area),
        "perimeter_px": int(total_perim),
        "largest_diameter_px": round(float(largest_diam), 1),
        "avg_circularity": round(avg_circ, 3),
        "avg_compactness": round(avg_comp, 3),
        "centroid_yx": [round(float(v), 1) for v in centroid],
        "per_lesion": per,
    }