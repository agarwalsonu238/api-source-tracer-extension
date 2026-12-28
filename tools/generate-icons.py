#!/usr/bin/env python3
"""Generate icons/icon{16,48,128}.png (magnifier mark) with no third-party deps.

Run from the project root:  python3 tools/generate-icons.py
Only needed when the icon artwork changes; the PNGs are committed.
"""
import math
import os
import struct
import zlib

BG = (15, 23, 42)       # slate-900
ACCENT = (56, 189, 248)  # sky-400
SS = 4                   # supersampling factor


def inside_rounded_rect(x, y, size, radius):
    cx = min(max(x, radius), size - radius)
    cy = min(max(y, radius), size - radius)
    return (x - cx) ** 2 + (y - cy) ** 2 <= radius ** 2


def segment_distance(px, py, ax, ay, bx, by):
    vx, vy = bx - ax, by - ay
    length = vx * vx + vy * vy
    t = 0.0 if length == 0 else max(0.0, min(1.0, ((px - ax) * vx + (py - ay) * vy) / length))
    return math.hypot(px - (ax + t * vx), py - (ay + t * vy))


def sample(x, y, size):
    """Return (r, g, b, a) for one subsample point."""
    if not inside_rounded_rect(x, y, size, size * 0.22):
        return (0, 0, 0, 0)

    cx, cy = size * 0.44, size * 0.42
    outer = size * 0.27
    inner = outer - size * 0.085
    d = math.hypot(x - cx, y - cy)

    if inner <= d <= outer:
        return ACCENT + (255,)

    diag = math.sqrt(0.5)
    ax, ay = cx + outer * diag * 0.92, cy + outer * diag * 0.92
    bx, by = size * 0.84, size * 0.84
    if segment_distance(x, y, ax, ay, bx, by) <= size * 0.055:
        return ACCENT + (255,)

    return BG + (255,)


def render(size):
    rows = []
    step = 1.0 / SS
    for py in range(size):
        row = bytearray()
        for px in range(size):
            r = g = b = a = 0
            for sy in range(SS):
                for sx in range(SS):
                    cr, cg, cb, ca = sample(
                        px + (sx + 0.5) * step, py + (sy + 0.5) * step, size
                    )
                    alpha = ca / 255.0
                    r += cr * alpha
                    g += cg * alpha
                    b += cb * alpha
                    a += ca
            n = SS * SS
            a_avg = a / n
            if a_avg == 0:
                row += bytes((0, 0, 0, 0))
            else:
                scale = n * (a_avg / 255.0)
                row += bytes(
                    (
                        min(255, round(r / scale)),
                        min(255, round(g / scale)),
                        min(255, round(b / scale)),
                        round(a_avg),
                    )
                )
        rows.append(bytes(row))
    return rows


def write_png(path, size):
    raw = b"".join(b"\x00" + row for row in render(size))

    def chunk(tag, data):
        body = tag + data
        return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body))

    png = (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(raw, 9))
        + chunk(b"IEND", b"")
    )
    with open(path, "wb") as fh:
        fh.write(png)
    print(f"wrote {path} ({size}x{size}, {len(png)} bytes)")


if __name__ == "__main__":
    out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "icons")
    os.makedirs(out, exist_ok=True)
    for s in (16, 48, 128):
        write_png(os.path.join(out, f"icon{s}.png"), s)
