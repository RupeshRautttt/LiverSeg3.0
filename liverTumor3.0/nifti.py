"""Minimal NIfTI-1 reader and mask writer.

Uses numpy and gzip only, so it works where SimpleITK is blocked.
Supports .nii and .nii.gz, both byte orders, and the usual scalar types.
"""

import gzip
import struct
from pathlib import Path

import numpy as np

DTYPES = {
    2: np.uint8,
    4: np.int16,
    8: np.int32,
    16: np.float32,
    32: np.complex64,
    64: np.float64,
    256: np.int8,
    512: np.uint16,
    768: np.uint32,
    1024: np.int64,
    1280: np.uint64,
}


class NiftiImage:
    def __init__(self, data, spacing, header, endian, dims, dtype_code):
        self.data = data          # float32, shape (Z, Y, X)
        self.spacing = spacing    # (x, y, z) in mm
        self.header = header      # 348 header bytes
        self.endian = endian      # '<' or '>'
        self.dims = dims          # [nx, ny, nz]
        self.dtype_code = dtype_code


def _read_bytes(path):
    if str(path).lower().endswith(".gz"):
        with gzip.open(path, "rb") as fh:
            return fh.read()
    return Path(path).read_bytes()


def read_nifti(path):
    raw = _read_bytes(path)
    if len(raw) < 348:
        raise ValueError("File is too small to be NIfTI.")

    endian = None
    for e in ("<", ">"):
        if struct.unpack(e + "i", raw[:4])[0] == 348:
            endian = e
            break
    if endian is None:
        if len(raw) >= 540 and struct.unpack("<i", raw[:4])[0] == 540:
            raise ValueError("NIfTI-2 is not supported by this reader.")
        raise ValueError("Not a NIfTI-1 file.")

    header = bytearray(raw[:348])
    dims = list(struct.unpack(endian + "8h", raw[40:56]))
    pixdim = list(struct.unpack(endian + "8f", raw[76:108]))
    datatype = struct.unpack(endian + "h", raw[70:72])[0]
    vox_offset = struct.unpack(endian + "f", raw[108:112])[0]
    slope = struct.unpack(endian + "f", raw[112:116])[0]
    inter = struct.unpack(endian + "f", raw[116:120])[0]

    ndim = dims[0]
    nx, ny, nz = dims[1], dims[2], dims[3]
    nvol = dims[4] if ndim == 4 else 1
    count = nx * ny * nz * max(1, nvol)

    np_type = DTYPES.get(datatype)
    if np_type is None:
        raise ValueError(f"Unsupported voxel type {datatype}.")

    offset = int(vox_offset) if vox_offset >= 348 else 352
    if offset + count * np.dtype(np_type).itemsize > len(raw):
        raise ValueError("File holds less data than its header claims.")

    flat = np.frombuffer(raw, dtype=np.dtype(np_type).newbyteorder(endian),
                         count=count, offset=offset)
    arr = flat.reshape((nz, ny, nx)).astype(np.float32)
    if slope not in (0.0, float("nan")) and slope != 1.0:
        arr = arr * slope
    if inter not in (0.0, float("nan")):
        arr = arr + inter

    spacing = tuple(abs(float(v)) if v == v else 1.0 for v in pixdim[1:4])
    return NiftiImage(arr, spacing, header, endian, [nx, ny, nz], datatype)


def write_mask(path, mask, template):
    """Write a uint8 label mask with the geometry of `template`."""
    header = bytearray(template.header)
    endian = template.endian
    mask = np.ascontiguousarray(mask.astype(np.uint8))

    struct.pack_into(endian + "h", header, 70, 2)          # datatype uint8
    struct.pack_into(endian + "h", header, 72, 8)          # bitpix
    struct.pack_into(endian + "f", header, 108, 352.0)     # vox_offset
    struct.pack_into(endian + "f", header, 112, 1.0)       # scl_slope
    struct.pack_into(endian + "f", header, 116, 0.0)       # scl_inter
    header[344:348] = b"n+1\x00"

    payload = bytes(header) + b"\x00" * 4 + mask.tobytes(order="C")

    if str(path).lower().endswith(".gz"):
        with gzip.open(path, "wb", compresslevel=6) as fh:
            fh.write(payload)
    else:
        Path(path).write_bytes(payload)
