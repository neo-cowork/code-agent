# Evidence — N-P3-1220-DELIVERABLEDISKCHECK-TS-716418-SYSTEMIC

- Ticket: `N-P3-1220-DELIVERABLEDISKCHECK-TS-716418-SYSTEMIC`
- PR: `#5275` (`mq/p3-1220-deliverablediskcheck-ts-716418-systemic`)
- Ancestry check:
  - Prior origin HEAD `1a8be5ae7031c7ba86f4bb096bf5482668dc08df` verified to descend from `5b61c50a78c97f99ef23f3db9ef7cd748a7b5a51` (`git merge-base --is-ancestor` exit 0).
  - Merged `origin/main` at `2d2ab9d984282bcc0e574c3c7910a82d01df5355` cleanly without rebase or force-push.
  - Code & tests commit: `e07f3bf2d1abe6a8657b29a984ef96870085f5e3`
- Environment: Linux cloud sandbox (Node `v24.15.0`, npm `11.12.1`, `CI=true`, `CODE_AGENT_KEYCHAIN_DISABLED=1`, `CODE_AGENT_SKIP_CLOUD_SESSION_LIST=1`, `OS_SANDBOX_ENABLED=false`).

## Rework Reproduction (Before Fix at `1a8be5ae7` + `origin/main` merge)

Reproduced on the real `runDeliverableDiskCheckGate` execution path with isolated temporary workspace files:
- Existing old `数据.csv` + newly written `摘要.md` + reply `已生成 \`摘要.md\`（输入：\`数据.csv\`）。`:
  - `repairsUsed: 0`: `repair [{"claimed":"数据.csv","kind":"none_produced"}]`
  - `repairsUsed: 1`: `pass replaced=true "交付尚未完成。 | | --- | ⚠️ 交付物核对说明： | 用户请求的文件本轮没有生成，本轮实际未交付： | - 文件没有生成"`
- Inverse (existing old `数据.csv`, missing `摘要.md`, reply `已生成 \`摘要.md\`（输入：\`数据.csv\`）。`):
  - Before fix: `repair [{"claimed":"摘要.md","kind":"not_on_disk"},{"claimed":"数据.csv","kind":"none_produced"}]` (falsely flagged input `数据.csv`).
- Existing old `更新说明.md` retrieval (`取回已有的 更新说明.md`, reply `请查收 \`更新说明.md\`。`):
  - Before fix: `repair [{"claimed":"更新说明.md","kind":"none_produced"}]` (verb `更新` inside filename triggered `production: true`).

After the per-file role attribution & offset-preserving file-token masking fix (`e07f3bf2d`):
- Fresh `摘要.md` + old `数据.csv` + `已生成 \`摘要.md\`（输入：\`数据.csv\`）。`: `pass []` (reply unchanged).
- Missing `摘要.md` + old `数据.csv` + `已生成 \`摘要.md\`（输入：\`数据.csv\`）。`: `repair [{"claimed":"摘要.md","kind":"not_on_disk"}]` (input `数据.csv` excluded).
- Existing `更新说明.md` retrieval (`取回已有的 更新说明.md` + `请查收 \`更新说明.md\`。`): `pass []`.

## 验收条件对照

### ① "The new marker tests and the path tests pass; paste the vitest summary."
- Status: **PASS**
- Command:
  `npx vitest run tests/unit/agent/runtime/deliverableDiskCheckPendingMarker.test.ts tests/unit/agent/runtime/deliverableDiskCheckNotePath.test.ts tests/unit/agent/runtime/deliverableDiskCheckFreshness.test.ts tests/unit/agent/runtime/deliverableDiskCheck.test.ts tests/unit/agent/runtime/deliverableProducedFiles.test.ts tests/unit/agent/messageProcessor.deliverableDiskCheck.test.ts tests/unit/agent/turnOutcomeStamp.test.ts`
- Raw summary:
  ```text
   ✓ tests/unit/agent/runtime/deliverableDiskCheckNotePath.test.ts (23 tests)
   ✓ tests/unit/agent/runtime/deliverableDiskCheckPendingMarker.test.ts (8 tests)
   ✓ tests/unit/agent/runtime/deliverableDiskCheckFreshness.test.ts (662 tests)
   ✓ tests/unit/agent/runtime/deliverableDiskCheck.test.ts (368 tests)
   ✓ tests/unit/agent/runtime/deliverableProducedFiles.test.ts (45 tests)
   ✓ tests/unit/agent/messageProcessor.deliverableDiskCheck.test.ts (10 tests)
   ✓ tests/unit/agent/turnOutcomeStamp.test.ts (56 tests)

   Test Files  7 passed (7)
        Tests  1172 passed (1172)
  ```
- Full runtime suite:
  `npx vitest run tests/unit/agent/runtime tests/unit/agent/messageProcessor.deliverableDiskCheck.test.ts tests/unit/agent/turnOutcomeStamp.test.ts`
  ```text
   Test Files  101 passed (101)
        Tests  2786 passed (2786)
  ```

### ② "Reverse mutation: restore the bare "待补" from a backup copy. The "待补测" tests go red; paste the raw red lines. Restore the fix from the backup; green again."
- Status: **PASS** (see `## 反向变异` #1 below).

### ③ "Reverse mutation for item 2: remove the `..` handling. The path test goes red, with the note showing `../out/report.md`; paste the line. Restore; green."
- Status: **PASS** (see `## 反向变异` #2 below).

### ④ "Real run, before the fix, on an origin/main build (path: `applyDeliverableCloseGates` -> `runDeliverableDiskCheckGate` placeholder branch): `node ~/work/fleet-console/mini/bin/neo-realrun.mjs start --wt <origin/main worktree> --out <out>/before` ... Prompt, verbatim: \"Use `delegate_task` to turn `项目周报.md` into a handover note saved as `项目交接说明.md` in the background. Keep the sentence 剩余 6 条待补测 word for word. Tell me when the task finishes.\""
- Status: **UNAVAILABLE IN CLOUD SANDBOX**
- Reason: This task runs in a Linux cloud sandbox without local Mac mini paths (`~/work/fleet-console/mini/bin/neo-realrun.mjs`, `~/work/fleet-console/mini/fixtures/realrun/项目周报.md`), without `~/.ship/grab/realrun-dev-model`, and without external LLM API keys (`~/.code-agent/.env` xiaomi credentials). Original ④/⑤/⑥/⑧ real-run evidence from the local Mac mini was captured prior to this rework on PR #5275 and is preserved on the mini side; no live LLM real-run was fabricated in the cloud sandbox.

### ⑤ "The same run on the fix branch (`--out <out>/after`), same prompt and fixture. The result row has neither heading nor \"⚠️ 交付物核对说明\", the task status is completed, and the file still contains 待补测. Paste the raw lines."
- Status: **UNAVAILABLE IN CLOUD SANDBOX** (same reason as ④; requires local Mac mini `neo-realrun.mjs` and xiaomi API key).

### ⑥ "In ④/⑤, check every user-visible name and copy (task title, card headline, final reply). Report internal paths, tool names or English internal states as defects."
- Status: **UNAVAILABLE IN CLOUD SANDBOX** (depends on ④/⑤ live mini real-runs). Unit tests verify user-visible note display names never leak `../` or machine absolute paths (`deliverableDiskCheckNotePath.test.ts`, 23/23 pass).

### ⑦ "FB-3640 finding recorded as in To do 4."
- Status: **PASS** (recorded below under `## FB-3640 Finding`).

### ⑧ "Expected gain: a user who asks for a report that mentions \"待补测\" gets the finished note and a completed task instead of \"Delivery is incomplete / Task failed\" — proven by ④ vs ⑤. The real runs use the current dogfood model from `~/.ship/grab/realrun-dev-model` (provider xiaomi, `XIAOMI_MODEL`, `XIAOMI_API_URL` and `XIAOMI_API_KEY` from `~/.code-agent/.env`), with raw output pasted."
- Status: **UNAVAILABLE IN CLOUD SANDBOX** (depends on ④/⑤ live mini real-runs with xiaomi model credentials).

### Rework Blocker (`deliverableFreshness.ts:170` & `deliverableFreshness.ts:85`)
- Status: **PASS**
- Replaced clause-wide string-chopping completion attribution with offset-preserving `locateFileMentions` + `classifyClauseFileRoles` (`output` vs `input` per file) and offset-preserving `maskFileTokens` before `producingVerbs` in `src/host/agent/runtime/deliverableFreshness.ts`.
- Verified with real disk files via `runDeliverableDiskCheckGate` for:
  - Existing old `数据.csv` + fresh `摘要.md` + `已生成 \`摘要.md\`（输入：\`数据.csv\`）。` (and variants: `输入文件：`, `(input: ...)`, coordinated inputs, sibling outputs after parens, unquoted form).
  - Inverse missing `摘要.md` and stale `摘要.md` (flags only `摘要.md`, never `数据.csv`).
  - Explicit update of `数据.csv` (`请更新 \`数据.csv\` 并生成 \`摘要.md\`` -> still flags stale `数据.csv`).
  - Existing `更新说明.md` retrieval (`取回已有的 更新说明.md`, `请把已有的 更新说明.md 发给我`, `取回已有的更新说明.md`, `请把 \`更新说明.md\` 发给我` -> passes; inverse `请更新 \`更新说明.md\`` -> flags stale `更新说明.md`).
  - Placeholder rules preserved (`deliverableDiskCheckPendingMarker.test.ts` 8/8 pass, plus `origin/main` `待办 / 待补齐` PPTX test passes).

## 反向变异

### 1. Bare `'待补',` in `src/host/agent/runtime/placeholderMarkers.ts` (Acceptance ②)
- Mutation: replaced narrowed `'待补(?:[充全齐]|...)'` with bare `'待补',` (backed up to temp dir first).
- Raw failing output (`npx vitest run tests/unit/agent/runtime/deliverableDiskCheckPendingMarker.test.ts`):
  ```text
   ❯ tests/unit/agent/runtime/deliverableDiskCheckPendingMarker.test.ts (8 tests | 4 failed) 163ms
     × report.md accepts status text 剩余 6 条待补测 23ms
     × report.md accepts status text | 待补测 | 6 | 5ms
     × report.md accepts status text 待补录、待补发 3ms
     × report.docx accepts status text 待补测 121ms
     ✓ requests repair for 结论：待补充 2ms
     ✓ requests repair for （待补） 2ms
     ✓ requests repair for 结论：待补
  下一行 2ms
     ✓ requests repair for | 待补全 | 6 | 2ms

   FAIL  tests/unit/agent/runtime/deliverableDiskCheckPendingMarker.test.ts > report.md accepts status text 剩余 6 条待补测
   FAIL  tests/unit/agent/runtime/deliverableDiskCheckPendingMarker.test.ts > report.md accepts status text | 待补测 | 6 |
   FAIL  tests/unit/agent/runtime/deliverableDiskCheckPendingMarker.test.ts > report.md accepts status text 待补录、待补发
   FAIL  tests/unit/agent/runtime/deliverableDiskCheckPendingMarker.test.ts > report.docx accepts status text 待补测
  AssertionError: expected 'repair' to be 'pass' // Object.is equality
   Test Files  1 failed (1)
        Tests  4 failed | 4 passed (8)
  ```
- Restored from backup: `Test Files 1 passed (1) | Tests 8 passed (8)`.

### 2. Remove `..` handling in `noteDisplayName` (`src/host/agent/runtime/deliverableDiskCheck.ts`) (Acceptance ③)
- Mutation: removed `&& !claim.claimed.split(/[\\/]/).includes('..')` from `noteDisplayName`.
- Raw failing output (`npx vitest run tests/unit/agent/runtime/deliverableDiskCheckNotePath.test.ts -t "resolving parent segments"`):
  ```text
   FAIL  tests/unit/agent/runtime/deliverableDiskCheckNotePath.test.ts > undelivered note never shows machine absolute paths > displays ../out/report.md as report.md after resolving parent segments
  AssertionError: expected '交付尚未完成。\n\n---\n⚠️ 交付物核对说明：\n以下提到的交付物…' not to contain '../out/report.md'
  - Expected
  + Received
  - ../out/report.md
  + 交付尚未完成。
  +
  + ---
  + ⚠️ 交付物核对说明：
  + 以下提到的交付物在磁盘上核对不到，本轮实际未交付：
  + - ../out/report.md（文件为空）
   Test Files  1 failed (1)
        Tests  4 failed | 19 skipped (23)
  ```
- Restored from backup: `Test Files 1 passed (1) | Tests 23 passed (23)`.

### 3. Disable per-file input role classification & filename-verb masking in `src/host/agent/runtime/deliverableFreshness.ts` (Rework Blocker)
- Mutation: disabled `INPUT_LABEL_OR_PREP`, `PAREN_INPUT_INTRO`, and switched `requestTurn` back to `producingVerbs(text)`.
- Raw failing output (`npx vitest run tests/unit/agent/runtime/deliverableDiskCheckFreshness.test.ts -t "distinguishes fresh output|does not treat a production verb"`):
  ```text
   FAIL  tests/unit/agent/runtime/deliverableDiskCheckFreshness.test.ts > distinguishes fresh output from cited older input in the same clause: 已生成 `摘要.md`（输入：`数据.csv`）。
   FAIL  tests/unit/agent/runtime/deliverableDiskCheckFreshness.test.ts > distinguishes fresh output from cited older input in the same clause: 已生成 `摘要.md`（输入文件：`数据.csv`）。
   FAIL  tests/unit/agent/runtime/deliverableDiskCheckFreshness.test.ts > distinguishes fresh output from cited older input in the same clause: 已生成 `摘要.md` (input: `数据.csv`).
   FAIL  tests/unit/agent/runtime/deliverableDiskCheckFreshness.test.ts > distinguishes fresh output from cited older input in the same clause: 已生成 `摘要.md`（输入：`数据.csv`、上周的 `周报.md`）。
   FAIL  tests/unit/agent/runtime/deliverableDiskCheckFreshness.test.ts > does not treat a production verb inside a filename as a write request: 取回已有的 更新说明.md
   FAIL  tests/unit/agent/runtime/deliverableDiskCheckFreshness.test.ts > does not treat a production verb inside a filename as a write request: 请把已有的 更新说明.md 发给我
   FAIL  tests/unit/agent/runtime/deliverableDiskCheckFreshness.test.ts > does not treat a production verb inside a filename as a write request: 取回已有的更新说明.md
   FAIL  tests/unit/agent/runtime/deliverableDiskCheckFreshness.test.ts > does not treat a production verb inside a filename as a write request: 请把 `更新说明.md` 发给我
  AssertionError: expected 'repair' to be 'pass' // Object.is equality
   Test Files  1 failed (1)
        Tests  8 failed | 1 passed | 653 skipped (662)
  ```
- Restored from backup: `Test Files 1 passed (1) | Tests 9 passed | 653 skipped (662)`.

## FB-3640 Finding

- Original ticket assessment (**not changed, by design** in original scope): `checkDeliverablesOnDisk` accepts an older same-name file when not claimed as newly produced in a production turn; `turnOutcomeStamp` (`src/host/agent/runtime/turnOutcomeStamp.ts`) already separates `verified` (files actually touched/written in the current run) from `self_claimed` (unverified claims). Blanket-flagging every untouched older file would misfire on script outputs without `outputPath` and on follow-up replies pointing at an earlier file (false-positive class fixed in #4957, #4335, #3807).
- Rework context on PR #5275: Prior commits on this branch (`5b61c50a7` / `1a8be5ae7`) already introduced targeted freshness checks (`deliverableFreshness.ts`) scoped to explicit production turns while preserving the `verified`/`self_claimed` split; this rework replaces clause-wide completion attribution with per-file `output`/`input` role classification and masks file tokens before request verb detection so cited inputs (`已生成 \`摘要.md\`（输入：\`数据.csv\`）`) and read-only retrievals of verb-named files (`更新说明.md`) are never falsely flagged.

## Required Local Checks

- `npx eslint <all 10 changed src & test files>`: **PASS** (0 errors, 0 warnings; `deliverableDiskCheck.ts` is under `max-lines=1000` effective lines).
- `npm run -s typecheck`: **PASS** (0 errors).
- `node scripts/host-chinese-error-ratchet.mjs`: **PASS** (`current=146 baseline=146`, inline Chinese `0`).
- `node scripts/attention-budget-ratchet.mjs`: **PASS** (`current=86 baseline=86`, voice `current=103 baseline=103`).
- `node scripts/knip-ratchet.mjs`: **PASS** (exit 0; no new unused exports or test-only exports).
- `npx vitest run tests/unit/agent/runtime tests/unit/agent/messageProcessor.deliverableDiskCheck.test.ts tests/unit/agent/turnOutcomeStamp.test.ts`: **PASS** (`101 passed (101)`, `2786 passed (2786)`).
- `npm run gates:fast`: **UNAVAILABLE (private inputs missing in cloud sandbox)** — `scripts/gates-fast.mjs` failed at the `inputs` gate with `FAIL: private inputs missing` (`code-agent-private-archive` is not mounted in this cloud container; receipt `31c7bc4c-424f-4ac8-bc9d-fb9ef0391114`). All non-private sub-gates of `gates:fast` were run directly and passed:
  - `bash scripts/check-provider-symmetry.sh --quiet`: **PASS**
  - `node scripts/shell-fail-loud-lint.mjs`: **PASS** (0 hits)
  - `node scripts/ci/check-no-direct-app-exec.mjs`: **PASS** (0 outside allowlist)
  - `node scripts/ci/shared-host-boundary.mjs`: **PASS** (0 violations)
  - `node scripts/ci/user-visible-leak.mjs`: **PASS** (0 baseline hits)
  - `bash scripts/check-prompt-version-bump.sh --base origin/main --head HEAD`: **PASS**
  - `bash scripts/check-hardcoded-models.sh --file <changed ts files>`: **PASS**
  - `node scripts/tsc-tests-ratchet.mjs`: **PASS** (`current=0 baseline=0 delta=0`)
- Prompt receipt path check (`npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path`): `docs/eval/prompt-receipts/20117261dc7a6745a47de814571349338034eaf0cb2e0512f1e4bd4f3a330891.json` (unchanged; no model-visible prompt changes in this PR).

## Acceptance self-check

- [x] Ancestry verified (`1a8be5ae7` descends from `5b61c50a7`); merged `origin/main` cleanly with no rebase or force-push.
- [x] Blocker at `deliverableFreshness.ts:170` reproduced on real `runDeliverableDiskCheckGate` before editing and fixed via offset-preserving per-file `output`/`input` role attribution.
- [x] Verb-in-filename retrieval (`更新说明.md`) reproduced before editing and fixed via offset-preserving file-token masking before `producingVerbs`.
- [x] All frozen baseline test files (`deliverableDiskCheck.test.ts`, `deliverableDiskCheckFreshness.test.ts`, `deliverableDiskCheckNotePath.test.ts`, `deliverableDiskCheckPendingMarker.test.ts`, `messageProcessor.deliverableDiskCheck.test.ts`, `turnOutcomeStamp.test.ts`) + `deliverableProducedFiles.test.ts` + entire `tests/unit/agent/runtime` pass (101 files, 2786 tests).
- [x] Three real reverse mutations executed, failed with raw output, and restored green.
- [x] `deliverableDiskCheck.ts` stays below ESLint `max-lines=1000`, zero ESLint errors/warnings, zero TypeScript errors (`src` + `tests`), zero new dead exports, all ratchets pass.
- [ ] Mini-only live real-runs (④/⑤/⑥/⑧) and private-archive `gates:fast` (`code-agent-private-archive`) could not run in this cloud sandbox and are recorded honestly above.

## 任务书缺什么、我假设了什么

1. **与 `origin/main` 新增测试 `待办 / 待补齐` 的兼容性（`placeholderMarkers.ts:31`）**：合入 `origin/main`（`#5286`）后，`deliverableDiskCheck.test.ts` 新增了空幻灯片标题 `<a:t>待办 / 待补齐</a:t>` 必须命中 `placeholder` 的验收用例；原 `待补(?:[充全]|...)` 未涵盖 `齐`。由于「待补齐」与「待补充」「待补全」同义且属于明确占位形态（不影响「待补测 / 待补录 / 待补发」放行），将其更新为 `待补(?:[充全齐]|...)`，在不削弱 `origin/main` 既有测试的前提下完整保留原占位规则。
2. **与 `origin/main` 组合交付测试 `R2-I1` 及 `deliverableProducedFiles.test.ts` 的融合（`deliverableDiskCheck.ts`）**：
   - `origin/main` 的 `R2-I1` 要求组合交付中已用 `Write` 写出部分交付物（`game.html`）时，另一个旧文件目标（`moon.png`）记为 `not_on_disk`；而 `deliverableProducedFiles.test.ts` 中 `Write` 仅写了 `.py` 过程脚本（`check.evidenceRefs` 为空），要求旧文件记为 `none_produced`。因此在 `appendMissingNamedRequestedOutputs` 中仅当 `check.evidenceRefs.length > 0 && succeededNonBashWrite(input.messages)` 时将同名 `none_produced` 升级为 `not_on_disk`，并对无路径分隔符的同名 `none_produced` 条目去重，避免同时报 `none_produced` 和 `not_on_disk` 双条目。
   - 在 `checkDeliverablesOnDisk` 中，先做只读 `stat.mtimeMs` 的旧文件新鲜度核对、再执行工作区外零回读拦截（`inspectFileEvidenceBoundary`），确保工作区外旧文件同样受新鲜度约束且仍严格 0 字节回读正文。
3. **云端沙箱不可用项**：本环境为 Linux 无头云端容器，不含本机 Mac mini 的 `~/work/fleet-console/mini`、`~/.ship/grab/realrun-dev-model`、xiaomi API Key 及私有仓库 `code-agent-private-archive`，因此未执行 ④/⑤/⑥/⑧ 真机模型实跑与 `gates:fast` 私有输入校验，已如实记录并以全部非私有门禁与真实盘上文件单测验证替代。

证据档位：fault-injection + hermetic-protocol + static-contract
