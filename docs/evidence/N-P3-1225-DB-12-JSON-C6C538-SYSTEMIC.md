# N-P3-1225-DB-12-JSON-C6C538-SYSTEMIC

Baseline from the initial `git fetch origin main`: `c28f9579136dc4ca913b4befc68a37386861d0bf`. The baseline contains `1b2f3fdd7f` (#5352).

## 验收条件对照

> ① FB-5508: A cron run with no push/delivery channel configured records an explicit silent reason on the execution record/metadata instead of leaving it unrecorded, while runs with a configured channel behave unchanged.

`deliverCronResultToChannel` resolves the configured result destination and the heartbeat fallback before delivery. When an otherwise deliverable round has no destination, the existing execution write now stores `push_note = no_delivery_channel`. The production `CronService.triggerJob` test asserts the completed status, a null error, the raw SQLite value, and the value read through `loadCronExecutionById`. Configured-channel checks cover sends, duplicate suppression, upstream gates and send failures. The renderer keeps the historical detail layout for jobs without a push destination.

> ② FB-5921: Audit current `origin/main` behavior for Chinese task first-turn summary language and short naming; document clearly if already fixed or fix any remaining shared-path defect with tests.

- #5352 made both branches of `foregroundWake.ts` call the same explicit reply-language helper. The wake uses the latest eligible user request at or before task creation for detection, excluding hidden and wake-shaped inputs, and falls back to UI locale. The model is told to honor a task-scoped or standing language request first, then the saved preference, then the detected language. The fetched baseline also explicitly localizes link and button labels.
- The baseline's wake still inserted the stored `shortName` and result text into the prompt with no guidance for how to refer to the task in the report. The shared rule now asks the model to use the user's wording or a familiar phrase in the reply language and avoid internal task labels and invented abbreviations. Both `createForegroundWake` branches are tested with a Chinese request, English short name and English result.
- `cronAgentPrompt.ts` already applies `CRON_SUMMARY_LANGUAGE_RULE` inside delivery digest instructions on the first run, regardless of snapshot tracking. The base language follows the cron task text, with UI fallback and an explicit task language directive taking precedence. The production cron settlement test inspects the Chinese summary instruction with both English and Chinese UI configuration. Cron summary markup is unchanged. Dispatch already instructs the model to use the user's language and avoid abbreviated short names in `sessionCommandCenterBrain.ts` and `sessionCommandCenter.schema.ts`.

> ③ Automated tests cover ① and ② through the production cron settlement / wake entry points. Reverse mutation: strip the silent-reason assignment on a backed-up copy, run vitest to paste raw red lines, restore from backup, and rerun to green.

The cron settlement test uses real SQLite and a scripted model turn. The production foreground-wake tests assert the prompt received by the orchestrator. The negative control and restored run are recorded below.

> ④ Expected gain: Operators and users can inspect why a silent scheduled run did not push notifications, and Chinese task summaries stay consistently in natural Chinese, proven by unit tests.

The execution history exposes the typed push reason separately from status and error. The Chinese summary and naming tests verify the model-facing contract through production entry points. Live model responses were outside this unit-test run.

## 反向变异

Backed up `src/host/cron/cronResultDelivery.ts`, removed only `note: 'no_delivery_channel'` from the missing-target return, and ran:

```sh
npx vitest run --maxWorkers=2 tests/unit/cron/cronResultDelivery.test.ts tests/unit/cron/cronRoleNotifyWhenCompletion.integration.test.ts
```

Exit 1. Raw failure and summary lines:

```text
 FAIL  tests/unit/cron/cronResultDelivery.test.ts > deliverCronResultToChannel > stays quiet when the user chose no push target
AssertionError: expected { delivered: false } to deeply equal { delivered: false, …(1) }
 FAIL  tests/unit/cron/cronResultDelivery.test.ts > deliverCronResultToChannel push note on the run record > records the missing push target (undefined) without changing run status or error
 FAIL  tests/unit/cron/cronResultDelivery.test.ts > deliverCronResultToChannel push note on the run record > records the missing push target ("   ") without changing run status or error
AssertionError: expected undefined to be 'no_delivery_channel' // Object.is equality
 FAIL  tests/unit/cron/cronRoleNotifyWhenCompletion.integration.test.ts > 角色 + notifyWhen 同设的定时任务：完成通知（ui.language=zh） > 未满足判据的安静轮不打扰；满足判据的下一轮只发一条干净、落回本轮会话的通知
 FAIL  tests/unit/cron/cronRoleNotifyWhenCompletion.integration.test.ts > 角色 + notifyWhen 同设的定时任务：完成通知（ui.language=en） > 未满足判据的安静轮不打扰；满足判据的下一轮只发一条干净、落回本轮会话的通知
AssertionError: expected null to be 'no_delivery_channel' // Object.is equality
 Test Files  2 failed (2)
      Tests  5 failed | 62 passed (67)
```

Restored the file from its backup and verified byte equality with `cmp`.

For the language audit, substituted only the shared wake helper from the fetched baseline and ran the foreground wake and cron reply-language suites. Both new first-wake cases failed on the missing naming sentence. The existing language cases passed. Restored the updated helper byte-for-byte.

```text
 Test Files  1 failed | 1 passed (2)
      Tests  2 failed | 63 passed (65)
```

Restored run:

```sh
npx vitest run --maxWorkers=2 tests/unit/services/foregroundWake.test.ts tests/unit/cron/cronResultDelivery.test.ts tests/unit/cron/cronRoleNotifyWhenCompletion.integration.test.ts tests/unit/cron/cronAgentPromptReplyLanguage.test.ts tests/unit/cron/cronService.test.ts tests/renderer/components/CronExecutionPushNote.test.tsx
```

```text
 Test Files  6 passed (6)
      Tests  192 passed (192)
```

## Acceptance self-check

- Targeted Vitest after restoration: 192 passed across 6 files. The first run before mutation had 142 passed across 5 files. The restored run added the existing `cronService.test.ts` suite for its configured-channel and quiet-gate tests.
- `npm run typecheck` exited 0 with no diagnostics. `npx eslint <changed TypeScript files>` exited 0 with no diagnostics.
- Cron service size is 1,346 lines on both the fetched baseline and this branch. The settlement change lives in `cronResultDelivery.ts`. The three excluded files are untouched.
- Prompt receipt resolved with `PROMPT_RECEIPTS=1 npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path`. Output: `docs/eval/prompt-receipts/b1af60352df5ed5f63be897b995755d16e6429e8a22562b3720a9bc82ec8bc0b.json`. The receipt is already tracked on the baseline. The queue owns any receipt generation.
- `npm run gates:fast` exited 1 at `inputs`. The Cloud checkout lacks the ADR-038 private answer side (`code-agent-private-archive/eval`), so the private casebank check and later fast-gate stages could not run through that command.

```text
▶ gates:fast inputs
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=876dc580-e366-427f-ac2d-c6fe30764129
```

- `node scripts/host-chinese-error-ratchet.mjs && node scripts/attention-budget-ratchet.mjs` and `node scripts/check-copy.mjs` passed.

```text
[host-chinese-error-ratchet] 中文 error 字面量 current=146 baseline=146
[host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
[host-chinese-error-ratchet] ✓ 等于基线，通过（未新增）
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
[check-copy] ✓ 文案门通过
```

- `npm run acceptance:snapshot-replay:record && npm run -s check:snapshot-replay-sync` passed after rebuilding `node-pty`. The recordings contain no background wake case and differed from the tracked fixtures in machine, date, timezone, and runtime tooling data. Those generated changes were restored and the sync gate was rerun.

```text
snapshot replay corpus recorded: 8 条会话 17 轮 → packages/internal/evaluation-center/snapshots/request-replay
[snapshot-replay-sync-gate] ✓ 快照基线与模型可见行为面同步（base=c28f957913，敏感变更 0 个，快照变更 0 个（渲染 0，持久 0），用例 8 条，三层旁路 write-file 齐全）
```

- The affected cron browser path passed in system Chromium against the local built web app. The smoke created a local shell job with no configured destination, triggered it, read the completed execution through the cron domain API, opened it in the automation pane, and checked the existing result view. The fixture was deleted after the check.

```text
Cron web runtime: completed run exposed pushNote=no_delivery_channel through getExecutions.
Cron Chromium runtime: run output remained visible and the push card remained hidden.
```

- `npm run verify:browser-runtime` found the installed Debian Chromium 156. The first `npm run test:swarm:e2e` attempt hit `Error: Timed out waiting 180000ms from config.webServer.` while building and starting the app. The retry used the already-built app and a temporary Playwright config with `launchOptions.executablePath` set to system Chromium. The tests and assertions were the same. Final Swarm result: 12 passed, 3 failed, 0 skipped. All three failures reproduced on the fetched baseline with the same Chromium executable.
- The broad suite's long-chat scroll test at `tests/e2e/chat-long-session-entry-wheel.spec.ts:231` failed with the same assertion on a clean build of the fetched baseline.

```text
Expected: false
Received: true
```

- The approval-card screenshot tests in `tests/e2e/visual-shotbase.spec.ts` had the same pixel differences against the checked-in reference images on the branch and the fetched baseline. The affected cron browser check passed independently.

```text
5578 pixels (ratio 0.01 of all image pixels) are different.
5096 pixels (ratio 0.01 of all image pixels) are different.
```

## 任务书缺什么、我假设了什么

- “Solely” means the run reached the external delivery decision without an upstream quiet gate. A gated run with no destination still follows the existing no-push path. The current local notification, result, and wake behavior are independent of this metadata.
- The cloud API client's `delivery: { mode: 'none' }` configures its transport. External results use the destination resolved in `cronResultDelivery.ts`.
- The naming defect addressed here is the user-facing reference on wake. Stored task names and routing identifiers remain stable.

## Rework for collector receipt 66996708-bedc-4404-ba07-e5f24f1baec3

The fetched PR tip was `bfdfc43e2add8172468ce67d8b748a417b4c49b5`. The acceptance baseline for this pass is `origin/main` at `cf373bb54f4a578d77ac69defe6a11899f952011`. No merge was needed. The four audited host files have no changes between the merge base and this fetched main.

### Acceptance self-check for the rework

- ① The new case in `tests/unit/cron/cronResultDelivery.test.ts` calls `deliverCronResultToChannel` with the same job and result twice. A notify gate suppresses the first write. Without that gate, the test captures the completed execution at the storage boundary and checks its ID, missing-channel note, absence of error and zero sends. The SQLite and configured-channel cases passed again.
- ② Main contains `1b2f3fdd7f`. Both wake branches use the detected locale and shared language rule (`foregroundWake.ts:319–323,732–737,933`). The cron digest already names Chinese on both prompt paths (`cronAgentPrompt.ts:120–123,175–181,212,238`). The new `tests/unit/agent/runtime/backgroundWakeMessage.test.ts` calls the shared rule directly in both languages. It checks the additional short-name guidance missing from main. The existing first-turn tests exercise the assembled prompt.
- ③ Each independent mutation below failed only its corresponding new test. Both backups matched the restored sources with `cmp`.
- ④ These tests cover stored metadata and instructions sent to the model. They do not measure live model compliance.

### 反向变异 — independent controls on the two flagged paths

Ran this command before mutation, after each single change and after restoration. The filter selects the three new cases. All 65 filtered cases ran in the unfiltered suite.

```sh
npx vitest run --maxWorkers=2 tests/unit/agent/runtime/backgroundWakeMessage.test.ts tests/unit/cron/cronResultDelivery.test.ts -t 'backgroundWakeReplyLanguageRule|writes the missing-channel reason'
```

Removed only `note: 'no_delivery_channel'` from the missing-target return in `src/host/cron/cronResultDelivery.ts`. Exit 1.

```text
 FAIL  tests/unit/cron/cronResultDelivery.test.ts > deliverCronResultToChannel push note on the run record > writes the missing-channel reason only when the notify gate permits delivery
AssertionError: expected [] to deeply equal [ ObjectContaining{…} ]
-     "pushNote": "no_delivery_channel",
+ []
 Test Files  1 failed | 1 passed (2)
      Tests  1 failed | 2 passed | 65 skipped (68)
```

Restored cron, then removed only the Chinese prohibition on internal and invented short names from `src/host/agent/runtime/backgroundWakeMessage.ts`. Exit 1.

```text
 FAIL  tests/unit/agent/runtime/backgroundWakeMessage.test.ts > backgroundWakeReplyLanguageRule > pairs Chinese reporting with natural task names on the first wake
AssertionError: expected '需要提到任务名称时，沿用用户自己的说法，或用回复所用语言里的常用词组说明做…' to contain '不要照搬内部短名，也不要生造简称'
 Test Files  1 failed | 1 passed (2)
      Tests  1 failed | 2 passed | 65 skipped (68)
```

Restored wake. Both focused and unfiltered runs exited 0.

```text
 Test Files  2 passed (2)
      Tests  3 passed | 65 skipped (68)
npx vitest run --maxWorkers=2 tests/unit/services/foregroundWake.test.ts tests/unit/agent/runtime/backgroundWakeMessage.test.ts tests/unit/cron/cronResultDelivery.test.ts tests/unit/cron/cronRoleNotifyWhenCompletion.integration.test.ts tests/unit/cron/cronAgentPromptReplyLanguage.test.ts tests/unit/cron/cronService.test.ts tests/renderer/components/CronExecutionPushNote.test.tsx
 Test Files  7 passed (7)
      Tests  195 passed (195)
```

### Local checks and assumptions

The rework changes tests and evidence only. The previous browser and snapshot recording results above still apply to the same UI and prompt bytes. No new Playwright run or snapshot recording. Default npm install scripts hit `getaddrinfo EAI_AGAIN api.nuget.org` for ONNX. The cloud bootstrap in `.agents/environment.json` with install scripts disabled and `npm run rebuild-native:system` passed the SQLite smoke.

```text
npm run typecheck
> node node_modules/typescript7/bin/tsc --noEmit
typecheck=0
npx eslint $(git diff --name-only origin/main... | grep -E 'tsx?$') tests/unit/agent/runtime/backgroundWakeMessage.test.ts
lint=0
node scripts/host-chinese-error-ratchet.mjs && node scripts/attention-budget-ratchet.mjs
[host-chinese-error-ratchet] 中文 error 字面量 current=146 baseline=146
[host-chinese-error-ratchet] ✓ 等于基线，通过（未新增）
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
PROMPT_RECEIPTS=1 npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
docs/eval/prompt-receipts/b1af60352df5ed5f63be897b995755d16e6429e8a22562b3720a9bc82ec8bc0b.json
npm run -s check:snapshot-replay-sync
[snapshot-replay-sync-gate] ✓ 快照基线与模型可见行为面同步（base=c28f957913，敏感变更 0 个，快照变更 0 个（渲染 0，持久 0），用例 8 条，三层旁路 write-file 齐全）
npm run gates:fast
▶ gates:fast inputs
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=1b7329eb-ded2-4f47-b4bf-b9cca5a58c3a
```

The private answer archive (`code-agent-private-archive/eval`) remains unavailable. The private casebank and subsequent fast-gate checks await downstream CI. PR #5433 remains a draft. The queue owns prompt receipts.

## Rework r2 (2026-12-26)

PR #5433 started at the fetched feature tip `6f1b26891346be20cc42d925a67421de8f12fdaf`. Fetched `origin/main` was `22d23ad8b856a0e53682ebb0aeef059a94531059`. No merge. This round adds evidence only. The four acceptance statements and independent backup/restore controls above still apply to these exact production and test bytes.

### ① and ④ · Scheduled execution and Screenshot self-check

Built with Node v24.22.3 on Linux. Ran the built server on loopback with isolated data, renderer hot updates disabled and the local E2E account. Used the real cron domain and system Chromium 156.0.8078.79 via Playwright. No intercepted responses or database writes by the harness.

```text
npm run build:web && npm run build:renderer
  ✓ Web Server → dist/web/webServer.bundle.cjs (10752ms)
✓ built in 28.31s
sha256sum dist/web/webServer.bundle.cjs dist/renderer/index.html
57b30cd872e8fc6335a6474c13b57c8e90d11306778c283951179eeff16b1cb2  dist/web/webServer.bundle.cjs
959f9256a9350aa9771711c0b7640084f5b127542a3714166c2275b41b2614bd  dist/renderer/index.html
```

`POST /api/domain/cron/createJob` scheduled one enabled local shell report for `2026-12-26T23:50:48.828Z` with no target and no retries. The scheduler fired automatically. The shell printed a synthetic weekly report. Raw first row from `POST /api/domain/cron/getExecutions` with `{"payload":{"jobId":"5ef6b8ee-3cba-4bd6-8804-c4e8394696c2","limit":1}}` was identical on both reads.

```json
{"id":"353bc80f-2f46-4497-a4a6-fe627d9c8e75","jobId":"5ef6b8ee-3cba-4bd6-8804-c4e8394696c2","runsOn":"local","status":"completed","scheduledAt":1798329048831,"startedAt":1798329048831,"retryAttempt":0,"result":{"stdout":"测试项目本周共完成 12 项回归测试，剩余 2 项待复核。周五前更新测试记录。","stderr":""},"pushNote":"no_delivery_channel","completedAt":1798329049016,"duration":185}
```

![Only run selected in 自动化 → 运行记录, with the report expanded in 执行详情](N-P3-1225-DB-12-JSON-C6C538-SYSTEMIC/r2-execution.png)

- The single row and detail both show 测试项目周报 · 0628, 12/26 23:50, 完成, 本地 and <1s. The UI omits the UUID. The sole execution, time and exact output tie the capture to the API row.
- The first browser assertion looking for the report in the collapsed result failed. The existing shell fallback says “本次运行未产生文字结果。” because the shell returns stdout without a summary. Opening 结果 → 查看技术详情 on that same run exposed the full report above. This limitation remains. Changing shell summary rendering falls outside this request.
- Playwright checked the visible report, zero `cron-push-note-detail` elements and no visible `no_delivery_channel`. Visual review confirmed no added push card, internal label or debug prompt. Only the expanded technical section shows stdout/stderr keys. Capturing just `cron-runs-workbench` excluded the account, sidebar and browser chrome. No private paths or credentials are visible.

### ② and ④ · First wake remains unverified on the dogfood model

On the same build the authorized launcher stopped before provider authentication. The Cloud environment has no dogfood credential binding or model selector file. Home path redacted.

```text
node scripts/verify-slotless.mjs N-P3-1225-DB-12-JSON-C6C538-SYSTEMIC --reuse-dist --clean-account
verify-slotless: dogfood credential file is required: ~/.ship/secrets/neo-dogfood.env
slotless=1
resolveSlotlessSelection()
{ providerId: 'custom-tokenrhythm', modelOverride: undefined }
```

That provider is the default in `scripts/lib/slotlessProvider.mjs`. No model ID, live run ID or first reply was returned. No alternate account or model was used. Naturalness, English bleed and use of the internal label in a live reply remain open.

For a separate local input check, a temporary copy of the first-wake case called `createForegroundWake` for `r2-wake-0628` with and without display text. Request “请在后台整理这周测试项目的待办，按截止日期列出负责人。” English result “Alex will retest checkout by Thursday. Sam will update the test log by Friday.” The internal label was `WeeklyDigest`. Both calls sent exactly one prompt. Excerpt of the captured model **input** follows.

```text
R2 INPUT 后台任务 WeeklyDigest 已完成，结果摘要：Alex will retest checkout by Thursday. Sam will update the test log by Friday. 需要提到任务名称时，沿用用户自己的说法，或用回复所用语言里的常用词组说明做了什么。不要照搬内部短名，也不要生造简称。只用中文回复一次，不要附带其他语言翻译。
 Test Files  1 passed (1)
      Tests  2 passed | 57 skipped (59)
```

A live check must compare the reply against “这周测试项目的待办”, preserve the owners and deadlines and check for English prose, WeeklyDigest or a coined abbreviation. The input check cannot establish those outcomes. Removed the temporary probe. No new model-visible defect established, so the shared rule and prompt-change note remain unchanged.

### ③ · Sibling paths and local checks

- Main includes `1b2f3fdd7f`. Both returns in `foregroundWake.ts:319–323` use the explicit language rule. Main's newer outcome parser in `backgroundWakeMessage.ts` still leaves naming unspecified. This PR's shared rule covers both forms. `cronAgentPrompt.ts:175–181,212,238` includes the localized digest with and without snapshot tracking.
- Main's `cronResultDelivery.ts:488` returns only `{ delivered: false }`. The branch adds the note at that decision. The seven suites cover the SQLite settlement, configured sends, duplicate suppression, failures, quiet watch and notify gates, including no-target suppression, and unchanged card visibility. Both independent red/green controls above are retained. No new fix or mutation this round.
- Default install hit `npm error Error: getaddrinfo EAI_AGAIN api.nuget.org`. Recovered with `npm ci --ignore-scripts --replace-registry-host=always --offline`, `npm run rebuild-native:system` and `npm rebuild node-pty` for the server.

```text
[rebuild-native-system] better-sqlite3 Node-API smoke passed on v24.22.3
npm run typecheck
> node node_modules/typescript7/bin/tsc --noEmit
typecheck=0
npx vitest run --maxWorkers=2 tests/unit/services/foregroundWake.test.ts tests/unit/agent/runtime/backgroundWakeMessage.test.ts tests/unit/cron/cronResultDelivery.test.ts tests/unit/cron/cronRoleNotifyWhenCompletion.integration.test.ts tests/unit/cron/cronAgentPromptReplyLanguage.test.ts tests/unit/cron/cronService.test.ts tests/renderer/components/CronExecutionPushNote.test.tsx
 Test Files  7 passed (7)
      Tests  195 passed (195)
npx eslint $(git diff --name-only origin/main...HEAD | grep -E 'tsx?$')
lint=0
node scripts/host-chinese-error-ratchet.mjs && node scripts/attention-budget-ratchet.mjs
[host-chinese-error-ratchet] 中文 error 字面量 current=146 baseline=146
[host-chinese-error-ratchet] ✓ 等于基线，通过（未新增）
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
PROMPT_RECEIPTS=1 npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
docs/eval/prompt-receipts/b1af60352df5ed5f63be897b995755d16e6429e8a22562b3720a9bc82ec8bc0b.json
npm run -s check:snapshot-replay-sync
[snapshot-replay-sync-gate] ✓ 快照基线与模型可见行为面同步（base=c28f957913，敏感变更 0 个，快照变更 0 个（渲染 0，持久 0），用例 8 条，三层旁路 write-file 齐全）
npm run verify:browser-runtime
browser=0
npm run gates:fast
▶ gates:fast inputs
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=ed46eeb6-f3db-4aec-8034-2d2a6967262b
```

The sync command reports its own comparison base. No new prompt recording or receipt edits. No renderer or test changes in r2. The targeted Chromium check ran locally. Full Swarm CI and the fast stages blocked by the absent `code-agent-private-archive/eval` remain pending downstream.

## Rework r3 (2026-12-26)

### ② and ④ · G1 remains open

Fetched PR #5433 at `6a7f7f466ff81caf3aeef43378d9b530b76e0381` and main at `e3bc95da5418ac2705c193a0e7b39aeb7616fee9`. No merge. The selected Linux sandbox had no authorized dogfood seat attached. The freshly built artifacts match both r2 hashes. The launcher exited at the credential prerequisite (`scripts/verify-slotless.mjs:823–824`), before authentication or a model request. Home path redacted.

```text
npm run build:web && npm run build:renderer
  ✓ Web Server → dist/web/webServer.bundle.cjs (35812ms)
✓ built in 1m 12s
sha256sum dist/web/webServer.bundle.cjs dist/renderer/index.html
57b30cd872e8fc6335a6474c13b57c8e90d11306778c283951179eeff16b1cb2  dist/web/webServer.bundle.cjs
959f9256a9350aa9771711c0b7640084f5b127542a3714166c2275b41b2614bd  dist/renderer/index.html
node scripts/verify-slotless.mjs N-P3-1225-DB-12-JSON-C6C538-SYSTEMIC --reuse-dist --clean-account
verify-slotless: dogfood credential file is required: ~/.ship/secrets/neo-dogfood.env
slotless=1
resolveSlotlessSelection()
{ providerId: 'custom-tokenrhythm', modelOverride: undefined }
```

The provider string is a fallback in `scripts/lib/slotlessProvider.mjs`. No model ID, run ID or first reply exists for this attempt. No credentials were copied or alternative model used. The pending case requires an authenticated queue seat with these exact inputs.

- Request “请在后台整理这周测试项目的待办，按截止日期列出负责人。”
- Result “Alex will retest checkout by Thursday. Sam will update the test log by Friday.”
- Internal label `WeeklyDigest`

The first reply still needs review for natural Chinese, Alex’s checkout retest by Thursday, Sam’s test log update by Friday, deadline order and absence of English prose, internal labels and invented short names. No new behavior was observed to justify a prompt change.

### ①–④ · Local checks

Main contains `1b2f3fdd7f`. Both returns in `foregroundWake.ts:319–323` use the explicit reply language. Both cron paths use the localized digest (`cronAgentPrompt.ts:175–181,212,238`). The branch adds naming guidance in `backgroundWakeMessage.ts:24–29`. The tests establish what reaches the model. The r2 scheduled run and screenshot and both independent mutation controls above remain applicable. No source or test bytes changed since those controls.

```text
git diff --quiet 6f1b268913 HEAD -- src tests
src_tests_diff=0
git grep -n 'if (!targetChannel)' origin/main HEAD -- src/host/cron/cronResultDelivery.ts
origin/main:src/host/cron/cronResultDelivery.ts:488:  if (!targetChannel) return { delivered: false };
HEAD:src/host/cron/cronResultDelivery.ts:488:  if (!targetChannel) return { delivered: false, note: 'no_delivery_channel' };
npm ci --replace-registry-host=always --no-audit --no-fund
npm error Error: getaddrinfo EAI_AGAIN api.nuget.org
npm ci --offline --ignore-scripts --replace-registry-host=always --no-audit --no-fund
added 1346 packages in 1m
npm run rebuild-native:system
[rebuild-native-system] better-sqlite3 Node-API smoke passed on v24.22.3
npm run typecheck
> node node_modules/typescript7/bin/tsc --noEmit
typecheck=0
npx vitest run --maxWorkers=2 tests/unit/services/foregroundWake.test.ts tests/unit/agent/runtime/backgroundWakeMessage.test.ts tests/unit/cron/cronResultDelivery.test.ts tests/unit/cron/cronRoleNotifyWhenCompletion.integration.test.ts tests/unit/cron/cronAgentPromptReplyLanguage.test.ts tests/unit/cron/cronService.test.ts tests/renderer/components/CronExecutionPushNote.test.tsx
 Test Files  7 passed (7)
      Tests  195 passed (195)
npx eslint $(git diff --name-only origin/main...HEAD | grep -E 'tsx?$')
lint=0
node scripts/host-chinese-error-ratchet.mjs && node scripts/attention-budget-ratchet.mjs
[host-chinese-error-ratchet] 中文 error 字面量 current=146 baseline=146
[host-chinese-error-ratchet] ✓ 等于基线，通过（未新增）
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
PROMPT_RECEIPTS=1 npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
docs/eval/prompt-receipts/b1af60352df5ed5f63be897b995755d16e6429e8a22562b3720a9bc82ec8bc0b.json
npm run -s check:snapshot-replay-sync
[snapshot-replay-sync-gate] ✓ 快照基线与模型可见行为面同步（base=c28f957913，敏感变更 0 个，快照变更 0 个（渲染 0，持久 0），用例 8 条，三层旁路 write-file 齐全）
npm run gates:fast
▶ gates:fast inputs
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=369381b4-a2e3-4ba1-b45f-4dc46d30c5ab
```

The fast gate stopped at inputs because `code-agent-private-archive/eval` is absent. Private cases, subsequent gate stages and Swarm CI remain pending downstream. No new UI or prompt change. The queue owns the receipt.

## Rework r4 (2026-12-26)

### ② and ④ · G1 open

PR #5433 started at `18733df795c665b272250cefc15e416123fe88e4`. Fetched main `7803b77c5dfdb136d1cb8bdccee2dba146daa2ef` contains `1b2f3fdd7f`. Both branches in `foregroundWake.ts:319–323` include the explicit reply language. The PR adds natural naming guidance in `backgroundWakeMessage.ts`. No new model output justified changing either path.

The assigned Linux sandbox had no mini slot assignment. I checked the default slot 1 and the isolated web launcher. Redacted preflight output follows.

```text
grep -A6 -E 'headless-web-build|dev-slots' ~/.ship/capabilities/WORKER-CAPS.md
grep: ~/.ship/capabilities/WORKER-CAPS.md: No such file or directory
uname -s
Linux
[dev-slots]
bash scripts/run-dev-slot.sh 1 --open-only --background
Error: /Applications/Agent Neo Dev.app 不存在（先不带 --open-only 跑一遍构建+安装）
[headless-web-build]
npm run build:web && npm run build:renderer
sha256sum dist/web/webServer.cjs dist/renderer/index.html
87b7f6193f0631ff3be855cd600f0b5a282917e805faf83ac579e981196e2a27  dist/web/webServer.cjs
959f9256a9350aa9771711c0b7640084f5b127542a3714166c2275b41b2614bd  dist/renderer/index.html
node scripts/verify-slotless.mjs N-P3-1225-DB-12-JSON-C6C538-SYSTEMIC --reuse-dist --clean-account
verify-slotless: dogfood credential file is required: ~/.ship/secrets/neo-dogfood.env
launch=1
```

The web launcher stopped at credential preflight before session creation. No authenticated model, run ID, session, first reply or built-web conversation screenshot exists for r4. No substitute model was used. The following are the requested r2 inputs, never submitted in r4.

- Request — 请在后台整理这周测试项目的待办，按截止日期列出负责人。
- English source — Alex will retest checkout by Thursday. Sam will update the test log by Friday.
- Internal label — `WeeklyDigest`

| First reply check | Result |
| --- | --- |
| Natural Chinese | Unobserved |
| Alex retests checkout and Sam updates the test log | Unobserved |
| Thursday then Friday, both deadlines correct | Unobserved |
| No English prose | Unobserved |
| No WeeklyDigest or other internal label | Unobserved |
| No coined short name | Unobserved |

### Fast gate regression input

Save this array as a JSON file and pass its path to `npm run gates:fast -- --regressions /tmp/r4-reg.json`. The runner reads a file. Each entry maps changed paths to one to three exact tests and a reason. The full diff also includes the accepted r2 PNG. Omit its entry if the delivery diff excludes that path.

```json
[
  {
    "paths": [
      "src/host/agent/runtime/backgroundWakeMessage.ts"
    ],
    "files": [
      "tests/unit/agent/runtime/backgroundWakeMessage.test.ts",
      "tests/unit/services/foregroundWake.test.ts"
    ],
    "reason": "The shared message and its foreground caller must preserve Chinese reply and natural naming instructions when the result and internal label are English."
  },
  {
    "paths": [
      "src/host/cron/cronResultDelivery.ts"
    ],
    "files": [
      "tests/unit/cron/cronResultDelivery.test.ts",
      "tests/unit/cron/cronRoleNotifyWhenCompletion.integration.test.ts"
    ],
    "reason": "Delivery and completion must persist no_delivery_channel only for missing destinations while preserving configured delivery, suppression and failures."
  },
  {
    "paths": [
      "docs/evidence/N-P3-1225-DB-12-JSON-C6C538-SYSTEMIC/r2-execution.png"
    ],
    "files": [
      "tests/renderer/components/CronExecutionPushNote.test.tsx"
    ],
    "reason": "The r2 screenshot captures the execution detail where the renderer test checks that no_delivery_channel keeps the push card hidden."
  }
]
```

### Selector negative control and local checks

I called `selectTests` from `scripts/lib/gates-fast-contract.mjs` with the repository policy and the same `git diff --no-renames --name-only origin/main...HEAD` paths. With no mappings, then only the two source entries, then all three entries, the output was

```text
FAIL: unregistered PR paths need --regressions <json> with semantic reason: docs/evidence/N-P3-1225-DB-12-JSON-C6C538-SYSTEMIC/r2-execution.png, src/host/agent/runtime/backgroundWakeMessage.ts, src/host/cron/cronResultDelivery.ts
FAIL: unregistered PR paths need --regressions <json> with semantic reason: docs/evidence/N-P3-1225-DB-12-JSON-C6C538-SYSTEMIC/r2-execution.png
selected 9 all mapped files included true
```

① and ③ retain the r2 scheduled report, screenshot and prior mutation controls. The suite distinguishes missing destination (`no_delivery_channel`), configured suppression (`notify-quiet-round`) and rejected send (original `invalid receive_id` error, no push note). No r4 source, UI, prompt, gate or receipt changes. No new UI E2E or snapshot recording required.

```text
npm ci --replace-registry-host=always
npm error Error: getaddrinfo EAI_AGAIN api.nuget.org
npm ci --offline --ignore-scripts --replace-registry-host=always --no-audit --no-fund
added 1346 packages in 1m
npm run rebuild-native:system
Done! Native module at: dist/native/better-sqlite3/
npx vitest run --maxWorkers=2 tests/unit/services/foregroundWake.test.ts tests/unit/agent/runtime/backgroundWakeMessage.test.ts tests/unit/cron/cronResultDelivery.test.ts tests/unit/cron/cronRoleNotifyWhenCompletion.integration.test.ts tests/unit/cron/cronAgentPromptReplyLanguage.test.ts tests/unit/cron/cronService.test.ts tests/renderer/components/CronExecutionPushNote.test.tsx
 Test Files  7 passed (7)
      Tests  195 passed (195)
   Duration  85.29s (transform 65%, import 25%, tests 9%, environment 1%)
npm run typecheck
> node node_modules/typescript7/bin/tsc --noEmit
typecheck=0
npx eslint $(git diff --name-only origin/main...HEAD | grep -E 'tsx?$')
lint=0
node scripts/host-chinese-error-ratchet.mjs && node scripts/attention-budget-ratchet.mjs
[host-chinese-error-ratchet] ✓ 等于基线，通过（未新增）
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
PROMPT_RECEIPTS=1 npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
docs/eval/prompt-receipts/b1af60352df5ed5f63be897b995755d16e6429e8a22562b3720a9bc82ec8bc0b.json
npm run -s check:snapshot-replay-sync
[snapshot-replay-sync-gate] ✓ 快照基线与模型可见行为面同步（base=c28f957913，敏感变更 0 个，快照变更 0 个（渲染 0，持久 0），用例 8 条，三层旁路 write-file 齐全）
npm run gates:fast -- --regressions /tmp/r4-reg.json
▶ gates:fast inputs
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=13d0408d-1c8f-455b-936c-77d47f514156
```

The absent `code-agent-private-archive/eval` stopped the gate before ancestry and selection. The branch is behind fetched main. The delivery queue must account for the ancestry check before rerunning the full gate. The isolated selector result covers only path registration. Private cases and later gate stages remain pending.
