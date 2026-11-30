"""Clean the existing redacted desk and chair SPZ v3 files (NumPy and SciPy).

Run: python clean_desk.py ORIGINAL_DIRECTORY NEW_DIRECTORY
The two original files are available in Git at 08acc22:assets/desk/.
Surviving geometry and color retain their original packed bytes and order.
Only the peak opacity changes when a duplicate pair is consolidated.
"""

import argparse
import gzip
import hashlib
import json
import struct
from pathlib import Path

import numpy as np
from scipy.spatial import cKDTree
from scipy.spatial.transform import Rotation


INPUTS = {
    "room-no-chair.spz": "95744db395eb8d62c8c03f61a6fa147d97b6ea1e0ff52c2c77864aa058f7e4c2",
    "chair.spz": "6dab62fc7b58d575e5a638e484f07a52d0faf67105886ff37e32b1f3202957b6",
}
HEADER = struct.Struct("<IIIBBBB")
FIELD_WIDTHS = (9, 1, 3, 3, 4, 24)  # position, opacity, color, scale, orientation, SH2


def read_record(path):
    packed = path.read_bytes()
    if hashlib.sha256(packed).hexdigest() != INPUTS[path.name]:
        raise ValueError(f"{path.name}: expected the original screen-redacted derivative")
    raw = gzip.decompress(packed)
    magic, version, count, degree, precision, flags, reserved = HEADER.unpack_from(raw)
    if (magic, version, degree, precision, flags, reserved) != (0x5053474e, 3, 2, 12, 0, 0):
        raise ValueError("Unexpected SPZ encoding")
    if len(raw) != HEADER.size + count * sum(FIELD_WIDTHS):
        raise ValueError("Unexpected SPZ record size")
    offset, fields = HEADER.size, []
    for width in FIELD_WIDTHS:
        fields.append(np.frombuffer(raw, np.uint8, count * width, offset).reshape(count, width))
        offset += count * width
    triplets = fields[0].reshape(count, 3, 3).astype(np.int32)
    centers = triplets[:, :, 0] | triplets[:, :, 1] << 8 | triplets[:, :, 2] << 16
    centers = np.where(centers >= 1 << 23, centers - (1 << 24), centers) / 2**precision
    return raw[:16], fields, centers


def orientations(field):
    code = field.copy().view("<u4").ravel()
    omitted = code >> 30
    quats = np.zeros((len(code), 4))
    for largest in range(4):
        rows = np.flatnonzero(omitted == largest)
        bits = code[rows]
        for axis in reversed([i for i in range(4) if i != largest]):
            magnitude = (bits & 511) / (np.sqrt(2) * 511)
            quats[rows, axis] = np.where(bits & 512, -magnitude, magnitude)
            bits = bits >> 10
        quats[rows, largest] = np.sqrt(np.maximum(0, 1 - (quats[rows]**2).sum(axis=1)))
    return Rotation.from_quat(quats).as_matrix()


def registered_laptop(centers):
    # Protected workspace region covering the keyboard, hinge and mounting hardware.
    angle = 2.1421338066
    x, y, z = centers.T * .87
    world_x = np.cos(angle) * x + np.sin(angle) * z
    world_z = -np.sin(angle) * x + np.cos(angle) * z
    return ((world_x >= -.50) & (world_x <= .08) & (world_z >= .16) &
              (world_z <= .80) & (y >= .58) & (y <= 1.20))


def unsupported_blobs(centers, sigma, tree, structural):
    # Use both assets for neighborhood support; separating the chair must
    # never turn a nearby room surface into an isolated fragment.
    distance = structural.query(centers, workers=-1)[0]
    nearby = tree.query_ball_point(centers, .050, return_length=True, workers=-1)
    axes = np.sort(sigma, axis=1)
    roundish = (axes[:, 2] < 3.0 * axes[:, 0]) & (axes[:, 1] < 2.2 * axes[:, 0])
    return ((distance > .065) & (nearby <= 10) & roundish &
            (centers[:, 1] > .08) & ~registered_laptop(centers))


def consolidate(centers, fields, sigma, removed):
    # Two nearby centers alone do not make duplicates. Bound the entire 3D
    # ellipsoid overlap and both the DC and view-dependent color differences.
    u, v = cKDTree(centers).query_pairs(.0016, output_type="ndarray").T
    color, sh = fields[2], fields[5]
    dc_diff = np.abs(color[u].astype(int) - color[v])
    sh_diff = np.abs(sh[u].astype(int) - sh[v])
    unavailable = removed | registered_laptop(centers)
    candidates = (~unavailable[u] & ~unavailable[v] & (dc_diff.max(1) <= 4) &
                  (sh_diff.mean(1) <= 5) & (sh_diff.max(1) <= 32))
    u, v = u[candidates], v[candidates]
    axes = orientations(fields[4]) * sigma[:, None, :]
    cov = axes @ axes.transpose(0, 2, 1)
    mean = (cov[u] + cov[v]) * .5
    delta = centers[u] - centers[v]
    precision_delta = np.linalg.solve(mean, delta[:, :, None])[:, :, 0]
    log_det = 2 * np.log(sigma).sum(1)
    # Bhattacharyya distance between normalized 3D Gaussians.
    log_overlap = -np.sum(delta * precision_delta, axis=1) / 8 - .5 * (
        np.linalg.slogdet(mean)[1] - .5 * (log_det[u] + log_det[v]))
    close = np.flatnonzero(log_overlap >= np.log(.975))
    used = np.zeros(len(centers), dtype=bool)
    alpha = fields[1].copy()
    merged = 0
    for i in close[np.argsort(-log_overlap[close], kind="stable")]:
        first, second = u[i], v[i]
        if used[first] or used[second]:
            continue
        used[[first, second]] = True
        if alpha[first, 0] < alpha[second, 0]:
            first, second = second, first
        # Retain the stronger sample's structure and composite peak opacity.
        a, b = int(alpha[first, 0]), int(alpha[second, 0])
        alpha[first, 0] = round(255 - (255 - a) * (255 - b) / 255)
        removed[second] = True
        merged += 1
    return alpha, merged


def clean(source, destination):
    if source.resolve() == destination.resolve():
        raise ValueError("Use a separate output directory to preserve the original inputs")
    clouds = {name: read_record(source / name) for name in INPUTS}
    combined = np.vstack([cloud[2] for cloud in clouds.values()])
    tree = cKDTree(combined)
    neighborhood = tree.query(combined, k=[11, 22], workers=-1)[0]
    structural = cKDTree(combined[(neighborhood[:, 0] <= .027) | (neighborhood[:, 1] <= .050)])
    destination.mkdir(parents=True, exist_ok=True)
    for name, (header, fields, centers) in clouds.items():
        sigma = np.exp(fields[3].astype(float) / 16 - 10)
        removed = unsupported_blobs(centers, sigma, tree, structural)
        isolated = int(removed.sum())
        fields[1], merged = consolidate(centers, fields, sigma, removed)
        keep = ~removed
        new_count = int(keep.sum())
        updated = header[:8] + struct.pack("<I", new_count) + header[12:]
        data = gzip.compress(updated + b"".join(field[keep].tobytes() for field in fields),
                             compresslevel=9, mtime=0)
        (destination / name).write_bytes(data)
        print(json.dumps(dict(name=name, input=len(centers), output=new_count, isolated=isolated,
                              merged=merged, compressedBytes=len(data),
                              sha256=hashlib.sha256(data).hexdigest())))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("original_directory", type=Path)
    parser.add_argument("new_directory", type=Path)
    args = parser.parse_args()
    clean(args.original_directory, args.new_directory)
