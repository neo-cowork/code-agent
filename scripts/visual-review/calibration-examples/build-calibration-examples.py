#!/usr/bin/env python3
"""Deterministic crop, #FF00FF mask, and PNG palette compression for calibration-examples.

Preserves exact #FF00FF (255, 0, 255) mask pixels so visual-review-core.mjs's
isMaskPixel() recognizes every masked rectangle after palette quantization.

Usage:
  python3 scripts/visual-review/calibration-examples/build-calibration-examples.py \
    --source-dir /path/to/raw-evidence
"""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
from PIL import Image, ImageDraw

MASK_RGB = (255, 0, 255)
MASK_PALETTE_INDEX = 255


def process_image(
    src_path: Path,
    dst_path: Path,
    crop: dict[str, int],
    masks: list[dict[str, int]],
    colors: int = 255,
) -> int:
    with Image.open(src_path) as raw:
        rgb = raw.convert("RGB")
        box = (
            crop["x"],
            crop["y"],
            crop["x"] + crop["width"],
            crop["y"] + crop["height"],
        )
        cropped = rgb.crop(box)

    # Quantize UI pixels into at most 255 colors (indices 0..254), reserving
    # palette slot 255 strictly for exact #FF00FF so quantization never shifts
    # the mask color away from visual-review-core.mjs's isMaskPixel().
    quantized = cropped.quantize(colors=min(colors, 255), method=Image.Quantize.FASTOCTREE, dither=Image.Dither.NONE)
    palette = quantized.getpalette()
    if len(palette) < 256 * 3:
        palette.extend([0] * (256 * 3 - len(palette)))
    palette[MASK_PALETTE_INDEX * 3 : MASK_PALETTE_INDEX * 3 + 3] = list(MASK_RGB)
    quantized.putpalette(palette)

    draw = ImageDraw.Draw(quantized)
    for rect in masks:
        x0 = rect["x"]
        y0 = rect["y"]
        x1 = x0 + rect["width"] - 1
        y1 = y0 + rect["height"] - 1
        if x1 >= x0 and y1 >= y0:
            draw.rectangle([x0, y0, x1, y1], fill=MASK_PALETTE_INDEX)

    quantized.save(dst_path, format="PNG", optimize=True, compress_level=9)
    return dst_path.stat().st_size


def main() -> int:
    script_dir = Path(__file__).resolve().parent
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--manifest",
        type=Path,
        default=script_dir / "calibration-manifest.json",
        help="Path to calibration-manifest.json",
    )
    parser.add_argument(
        "--source-dir",
        type=Path,
        required=True,
        help="Directory containing either <sourceRelPath> tree or flat <file> copies",
    )
    parser.add_argument(
        "--out-dir",
        type=Path,
        default=script_dir,
        help="Output directory for processed PNGs",
    )
    args = parser.parse_args()

    manifest = json.loads(args.manifest.read_text(encoding="utf-8"))
    max_file_bytes = manifest["limits"]["maxFileBytes"]
    max_total_bytes = manifest["limits"]["maxTotalBytes"]
    args.out_dir.mkdir(parents=True, exist_ok=True)

    total_bytes = 0
    over_limit_files: list[str] = []
    for item in manifest["examples"]:
        rel_candidate = args.source_dir / item["sourceRelPath"]
        flat_candidate = args.source_dir / item["file"]
        src_path = rel_candidate if rel_candidate.exists() else flat_candidate
        if not src_path.exists():
            raise FileNotFoundError(f"Missing source image for {item['id']}: tried {rel_candidate} and {flat_candidate}")

        dst_path = args.out_dir / item["file"]
        size = process_image(src_path, dst_path, item["crop"], item["masks"], colors=255)
        if size > max_file_bytes:
            # Retry with tighter palette if a wide image (e.g. notification center) exceeds budget
            for palette_size in (192, 128, 96, 64):
                size = process_image(src_path, dst_path, item["crop"], item["masks"], colors=palette_size)
                if size <= max_file_bytes:
                    break
        total_bytes += size
        status = "OK" if size <= max_file_bytes else "OVER_LIMIT"
        if size > max_file_bytes:
            over_limit_files.append(f"{item['file']} ({size} > {max_file_bytes})")
        print(f"{item['file']:46s} {size:8,d} bytes ({size / 1024:6.1f} KB) [{status}]")

    print(f"TOTAL: {total_bytes:,d} bytes ({total_bytes / 1024:.1f} KB / {total_bytes / (1024 * 1024):.2f} MB)")
    if over_limit_files:
        raise SystemExit(f"Per-file byte limit exceeded: {', '.join(over_limit_files)}")
    if total_bytes > max_total_bytes:
        raise SystemExit(f"Total size {total_bytes} exceeds budget {max_total_bytes}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
