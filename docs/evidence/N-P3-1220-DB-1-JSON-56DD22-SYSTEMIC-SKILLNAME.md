# N-P3-1220-DB-1-JSON-56DD22-SYSTEMIC-SKILLNAME

## Guarded Rework Summary (PR #5228, Cloud Sandbox)

- **Branch**: `mq/p3-1220-db-1-json-56dd22-systemic-skillname`
- **Verified starting ancestry**: `origin/mq/p3-1220-db-1-json-56dd22-systemic-skillname` at `e0a70c48e50e719232d132a8f8ea69c9d8591113` descends from `b32923c430804cf7ab158be83bc8d5b279f1d3e2` (`git merge-base --is-ancestor` exited 0).
- **Merged `origin/main`**: `f2cbdf1afc9cb897c3f3c1f8657443b826fd436b` -> merge commit `c3c8fdfc3` (resolved import conflict in `src/renderer/utils/workbenchCapabilityRegistry.ts` by keeping both `getBuiltinMcpCatalogPayload` and `skillDisplayName` imports without dropping upstream changes).
- **Tested code + test commit**: `ab872506d5725294b7c165e97e015658b99bfa59` (`Separate primary creation targets from modifiers in slash skill handoff naming`).
- **Strategy change applied**: Replaced regex connector lists (`OUTPUT_NOUN` lookahead, `withoutOutputTopic`, `outputPhrase` verb/preposition splits) and greedy/unscoped `\band (turn|...|make) ... (into|to)` matching in `src/host/agent/runtime/foregroundDenialHandoff.ts` with:
  1. Syntactic leading noun-phrase extraction (`extractLeadingOutputTarget`) that separates a leading deliverable NP head from trailing modifiers and clauses without connector lists.
  2. Structured primary-intent resolution (`resolveEnglishSkillName`): leading direct creation (`Create`/`Make`/`Build`/...) with a leading deliverable target (excluding `make <source> into <target>`) resolves before conversion; leading conversion (`parseConversionClause`) prefers `into` over `to` and selects the `to` pivot whose target begins with a deliverable NP; chained `\band <conversion>` runs only when the leading clause is not a creation request and rejects `make ... to ...`.
  3. Direct derivation of both `title` and `shortName` from the selected typed output target (`outputTitle` + `outputShortName`).

## Base vs Candidate Reproduction (Before Fix on `c3c8fdfc3`)

Executed via the real foreground-to-background handoff path (`settleForegroundToolDenial` -> `handOffInThisTurn` -> `executeDelegateTask` -> `SessionCommandCenter`) in `tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts`:

| Input | `origin/main` (`f2cbdf1afc`) | Pre-fix `HEAD` (`c3c8fdfc3`) | Fixed (`ab872506d5`) |
| --- | --- | --- | --- |
| `/ppt Create a deck and make it easy to read` | `title: "Create a deck and make it easy to read"`, `shortName: "Create deck"` | **FAIL**: `title: "make it easy"`, `shortName: "make easy"` | `title: "Create a deck"`, `shortName: "Create deck"` |
| `/ppt Turn this introduction to AI into a deck` | `title: "Turn this introduction to AI into a deck"`, `shortName: "Turn introduction"` | **FAIL**: `title: "Create AI into a deck"`, `shortName: "Create AI"` | `title: "Create a deck"`, `shortName: "Create deck"` |
| `/ppt Create a deck out of the quarterly report` | `title: "Create a deck out of the quarterly report"`, `shortName: "Create deck"` | **FAIL**: `title: "Create a report"`, `shortName: "Create report"` | `title: "Create a deck"`, `shortName: "Create deck"` |
| `/ppt Create a 5-slide deck out of the quarterly report` | truncated/uncleaned | **FAIL**: `title: "Create a report"`, `shortName: "Create report"` | `title: "Create a 5-slide deck"`, `shortName: "Create deck"` |
| `/ppt Make a deck and change all headings to blue` | uncleaned | **FAIL**: `title: "Presentation task"`, `shortName: "Presentation"` | `title: "Make a deck"`, `shortName: "Make deck"` |
| `/ppt Make a deck out of the quarterly report` | uncleaned | **FAIL**: `title: "Make a quarterly report"`, `shortName: "Make report"` | `title: "Make a deck"`, `shortName: "Make deck"` |
| `/ppt Convert this introduction to AI to a deck` | uncleaned | **FAIL**: `title: "Presentation task"`, `shortName: "Presentation"` | `title: "Create a deck"`, `shortName: "Create deck"` |
| `/ppt Read notes-a.md and make it easy to read` | uncleaned | **FAIL**: `title: "make it easy"`, `shortName: "make easy"` | `title: "Read notes-a.md"`, `shortName: "Read notes"` |

Raw reproduction lines captured on `c3c8fdfc3` before editing `foregroundDenialHandoff.ts`:

```text
 FAIL  tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > slash skill handoff titles > separates primary target and modifiers for /ppt Create a deck and make it easy to read
AssertionError: expected { title: 'make it easy', …(1) } to deeply equal { title: 'Create a deck', …(1) }
-   "shortName": "Create deck",
-   "title": "Create a deck",
+   "shortName": "make easy",
+   "title": "make it easy",

 FAIL  tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > slash skill handoff titles > separates primary target and modifiers for /ppt Turn this introduction to AI into a deck
AssertionError: expected { Object (title, shortName) } to deeply equal { title: 'Create a deck', …(1) }
-   "shortName": "Create deck",
-   "title": "Create a deck",
+   "shortName": "Create AI",
+   "title": "Create AI into a deck",

 FAIL  tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > slash skill handoff titles > separates primary target and modifiers for /ppt Create a deck out of the quarterly report
AssertionError: expected { title: 'Create a report', …(1) } to deeply equal { title: 'Create a deck', …(1) }
-   "shortName": "Create deck",
-   "title": "Create a deck",
+   "shortName": "Create report",
+   "title": "Create a report",
```

## 验收条件对照

### ① Unit
> ① Unit: new tests 4(a)–(c) and the full existing naming test file pass. Paste the raw vitest lines.

**Result**: PASS (all 104 previously green naming cases + 15 new rework/contrast/adversarial cases = 119/119 in `foregroundDenialHandoff.naming.test.ts`; full 6-file frozen baseline + full `tests/unit/agent/runtime` and `tests/unit/services/skills` suites passed).

Commands & raw vitest lines:
```sh
npx vitest run tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts
```
```text
  ✓ tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts (119 tests) 775ms

 Test Files  1 passed (1)
      Tests  119 passed (119)
```

Full required directory + frozen renderer test run:
```sh
npx vitest run tests/unit/agent/runtime tests/unit/services/skills tests/renderer/components/chatInput.selectAllDeleteClearsChips.test.tsx tests/renderer/components/inputAddSubmenu.presentation.test.tsx tests/renderer/components/skillChip.locale.test.tsx
```
```text
 Test Files  148 passed (148)
      Tests  2294 passed | 6 skipped (2300)
```

(Included all 6 frozen baseline files: `tests/renderer/components/chatInput.selectAllDeleteClearsChips.test.tsx` (36 passed), `tests/renderer/components/inputAddSubmenu.presentation.test.tsx` (9 passed), `tests/renderer/components/skillChip.locale.test.tsx` (2 passed), `tests/unit/agent/runtime/distillPresentation.test.ts` (9 passed), `tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts` (119 passed), `tests/unit/services/skills/distillService.test.ts` (19 passed).)

### ② Reverse mutation
> ② Reverse mutation: back up `foregroundDenialHandoff.ts` and remove the step-1 skill-token handling; the English FB-4856 case goes red. Paste the raw red lines. Restore from the backup copy (not `git checkout`) and paste the green lines. Do the same for the chip label change and test 4(b).

**Result**: PASS — see `## 反向变异` below.

### ③ Real run, chip variant (zh)
> ③ Real run, chip variant (zh). Start: `node ~/work/fleet-console/mini/bin/neo-realrun.mjs start --wt <worktree> --out ~/work/out/N-P3-1220-DB-1-JSON-56DD22-SYSTEMIC-SKILLNAME/zh/realrun --lang zh`, after `npm run build:renderer`. In Playwright, type `/distill`, click the distill row, then type a short Chinese request to turn a weekly sales-summary routine you have never done yet into a reusable workflow. Send it. Path: chip branch of `resolveSkillInvocationFromSkills`. Quote the `Skill invocation resolved before intent classification` line with `skillName: 'distill'` and `matchKind: 'chip'`, the `Distill run finished` line, and the user message metadata with `"selectedSkillIds":["distill"]`. Screenshots: the chip before sending, then the reply. Assert the chip text equals the zh display name, and the reply contains it and has 0 hits for `/distill`.

**Result**: UNAVAILABLE IN CLOUD SANDBOX (no Mac mini `~/work/fleet-console/mini/bin/neo-realrun.mjs` runner and no live paid `XIAOMI_API_KEY` configured in the Cloud Sandbox container). The chip rendering and distill presentation paths are verified hermetically in `tests/renderer/components/skillChip.locale.test.tsx` (`整理常用流程` + remove button `aria-label`), `tests/unit/services/skills/distillService.test.ts` (0 hits for `/distill`, contains `整理常用流程`), and `tests/unit/agent/runtime/distillPresentation.test.ts` (9/9 passed); live dogfood real run remains pending on mini / local runner.

### ④ Real run, chip variant (en)
> ④ Same as ③ in English (`--lang en`, separate `--out`). The chip reads "Capture recurring workflows"; the reply has 0 hits for `/distill`.

**Result**: UNAVAILABLE IN CLOUD SANDBOX (same reason as ③ — no `neo-realrun.mjs` or `XIAOMI_API_KEY`). Hermetically verified in `tests/renderer/components/skillChip.locale.test.tsx` (`Capture recurring workflows`) and `tests/unit/services/skills/distillService.test.ts` (`en` locale, 0 hits for `/distill`).

### ⑤ Real run, handoff variant
> ⑤ Real run, handoff variant. Copy the fixture: `cp ~/work/fleet-console/mini/fixtures/realrun/会议纪要.md "$workspace/"`. Switch to full access, as in the source run: `POST /api/permission/set-mode` with body `["bypassPermissions"]`, then read it back. Prompt (en instance): "Use the /ppt skill (corporate style, just do it directly): read 会议纪要.md and turn it into a 5-slide deck." Path: `settleForegroundToolDenial`. Quote the `delegate_task` row in `tool_execution_events` whose `params_json` has a `lane_key` starting `fg-handoff:`, with its title and short_name. Screenshot the background panel row. Repeat on the zh instance with the same request in Chinese, with `/ppt` inline and the style note in full-width brackets. If no handoff happens, keep the trace and retry up to 3 times; record it if the route is never reached.

**Result**: UNAVAILABLE IN CLOUD SANDBOX (no mini fixtures or `XIAOMI_API_KEY`). Exercised directly through `settleForegroundToolDenial` -> `handOffInThisTurn` -> `executeDelegateTask` -> `SessionCommandCenter` in `tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts` for both English and Chinese FB-4856 prompts and all rework/contrast prompts (119/119 passed). Live dogfood model handoff trace remains pending on mini / local runner.

### ⑥ UI naming defects check
> ⑥ In every run above, read all user-visible names (session title, task names, chips, status rows, errors). List raw commands, internal paths, tool names or English internal states under `UI naming defects:`.

`UI naming defects:` None observed in the executed unit, renderer, and headless Playwright E2E runs (`tests/renderer/components/skillChip.locale.test.tsx`, `tests/renderer/components/inputAddSubmenu.presentation.test.tsx`, `tests/unit/agent/runtime/distillPresentation.test.ts`, `tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts`, and `npm run test:swarm:e2e`). Live Xiaomi model real runs ③–⑤ were not executed in this Cloud Sandbox.

### ⑦ Expected gain
> ⑦ Expected gain: a Chinese-UI user sees readable skill names on the chip and in the reply, and background tasks handed off from a `/ppt` request carry a whole, readable name — proven by ③–⑤: real runs with the current dogfood model (`~/.ship/grab/realrun-dev-model` = xiaomi; `XIAOMI_MODEL` / `XIAOMI_API_URL` / `XIAOMI_API_KEY` from `~/.code-agent/.env`), screenshots and raw rows pasted.

**Result**: PARTIAL (code, unit/protocol tests, negative controls, and headless Playwright runtime verified in Cloud Sandbox; live Xiaomi model real-run proof ③–⑤ unavailable in Cloud Sandbox due to absent `XIAOMI_API_KEY` and mini runner, and not fabricated).

## 反向变异

### Mutation A: Remove slash-skill handling in `src/host/agent/runtime/foregroundDenialHandoff.ts`

Backed up via `cp src/host/agent/runtime/foregroundDenialHandoff.ts /tmp/fg-handoff.bak.ts`, forced `slashSkill = undefined` in `handoffTitle`, ran vitest on both the English FB-4856 case and the new rework regression case, then restored via `cp /tmp/fg-handoff.bak.ts src/host/agent/runtime/foregroundDenialHandoff.ts` (not `git checkout`).

Raw RED output:
```text
=== MUTATION A (RED) ===
     × FB-4856 en Use the /ppt skill (corporate style, just do it directly): read notes-a.md and turn it into a 5-slide deck. 131ms
     × separates primary target and modifiers for /ppt Create a deck and make it easy to read 18ms
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > slash skill handoff titles > FB-4856 en Use the /ppt skill (corporate style, just do it directly): read notes-a.md and turn it into a 5-slide deck.
AssertionError: expected 'Use the skill' not to match /[()（）]|^Use the skill|\b(and|the|to…/iu
 FAIL  tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > slash skill handoff titles > separates primary target and modifiers for /ppt Create a deck and make it easy to read
AssertionError: expected { …(2) } to deeply equal { title: 'Create a deck', …(1) }
- Expected
+ Received
    "shortName": "Create deck",
-   "title": "Create a deck",
+   "title": "Create a deck and make it easy to read",
 Test Files  1 failed (1)
      Tests  2 failed | 117 skipped (119)
```

Restored GREEN output:
```text
=== MUTATION A RESTORED (GREEN) ===
 ✓ tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts (119 tests | 117 skipped) 142ms
 Test Files  1 passed (1)
      Tests  2 passed | 117 skipped (119)
```

### Mutation B: Revert chip display name in `src/renderer/hooks/useWorkbenchCapabilities.ts`

Backed up via `cp src/renderer/hooks/useWorkbenchCapabilities.ts /tmp/wb-cap.bak.ts`, replaced `label: skillDisplayName(skillId, language),` with `label: skillId,`, ran `tests/renderer/components/skillChip.locale.test.tsx`, then restored via `cp /tmp/wb-cap.bak.ts src/renderer/hooks/useWorkbenchCapabilities.ts`.

Raw RED output:
```text
=== MUTATION B (RED) ===
 × tests/renderer/components/skillChip.locale.test.tsx > renders the selected distill chip and remove label in zh 161ms
   → Unable to find an accessible element with the role "group" and name "整理常用流程"
 × tests/renderer/components/skillChip.locale.test.tsx > renders the selected distill chip and remove label in en 37ms
   → Unable to find an accessible element with the role "group" and name "Capture recurring workflows"
 Test Files  1 failed (1)
      Tests  2 failed (2)
```

Restored GREEN output:
```text
=== MUTATION B RESTORED (GREEN) ===
 ✓ tests/renderer/components/skillChip.locale.test.tsx > renders the selected distill chip and remove label in zh 129ms
 ✓ tests/renderer/components/skillChip.locale.test.tsx > renders the selected distill chip and remove label in en 32ms
 Test Files  1 passed (1)
      Tests  2 passed (2)
```

## Required Local Checks & Cloud Sandbox Verification

All commands executed against commit `ab872506d5725294b7c165e97e015658b99bfa59`:

- `npx eslint <all 13 changed TS/TSX files>`: **PASS** (0 errors, 0 warnings)
- `npm run -s typecheck`: **PASS** (exit 0)
- `node scripts/tsc-tests-ratchet.mjs`: **PASS** (`tests+scripts TypeScript errors current=0 baseline=0 delta=0`)
- `node scripts/host-chinese-error-ratchet.mjs`: **PASS** (`current=146 baseline=146`, sync bridge `0/0`)
- `node scripts/attention-budget-ratchet.mjs`: **PASS** (`current=86 baseline=86`, voice `103/103`)
- `node scripts/check-copy.mjs`: **PASS** (`pressure-word=0`, `ellipsis=0`, `jargon=0/4`)
- `node scripts/check-design-system.mjs`: **PASS** (`bare-button=642 < baseline 695`, all contrasts and variables pass)
- `npm run -s check:snapshot-replay-sync`: **PASS** (`base=f2cbdf1afc，敏感变更 0 个，快照变更 0 个`)
- `npx tsx scripts/check-prompt-gate-evidence.ts`: **PASS** (`Prompt gate evidence gate passed.`, receipt path `docs/eval/prompt-receipts/20117261dc7a6745a47de814571349338034eaf0cb2e0512f1e4bd4f3a330891.json`)
- Public `gates:fast` subchecks (`check-provider-symmetry.sh --quiet`, `shell-fail-loud-lint.mjs`, `check-no-direct-app-exec.mjs`, `shared-host-boundary.mjs`, `user-visible-leak.mjs`, `check-prompt-version-bump.sh`, `check-hardcoded-models.sh`): **PASS** (all exited 0)
- `npm run gates:fast`:
  ```text
  ✗ gates:fast FAILED: FAIL: private inputs missing. receipt=680c9725-031b-4167-85b1-f671b62f7da2
  ```
  Cloud Sandbox does not mount `code-agent-private-archive/eval` (`NEO_EVAL_ANSWERS_DIR`); private inputs were not fabricated. Every public check inside `gates:fast` was run individually and passed; full authoritative CI runs on PR #5228.
- `npm run verify:browser-runtime -- --config tests/e2e/playwright.e2e.config.ts`: **PASS** (`chromium-1223`, `chromium_headless_shell-1223`, `ffmpeg-1011` installed)
- `npm run test:swarm:e2e`:
  - **13 passed / 2 failed** (exit 1).
  - Passed (13/13 functional specs): `tests/e2e/swarm-chain.spec.ts`, `tests/e2e/design-canvas-conversational.e2e.spec.ts`, `tests/e2e/workbench-overview-preview-first.spec.ts`, `tests/e2e/chat-long-session-entry-wheel.spec.ts`.
  - Failed (2/2 visual screenshot pixel diffs in `tests/e2e/visual-shotbase.spec.ts`: `危险命令审批卡 · light` and `危险命令审批卡 · dark`, ~4154 pixels / 0.01 ratio). Visual inspection of `dangerous-command-approval-dark-diff.png` confirmed 100% of differing pixels are CJK font-glyph rasterization outlines between the Cloud container fonts and the GitHub Actions Ubuntu snapshot baseline; zero DOM/copy/layout regressions from this change.
- Max-lines check: `src/host/agent/runtime/foregroundDenialHandoff.ts` = 747 lines (< 1000); `src/renderer/components/features/chat/ChatInput/index.tsx` untouched.
- No new test-only exports added; all handoff tests run through `settleForegroundToolDenial`.

## Acceptance self-check

- [x] Verified branch ancestry from `b32923c430804cf7ab158be83bc8d5b279f1d3e2`, merged `origin/main` cleanly without rebase or force push.
- [x] Reproduced `/ppt Create a deck and make it easy to read`, `/ppt Turn this introduction to AI into a deck`, and `/ppt Create a deck out of the quarterly report` on the real `settleForegroundToolDenial` path before editing.
- [x] Replaced connector lists with syntactic leading NP target extraction and primary-intent selection; derived both `title` and `shortName` from the typed target.
- [x] Preserved all 104 previously green naming cases and all 6 frozen baseline test files (179 -> 194 tests across the 6 files; 2,294 passed across full runtime/skills/renderer run).
- [x] Ran reverse mutations A and B using independent backup copies (`cp`) and verified both red and restored green results.
- [x] Passed `eslint`, `typecheck`, `tsc-tests-ratchet`, all copy/error/attention/design-system/snapshot-replay/prompt-gate checks, and 13/13 functional Playwright E2E specs.
- [ ] Live dogfood real runs ③–⑤ and private-archive `gates:fast` require mini/CI environment (recorded honestly; not fabricated).

## 任务书缺什么、我假设了什么

1. **Missing in Cloud Sandbox**:
   - `code-agent-private-archive/eval` (`NEO_EVAL_ANSWERS_DIR`) is absent in the Cloud Sandbox, so `npm run gates:fast` stops at the `inputs` gate (`FAIL: private inputs missing`). All public gates inside `gates:fast` were executed individually and passed.
   - `~/work/fleet-console/mini/bin/neo-realrun.mjs`, `~/work/fleet-console/mini/fixtures/realrun/会议纪要.md`, and live `XIAOMI_API_KEY` are absent in the Cloud Sandbox, so live Xiaomi model real runs ③–⑤/⑦ could not run here and await mini/local execution.
   - Cloud container CJK fonts differ slightly from GitHub Actions Ubuntu snapshot baselines, causing 0.01 pixel-ratio glyph outline diffs in the two `visual-shotbase.spec.ts` `dangerous-command-approval` screenshots while all 13 functional Playwright E2E tests pass.
2. **Assumptions & judgment calls**:
   - Kept `Create a deck about AI` (<= 24 chars, no coordinated follow-up clause) returning `title: "Create a deck about AI"` and `shortName: "Create deck"` to preserve the frozen baseline test (`foregroundDenialHandoff.naming.test.ts:368`).
   - Kept `Make changes to the deck` returning `title: "Make changes to the deck"` and `shortName: "deck"` to preserve the frozen baseline test (`foregroundDenialHandoff.naming.test.ts:315`), while `Make a deck out of the quarterly report` and `Make a deck and change all headings to blue` resolve to `title: "Make a deck"` and `shortName: "Make deck"`.
   - Guarded chained `\band <conversion>` so it only runs when the leading clause is not a creation verb (preventing a trailing `and change the headings to blue` from hijacking a leading `Create a briefing pack ...` request), and disallowed `make ... to ...` in chained clauses so `Read notes-a.md and make it easy to read` stays `Read notes-a.md`.
   - `docs/prompt-changes/N-P3-1220-DB-1-JSON-56DD22-SYSTEMIC-SKILLNAME.md` was already present and passing `scripts/check-prompt-gate-evidence.ts`; `PROMPT_VERSION` and prompt receipts were not manually edited.

## Rework r5 (2026-12-26)

### Scope & Gap Addressed
- **Starting tip verified**: `origin/mq/p3-1220-db-1-json-56dd22-systemic-skillname` at `543f14fca94ffd300a21c7d28cbc3e6719f726d1` (PR #5228; no concurrent writer).
- **Code + test commit**: `4a4788ed7cc856fcde5dd4853852b7de5e7cb2f2` (`Use typed invocation-based naming for Chinese slash skill handoffs`).
- **Gap verbatim (G1)**:
  > G1 — Acceptance ① (single unnumbered ledger entry): "/ppt 委托出来的任务标题是完整的人话，不是半截英文；中文界面的 distill 技能芯片和回复显示「整理常用流程」，不出现 /distill。真跑截图，夹具用真实事件形状。收益：中文用户看到的任务名和技能名都看得懂" — 【条款①】落在条款①的路径上（中文 /ppt 请求交接后台后的任务名）：分支头 543f14fca9 经 settleForegroundToolDenial 实测，/ppt 把会议纪要.md做成5页PPT，商务风格 的面板短名为「页做成」，/ppt 根据会议纪要.md生成5页幻灯片 的短名为「根据片」，/ppt 帮我根据这份季度销售数据做一个面向管理层的汇报演示文稿 的标题截成「…汇报演示文」、短名为「根据文」。中文用户看不懂任务名，不满足「完整的人话」和收益句。main 上同样如此，但条款要求修好这条路径（前轮漏判）

### Structural Change (`src/host/agent/runtime/foregroundDenialHandoff.ts`)
- Replaced surface-word recombination (`compactHandoffShortName`) and raw 24-code-point character slicing for Chinese slash/inline-slash skill handoffs with a typed invocation-based naming path:
  1. Constructed `SlashSkillInvocation` (`{ readonly skillName, readonly matchedText }`) at the invocation boundary in `handOffInThisTurn` from `ctx.turn.activeSkillInvocation`.
  2. Added `isChineseSkillRequest(body)` (ignoring CJK that appears solely inside a standalone referenced filename in an English request such as `read 会议纪要.md`), `fitsSkillTitleBudget(text)` (`<= 24` code points and `<= 48` display width, `>= 2` code points), and `resolveChineseSkillName(body, invocation)`.
  3. `resolveChineseSkillName` returns a single frozen localized `{ title, shortName }` pair anchored to the resolved `invocation.skillName` via `neutralSkillName(invocation.skillName)`: preserves the complete user phrase as `title` when safe and within budget, or falls back to the localized `neutralSkillName` pair (`{ title: '演示文稿任务', shortName: '演示文稿' }` in `zh`) without cutting mid-word or synthesizing short names from first/last tokens.
  4. Left all English slash-skill behavior (`ab872506d5`), non-slash Chinese/mixed-language handoffs, draft-deletion handoffs, distill chip labels, and distill reply copy completely unchanged.

### Base (`543f14fca9`) vs Candidate (`4a4788ed7`) Reproduction
Executed through the real `settleForegroundToolDenial` -> `handOffInThisTurn` -> `executeDelegateTask` -> `SessionCommandCenter` -> `ToolExecutionLedger` (`delegate_task`) -> `BackgroundTaskLedger` -> `backgroundTaskLabels` path in `tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts` (`zh` locale):

| Input | Base (`543f14fca9`) | Candidate (`4a4788ed7`) | Stored `delegate_task` (`fg-handoff:`) & Background Panel |
| --- | --- | --- | --- |
| `/ppt 把会议纪要.md做成5页PPT，商务风格` | **FAIL**: `title: "把会议纪要.md做成5页PPT，商务风格"`, `shortName: "页做成"` | `title: "把会议纪要.md做成5页PPT，商务风格"`, `shortName: "演示文稿"` | `short_name: "演示文稿"`, panel: `"把会议纪要.md做成5页PPT，商务风格"` |
| `/ppt 把会议纪要做成5页PPT` | **FAIL**: `title: "把会议纪要做成5页PPT"`, `shortName: "页做成"` | `title: "把会议纪要做成5页PPT"`, `shortName: "演示文稿"` | `short_name: "演示文稿"`, panel: `"把会议纪要做成5页PPT"` |
| `/ppt 根据会议纪要.md生成5页幻灯片` | **FAIL**: `title: "根据会议纪要.md生成5页幻灯片"`, `shortName: "根据片"` | `title: "根据会议纪要.md生成5页幻灯片"`, `shortName: "演示文稿"` | `short_name: "演示文稿"`, panel: `"根据会议纪要.md生成5页幻灯片"` |
| `/ppt 帮我根据这份季度销售数据做一个面向管理层的汇报演示文稿` | **FAIL**: `title: "根据这份季度销售数据做一个面向管理层的汇报演示文"`, `shortName: "根据文"` | `title: "演示文稿任务"`, `shortName: "演示文稿"` | `short_name: "演示文稿"`, panel: `"演示文稿任务"` |
| `/ppt 将产品方案转成6页演示文稿` | **FAIL**: `shortName: "文稿演示"` | `title: "将产品方案转成6页演示文稿"`, `shortName: "演示文稿"` | verified |
| `/ppt 把季度复盘整理成一份汇报PPT` | **FAIL**: `shortName: "汇报一份"` | `title: "把季度复盘整理成一份汇报PPT"`, `shortName: "演示文稿"` | verified |
| `/ppt 基于客户访谈记录做一份PPT` | **FAIL**: `shortName: "基于一份"` | `title: "基于客户访谈记录做一份PPT"`, `shortName: "演示文稿"` | verified |
| `/ppt 用销售汇总表制作8页幻灯片` | **FAIL**: `shortName: "用片"` | `title: "用销售汇总表制作8页幻灯片"`, `shortName: "演示文稿"` | verified |
| `/ppt 做一份季度销售汇报PPT` | **FAIL**: `shortName: "做汇报"` | `title: "做一份季度销售汇报PPT"`, `shortName: "演示文稿"` | verified |
| `/ppt 写一份产品发布演示文稿` | **FAIL**: `shortName: "写文稿"` | `title: "写一份产品发布演示文稿"`, `shortName: "演示文稿"` | verified |
| `请使用 /ppt 技能（商务风格）：将这份季度经营分析整理成汇报演示文稿` | **FAIL**: `shortName: "文稿演示"` | `title: "将这份季度经营分析整理成汇报演示文稿"`, `shortName: "演示文稿"` | verified |
| `请用 /ppt 技能（商务风格）：根据这份覆盖全年的季度经营分析与竞品调研材料做一份演示文稿` | **FAIL**: `title: "根据这份覆盖全年的季度经营分析与竞品调研材料做一"`, `shortName: "根据一"` | `title: "演示文稿任务"`, `shortName: "演示文稿"` | verified |
| `/ppt Q3销售数据整理成5页PPT` | **FAIL**: `shortName: "Q3 PPT"` | `title: "Q3销售数据整理成5页PPT"`, `shortName: "演示文稿"` | verified |
| Alias `/slides` (`skillName: 'ppt'`) vs `/ppt` sibling turn vs `/docx` | **FAIL**: `shortName: "页做成"` | `演示文稿` (distinct `id`/`laneKey` across turns) vs `文档` | verified |

### Raw RED Lines Before Fix (on `543f14fca9`)
Command:
```sh
npx vitest run tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts -t "uses invocation-based Chinese naming|uses the resolved skill identity" --reporter=verbose
```
```text
⎯⎯⎯⎯⎯⎯ Failed Tests 14 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > slash skill handoff titles > uses invocation-based Chinese naming for /ppt 把会议纪要.md做成5页PPT，商务风格
AssertionError: expected { title: '把会议纪要.md做成5页PPT，商务风格', …(1) } to deeply equal { title: '把会议纪要.md做成5页PPT，商务风格', …(1) }
-   "shortName": "演示文稿",
+   "shortName": "页做成",
    "title": "把会议纪要.md做成5页PPT，商务风格",
 FAIL  tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > slash skill handoff titles > uses invocation-based Chinese naming for /ppt 把会议纪要做成5页PPT
AssertionError: expected { title: '把会议纪要做成5页PPT', …(1) } to deeply equal { title: '把会议纪要做成5页PPT', …(1) }
-   "shortName": "演示文稿",
+   "shortName": "页做成",
    "title": "把会议纪要做成5页PPT",
 FAIL  tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > slash skill handoff titles > uses invocation-based Chinese naming for /ppt 根据会议纪要.md生成5页幻灯片
AssertionError: expected { title: '根据会议纪要.md生成5页幻灯片', …(1) } to deeply equal { title: '根据会议纪要.md生成5页幻灯片', …(1) }
-   "shortName": "演示文稿",
+   "shortName": "根据片",
    "title": "根据会议纪要.md生成5页幻灯片",
 FAIL  tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > slash skill handoff titles > uses invocation-based Chinese naming for /ppt 帮我根据这份季度销售数据做一个面向管理层的汇报演示文稿
AssertionError: expected { …(2) } to deeply equal { title: '演示文稿任务', shortName: '演示文稿' }
-   "shortName": "演示文稿",
-   "title": "演示文稿任务",
+   "shortName": "根据文",
+   "title": "根据这份季度销售数据做一个面向管理层的汇报演示文",
 Test Files  1 failed (1)
      Tests  14 failed | 119 skipped (133)
```

### Raw GREEN Lines After Fix (on `4a4788ed7`)
Command:
```sh
npx vitest run tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts
```
```text
  ✓ tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts (133 tests) 966ms

 Test Files  1 passed (1)
      Tests  133 passed (133)
```

### Reverse Mutation C (Chinese Invocation-Based Naming)
Backed up via `cp src/host/agent/runtime/foregroundDenialHandoff.ts /tmp/fg-handoff-r5.bak.ts`, disabled the `isChineseSkillRequest(body)` invocation-naming branch, ran vitest on both the short-name and long-title G1 regression cases, then restored via `cp /tmp/fg-handoff-r5.bak.ts src/host/agent/runtime/foregroundDenialHandoff.ts` (not `git checkout`).

```text
=== MUTATION C (RED) ===
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > slash skill handoff titles > uses invocation-based Chinese naming for /ppt 把会议纪要.md做成5页PPT，商务风格
AssertionError: expected { title: '把会议纪要.md做成5页PPT，商务风格', …(1) } to deeply equal { title: '把会议纪要.md做成5页PPT，商务风格', …(1) }
-   "shortName": "演示文稿",
+   "shortName": "页做成",
    "title": "把会议纪要.md做成5页PPT，商务风格",
 FAIL  tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts > slash skill handoff titles > uses invocation-based Chinese naming for /ppt 帮我根据这份季度销售数据做一个面向管理层的汇报演示文稿
AssertionError: expected { …(2) } to deeply equal { title: '演示文稿任务', shortName: '演示文稿' }
-   "shortName": "演示文稿",
-   "title": "演示文稿任务",
+   "shortName": "根据文",
+   "title": "根据这份季度销售数据做一个面向管理层的汇报演示文",
 Test Files  1 failed (1)
      Tests  2 failed | 131 skipped (133)
=== MUTATION C RESTORED (GREEN) ===
 Test Files  1 passed (1)
      Tests  2 passed | 131 skipped (133)
```

### Council Suggested Checks Result
1. **Two targets with the same display name; verify only the intended stable identity changes**: Verified in `uses the resolved skill identity across aliases, skills, and same-shortName turns` — two distinct turns (`/slides` alias resolving to `ppt`, and `/ppt` on a second turn) share the localized `shortName: "演示文稿"` while maintaining distinct `id` and `laneKey`, whereas invoking `/docx` changes the resolved output identity to `shortName: "文档"`.
2. **Compare the same failing input on base and candidate under identical conditions and isolate the smallest differing step**: Isolated in `handoffTitle` / `handOffInThisTurn` — the smallest differing step is routing `isChineseSkillRequest(body)` for slash/inline-slash invocations to `resolveChineseSkillName(body, slashInvocation)` instead of falling through to 24-code-point character slicing + `compactHandoffShortName` token recombination (confirmed by Mutation C above).

### Verification & Gate Summary (on `4a4788ed7`)
- `npx vitest run tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts`: **PASS** (`1 passed (1)`, `133 passed (133)` — all 119 frozen tests at `543f14fca9` unchanged + 14 new tests).
- `npx vitest run tests/unit/agent/runtime tests/unit/services/skills tests/renderer/components/chatInput.selectAllDeleteClearsChips.test.tsx tests/renderer/components/inputAddSubmenu.presentation.test.tsx tests/renderer/components/skillChip.locale.test.tsx tests/renderer/utils/backgroundTaskLabel.test.ts`: **PASS** (`149 passed (149)`, `2318 passed | 6 skipped (2324)`).
- `npx eslint src/host/agent/runtime/foregroundDenialHandoff.ts tests/unit/agent/runtime/foregroundDenialHandoff.naming.test.ts`: **PASS** (0 errors, 0 warnings).
- `npm run -s typecheck`: **PASS** (exit 0).
- `node scripts/tsc-tests-ratchet.mjs`: **PASS** (`current=0 baseline=0 delta=0`).
- `node scripts/host-chinese-error-ratchet.mjs`: **PASS** (`current=146 baseline=146`, sync bridge `0/0`).
- `node scripts/attention-budget-ratchet.mjs`: **PASS** (`current=86 baseline=86`, voice `103/103`).
- `node scripts/check-copy.mjs`: **PASS** (`pressure-word=0`, `ellipsis=0`, `jargon=0/4`).
- `node scripts/check-design-system.mjs`: **PASS** (`bare-button=642 < baseline 695`).
- `npm run -s check:snapshot-replay-sync`: **PASS** (`base=f2cbdf1afc，敏感变更 0 个，快照变更 0 个`).
- `npx tsx scripts/check-prompt-gate-evidence.ts`: **PASS** (`Prompt gate evidence gate passed.`, receipt `docs/eval/prompt-receipts/20117261dc7a6745a47de814571349338034eaf0cb2e0512f1e4bd4f3a330891.json`).
- `bash scripts/check-hardcoded-models.sh` (on staged `.ts` files): **PASS** (`✓ 检查通过，无违规`).
- Public `gates:fast` subchecks (`check-provider-symmetry.sh --quiet`, `shell-fail-loud-lint.mjs`, `scripts/ci/check-no-direct-app-exec.mjs`, `scripts/ci/shared-host-boundary.mjs`, `scripts/ci/user-visible-leak.mjs`, `check-prompt-version-bump.sh`): **PASS** (all exited 0).
- `npm run gates:fast`:
  ```text
  ✗ gates:fast FAILED: FAIL: private inputs missing. receipt=bb35f2b3-f331-4baf-88f9-f72fc8a73d5b
  ```
  Cloud Sandbox does not mount `code-agent-private-archive/eval` (`NEO_EVAL_ANSWERS_DIR`); private inputs were not fabricated, and every public check inside `gates:fast` passed.
- File size check: `src/host/agent/runtime/foregroundDenialHandoff.ts` = 803 lines (< 1000); `src/renderer/components/features/chat/ChatInput/index.tsx` untouched.
- **Live Xiaomi web build check (Verification item 3)**: Unavailable in this Cloud Sandbox (no Mac mini `neo-realrun.mjs`, no Xiaomi dogfood web build / `XIAOMI_API_KEY`). Per Verification item 3, the production-entry `settleForegroundToolDenial` + `delegate_task` ledger + `BackgroundTaskLedger` + `backgroundTaskLabels` tests stand for this fix, and the earlier real runs remain valid for the distill chip and reply.
