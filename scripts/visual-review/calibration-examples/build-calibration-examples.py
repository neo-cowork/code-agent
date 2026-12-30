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
from pathlib import Path
from PIL import Image, ImageDraw

MASK_RGB = (255, 0, 255)
MASK_PALETTE_INDEX = 255


def validate_output_filename(file_name: str, out_dir_real: Path, src_real: Path) -> Path:
    if (
        not isinstance(file_name, str)
        or not file_name.endswith(".png")
        or "/" in file_name
        or "\\" in file_name
        or ".." in file_name
        or Path(file_name).name != file_name
    ):
        raise ValueError(f"Invalid manifest output filename (must be single-level .png): {file_name!r}")
    dst_candidate = out_dir_real / file_name
    if dst_candidate.exists() and dst_candidate.is_symlink():
        raise ValueError(f"Refusing to write through symlink destination: {dst_candidate}")
    dst_real = dst_candidate.resolve()
    if dst_real.parent != out_dir_real:
        raise ValueError(f"Output path escapes output directory: {dst_real} vs {out_dir_real}")
    if dst_real == src_real:
        raise ValueError(f"Refusing to overwrite source image in-place: {src_real}")
    return dst_real


def crop_source_image(src_path: Path, crop: dict[str, int]) -> Image.Image:
    with Image.open(src_path) as raw:
        rgb = raw.convert("RGB")
        box = (
            crop["x"],
            crop["y"],
            crop["x"] + crop["width"],
            crop["y"] + crop["height"],
        )
        return rgb.crop(box)


def quantize_and_save(
    cropped: Image.Image,
    dst_path: Path,
    masks: list[dict[str, int]],
    colors: int = 255,
) -> int:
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
    out_dir_real = args.out_dir.resolve()
    source_dir_real = args.source_dir.resolve()

    total_bytes = 0
    over_limit_files: list[str] = []
    for item in manifest["examples"]:
        file_name = item["file"]
        rel_candidate = source_dir_real / item["sourceRelPath"]
        flat_candidate = source_dir_real / file_name
        src_path = rel_candidate if rel_candidate.exists() else flat_candidate
        if not src_path.exists():
            raise FileNotFoundError(f"Missing source image for {item['id']}: tried {rel_candidate} and {flat_candidate}")
        src_real = src_path.resolve()
        dst_path = validate_output_filename(file_name, out_dir_real, src_real)

        cropped = crop_source_image(src_real, item["crop"])
        size = quantize_and_save(cropped, dst_path, item["masks"], colors=255)
        if size > max_file_bytes:
            for palette_size in (192, 128, 96, 64):
                size = quantize_and_save(cropped, dst_path, item["masks"], colors=palette_size)
                if size <= max_file_bytes:
                    break
        total_bytes += size
        status = "OK" if size <= max_file_bytes else "OVER_LIMIT"
        if size > max_file_bytes:
            over_limit_files.append(f"{file_name} ({size} > {max_file_bytes})")
        print(f"{file_name:46s} {size:8,d} bytes ({size / 1024:6.1f} KB) [{status}]")

    print(f"TOTAL: {total_bytes:,d} bytes ({total_bytes / 1024:.1f} KB / {total_bytes / (1024 * 1024):.2f} MB)")
    if over_limit_files:
        raise SystemExit(f"Per-file byte limit exceeded: {', '.join(over_limit_files)}")
    if total_bytes > max_total_bytes:
        raise SystemExit(f"Total size {total_bytes} exceeds budget {max_total_bytes}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
