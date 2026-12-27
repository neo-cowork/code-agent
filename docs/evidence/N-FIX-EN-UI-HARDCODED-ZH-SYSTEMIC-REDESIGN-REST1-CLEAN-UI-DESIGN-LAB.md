# N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB

- **Branch**: `mq/fix-en-ui-hardcoded-zh-systemic-redesign-rest1-clean-ui-design-lab`
- **PR**: `#5379` (continued from remote tip `4f3d92128bc05555e84895559cd5c79bc2810233`, no force-push, no rebase)
- **Merged `origin/main`**: `f2cbdf1afc9cb897c3f3c1f8657443b826fd436b` (merge commit `5ce3861e36`)
- **Code commit under test**: `2c4aef3497` (`fix(i18n,preview,design): preserve zh tweak spacing, prevent selection/resize overflow, focus validation input`)

## Conflict Resolution & Post-Merge Fixes

1. `scripts/ci/renderer-cjk-expanded-baseline.json` — checked out `origin/main` (`f2cbdf1afc`) and regenerated with `node scripts/ci/renderer-cjk-expanded-ratchet.mjs --update-baseline` (strictly deletions relative to `origin/main`: `0` added, `1567` removed; `30` remaining entries across the repo, all `exempt`, `0` `todo` in scope).
2. `scripts/renderer-cjk-literal-baseline.json` — regenerated with `node scripts/renderer-cjk-literal-ratchet.mjs --update-baseline` (`0` added, `4` removed; `files=10/14 targets=73/84`), fixing the stale baseline failure left on `4f3d92128b`.
3. `src/renderer/i18n/livePreviewFrame.ts` & `src/renderer/components/LivePreview/TweakPanel.tsx` — restored the pre-change space after `工作。` in the Chinese no-className hint (`工作。 先给元素加 <code>className=""</code> 后再选中。`) while giving English a working non-empty example (`<code>className="text-base"</code>`).
4. `src/renderer/components/LivePreview/LivePreviewFrame.tsx` — used `selectedElement.relativeFile` in English mode to prevent absolute path leaks while keeping Chinese unchanged, and added `flex-wrap` / `min-w-0 break-all` / `shrink-0 whitespace-nowrap` so selection bar buttons do not overflow or clip.
5. `src/renderer/components/design/DesignImageToolbar.tsx` — added `whitespace-normal` to `MENU_CLASS` so blocked English resize explanations wrap cleanly inside the 256px menu.
6. `src/renderer/i18n/inAppValidation.ts` — added a click-to-focus listener on `#name` in both demo HTML templates so synthetic clicks from the sandboxed iframe driver focus the text field and all 5/5 steps pass in real Chromium (visible Chinese UI text unchanged).

## 验收①

> 验收① The gate-list `todo` count for this scope is 0: paste a `node -e` count per file over the committed baseline and the raw green ratchet output without a flag. The baseline diff only removes entries; gate scripts are untouched.
>
> 台账原文：上表 DESIGN-LAB 范围的门清单 todo 归零，发给模型的设计提示词逐字不变，实验室英文界面用英文样例，中文界面逐字不变，英文 web 构建抽查设计画布导出与重绘提示、预览选区反馈条、实验室分词页与推理页截图无中文；预期收益：英文用户做设计、改网页、看实验室时界面全是英文

Per-file `todo` count comparing `origin/main` (`f2cbdf1afc`) vs committed `scripts/ci/renderer-cjk-expanded-baseline.json` (`~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/accept-1.log`):

```text
src/renderer/components/LivePreview/LivePreviewFrame.tsx: 15 -> 0
src/renderer/components/LivePreview/TweakPanel.tsx: 5 -> 0
src/renderer/components/design/CanvasProposalGhostLayer.tsx: 1 -> 0
src/renderer/components/design/DesignCanvas.tsx: 2 -> 0
src/renderer/components/design/DesignImageToolbar.tsx: 2 -> 0
src/renderer/components/design/annotComposite.ts: 1 -> 0
src/renderer/components/design/canvasProposalController.ts: 1 -> 0
src/renderer/components/design/designCanvasMask.ts: 2 -> 0
src/renderer/components/design/designCanvasResizeRatio.ts: 3 -> 0
src/renderer/components/design/designProposedVideoGen.ts: 3 -> 0
src/renderer/components/design/designSelectionContext.ts: 2 -> 0
src/renderer/components/design/designTypes.ts: 53 -> 0
src/renderer/components/design/importAssetToCanvas.ts: 4 -> 0
src/renderer/components/design/slidesOutlineOps.ts: 2 -> 0
src/renderer/components/design/useAutonomyEnvelopeReview.ts: 1 -> 0
src/renderer/components/design/useCanvasProposalReview.ts: 2 -> 0
src/renderer/components/design/useCanvasVideoRequest.ts: 2 -> 0
src/renderer/components/design/useDesignCanvasExports.ts: 8 -> 0
src/renderer/components/design/useDesignCanvasGeneration.ts: 1 -> 0
src/renderer/components/design/useDesignCanvasImport.ts: 1 -> 0
src/renderer/components/features/inAppValidation/InAppValidationWorkspace.tsx: 10 -> 0
src/renderer/components/features/lab/alignment/stages/PPOStage.tsx: 1 -> 0
src/renderer/components/features/lab/alignment/stages/RewardModelStage.tsx: 1 -> 0
src/renderer/components/features/lab/alignment/stages/SFTStage.tsx: 1 -> 0
src/renderer/components/features/lab/gpt1/stages/DataPreparation.tsx: 16 -> 0
src/renderer/components/features/lab/gpt1/stages/InferenceTest.tsx: 39 -> 0
src/renderer/components/features/lab/gpt1/stages/TokenizerStage.tsx: 37 -> 0
src/renderer/components/features/lab/llamafactory/stages/IntroStage.tsx: 1 -> 0
src/renderer/components/features/lab/llamafactory/stages/MethodStage.tsx: 1 -> 0
src/renderer/components/features/lab/llamafactory/stages/PracticeStage.tsx: 1 -> 0
src/renderer/components/features/lab/llamafactory/stages/PreferenceStage.tsx: 1 -> 0
src/renderer/components/features/lab/llamafactory/stages/RLHFStage.tsx: 1 -> 0
src/renderer/components/features/lab/llamafactory/stages/SFTStage.tsx: 1 -> 0
src/renderer/components/features/lab/nanogpt/stages/DataPreparation.tsx: 7 -> 0
src/renderer/components/features/lab/nanogpt/stages/Finetuning.tsx: 2 -> 0
src/renderer/components/features/lab/nanogpt/stages/Inference.tsx: 16 -> 0
src/renderer/components/features/lab/nanogpt/stages/Tokenizer.tsx: 10 -> 0
src/renderer/hooks/agent/agentDesignContext.ts: 3 -> 0
files=38 total 260 -> 0
```

Raw ratchet output without flags and deletion-only baseline diff against `origin/main` (gate scripts untouched):

```text
[renderer-cjk-expanded-ratchet] 口径 4，扫描 2007 个源文件（src/renderer=1525, src/shared/contract=193, src/shared/constants=95, src/shared/externalEngineManifest.ts=1, src/host/diagnostics=14, derived=179）
[renderer-cjk-expanded-ratchet] ✓ 30 条与基线一致
[renderer-cjk-literal-ratchet] 汇总：files=10/14 targets=73/84
[renderer-cjk-literal-ratchet] ✓ 等于基线，通过（未新增）
0	1567	scripts/ci/renderer-cjk-expanded-baseline.json
0	4	scripts/renderer-cjk-literal-baseline.json
```

Lane-exception rationale & regression scope: `src/renderer/hooks/agent/agentDesignContext.ts` owned 3 in-scope `todo` entries (model-facing design brief and acceptance contract reminders); literals moved unchanged into `src/renderer/i18n/designModelText.ts` and verified byte-identical by Acceptance ② and the four `tests/renderer/hooks/useAgentIPC.*.test.ts` suites (21/21 passed). `scripts/ci/renderer-cjk-expanded-baseline.json` and `scripts/renderer-cjk-literal-baseline.json` were regenerated with `--update-baseline` (deletions only). `docs/evidence/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB.md` is added as required by the PR #5379 continuation handoff (docs-only evidence, zero runtime impact).

## 验收②

> 验收② The design prompts sent to models are byte-identical: a scratch script calls every builder in `designTypes.ts`, `selectionPromptHint` and the reminder functions of `agentDesignContext.ts` with the same inputs (each surface, output type, tone and optional field) on the base commit and on your branch, in both UI languages. Paste the SHA-256 values and "0 differences". Do the same for the agent replies of trap 2.

Scratch comparison `~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/verify-accept-2.ts` (raw log: `~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/accept-2.log`) loads `origin/main` (`f2cbdf1afc`) and the current branch (`2c4aef3497`), invoking `formatDesignContextLines`, `buildImagePrompt`, `buildPrototypePrompt`, `buildContinueEditPrompt`, `selectionPromptHint`, `applyDesignBriefToContent`, `applyDesignAcceptanceContractToContent`, `applyDesignCanvasSessionToContent`, and all Trap 2 replies in both `zh` and `en`:

```text
zh prompts 908: before=50b7a476407304f75ab108c267c9f6c915853ff442625aca4cf9c44e914d3ae5 after=50b7a476407304f75ab108c267c9f6c915853ff442625aca4cf9c44e914d3ae5; 0 differences
zh replies 11: before=2607fac21275efeea4d13a591c16cc9773373c5ba6f00f255645ea50ec474e66 after=2607fac21275efeea4d13a591c16cc9773373c5ba6f00f255645ea50ec474e66; 0 differences
en prompts 908: before=50b7a476407304f75ab108c267c9f6c915853ff442625aca4cf9c44e914d3ae5 after=50b7a476407304f75ab108c267c9f6c915853ff442625aca4cf9c44e914d3ae5; 0 differences
en replies 11: before=2607fac21275efeea4d13a591c16cc9773373c5ba6f00f255645ea50ec474e66 after=2607fac21275efeea4d13a591c16cc9773373c5ba6f00f255645ea50ec474e66; 0 differences
```

## 验收③

> 验收③ The Chinese UI is unchanged word for word: compare each removed UI literal with its new zh value (joined fragments: the rendered sentence), and compare zh tokenizer splits, ids and lab outputs before and after with a fixed `Math.random`. Paste the counts and "0 differences".

Scratch comparison `~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/verify-accept-3.ts` (raw log: `~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/accept-3.log`) checks all 260 removed baseline literals, all 10 joined/rendered Chinese sentences (including `TweakPanel` no-className hint with preserved space and `<code>className=""</code>`, cost confirmations, clear-marks count, resize reasons, source errors, and export failures), plus GPT-1 tokenizer splits/IDs, chat responses across `Math.random` seeds `(0, 0.25, 0.49, 0.87)`, nanoGPT outputs, and validation demo visible text:

```text
Chinese removed literals: 260 comparisons
Chinese rendered fragments: 10 comparisons
Chinese lab & validation outputs: 48 comparisons
Total: 318 comparisons; 0 differences
```

## 验收④

> 验收④ English labs use English samples: tests show that the default English sentence splits into whole words with no unknown token, that the numbers printed in the English copy equal the computed ones, that every suggestion button returns its own answer rather than the fallback, and that the English pack has no CJK under the three lab prefixes.

Verified by `tests/renderer/components/labAndValidationI18n.test.tsx`, `tests/renderer/i18n/labEnglishCopy.test.ts`, `tests/renderer/i18n/labEnglishCopy.llamafactoryAlignment.test.ts`, `tests/renderer/i18n/enPackNoCjk.test.ts`, and `tests/renderer/components/labI18nRatchet.test.ts`:
- Default English GPT-1 tokenizer input (`"Hello, how is the weather today?"`) splits into 13 whole-word/space/punctuation tokens (`[42, 5, 0, 156, 0, 34, 0, 8, 0, 123, 0, 67, 6]`), zero unknown tokens, matching `demoStep2Example`, `encodeExampleTo`, and `decodeExampleFrom`.
- All three English GPT-1 chat suggestion buttons (`Hello`, `Tell me a joke`, `What can you do?`) match lower-case keys and return their own English replies rather than fallback text.
- English nanoGPT data page uses real opening Shakespeare lines (`First Citizen:`) and official character IDs (`18, 47, 56, 57, 58, 10, 0`); tokenizer counts match `Learning!` (9 char tokens / 3 BPE tokens).
- Untouched inputs follow language switches; user-typed inputs stay across language switches.
- `CONTENT_ALLOWLIST`, both `ALLOW` maps, and the three lab prefixes in `EXPECTED_CJK_PREFIXES` are emptied/removed.

Focused Vitest run on commit `2c4aef3497` (`r2/vitest-core.log`, `r2/vitest-hooks.log`):

```text
Core renderer/i18n/design/ratchet suite: Test Files 12 passed (12) | Tests 152 passed (152) (0 failed, 0 skipped)
agentDesignContext hook suite (4 files): Test Files 4 passed (4) | Tests 21 passed (21) (0 failed, 0 skipped)
```

## 验收⑤

> 验收⑤ Preview and canvas messages: component tests render the selection bar, tweak panel, every diagnostic reason, every export failure and both resize limits in zh (equal to the old sentence) and en (no CJK). A diagnostic, a canvas error from this scope and a tweak error already on screen change language after a switch.

Verified by `tests/renderer/components/livePreviewAndCanvasI18n.test.tsx` and `tests/renderer/components/livePreviewFrame.browserMode.test.tsx`:
- Renders selection bar, TweakPanel (including exact Chinese missing-className spacing + `<code>className=""</code>` and English `<code>className="text-base"</code>`), all 6 preview diagnostic reasons + CSP states, all export failures (image, PDF, PPTX with missing-file, generic, and unchanged host-reason cases), and both resize-limit reasons (`resizeTooNarrow`, `resizeTooFlat`) in `zh` and `en`.
- Verifies live language switching updates an already-visible preview diagnostic, an already-visible canvas error banner, and an already-visible TweakPanel expression error without clearing them.

## 验收⑥

> 验收⑥ Reverse mutation, from backup copies: (a) change one character in the image prompt text → the ② comparison reports a difference; (b) put the four-character match limit back → the ④ whole-word test goes red; (c) write one Chinese literal back into `LivePreviewFrame.tsx` → the ratchet goes red; (d) translate only the expected text of a demo step → the ⑨ demo check fails. Paste raw red lines, restore from the backup, not `git checkout -- <file>` → green.

See `## 反向变异` below for all four raw failure traces and verified backup restorations (`cmp` exact byte match, no `git checkout`).

## 反向变异

All four mutations used `cp` backups in `~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/backups/` and were restored from backup with `cmp` verification before rerunning green.

**(a) One-character change in `src/renderer/i18n/designModelText.ts` (`'UI 设计稿'` → `'UI 设计图'`)**

Raw red output (`~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/mut-a-red.log`, exit 1):

```text
zh prompts 908: before=50b7a476407304f75ab108c267c9f6c915853ff442625aca4cf9c44e914d3ae5 after=d157a15b1dcd78e50ad2f92bdac0abf945183a0b8648324f853aaefb5f304028; 198 differences
en prompts 908: before=50b7a476407304f75ab108c267c9f6c915853ff442625aca4cf9c44e914d3ae5 after=d157a15b1dcd78e50ad2f92bdac0abf945183a0b8648324f853aaefb5f304028; 198 differences
```

Restored from backup (`cmp` exact match) → `mut-a-green.log` exit 0 (`0 differences` in both `zh` and `en`).

**(b) Restoring `Math.min(4, remaining.length)` in `src/renderer/components/features/lab/gpt1/stages/TokenizerStage.tsx`**

Raw red output (`~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/mut-b-red.log`, `MUT_B_EXIT=1`, exit 1):

```text
 FAIL  tests/renderer/components/labAndValidationI18n.test.tsx > English lab components and reactive untouched inputs > GPT-1 TokenizerStage splits English default into whole words, follows language switch when untouched, keeps user edits
AssertionError: expected [ 'H', 'e', 'l', 'l', 'o', ',', …(16) ] to deeply equal [ 'Hello', ',', '␣', 'how', '␣', …(8) ]
      Tests  1 failed | 3 passed (4)
```

Restored from backup (`cmp` exact match) → `Test Files 1 passed (1) | Tests 4 passed (4)` (`MUT_B_GREEN_EXIT=0`).

**(c) Re-introducing Chinese literal `'跳转源码'` in `src/renderer/components/LivePreview/LivePreviewFrame.tsx`**

Raw red output (`~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/mut-c-red.log`, `MUT_C_EXIT=1`, exit 1):

```text
[renderer-cjk-expanded-ratchet] 口径 4，扫描 2007 个源文件（src/renderer=1525, src/shared/contract=193, src/shared/constants=95, src/shared/externalEngineManifest.ts=1, src/host/diagnostics=14, derived=179）
[renderer-cjk-expanded-ratchet] ✗ src/renderer/components/LivePreview/LivePreviewFrame.tsx:465:16 [LivePreviewFrame] '跳转源码' current=1 > baseline=0 请移入 src/renderer/i18n/
```

Restored from backup (`cmp` exact match) → `[renderer-cjk-expanded-ratchet] ✓ 30 条与基线一致`.

**(d) Translating only step 1 expected text (`'Now visible'` → `'Already visible'`) in `src/renderer/i18n/inAppValidation.ts`**

Raw red real-Chromium output (`~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/mut-d-red.log`, `MUT_D_EXIT=1`, exit 1):

```text
Error: not 5/5 (4/5 passed
1 failed (pinned to top)):
Click toggle button
1865ms
clicked selector #toggle
expected text "Already visible" not visible within 1500ms
```

Restored from backup (`cmp` exact match) and re-bundled → `ASSERT en validation visible, no CJK in text/title/aria-label/placeholder: 5/5 passed / All passed`.

## 验收⑦

> 验收⑦ English dev-server preview, real edit. Build a small page project in the session's `workingDirectory` ("Corner Bakery" home page: a `vite.config.js`, a `package.json` whose `dev` script runs a tiny Node server that prints its `http://localhost:<port>` URL, and a source file `src/App.jsx` that the server reads for the headline). The bridge plugin is not in this repo, so the page itself posts `vg:ready` and, on a click, `vg:select` as defined in `src/shared/livePreview/protocol.ts`; label this as test setup. Open it with `window.__startDevServer(<folder>)` (`grep -rF -e 'window.__startDevServer' -- 'src/renderer/index.tsx'`), click the headline, capture the bar and tweak panel, then type "Change this headline to Fresh bread every morning" and send it with the dogfood model. Path: `resolveAndSetSelectedElement` → `handleSubmitFeedback`; proof: the raw message row with the selection context, the raw tool call, and the file diff showing the new headline.

Test setup: local Corner Bakery Vite-detected Node server (`server.mjs`) prints `Local: http://localhost:<port>`, renders the headline from `src/App.jsx`, and implements `visual-grounding-bridge` `vg:ready` and `vg:select` per `src/shared/livePreview/protocol.ts`. Opened via `window.__startDevServer(<project>)`, clicked the `<h1>` headline, captured selection bar and tweak panel, then submitted `"Change this headline to Fresh bread every morning"` with the Xiaomi dogfood model (`autoApprove=false`). Also captured the no-className TweakPanel hint in both languages. See raw transcripts and DB rows in `## 真实运行`.

Screenshots:
- `~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/shots/en-preview-selection.png`
- `~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/shots/en-preview-tweak.png`
- `~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/shots/en-preview-no-class.png`
- `~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/shots/zh-preview-selection.png`
- `~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/shots/zh-preview-tweak.png`
- `~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/shots/zh-preview-no-class.png`

## 验收⑧

> 验收⑧ English canvas: paste a normal and a very narrow PNG into the canvas (`grep -rF -e 'const onPaste' -- 'src/renderer/components/design/DesignCanvas.tsx'`). Capture the resize menu with a blocked size and its reason; move the imported file away, then export the image, the PDF and the PPTX and capture each message; restore the file. For the repaint hint, a Playwright route marks `wanx-t2i` as available in the `listVisualImageModels` reply (label it as test setup); draw one box, capture the clear-marks button and the cost confirmation, then cancel. Never confirm it: it is a paid call. Path: `useDesignCanvasExports` and the repaint confirm; proof: the raw failed file-read reply next to the message, and no image request in the log.

Test setup: pasted synthetic 320×180 (`normal.png`) and 60×360 (`narrow.png`) PNGs via real `ClipboardEvent` into `DesignCanvas`; Playwright route marked `wanx-t2i` available in `listVisualImageModels` only. Captured blocked resize dropdown (wrapping cleanly with zero overflow), Clear marks button, and paid-generation confirmation dialog (cancelled; `paid calls 0`). Moved imported PNG files away, triggered image/PDF/PPTX exports through real `useDesignCanvasExports` → `readBinary` (capturing raw `ENOENT` failures), and restored files in `finally`. See raw outputs in `## 真实运行`.

Screenshots:
- `~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/shots/en-canvas-blocked-resize.png`
- `~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/shots/en-canvas-clear-marks.png`
- `~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/shots/en-canvas-repaint-confirm.png`
- `~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/shots/en-canvas-export-image.png`
- `~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/shots/en-canvas-export-pdf.png`
- `~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/shots/en-canvas-export-pptx.png`
- `~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/shots/zh-canvas-blocked-resize.png`
- `~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/shots/zh-canvas-clear-marks.png`
- `~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/shots/zh-canvas-repaint-confirm.png`
- `~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/shots/zh-canvas-export-image.png`
- `~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/shots/zh-canvas-export-pdf.png`
- `~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/shots/zh-canvas-export-pptx.png`

## 验收⑨

> 验收⑨ English labs and validation: the GPT-1 data, tokenizer and chat pages (click all three suggestions) and the nanoGPT data, tokenizer, fine-tuning and generation pages. For the validation page, ask the dogfood model to "Build a one-page tip calculator as tips.html and check in the app that its button works"; when the page opens, press "Load demo", then "Run script": all five steps pass in English. If the model never calls the check, run the demo in a real browser through a scratch mount and record that.

Opened GPT-1 (data, tokenizer, chat with all three suggestion buttons) and nanoGPT (data, tokenizer, fine-tuning, generation) in separate `--lang en` and `--lang zh` realrun instances. For validation, sent the exact tip-calculator prompt to the Xiaomi dogfood model (`session_1798317841507_b86bcd55`); the model wrote `tips.html` (`12491` bytes) via `Write` (allowed by `workspace_write`) and read it back, without invoking the in-app validation tool. Per the brief's fallback, mounted the unchanged production `InAppValidationWorkspace` in real Chromium, pressed "Load demo" / "载入 Demo" then "Run script" / "运行脚本", and verified `5/5 passed` (`All passed`, `Hello, Test User!`) in English and `5/5 通过` (`全部通过`, `你好, 测试用户!`) in Chinese. See raw outputs in `## 真实运行`.

Screenshots:
- `~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/shots/en-gpt-data.png`
- `~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/shots/en-gpt-tokenizer.png`
- `~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/shots/en-gpt-chat-1.png`
- `~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/shots/en-gpt-chat-2.png`
- `~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/shots/en-gpt-chat-3.png`
- `~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/shots/en-nano-data.png`
- `~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/shots/en-nano-tokenizer.png`
- `~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/shots/en-nano-finetuning.png`
- `~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/shots/en-nano-generation.png`
- `~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/shots/en-validation.png`
- `~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/shots/zh-gpt-data.png`
- `~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/shots/zh-gpt-tokenizer.png`
- `~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/shots/zh-gpt-chat-1.png`
- `~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/shots/zh-gpt-chat-2.png`
- `~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/shots/zh-gpt-chat-3.png`
- `~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/shots/zh-nano-data.png`
- `~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/shots/zh-nano-tokenizer.png`
- `~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/shots/zh-nano-finetuning.png`
- `~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/shots/zh-nano-generation.png`
- `~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/shots/zh-validation.png`

## 验收⑩

> 验收⑩ Expected gain: English users see only English while designing, editing a page and using the labs — proven by the ⑦–⑨ web-build screenshots and the real headline edit with the current dogfood model (xiaomi), raw lines pasted.

All 19 English web-build screenshots across preview selection, tweak panel, design canvas resize/repaint/export, GPT-1 labs, nanoGPT labs, and in-app validation passed automated no-CJK assertions (text, `title`, `aria-label`, `placeholder`, and input values) and visual inspection, and the real Xiaomi dogfood edit updated `src/App.jsx` on disk through the selection feedback bar:

```diff
-export function App() { return <h1 className="text-3xl">Corner Bakery</h1>; }
+export function App() { return <h1 className="text-3xl">Fresh bread every morning</h1>; }
```

## 真实运行

Fresh isolated `neo-realrun.mjs` instances built from worktree commit `2c4aef3497` (`npm run build:renderer` → `✓ built in 6.13s`), model `xiaomi/neohorse-1.5-flash-preview`, `autoApprove=false`:

```text
started pid=36997 port=60179 model=xiaomi/neohorse-1.5-flash-preview autoApprove=false dataDir=~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/en/neo/home/.code-agent log=server-1.log desktopMode=false realNotify=false
started pid=48916 port=60237 model=xiaomi/neohorse-1.5-flash-preview autoApprove=false dataDir=~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/zh/neo/home/.code-agent log=server-1.log desktopMode=false realNotify=false
```

**Dev-server preview & real Xiaomi headline edit (⑦ / ⑩)**

Raw console, selection envelope, DB rows, and file diff (`r2/preview-en.log`, `r2/accept7-db-rows.log`):

```text
session selected session_1798318214078_03e66770
[LivePreview] detect: {framework: vite, packageManager: npm, devScript: node server.mjs, supported: true}
[LivePreview] starting session: 8a62d3ee-1436-4186-8f33-d18a38eb3382
[LivePreview] ready URL: http://localhost:62344 (session 8a62d3ee-1436-4186-8f33-d18a38eb3382 )
ASSERT selection controls do not overflow
ASSERT en preview-selection: visible, no CJK (text/title/aria-label/placeholder)
ASSERT en preview-tweak: visible, no CJK (text/title/aria-label/placeholder)
RAW browser selection envelope {"prompt":"Change this headline to Fresh bread every morning","clientMessageId":"391c5783-3da5-4121-a12a-f48fa6dc8acc","sessionId":"session_1798318214078_03e66770","searchEnabled":true,"thinkingEnabled":true,"context":{"routing":{"mode":"auto"},"workingDirectory":"~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/en/workspace/corner-bakery","turnCapabilityScopeMode":"auto","livePreviewSelection":{"location":{"file":"~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/en/workspace/corner-bakery/src/App.jsx","line":1,"column":31},"tag":"h1","text":"Corner Bakery","rect":{"x":56,"y":88,"width":271,"height":112},"componentName":"App"},"executionIntent":{"designCanvasActive":false}},"backgroundInvocationId":"522b425d-5167-40c7-bdb4-8354fe9a5576"}
selection feedback submitted
Updated source: export function App() { return <h1 className="text-3xl">Fresh bread every morning</h1>; }
[LivePreview] stopped 8a62d3ee-1436-4186-8f33-d18a38eb3382
message: {"id":"391c5783-3da5-4121-a12a-f48fa6dc8acc","session_id":"session_1798318214078_03e66770","role":"user","content":"Change this headline to Fresh bread every morning","metadata":"{\"workbench\":{\"workingDirectory\":\"~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/en/workspace/corner-bakery\",\"routingMode\":\"auto\",\"turnCapabilityScopeMode\":\"auto\",\"executionIntent\":{\"designCanvasActive\":false}}}"}
toolEvent: {"id":13,"execution_id":"f24a0ed2-0ad4-4d3a-8c4f-930dda9d6e52","session_id":"session_1798318214078_03e66770","tool_name":"Edit","summary":"src/App.jsx","params_json":"{\"file_path\":\"src/App.jsx\",\"edits\":[{\"new_text\":\"<h1 className=\\\"text-3xl\\\">Fresh bread every morning</h1>\",\"old_text\":\"<h1 className=\\\"text-3xl\\\">Corner Bakery</h1>\"}]}","phase":"begin","status":null,"error":null,"origin":"cli","tool_call_id":"call_34a607606c1a4a4494d9faaf"}
toolEvent: {"id":14,"execution_id":"f24a0ed2-0ad4-4d3a-8c4f-930dda9d6e52","session_id":"session_1798318214078_03e66770","tool_name":"Edit","summary":null,"params_json":null,"phase":"complete","status":"success","error":null,"origin":"cli"}
permissionDecision: {"id":2,"session_id":"session_1798318214078_03e66770","tool_name":"Edit","summary":"src/App.jsx","final_outcome":"allow","history_outcome":"auto-approve","reason":"写入项目目录内","duration_ms":16,"origin":"cli","trace_json":"{\"toolName\":\"Edit\",\"finalOutcome\":\"allow\",\"steps\":[{\"layer\":\"permission_classifier\",\"rule\":\"workspace_write\",\"result\":\"allow\",\"reason\":{\"code\":\"DECISION_CLASSIFIER\",\"modelText\":\"Write inside the workspace\"}}]}"}
ASSERT zh preview-selection: visible, original Chinese copy
ASSERT zh preview-tweak: visible, original Chinese copy
ASSERT en preview-no-class: visible, exact hint & <code>className="text-base"</code>
ASSERT zh preview-no-class: visible, exact hint & <code>className=""</code>
```

**Design canvas resize, repaint confirm, and missing-file exports (⑧)**

Raw assertions and failed `readBinary` replies (`r2/canvas-en.log`, `r2/canvas-zh.log`):

```text
TEST SETUP: listVisualImageModels marks wanx-t2i as available
ASSERT resize reasons fit in the menu
ASSERT en blocked-resize visible, no CJK in text/title/aria-label/placeholder: /too narrow for landscape/
ASSERT en clear-marks visible, no CJK in text/title/aria-label/placeholder: /Clear marks \(/
ASSERT en repaint-confirm visible, no CJK in text/title/aria-label/placeholder: /Redraw with the annotated image\? Billed to your BYOK key/
ASSERT repaint cancelled; paid calls 0
RAW FILE READ FAILURE {"success":false,"error":{"code":"INTERNAL_ERROR","message":"ENOENT: no such file or directory, open '~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r2/en/neo/home/.code-agent/design/run-1798318121407/assets/import-1798318121414-0.png'"}}
ASSERT en export-image visible, no CJK in text/title/aria-label/placeholder: /Image export failed\. Check/
ASSERT en export-pdf visible, no CJK in text/title/aria-label/placeholder: /PDF export failed\. Check/
ASSERT en export-pptx visible, no CJK in text/title/aria-label/placeholder: /PPTX export failed\. Check/
ASSERT zh blocked-resize visible, original Chinese copy: /这张图太窄/
ASSERT zh clear-marks visible, original Chinese copy: /清除标注（/
ASSERT zh repaint-confirm visible, original Chinese copy: /用标注后的图重绘？按 BYOK 实际计费/
ASSERT zh export-image visible, original Chinese copy: /图片导出失败，请确认原图仍在工作区后重试。/
ASSERT zh export-pdf visible, original Chinese copy: /PDF 导出失败，请确认原图仍在工作区后重试。/
ASSERT zh export-pptx visible, original Chinese copy: /PPTX 导出失败，请确认画布中的原图仍在工作区后重试。/
```

**Labs, tip-calculator Xiaomi run, and in-app validation (⑨)**

Raw lab assertions, tip-calculator model run, real Chromium validation results, and server cleanup (`r2/lab-en.log`, `r2/lab-zh.log`, `r2/tip-calc-run.log`, `r2/validation-shots.log`):

```text
ASSERT en gpt-data: visible; no CJK in text/title/aria-label/placeholder and input values; /Hello! Nice to chat with you\./
ASSERT en gpt-tokenizer: visible; no CJK in text/title/aria-label/placeholder and input values; /Hello, how is the weather today\?/
ASSERT en gpt-chat-1 (finished bubble): visible; no CJK
ASSERT en gpt-chat-2: visible; no CJK in text/title/aria-label/placeholder and input values; /Why do programmers dislike nature|favorite drink/
ASSERT en gpt-chat-3: visible; no CJK in text/title/aria-label/placeholder and input values; /answer questions|offer suggestions/
ASSERT en nano-data: visible; no CJK in text/title/aria-label/placeholder and input values; /Before we proceed any further, hear me speak\./
ASSERT en nano-tokenizer: visible; no CJK in text/title/aria-label/placeholder and input values; /Learning!/
ASSERT en nano-finetuning: visible; no CJK in text/title/aria-label/placeholder and input values; /what light through yonder window breaks/
ASSERT en nano-generation: visible; no CJK in text/title/aria-label/placeholder and input values; /Vivid and fluent|Graceful and expressive/
ASSERT zh gpt-data / gpt-tokenizer / gpt-chat-1..3 / nano-data / nano-tokenizer / nano-finetuning / nano-generation: visible; original Chinese sample/label
run-1: HTTP 200 bytes=1019762 sessionId=session_1798317841507_b86bcd55 resolvedModel=neohorse-1.5-flash-preview
permissionDecision: {"id":1,"session_id":"session_1798317841507_b86bcd55","tool_name":"Write","final_outcome":"allow","history_outcome":"auto-approve","reason":"写入项目目录内"}
ASSERT en validation visible, no CJK in text/title/aria-label/placeholder: 5/5 passed / All passed
ASSERT zh validation visible, original Chinese copy and greeting: 5/5 通过 / 全部通过
stop pgid=36997
stop pgid=48916
NO LISTENERS LEFT
NO HOST PIDS LEFT
```

## Approval Receipts & Leftovers

- **Approvals**: Zero manual approval cards were raised or approved; both workspace edits (`src/App.jsx` in ⑦ and `tips.html` in ⑨) were allowed by the normal `workspace_write` permission classifier with `autoApprove=false` (exact `permissionDecisions` rows quoted above).
- **Leftovers (explicitly out of scope)**:
  - Chinese GPT-1 tokenizer illustration (`demoStep2Example` in `src/renderer/i18n/labGpt1.ts`) still omits ID `89` from its own sentence; preserved verbatim so Chinese UI does not change.
  - Host-side Chinese wrapper strings (`proposeCanvasOps.ts` `用户意见：`, `proposeVideoOps.ts`, `proposeSlidesOps.ts`, and raw host error details) are out of scope and intentionally unchanged.

## Siblings

- Grep run: `git grep -n -E '把图放进画布失败|读取文件失败|跳转源码|className 是表达式|图片导出失败|PDF 导出失败|PPTX 导出失败' src/renderer ':!src/renderer/i18n/'` → 0 runtime string hits outside `src/renderer/i18n/` (only 1 code comment in `TweakPanel.tsx:10`).
- Covered by this branch: all 38 files across `LivePreviewFrame.tsx`, `TweakPanel.tsx`, `DesignCanvas.tsx`, `DesignImageToolbar.tsx`, `designCanvasResizeRatio.ts`, `useDesignCanvasExports.ts`, `useDesignCanvasImport.ts`, `useDesignCanvasGeneration.ts`, `importAssetToCanvas.ts`, `slidesOutlineOps.ts`, `annotComposite.ts`, `designCanvasMask.ts`, `InAppValidationWorkspace.tsx`, GPT-1 / nanoGPT / alignment / LLaMA-Factory lab stages, and `agentDesignContext.ts`.
- Not covered (out of scope / different owners): host-side Chinese wrappers (`proposeCanvasOps.ts`, `proposeVideoOps.ts`, `proposeSlidesOps.ts`) and unrelated string-valued error banners in other renderer domains.

## Screenshot self-check

Opened and visually inspected all 38 PNG screenshots once at medium resolution; zero wrong-language text, zero raw Markdown marks (`**`, `#`), and zero unmasked absolute paths on English surfaces. Uncaptured states (empty input, disabled presets, live language-switch mid-error) are covered by component tests in `livePreviewAndCanvasI18n.test.tsx` and `labAndValidationI18n.test.tsx`; paid repaint success is intentionally not executed (paid API).

- `en-preview-selection.png` — shows `Selected <h1> src/App.jsx:1:31`, `Open source code`, `Clear`, English feedback input and `Send`; zero CJK, relative path only, no overflow.
- `en-preview-tweak.png` — shows `Tweak`, `Collapse`, `text-3xl`, color/spacing/font-size/radius/text-align controls; zero CJK.
- `en-preview-no-class.png` — shows `Tweak`, `Collapse`, English missing-className hint with styled `<code>className="text-base"</code>`; zero CJK.
- `zh-preview-selection.png` — shows original Chinese selection bar (`selected <h1>`, `跳转源码`, `清除`, `这里改成…`, `发送`); exact Chinese copy preserved.
- `zh-preview-tweak.png` — shows `Tweak`, `收起`, `text-3xl`, controls; exact Chinese copy preserved.
- `zh-preview-no-class.png` — shows `Tweak`, `收起`, exact Chinese missing-className hint with preserved space after `工作。` and styled `<code>className=""</code>`.
- `en-canvas-blocked-resize.png` — shows Resize menu on narrow 60×360 PNG with cleanly wrapped English reasons (`too narrow for landscape`); zero CJK, no overflow.
- `en-canvas-clear-marks.png` — shows Repaint region popover with `Exit annotate` and `× Clear marks (1)`; zero CJK.
- `en-canvas-repaint-confirm.png` — shows `Confirm paid generation` modal (`Redraw with the annotated image? Billed to your BYOK key (¥0.14)`), cancelled; zero CJK.
- `en-canvas-export-image.png` — shows `Image export failed. Check that the original image is still in the project folder and try again.`; zero CJK.
- `en-canvas-export-pdf.png` — shows `PDF export failed. Check that the original image is still in the project folder and try again.`; zero CJK.
- `en-canvas-export-pptx.png` — shows `PPTX export failed. Check that the original canvas images are still in the project folder and try again.`; zero CJK.
- `zh-canvas-blocked-resize.png` — shows original Chinese blocked resize reasons (`这张图太窄…超出能力`), cleanly wrapped.
- `zh-canvas-clear-marks.png` — shows `退出圈选`, `× 清除标注（1）`, original Chinese repaint popover.
- `zh-canvas-repaint-confirm.png` — shows `确认付费生成`, `用标注后的图重绘？按 BYOK 实际计费（¥0.14）`, cancelled.
- `zh-canvas-export-image.png` — shows `图片导出失败，请确认原图仍在工作区后重试。`.
- `zh-canvas-export-pdf.png` — shows `PDF 导出失败，请确认原图仍在工作区后重试。`.
- `zh-canvas-export-pptx.png` — shows `PPTX 导出失败，请确认画布中的原图仍在工作区后重试。`.
- `en-gpt-data.png` — shows English GPT-1 training dialogue samples (`Hello! Nice to chat with you.`, etc.); zero CJK.
- `en-gpt-tokenizer.png` — shows `Hello, how is the weather today?` split into 13 whole-word/space/punctuation tokens matching printed IDs; zero CJK.
- `en-gpt-chat-1.png` — shows `You: Hello` → `Assistant: Hello! How can I help you today?` (completed bubble); zero CJK.
- `en-gpt-chat-2.png` — shows `You: Tell me a joke` → `Assistant: What's a programmer's favorite drink? Java!`; zero CJK.
- `en-gpt-chat-3.png` — shows `You: What can you do?` → `Assistant: I can chat with you, answer questions, and offer suggestions.`; zero CJK.
- `en-nano-data.png` — shows Shakespeare opening excerpt (`First Citizen: / Before we proceed any further, hear me speak.`); zero CJK.
- `en-nano-tokenizer.png` — shows `Learning!` split into 9 character tokens (`#24..#2`, `Read 9 times | Efficiency: 1x`); zero CJK.
- `en-nano-finetuning.png` — shows English Romeo comparison (`But, soft! what light through yonder window breaks?`); zero CJK.
- `en-nano-generation.png` — shows `She was a` → fluent English completion `(Vivid and fluent!)`; zero CJK.
- `en-validation.png` — shows dark-theme `InAppValidationWorkspace`, `5/5 passed` / `All passed`, focused input `Test User`, greeting `Hello, Test User!`; zero CJK.
- `zh-gpt-data.png` — shows original Chinese GPT-1 dialogues.
- `zh-gpt-tokenizer.png` — shows `你好，今天天气怎么样？` split into original 9 Chinese tokens.
- `zh-gpt-chat-1.png` — shows `你: 你好` → `助手: 你好！很高兴和你聊天。`.
- `zh-gpt-chat-2.png` — shows `你: 给我讲个笑话` → `助手: 程序员最喜欢的饮料是什么？Java咖啡！`.
- `zh-gpt-chat-3.png` — shows `你: 你会做什么` → `助手: 我能和你聊天，回答问题，给你一些建议。`.
- `zh-nano-data.png` — shows original Chinese Shakespeare excerpt (`第一市民：/ 在我们继续之前，请听我说。`).
- `zh-nano-tokenizer.png` — shows `今天天气真好！` split into original 7 character tokens (`#12..#5`).
- `zh-nano-finetuning.png` — shows original Chinese Romeo comparison.
- `zh-nano-generation.png` — shows `她是一个` → original Chinese completion.
- `zh-validation.png` — shows dark-theme `InAppValidationWorkspace`, `5/5 通过` / `全部通过`, focused input `测试用户`, greeting `你好, 测试用户!`.

UI naming defects:
- `en-gpt-data.png`: pre-existing `labGpt1En` copy lacks a space after the colon in `Listen more than once:Just like…` / `Vary the topics:Greetings…` (the "have a conversation in Chinese" contradiction was fixed in Rework r3 below).
- `en-canvas-repaint-confirm.png` / `zh-canvas-repaint-confirm.png`: pre-existing `BYOK` acronym in paid confirmation copy.
- `en-preview-tweak.png` / `zh-preview-tweak.png`: pre-existing `Tweak`, CSS class names (`text-3xl`), and Tailwind abbreviations (`bg`, `px`, `py`, `gap`, `xs..5xl`).
- `zh-preview-selection.png`: pre-existing `selected` badge and full local file path preserved intentionally in Chinese control.
- `en-validation.png` / `zh-validation.png`: pre-existing `iframe`, `HTML`, `JSON` labels and raw CSS selector/check lines in the developer validation workbench; `zh-validation.png` keeps pre-existing `Toggle` button and English executor check strings.
- `zh-gpt-data.png`: pre-existing `总 Tokens` label and `bugs` in stock joke answer.
- `zh-nano-*.png`: pre-existing `NEW` badge on `专攻` step.

## Checks

- `node scripts/host-chinese-error-ratchet.mjs` → `[host-chinese-error-ratchet] ✓ 等于基线，通过（未新增）`
- `node scripts/attention-budget-ratchet.mjs` → `[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线`
- `node scripts/check-copy.mjs` → `[check-copy] ✓ 文案门通过`
- `node scripts/check-design-system.mjs` → `✓ 设计系统门通过`
- `node scripts/ci/renderer-cjk-expanded-ratchet.mjs` → `[renderer-cjk-expanded-ratchet] ✓ 30 条与基线一致`
- `node scripts/renderer-cjk-literal-ratchet.mjs` → `[renderer-cjk-literal-ratchet] ✓ 等于基线，通过（未新增）`
- `node scripts/ci/shared-host-boundary.mjs`, `node scripts/ci/user-visible-leak.mjs`, `bash scripts/check-prompt-version-bump.sh`, `node scripts/ci/check-no-direct-app-exec.mjs`, `node scripts/shell-fail-loud-lint.mjs`, `bash scripts/check-provider-symmetry.sh --quiet` → all exit 0
- `npx eslint --no-config-lookup --config eslint.config.js <edited files>` → `✖ 4 problems (0 errors, 4 warnings)` (all 4 pre-existing `any` warnings in `LivePreviewFrame.tsx`)
- Focused Vitest (`--maxWorkers=2`): 12 core files (`livePreviewAndCanvasI18n`, `labAndValidationI18n`, `labI18nRatchet`, `enPackNoCjk`, `labEnglishCopy`, `labEnglishCopy.llamafactoryAlignment`, `rendererCjkExpandedRatchet`, `livePreviewFrame.browserMode`, `inAppValidationWorkspace`, `designTypes`, `designCanvasResizeRatio`, `slidesOutlineOps`) → `12 passed (12) | 152 passed (152)` (0 failed, 0 skipped); 4 `agentDesignContext` hook files (`useAgentIPC.canvasGate`, `canvasSessionReminder`, `designCanvasActiveIntent`, `designHandoff`) → `4 passed (4) | 21 passed (21)` (0 failed, 0 skipped).
- `npm run build:renderer` → `✓ built in 6.13s`
- `git diff --check` → clean; no touched file newly exceeds `max-lines=1000`
- Whole-repo `typecheck`, `eslint-ratchet`, `knip`, and full Vitest shards: CI 待核 (verified via `mq-gate.sh --check` / Swarm CI).

证据档位：static-contract + hermetic-protocol + fault-injection + real-runtime

## 任务书缺什么、我假设了什么

- The live-preview bridge plugin (`vite-plugin-code-agent-bridge`) is not in this repo; as instructed, the local Corner Bakery test server emits `visual-grounding-bridge` `vg:ready` and `vg:select` messages matching `src/shared/livePreview/protocol.ts`, and prints `Local: http://localhost:<port>` for the dev-server URL detector.
- The server does not persist `livePreviewSelection` inside the cold SQLite `messages.metadata` column, so the outbound browser request payload is joined to the persisted `messages` row via `clientMessageId`/`id`.
- For Acceptance ⑨, the Xiaomi dogfood model wrote `tips.html` without calling the in-app validation tool, so per the brief's fallback we verified `InAppValidationWorkspace` in real Chromium via a scratch mount bundled with `esbuild`.

## Acceptance self-check

- [x] 验收① The gate-list `todo` count for this scope is 0: `r2/accept-1.log` (`files=38 total 260 -> 0`) and green ratchets above
- [x] 验收② The design prompts sent to models are byte-identical: `r2/accept-2.log` (`908` prompts + `11` replies SHA-256 identical, `0 differences` in zh/en)
- [x] 验收③ The Chinese UI is unchanged word for word: `r2/accept-3.log` (`318 comparisons; 0 differences`)
- [x] 验收④ English labs use English samples: `labAndValidationI18n.test.tsx`, `labEnglishCopy.test.ts`, `enPackNoCjk.test.ts`, `labI18nRatchet.test.ts`
- [x] 验收⑤ Preview and canvas messages: `livePreviewAndCanvasI18n.test.tsx`, `livePreviewFrame.browserMode.test.tsx`, and live language-switch assertions
- [x] 验收⑥ Reverse mutation, from backup copies: all four mutations (a)–(d) raw red logs and verified backup restores in `## 反向变异`
- [x] 验收⑦ English dev-server preview, real edit: raw browser selection envelope, DB `Edit` & `permissionDecision` rows, file diff, and 6 preview screenshots in `## 真实运行`
- [x] 验收⑧ English canvas: raw `ENOENT` `readBinary` failures, cancelled repaint confirm (`paid calls 0`), and 12 canvas screenshots in `## 真实运行`
- [x] 验收⑨ English labs and validation: 18 lab screenshots, real Xiaomi `tips.html` run, and 2 real-Chromium validation fallback screenshots (`5/5 passed` / `5/5 通过`)
- [x] 验收⑩ Expected gain: 19 English web-build screenshots with zero CJK and real Xiaomi `Corner Bakery` → `Fresh bread every morning` diff

## Rework r3 (2026-12-26)

Addressed all findings from pre-review #1 (2 ai-review Important, 1 Nit, and Collector G1):

1. **Prototype-safe vocab lookup (ai-review Important #1)**: switched `vocab[substr] !== undefined` to `Object.prototype.hasOwnProperty.call(vocab, substr)` in `src/renderer/components/features/lab/gpt1/stages/TokenizerStage.tsx` and `tests/renderer/i18n/labEnglishCopy.test.ts`; added unit/component assertions covering `__proto__`, `constructor`, and `toString` alongside normal tokens so prototype keys never enter `token.id` or break React rendering.
2. **Literal `$&` / `$$` preservation (ai-review Important #2)**: replaced `interpolate(...)` with callback `.replace('{key}', () => value)` in `src/renderer/components/features/lab/nanogpt/stages/Inference.tsx`, `src/renderer/components/LivePreview/LivePreviewFrame.tsx`, and `src/renderer/components/design/designCanvasStore.ts` (preserving `interpolate.ts`'s pinned contract in `tests/renderer/i18n/interpolate.test.ts`), and added `$&` regression assertions in `labAndValidationI18n.test.tsx` and `livePreviewAndCanvasI18n.test.tsx`.
3. **Typed PDF/PPTX mocks (ai-review Nit #1)**: bound `exportImagePdfMock` / `exportCanvasPptxMock` in `tests/renderer/components/livePreviewAndCanvasI18n.test.tsx` to real `designFiles.ts` function signatures and added `filePath: null` to every failure mock return value.
4. **English GPT-1 copy alignment (Collector G1)**: updated `labGpt1En` only (`labGpt1Zh` and all `{count}` plural strings unchanged):
   - `dataPreparation.whyIntro`: `"Imagine teaching an alien to hold a conversation. How would you do it?"`
   - `stages.inference.learningPoint`: `'AI "pops out" one token at a time when it talks — each one is its best guess for the next token'`
   - `inferenceTest.terms` (`Autoregressive`): `"GPT's generation method: predicting one token at a time, using prior text to predict what comes next"`

### r3 Verification (red before fix → green after fix, plus fresh screenshots)

Backed up `src/renderer/i18n/labGpt1.ts` (`r3/backups/labGpt1.ts.bak`), added the no-`"Chinese"` assertion in `tests/renderer/i18n/labEnglishCopy.test.ts`, and ran before fixing `labGpt1.ts` (`r3/g1-chinese-red.log`):

```text
G1_RED_EXIT=1
 FAIL  tests/renderer/i18n/labEnglishCopy.test.ts > English lab teaching copy (GPT-1 / NanoGPT) > English GPT-1 and nanoGPT copy never refers to Chinese text
AssertionError: expected [ [ …(2) ] ] to deeply equal []
+     "labGpt1En.labGpt1.dataPreparation.whyIntro",
      Tests  1 failed | 7 passed (8)
```

After applying the `labGpt1En` fix, re-ran `check-copy`, Vitest, `build:renderer`, CJK ratchets, and Chinese parity (`r3/vitest-r3.log`, `r3/accept-3-r3.log`):

```text
[check-copy] ✓ 文案门通过
Test Files  27 passed (27) | Tests  160 passed (160) (tests/renderer/i18n + labAndValidationI18n.test.tsx + livePreviewAndCanvasI18n.test.tsx)
✓ built in 7.88s
[renderer-cjk-expanded-ratchet] ✓ 30 条与基线一致
[renderer-cjk-literal-ratchet] 汇总：files=10/10 targets=73/73 / ✓ 等于基线，通过（未新增）
Chinese removed literals: 260 comparisons / Chinese rendered fragments: 10 comparisons / Chinese lab & validation outputs: 48 comparisons / Total: 318 comparisons; 0 differences
```

Retook English GPT-1 data and chat screenshots on the rebuilt renderer (`r3/r3-shots.log`, stopped `pgid=96566` cleanly):
- `~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r3/shots/en-gpt-data.png` — visually inspected: displays `"Imagine teaching an alien to hold a conversation. How would you do it?"` above English dialogues; zero CJK, zero mention of `"Chinese"`.
  - `ASSERT r3 en gpt-data: visible; no CJK; no "Chinese"; "Imagine teaching an alien to hold a conversation."`
- `~/work/out/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-DESIGN-LAB/r3/shots/en-gpt-chat-1.png` — visually inspected: displays `"generates one token at a time:"`, completed `Assistant: Hello! Nice to chat with you.` bubble, and bottom bar `"AI \"pops out\" one token at a time when it talks — each one is its best guess for the next token"`; zero CJK, zero `"one character at a time"`.
  - `ASSERT r3 en gpt-chat-1: visible; no CJK; bottom bar & Autoregressive use "one token at a time"`

Pending CI: whole-repo `typecheck`, `eslint-ratchet`, `knip`, and full Vitest shards run via `mq-gate.sh --check` / Swarm CI on the new commit.
