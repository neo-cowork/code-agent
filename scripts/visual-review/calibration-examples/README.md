# Visual Review Calibration Examples

Curated gallery of **10 historical real-run regression anti-examples** and **1 clean positive control** (`11-control-clean-heic-svg-pass.png`) derived from `skydive-20261229` native real-run evidence.

## Purpose

- Prevent VLM visual review prompt/rubric regressions from missing real historical UI/UX failures (`expectedRecommendHumanOpen: true`).
- Prevent VLM over-flagging ("all-RED" false positives) via the clean positive control (`expectedRecommendHumanOpen: false`).
- Document the boundary between single-image VLM checks and complementary deterministic DOM / geometry / contract gates (for example `07-thinking-collapsed-no-affordance.png`).

## Privacy, Cropping, and `#FF00FF` Mask Contract

Raw desktop screenshots from real runs MUST NOT be committed directly:

1. **Window crop**: Each image is deterministically cropped to the Neo application window (plus macOS Notification Center for `08-notify-merged-banner-premature-vanish.png`), stripping desktop wallpaper, browser login pages, terminal paths, and PiP overlays.
2. **Exact `#FF00FF` mask**: CUA test-driver overlays (`Control computer`, session pills, `Slow connection`, CUA Photos decline modal) and the unrelated Finder window in `08` are filled with bit-exact `#FF00FF` (`rgb(255, 0, 255)`), matching `isMaskPixel()` in `scripts/visual-review/visual-review-core.mjs` and Rule 4 of `scripts/visual-review/vlm-review-prompt.md`.
3. **Palette compression**: UI pixels are quantized into at most 255 colors while reserving palette slot `255` for `#FF00FF`, keeping every file `<= 220 KB` and total gallery size `< 1.8 MB`.

## Commands

### Validate gallery integrity (offline, deterministic)

```bash
node scripts/visual-review/calibration-examples/validate-calibration-examples.mjs
```

### Regenerate PNGs from raw evidence (read-only evidence source)

```bash
python3 scripts/visual-review/calibration-examples/build-calibration-examples.py \
  --source-dir /path/to/skydive-20261229
```

### Run VLM calibration against Codex seat

```bash
for img in scripts/visual-review/calibration-examples/*.png; do
  name="$(basename "$img" .png)"
  node scripts/visual-review/review-images-with-codex.mjs \
    --mode single \
    --image "$img" \
    --out "/tmp/calib-out/${name}.json"
done
```

## Rubric & Schema Compatibility Note

`scripts/visual-review/rubric.json` and `scripts/visual-review/vlm-review-output.schema.json` currently lock **13 items** (`VR-01`..`VR-13`, `minItems: 13`, `maxItems: 13`). This gallery is 100% compatible with the existing 13-item rubric without mutating the locked schema.

### Blind Calibration Baseline (`rubric@2026-09-01`, `gpt-6.3-astra`)

Each entry in `calibration-manifest.json` records `rubric20260901Coverage` and `observedBlind20260901` from a blind-filename (`sample-01..11.png`) run of `review-images-with-codex.mjs --mode single --model gpt-6.3-astra`:

- **`control-pass` (1/1 zero false positive)**: `11` (`recommendHumanOpen: false`, `0 RED`).
- **`direct` (3/10)**: `02` (`VR-01`), `06` (`VR-06`), `10` (`VR-07`, `VR-13`).
- **`partial-or-extension-needed` (6/10)**: `01`, `03`, `04` (flagged via general `VR-11`/`VR-13`), plus `05`, `08`, `09` (`0 RED` under current 13-item rubric — empirical evidence for `VR-14`/`VR-15` + deterministic gates).
- **`deterministic-gate-primary` (1/10)**: `07` (`0 RED` on static image; dead click-to-expand belongs to Playwright DOM gate).

If a future PR adopts dedicated `VR-14` (浮层槽位与跨会话残留) and `VR-15` (待决审批与同框系统通知一致性), update these 3 files in the same commit:

1. `scripts/visual-review/rubric.json`: append `VR-14` and `VR-15` to `items`.
2. `scripts/visual-review/vlm-review-output.schema.json`: bump `items.minItems` / `items.maxItems` from `13` to `15` and add `"VR-14", "VR-15"` to `items.items.properties.rubricId.enum`.
3. `tests/scripts/visualReviewTooling.test.ts`: verify the updated item count remains green.
