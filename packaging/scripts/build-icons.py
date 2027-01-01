#!/usr/bin/env python3
"""Build the Aswattha icon set from the etched-tree source art.

Every size is the etch as Rishi drew it: the transparent surround is trimmed to
the frame square and resized down. No redrawn or thresholded variant.

Usage: packaging/scripts/build-icons.py <source.png> [output-dir]
"""
from __future__ import annotations

import struct
import sys
from io import BytesIO
from pathlib import Path

from PIL import Image


def square_art(src: Image.Image) -> Image.Image:
    art = src.crop(src.getchannel("A").getbbox())
    side = max(art.size)
    sq = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    sq.paste(art, ((side - art.width) // 2, (side - art.height) // 2))
    return sq


def png_bytes(img: Image.Image) -> bytes:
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

    sq = square_art(Image.open(src_path).convert("RGBA"))

    def at(size: int) -> Image.Image:
        return sq.resize((size, size), Image.LANCZOS)

    sizes = [16, 24, 32, 48, 64, 128, 256, 512, 1024]
    for s in sizes:
        at(s).save(out / f"{s}x{s}.png", optimize=True)
    at(512).save(out / "icon.png", optimize=True)   # tauri's name
    at(256).save(out / "128x128@2x.png", optimize=True)
    at(128).save(out / "128x128.png", optimize=True)

    write_ico([(s, at(s)) for s in (16, 24, 32, 48, 64, 256)], out / "icon.ico")
    write_icns(
        [
            (b"icp4", at(16)),
            (b"icp5", at(32)),
            (b"icp6", at(64)),
            (b"ic07", at(128)),
            (b"ic08", at(256)),
            (b"ic09", at(512)),
            (b"ic10", at(1024)),
            (b"ic11", at(32)),   # 16 pt @2x
            (b"ic12", at(64)),   # 32 pt @2x
            (b"ic13", at(256)),  # 128 pt @2x
            (b"ic14", at(512)),  # 256 pt @2x
        ],
        out / "icon.icns",
    )
    # the in-app mark (title bar, sidebar, About, boot) and the boot favicon
    assets = root / "apps/desktop/src/assets"
    assets.mkdir(parents=True, exist_ok=True)
    at(96).save(assets / "aswattha-mark.png", optimize=True)
    public = root / "apps/desktop/public"
    public.mkdir(parents=True, exist_ok=True)
    at(48).save(public / "favicon.png", optimize=True)
    print(f"icons written to {out}")


if __name__ == "__main__":
    main()
