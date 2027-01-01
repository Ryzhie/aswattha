#!/usr/bin/env python3
"""Build the Aswattha icon set from the etched-tree source art.

The etching is far too fine to read at 16-48 px: the crown turns to a grey
smudge. Sizes <= 48 px therefore use a small-size variant derived from the
same art — the crown and trunk cropped tighter (they fill the square) and the
ink thresholded and thickened into a silhouette, on the same glass frame and
paper tone. 64 px and up use the untouched art.

Usage: packaging/scripts/build-icons.py <source.png> [output-dir]
"""
from __future__ import annotations

import struct
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter
from scipy import ndimage

PAPER = np.array([246, 240, 231], dtype=np.float32)
INK = np.array([58, 41, 41], dtype=np.float32)
SMALL_MAX = 48
# crown + trunk of the source etching (1600x1600), a 770 px square that the
# silhouette fills edge to edge
TREE_CROP = (430, 180, 1200, 950)
SIL_SIGMA, SIL_THRESHOLD, SIL_DILATE = 7, 0.45, 4


def square_art(src: Image.Image) -> Image.Image:
    art = src.crop(src.getchannel("A").getbbox())
    side = max(art.size)
    sq = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    sq.paste(art, ((side - art.width) // 2, (side - art.height) // 2))
    return sq


def silhouette(src: Image.Image) -> np.ndarray:
    a = np.asarray(src, dtype=np.float32)
    lum = 0.299 * a[..., 0] + 0.587 * a[..., 1] + 0.114 * a[..., 2]
    ink = ((lum < 170) & (a[..., 3] > 178)).astype(np.float32)
    x0, y0, x1, y1 = TREE_CROP
    sub = ink[y0:y1, x0:x1]
    dens = ndimage.gaussian_filter(sub, sigma=SIL_SIGMA)
    mask = dens > SIL_THRESHOLD
    mask = ndimage.binary_dilation(mask, iterations=SIL_DILATE)
    return ndimage.gaussian_filter(mask.astype(np.float32), sigma=0.8)


def small_master(src: Image.Image, sq: Image.Image, size: int = 1024, span: float = 0.86) -> Image.Image:
    base = np.asarray(sq.resize((size, size), Image.LANCZOS), dtype=np.float32)
    # paper interior: the source with its ink blurred away, so the frame ring
    # stays sharp while the interior becomes plain paper tone
    soft = ndimage.gaussian_filter(base[..., :3], [38, 38, 0])
    inset, rad = int(size * 0.085), int(size * 0.135)
    m = Image.new("L", (size, size), 0)
    ImageDraw.Draw(m).rounded_rectangle([inset, inset, size - inset, size - inset], radius=rad, fill=255)
    m = m.filter(ImageFilter.GaussianBlur(size * 0.012))
    mf = np.asarray(m, dtype=np.float32)[..., None] / 255.0
    canvas = np.dstack([base[..., :3] * (1 - mf) + soft * mf, base[..., 3]]).clip(0, 255)

    side = int(size * span)
    sil = Image.fromarray((silhouette(src) * 255).astype(np.uint8)).resize((side, side), Image.LANCZOS)
    ma = np.asarray(sil, dtype=np.float32)[..., None] / 255.0
    off = (size - side) // 2
    reg = canvas[off : off + side, off : off + side]
    reg[..., :3] = PAPER * (1 - ma) + INK * ma
    reg[..., 3] = 255
    return Image.fromarray(canvas.clip(0, 255).astype(np.uint8), "RGBA")


def png_bytes(img: Image.Image) -> bytes:
    from io import BytesIO

    buf = BytesIO()
    img.save(buf, "PNG", optimize=True)
    return buf.getvalue()


def write_ico(frames: list[tuple[int, Image.Image]], path: Path) -> None:
    blobs = [(s, png_bytes(im)) for s, im in frames]
    header = struct.pack("<HHH", 0, 1, len(blobs))
    offset = 6 + 16 * len(blobs)
    entries, data = b"", b""
    for size, blob in blobs:
        dim = 0 if size >= 256 else size
        entries += struct.pack("<BBBBHHII", dim, dim, 0, 0, 1, 32, len(blob), offset)
        data += blob
        offset += len(blob)
    path.write_bytes(header + entries + data)


def write_icns(chunks: list[tuple[bytes, Image.Image]], path: Path) -> None:
    body = b""
    for kind, im in chunks:
        blob = png_bytes(im)
        body += kind + struct.pack(">I", len(blob) + 8) + blob
    path.write_bytes(b"icns" + struct.pack(">I", len(body) + 8) + body)


def main() -> None:
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    src_path = Path(sys.argv[1])
    root = Path(__file__).resolve().parents[2]
    out = Path(sys.argv[2]) if len(sys.argv) > 2 else root / "apps/desktop/src-tauri/icons"
    out.mkdir(parents=True, exist_ok=True)

    src = Image.open(src_path).convert("RGBA")
    sq = square_art(src)
    full = sq.resize((1024, 1024), Image.LANCZOS)
    small = small_master(src, sq)

    def master(size: int) -> Image.Image:
        return (small if size <= SMALL_MAX else full).resize((size, size), Image.LANCZOS)

    sizes = [16, 24, 32, 48, 64, 128, 256, 512, 1024]
    for s in sizes:
        master(s).save(out / f"{s}x{s}.png", optimize=True)
    full.resize((512, 512), Image.LANCZOS).save(out / "icon.png", optimize=True)   # tauri's name
    full.resize((256, 256), Image.LANCZOS).save(out / "128x128@2x.png", optimize=True)
    master(128).save(out / "128x128.png", optimize=True)

    write_ico([(s, master(s)) for s in (16, 24, 32, 48, 64, 256)], out / "icon.ico")
    write_icns(
        [
            (b"icp4", master(16)),
            (b"icp5", master(32)),
            (b"icp6", master(64)),
            (b"ic07", master(128)),
            (b"ic08", master(256)),
            (b"ic09", master(512)),
            (b"ic10", master(1024)),
            (b"ic11", master(32)),   # 16 pt @2x
            (b"ic12", master(64)),   # 32 pt @2x
            (b"ic13", master(256)),  # 128 pt @2x
            (b"ic14", master(512)),  # 256 pt @2x
        ],
        out / "icon.icns",
    )
    # the in-app mark (title bar, sidebar, About, boot, favicon)
    assets = root / "apps/desktop/src/assets"
    assets.mkdir(parents=True, exist_ok=True)
    small.resize((96, 96), Image.LANCZOS).save(assets / "aswattha-mark.png", optimize=True)
    print(f"icons written to {out}")


if __name__ == "__main__":
    main()
