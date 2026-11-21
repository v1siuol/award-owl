"""Draws AwardOwl's warm mascot as transparent PNGs using only the standard library.

Run: python3 scripts/make-icons.py
"""

import math
import struct
import zlib
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "icons"
SIZES = (16, 32, 48, 128)
TILE = (199, 91, 108)
OWL = (255, 222, 185)
EYE = (255, 252, 240)
PLUM = (104, 55, 71)
SUPERSAMPLE = 8


def curve(*points):
    """Sample a quadratic or cubic Bézier segment on the 128 px design grid."""
    degree = len(points) - 1
    for step in range(1, 25):
        t = step / 24
        weights = [math.comb(degree, i) * (1 - t) ** (degree - i) * t**i for i in range(degree + 1)]
        yield tuple(sum(v * weight for v, weight in zip(axis, weights)) for axis in zip(*points))


OUTLINE = (
    (26, 58),
    (28, 27),
    *curve((28, 27), (34, 22), (46, 39)),
    *curve((46, 39), (64, 29), (82, 39)),
    *curve((82, 39), (94, 22), (100, 27)),
    (102, 58),
    *curve((102, 58), (116, 84), (100, 109), (64, 109)),
    *curve((64, 109), (28, 109), (12, 84), (26, 58)),
)
BEAK = (
    (56, 82),
    *curve((56, 82), (64, 77), (72, 82)),
    *curve((72, 82), (64, 94), (56, 82)),
)


def polygon_spans(outline, y):
    crossings = sorted(
        x1 + (y - y1) * (x2 - x1) / (y2 - y1)
        for (x1, y1), (x2, y2) in zip(outline, outline[1:])
        if min(y1, y2) <= y < max(y1, y2)
    )
    return zip(crossings[::2], crossings[1::2])


def scanline(sample_y, width):
    y = (sample_y + 0.5) * 128 / width
    samples = [None] * width

    def paint(left, right, color):
        first = math.ceil(left * width / 128 - 0.5)
        last = math.ceil(right * width / 128 - 0.5)
        samples[first:last] = [color] * (last - first)

    if 4 <= y < 124:
        corner_y = max(33 - y, y - 95, 0)
        left = 33 - math.sqrt(29**2 - corner_y**2)
        paint(left, 128 - left, TILE)
    for left, right in polygon_spans(OUTLINE, y):
        paint(left, right, OWL)
    for eye_x in (47, 81):
        for x, center_y, radius, color in (
            (eye_x, 64, 16.5, EYE), (eye_x, 64, 8, PLUM), (eye_x - 2, 61.5, 2.1, EYE),
        ):
            dy = y - center_y
            if abs(dy) < radius:
                half = math.sqrt(radius**2 - dy**2)
                paint(x - half, x + half, color)
    for left, right in polygon_spans(BEAK, y):
        paint(left, right, PLUM)
    return samples


def render(size):
    rows = []
    n = SUPERSAMPLE
    for py in range(size):
        samples = [scanline(py * n + sy, size * n) for sy in range(n)]
        row = bytearray([0])  # PNG filter type 0
        for px in range(size):
            visible = [rgb for line in samples for rgb in line[px * n:(px + 1) * n] if rgb is not None]
            rgb = [round(sum(channel) / len(visible)) for channel in zip(*visible)] if visible else [0, 0, 0]
            alpha = round(255 * len(visible) / (n * n))
            row += bytes(rgb + [alpha])
        rows.append(bytes(row))
    return png(size, b"".join(rows))


def png(size, raw):
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)

    header = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")


if __name__ == "__main__":
    OUT.mkdir(exist_ok=True)
    for s in SIZES:
        (OUT / f"icon-{s}.png").write_bytes(render(s))
        print(f"icons/icon-{s}.png")
