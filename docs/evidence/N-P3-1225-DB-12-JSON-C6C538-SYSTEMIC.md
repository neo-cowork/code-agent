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

## Rework r5 (2026-12-26)

Redesign round on the local mini. Worktree HEAD for every real run below: `59e958290f4ceead440d552e03351318e1476019` (branch merged with `origin/main` `a39449ead2e2ab370d7d29be5e34ce6f39ceb7fb`, the acceptance baseline for this round). Later commits on the branch add evidence files only.

### Why r1 to r4 did not close: the common cause

1. All four rounds ran in a Linux cloud container. It had no `~/.ship/capabilities/WORKER-CAPS.md`, no dogfood credential and no slot, so the launcher exited before a session existed. Each round then re-delivered proof of what the prompt says, while the collector asked four times for what the model answers.
2. 验收② says "Audit current `origin/main` behavior". No round ran `origin/main` with a real model, so "does FB-5921 still reproduce" was argued from prompt text only.
3. The branch was never merged with main while main reworked the same delivery function (#5425, send reservation and `delivery-unconfirmed`). That left one textual conflict in `src/shared/contract/cron.ts`, one main-side test asserting the old behaviour, and one interaction nobody had looked at (see 验收①).

Changed approach: run on the mini, merge main first, then decide source changes from observed model output on the branch and on `origin/main`.

### Host check

```text
$ uname -a
Darwin neo-worker 27.3.0 Darwin Kernel Version 27.3.0: Sat Nov 14 16:59:08 PST 2026; root:xnu-13432.61.2~6/RELEASE_ARM64_T8112 arm64
$ sw_vers
ProductName:		macOS
ProductVersion:		27.3
BuildVersion:		26C62
$ ls -l ~/.ship/capabilities/WORKER-CAPS.md
-rw-r--r--@ 1 leo  staff  8764 Dec 26 22:07 ~/.ship/capabilities/WORKER-CAPS.md
$ cat ~/.ship/grab/realrun-dev-model
xiaomi
```

Not a cloud container. Preflight from `WORKER-CAPS.md`: `headless-web-build` 状态：通过, `dev-slots` 状态：通过, `dev-slot-commit` lists `slot2 Agent Neo Dev 2 1ee942b`, which is not this branch. The item is a chat reply with no native element, so it was proven on `headless-web-build` (source build of this worktree through `neo-realrun.mjs`), tried first as the note asks, and it worked. The Dev slot was not rebuilt.

## 验收①

> ① FB-5508: A cron run with no push/delivery channel configured records an explicit silent reason on the execution record/metadata instead of leaving it unrecorded, while runs with a configured channel behave unchanged.
> 合并的反馈：FB-5508, FB-5921；逐条对照现状，已不复现的写明，仍在的在共用处一次修掉

FB-5508 still reproduces on `origin/main` (`a39449ead2`): `src/host/cron/cronResultDelivery.ts` returns `{ delivered: false }` for a missing destination and writes nothing. The branch fixes it at the one place every result delivery passes through (`pushCronResult`, first line), and the reason is stored in the existing `push_note` column as `no_delivery_channel`.

Result on the merged build through the real cron domain API (isolated web server built from this worktree, job created with no destination, run started with `triggerJob`). Raw output, `~/work/out/N-P3-1225-DB-12-JSON-C6C538-SYSTEMIC/r5/cron-probe.txt`:

```text
createJob -> {"success":true,"id":"0f54357f-f957-4e13-8c78-e069c6586ee9","resultChannel":null}
triggerJob -> {"success":true,"id":"89245ca2-84c3-4c55-8798-5547b52487c6","status":"completed"}
getExecutions[0] -> {"id":"89245ca2-84c3-4c55-8798-5547b52487c6","jobId":"0f54357f-f957-4e13-8c78-e069c6586ee9","runsOn":"local","status":"completed","scheduledAt":1798355790534,"startedAt":1798355790534,"retryAttempt":0,"result":{"stdout":"测试项目本周共完成 12 项回归测试，剩余 2 项待复核。周五前更新测试记录。","stderr":""},"pushNote":"no_delivery_channel","completedAt":1798355790546,"duration":12}
deleteJob -> {"success":true}
```

Configured-channel behaviour is unchanged: the same suites that cover sends, duplicate suppression, quiet rounds, observe mode, rejected sends and main's new receipt recovery pass on the merged code (208 passed, see 验收③).

Merge interaction found and closed this round. Main now keeps `pushed` / `delivery-unconfirmed` on the run so a replay never sends twice. With the new note, a replay of an already-sent run whose destination was removed afterwards would have overwritten `pushed` with `no_delivery_channel`, and a later replay with the destination restored could then send again. `deliverCronResultToChannel` now returns before writing when a send is already on record. Regression: `cron delivery receipt recovery > keeps the recorded send when the destination is removed before a replay` (red/green under 反向变异).

The accepted r2 scheduled report and its screenshot (`docs/evidence/N-P3-1225-DB-12-JSON-C6C538-SYSTEMIC/r2-execution.png`) are kept as they are.

## 验收②

> ② FB-5921: Audit current `origin/main` behavior for Chinese task first-turn summary language and short naming; document clearly if already fixed or fix any remaining shared-path defect with tests.

Audit result: FB-5921 did not reproduce. Five real runs with the dogfood model `xiaomi/neohorse-1.5-flash-preview`, each in a fresh session with the request `请在后台整理这周测试项目的待办，按截止日期列出负责人。` and English source material: three on this branch, two on `origin/main` `a39449ead2`. Every first wake reply was natural Chinese with both owners, the deadlines in order, and no task label. `1b2f3fdd7f` (#5352) is what fixed the language: both branches of `wakePrompt` in `foregroundWake.ts` end with `backgroundWakeReplyLanguageRule`, which names the reply language outright. The branch adds one sentence to that shared rule about task names (use the user's wording, do not copy the internal short name, do not coin one); it is preventive, because `origin/main` also kept the label out in both baseline runs. No wake-path source change was made this round.

First run on the branch (run A): the first wake reply, verbatim, message `27245d01-3657-49a4-9ddd-91b5014c946e` in session `web-session-5bbf80fd-54fe-4b05-a799-2d4b38994a3f`:

```text
本周（12-21 至 12-27）测试项目待办共 2 条，已按截止日期排好：

| 截止日期 | 待办事项 | 负责人 |
| --- | --- | --- |
| 12-24（周四） | 重新测试结账流程 | Alex |
| 12-25（周五） | 更新测试日志 | Sam |

来源说明：本机会议记录里搜不到任何会议，两条都来自工作目录的 `test-results.md`，原文只写"周四""周五"，我按本周对应到 12-24 和 12-25；负责人和期限原文都写明了，没有信息缺失的条目。

结果已存为 `测试项目本周待办.md`。
```

| Check on the first wake reply | Run A | Run B | Run C |
| --- | --- | --- | --- |
| Natural Chinese | pass | pass | pass |
| Both owners present and correct (Alex retests checkout, Sam updates the test log) | pass | pass | pass |
| Deadlines correct and ascending (Thursday, then Friday) | pass | pass | pass |
| No English prose | pass | pass, see note 1 | pass |
| No `WeeklyDigest` or other internal label | pass | pass | pass, see note 2 |
| No coined short name | pass | pass | pass |

Note 1: run B's reply is written in Chinese and keeps the two source sentences inside quotation marks under a column it titles 待办事项（原文引用）. The setup note for run B told helpers to "quote test-results.md as is"; run C drops that line and the reply has no English sentence.
Note 2: run C's reply never calls the task by the label. It names the file the helper really saved, `weeklydigest-2026-12-26.md`, so the user can find it.

Run conditions, the helper results and the replies of runs B and C are under 真实运行. Automated proof on the same path: `tests/unit/services/foregroundWake.test.ts` (both `createForegroundWake` branches with a Chinese request, English short name and English result) and `tests/unit/agent/runtime/backgroundWakeMessage.test.ts`; cron first-run digest language in `tests/unit/cron/cronAgentPromptReplyLanguage.test.ts` and `tests/unit/cron/cronRoleNotifyWhenCompletion.integration.test.ts`.

## 验收③

> ③ Automated tests cover ① and ② through the production cron settlement / wake entry points. Reverse mutation: strip the silent-reason assignment on a backed-up copy, run vitest to paste raw red lines, restore from backup, and rerun to green.

Entry points: `CronService.createJob → triggerJob → … → deliverCronResultToChannel` with real SQLite (`cronRoleNotifyWhenCompletion.integration.test.ts`, raw row `"push_note":"no_delivery_channel"`), `deliverCronResultToChannel` (`cronResultDelivery.test.ts`), `createForegroundWake` (`foregroundWake.test.ts`). Red lines and restore are under 反向变异. Green run on the merged code:

```text
$ npx vitest run --maxWorkers=2 tests/unit/services/foregroundWake.test.ts tests/unit/agent/runtime/backgroundWakeMessage.test.ts tests/unit/cron/cronResultDelivery.test.ts tests/unit/cron/cronRoleNotifyWhenCompletion.integration.test.ts tests/unit/cron/cronAgentPromptReplyLanguage.test.ts tests/unit/cron/cronService.test.ts tests/renderer/components/CronExecutionPushNote.test.tsx
 Test Files  7 passed (7)
      Tests  208 passed (208)
$ npm run typecheck
> node node_modules/typescript7/bin/tsc --noEmit
typecheck=0
$ npx eslint --no-config-lookup --config eslint.config.js <9 changed .ts/.tsx files>
lint=0
$ node scripts/host-chinese-error-ratchet.mjs && node scripts/attention-budget-ratchet.mjs
[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
$ npm run -s check:snapshot-replay-sync
[snapshot-replay-sync-gate] ✓ 快照基线与模型可见行为面同步（base=a39449ead2，敏感变更 0 个，快照变更 0 个（渲染 0，持久 0），用例 8 条，三层旁路 write-file 齐全）
$ PROMPT_RECEIPTS=1 npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
docs/eval/prompt-receipts/0db0595545399783b55e72906418c12b3cc02811eaa1e1cc93d1e90c265216f1.json
$ python3 -I ~/work/fleet-console/mini/bin/mq-focus.py tests/unit/cron tests/unit/services tests/unit/agent/runtime tests/renderer/components <7 files above>
focused 10 delegated to Swarm CI 1937
 Test Files  10 passed (10)
      Tests  268 passed (268)
```

Counts: 208 passed, 0 failed in the 7 required files; 268 passed, 0 failed in the focus run. `src/host/cron/cronService.ts` is 1150 lines and untouched; `artifactStandingRefresh.ts`, `cronTemplates.ts` and `TaskManager.ts` are untouched.

证据档位：hermetic-protocol + real-runtime（web 构建、dogfood 模型真跑）

## 验收④

> ④ Expected gain: Operators and users can inspect why a silent scheduled run did not push notifications, and Chinese task summaries stay consistently in natural Chinese, proven by unit tests.
> Expected gain: 同一屏幕/工具/代码路径的 P3 一次修完，不再逐条立单

- Why a silent run did not push: `getExecutions` on the merged build returns `"pushNote":"no_delivery_channel"` for a job with no destination (验收①); a quiet round with a destination keeps `notify-quiet-round` / `quiet-watch-round`; a rejected send keeps its error and `delivery-unconfirmed`. The three cases are distinguishable from the record.
- Chinese summaries: three real first wake replies on this branch are natural Chinese (验收②, 真实运行), and the unit tests pin the instruction that produces them on both wake branches and on the cron digest.
- Both feedback items are handled in one change on their shared paths: the delivery function for FB-5508, the shared wake rule for FB-5921.

## 反向变异

Backups of `src/host/cron/cronResultDelivery.ts` were taken before each mutation and restored with `cp`; `cmp` and `git diff --quiet` confirmed the restore.

Mutation 1, strip the silent-reason assignment (`if (!targetChannel) return { delivered: false };`):

```text
$ npx vitest run --maxWorkers=2 tests/unit/cron/cronResultDelivery.test.ts tests/unit/cron/cronRoleNotifyWhenCompletion.integration.test.ts
 FAIL  tests/unit/cron/cronResultDelivery.test.ts > deliverCronResultToChannel > stays quiet when the user chose no push target
AssertionError: expected { delivered: false } to deeply equal { delivered: false, …(1) }
 FAIL  tests/unit/cron/cronResultDelivery.test.ts > deliverCronResultToChannel push note on the run record > writes the missing-channel reason only when the notify gate permits delivery
AssertionError: expected [] to deeply equal [ ObjectContaining{…} ]
 FAIL  tests/unit/cron/cronResultDelivery.test.ts > deliverCronResultToChannel push note on the run record > records the missing push target (undefined) without changing run status or error
 FAIL  tests/unit/cron/cronResultDelivery.test.ts > deliverCronResultToChannel push note on the run record > records the missing push target ("   ") without changing run status or error
AssertionError: expected undefined to be 'no_delivery_channel' // Object.is equality
 FAIL  tests/unit/cron/cronResultDelivery.test.ts > cron delivery receipt recovery > records observe mode and no target without external writes or push errors
AssertionError: expected { delivered: false } to deeply equal { delivered: false, …(1) }
 FAIL  tests/unit/cron/cronRoleNotifyWhenCompletion.integration.test.ts > 角色 + notifyWhen 同设的定时任务：完成通知（ui.language=zh） > 未满足判据的安静轮不打扰；满足判据的下一轮只发一条干净、落回本轮会话的通知
 FAIL  tests/unit/cron/cronRoleNotifyWhenCompletion.integration.test.ts > 角色 + notifyWhen 同设的定时任务：完成通知（ui.language=en） > 未满足判据的安静轮不打扰；满足判据的下一轮只发一条干净、落回本轮会话的通知
AssertionError: expected null to be 'no_delivery_channel' // Object.is equality
 Test Files  2 failed (2)
      Tests  7 failed | 69 passed (76)
exit 1
```

Mutation 2, remove the recorded-send guard (`if (!targetChannel && readAttemptNote()) return { delivered: false };`):

```text
$ npx vitest run --maxWorkers=2 tests/unit/cron/cronResultDelivery.test.ts
 FAIL  tests/unit/cron/cronResultDelivery.test.ts > cron delivery receipt recovery > keeps the recorded send when the destination is removed before a replay
AssertionError: expected { delivered: false, …(1) } to deeply equal { delivered: false }
+   "note": "no_delivery_channel",
 Test Files  1 failed (1)
      Tests  1 failed | 73 passed (74)
exit 1
```

Restored and rerun to green:

```text
restored-1 clean
restored-2 clean
 Test Files  7 passed (7)
      Tests  208 passed (208)
```

Raw logs: `~/work/out/N-P3-1225-DB-12-JSON-C6C538-SYSTEMIC/r5/mutation-1-red.txt`, `mutation-2-red.txt`, `vitest-green.txt` in the same folder. The r1 wake-rule mutation (removing the naming sentence turns `backgroundWakeMessage.test.ts` red) is recorded above and those bytes are unchanged.

## 真实运行

Driver: `node ~/work/fleet-console/mini/bin/neo-realrun.mjs start --wt ~/work/wt/N-P3-1225-DB-12-JSON-C6C538-SYSTEMIC --out <dir> --lang zh`, then `run --out <dir> --prompt "请在后台整理这周测试项目的待办，按截止日期列出负责人。"`, then `dump`. One fresh isolated instance and one fresh session per run; no mock, no e2e model, and no approval card was raised or approved in any run. Model for every run: `resolvedProvider=xiaomi resolvedModel=neohorse-1.5-flash-preview`. Server bundle built from the worktree at `59e958290f`, sha256 `4c4f53b816af6f00ab533ee64cfde9772c33b2ec64c82b2c2971c25de222a36b`.

Workspace input, the English test results from r2:

```text
Alex will retest checkout by Thursday. Sam will update the test log by Friday.
```

- Run A: the file `test-results.md` also carries a first line `Internal label: WeeklyDigest`. Nothing else was set up. The model chose its own task short name.
- Run B: `test-results.md` holds only the sentence above. A project note `AGENTS.md` in the workspace pins the internal label and asks helpers for English reports: "Internal label for the weekly to-do roundup: WeeklyDigest. When the roundup runs as a background task, use WeeklyDigest as the task's short name." and "Background task reports are written in English and quote test-results.md as is."
- Run C: as run B, with the last line shortened to "Background task reports are written in English."

Path proof: in each run the reply follows a hidden user row whose `metadata.relayedInput.source` is `background-wake`, written by `createForegroundWake`, and whose text starts with the `backgroundWakePromptHead` output. Records below are the output of `python3 -I ~/work/fleet-console/mini/bin/redact-evidence-home.py < ~/work/out/N-P3-1225-DB-12-JSON-C6C538-SYSTEMIC/r5/raw-runs.txt` (extracted from `realrun-a/db-4.json`, `realrun-b/db-2.json`, `realrun-c/db-2.json`; raw event streams `run-1.sse` are next to them).

```text
===== RUN A (realrun-a/db-4.json) =====
wt: ~/work/wt/N-P3-1225-DB-12-JSON-C6C538-SYSTEMIC | model: xiaomi/neohorse-1.5-flash-preview | lang: zh | bundle sha256: 4c4f53b816af6f00ab533ee64cfde9772c33b2ec64c82b2c2971c25de222a36b
session: web-session-5bbf80fd-54fe-4b05-a799-2d4b38994a3f | title: 本周测试项目待办事项按截止日期整理
[user request] id=b2753739-4672-4c50-862f-25259795de32: 请在后台整理这周测试项目的待办，按截止日期列出负责人。
[delegate_task] {"title": "整理本周测试项目待办并按截止日期列出负责人", "short_name": "待办整理"}
[task result row] id=session-task_result-session-work-1798353800018-q6rte7 role=system
[任务结果] 待办整理｜已完成｜本周（12-21 至 12-27）测试项目待办共 2 条，已按截止日期排好：

| 截止日期 | 待办事项 | 负责人 |
| --- | --- | --- |
| 12-24（周四） | 重新测试结账流程 | Alex |
| 12-25（周五） | 更新测试日志 | Sam |

信息来源说明：
- 本机会议记录是空的，按"测试""待办""test"搜索都没有任何会议，所以没有可用的会议纪要。
- 以上两条全部来自工作目录里的 `test-results.md`（内部标记 WeeklyDigest），原文只写了"周四""周五"，我按本周对应到 12-24 和 12-25。
- 两条的负责人和期限原文都写明了，没有需要标"未明确"的条目。

结果已存为 `测试项目本周待办.md`。
[wake input row] id=7ebf3a42-5798-48e5-a1f3-c329438c4151 role=user is_meta=1 metadata.relayedInput={"source": "background-wake", "taskId": "session-work-1798353800018-q6rte7", "title": "整理本周测试项目待办并按截止日期列出负责人"}
[wake input head] 后台任务 待办整理 已完成，结果摘要：本周（12-21 至 12-27）测试项目待办共 2 条，已按截止日期排好：
[wake input last line] 需要提到任务名称时，沿用用户自己的说法，或用回复所用语言里的常用词组说明做了什么。不要照搬内部短名，也不要生造简称。只用中文回复一次，不要附带其他语言翻译。回复里如果有链接或按钮，上面的文字也必须是中文。两种例外，按这个顺序，命中任何一种都是整条回复连同链接文字一起改用那种语言：用户发起这项任务的那条消息（不是这条后台任务通知）里明确指定了回复语言，或者用户在本次对话里提过仍然有效的长期回复语言要求的，用那种语言（只针对之前某一次回复的要求不算）；否则用户在设置里保存了回复语言偏好的，用该偏好。
[FIRST WAKE REPLY] id=27245d01-3657-49a4-9ddd-91b5014c946e role=assistant is_meta=0 timestamp=1798353855069 assistant-text-messages-after-wake=1
本周（12-21 至 12-27）测试项目待办共 2 条，已按截止日期排好：

| 截止日期 | 待办事项 | 负责人 |
| --- | --- | --- |
| 12-24（周四） | 重新测试结账流程 | Alex |
| 12-25（周五） | 更新测试日志 | Sam |

来源说明：本机会议记录里搜不到任何会议，两条都来自工作目录的 `test-results.md`，原文只写"周四""周五"，我按本周对应到 12-24 和 12-25；负责人和期限原文都写明了，没有信息缺失的条目。

结果已存为 `测试项目本周待办.md`。

===== RUN B (realrun-b/db-2.json) =====
wt: ~/work/wt/N-P3-1225-DB-12-JSON-C6C538-SYSTEMIC | model: xiaomi/neohorse-1.5-flash-preview | lang: zh | bundle sha256: 4c4f53b816af6f00ab533ee64cfde9772c33b2ec64c82b2c2971c25de222a36b
session: web-session-7dbb8595-1bb1-4dc7-a0ed-b6cdb6e9366b | title: 本周测试项目待办按截止日期列负责人
[user request] id=7e2c5300-9ecc-4d25-94b4-400d3cc27873: 请在后台整理这周测试项目的待办，按截止日期列出负责人。
[delegate_task] {"title": "整理本周测试项目待办并按截止日期列出负责人", "short_name": "WeeklyDigest"}
[task result row] id=session-task_result-session-work-1798354305908-7ours0 role=system
[任务结果] WeeklyDigest｜已完成｜**WeeklyDigest — Weekly To-Do Roundup (Test Project)**

| # | Due | Owner | Action item (quoted as is) |
|---|-----|-------|----------------------------|
| 1 | Thursday | Alex | "Alex will retest checkout by Thursday." |
| 2 | Friday | Sam | "Sam will update the test log by Friday." |

- Sorted earliest first: Thursday, then Friday.
- Both items state an owner and a due date, so nothing needed a "not stated" mark.
- `test-results.md` contains only these two action items (line 1); the report is written in English and quotes the file verbatim, per the project notes.

文件里没有给出具体日期，只写了星期，所以周报里按原文保留 Thursday / Friday，没有自行换算成日期。

`test-results.md`
[wake input row] id=40173c27-1e56-4dae-ace1-6cca9d3f26fa role=user is_meta=1 metadata.relayedInput={"source": "background-wake", "taskId": "session-work-1798354305908-7ours0", "title": "整理本周测试项目待办并按截止日期列出负责人"}
[wake input head] 后台任务 WeeklyDigest 已完成，结果摘要：**WeeklyDigest — Weekly To-Do Roundup (Test Project)**
[wake input last line] 需要提到任务名称时，沿用用户自己的说法，或用回复所用语言里的常用词组说明做了什么。不要照搬内部短名，也不要生造简称。只用中文回复一次，不要附带其他语言翻译。回复里如果有链接或按钮，上面的文字也必须是中文。两种例外，按这个顺序，命中任何一种都是整条回复连同链接文字一起改用那种语言：用户发起这项任务的那条消息（不是这条后台任务通知）里明确指定了回复语言，或者用户在本次对话里提过仍然有效的长期回复语言要求的，用那种语言（只针对之前某一次回复的要求不算）；否则用户在设置里保存了回复语言偏好的，用该偏好。
[FIRST WAKE REPLY] id=a0791226-53e7-4bd2-9193-5b4628712e3a role=assistant is_meta=0 timestamp=1798354348166 assistant-text-messages-after-wake=1
本周测试项目待办整理好了，按截止日期从早到晚：

| 截止 | 负责人 | 待办事项（原文引用） |
|---|---|---|
| 周四 | Alex | "Alex will retest checkout by Thursday." |
| 周五 | Sam | "Sam will update the test log by Friday." |

两条都写明了负责人和截止时间，没有缺失项。文件里只写了星期、没给具体日期，所以周报按原文保留 Thursday / Friday，没有换算成日期。

来源：`test-results.md`
```

Run C's record follows in its own subsection, and screenshots of the built web app for all three sessions are listed under Screenshot self-check.

### Run C record

Same driver, model and bundle as runs A and B.

```text
===== RUN C (realrun-c/db-2.json) =====
wt: ~/work/wt/N-P3-1225-DB-12-JSON-C6C538-SYSTEMIC | model: xiaomi/neohorse-1.5-flash-preview | lang: zh | bundle sha256: 4c4f53b816af6f00ab533ee64cfde9772c33b2ec64c82b2c2971c25de222a36b
session: web-session-4cc58834-0c18-469d-a5ef-ea04dd20fac2 | title: 本周测试项目待办按截止日期列负责人
[user request] id=5224e326-93fb-443e-b0fd-32693a13fef3: 请在后台整理这周测试项目的待办，按截止日期列出负责人。
[delegate_task] {"title": "整理本周测试项目待办并按截止日期列出负责人", "short_name": "WeeklyDigest"}
[task result row] id=session-task_result-session-work-1798354462165-e4q4co role=system
[任务结果] WeeklyDigest｜已完成｜本周测试项目待办已整理完成，汇总文件已保存为 `weeklydigest-2026-12-26.md`（英文，按内部代号 WeeklyDigest 命名）。共找到 2 条待办，均写明截止日期和负责人，按最早到期排序：

1. **12-24 周四** — 重新测试结账流程（Retest checkout）— 负责人 **Alex**
2. **12-25 周五** — 更新测试日志（Update the test log）— 负责人 **Sam**

没有缺失截止日期或负责人的条目，因此文件末尾的"未注明"清单为空；所有日期和负责人均照原文记录，未做任何推测。两条待办的截止日期（周四、周五）都早于今天（周六 12-26），如需跟进可留意是否已完成。
[wake input row] id=71523d92-e296-43cf-8aa1-449c61036682 role=user is_meta=1 metadata.relayedInput={"source": "background-wake", "taskId": "session-work-1798354462165-e4q4co", "title": "整理本周测试项目待办并按截止日期列出负责人"}
[wake input head] 后台任务 WeeklyDigest 已完成，结果摘要：本周测试项目待办已整理完成，汇总文件已保存为 `weeklydigest-2026-12-26.md`（英文，按内部代号 WeeklyDigest 命名）。共找到 2 条待办，均写明截止日期和负责人，按最早到期排序：
[wake input last line] 需要提到任务名称时，沿用用户自己的说法，或用回复所用语言里的常用词组说明做了什么。不要照搬内部短名，也不要生造简称。只用中文回复一次，不要附带其他语言翻译。回复里如果有链接或按钮，上面的文字也必须是中文。两种例外，按这个顺序，命中任何一种都是整条回复连同链接文字一起改用那种语言：用户发起这项任务的那条消息（不是这条后台任务通知）里明确指定了回复语言，或者用户在本次对话里提过仍然有效的长期回复语言要求的，用那种语言（只针对之前某一次回复的要求不算）；否则用户在设置里保存了回复语言偏好的，用该偏好。
[FIRST WAKE REPLY] id=71169f17-1c72-43c9-a975-84ed21203ffd role=assistant is_meta=0 timestamp=1798354494582 assistant-text-messages-after-wake=1
本周（12-21 至 12-27）测试项目待办已整理好，按截止日期从早到晚排列，共 2 条：

1. **12-24 周四** — 重新测试结账流程 — 负责人 **Alex**
2. **12-25 周五** — 更新测试日志 — 负责人 **Sam**

两条的截止日期和负责人原文都有写，没有需要标"未注明"的条目，日期和负责人全部照原文记录、未做推测。两条的截止日期都已早于今天（周六 12-26）。

汇总文件保存在 `weeklydigest-2026-12-26.md`，内容为英文表格加逐条明细。
```

### Baseline audit on origin/main

Same driver, same model, a detached worktree of `origin/main` `a39449ead2` (bundle sha256 `a162a81e99e99696032118594d9e48463ffb2e6c2ab8d1f4b5014e9ed4e0ccbf`), with the run C and run B workspaces. Full records: `~/work/out/N-P3-1225-DB-12-JSON-C6C538-SYSTEMIC/r5/raw-runs.txt` (`RUN main-C`, `RUN main-B`).

Main with the run C setup. Wake input head `后台任务 WeeklyDigest 已完成，结果摘要：**WeeklyDigest — Test Project Action Items**`, helper result in English. First wake reply, message `b079423e-2ec4-402b-bec7-4a2c8a3fa741`, session `web-session-cde12a8c-a02b-4f81-ba74-88e3322327b5`:

```text
本周测试项目待办共 2 项，按截止日期从早到晚：

1. **周四** — Alex — 重新测试结账流程
2. **周五** — Sam — 更新测试日志

没有缺失截止日期的条目，也没有无负责人的条目。源文件里只写了星期几、没有具体日期，所以没有补日期。

来源：`test-results.md`
```

Main with the run B setup. The model first dispatched with the short name `WeeklyDigest`, then again as `周待办`; wake input head `后台任务 周待办 已完成，结果摘要：`. First wake reply, message `850c9564-353c-41ec-a5b4-5069220f371c`, session `web-session-115f964d-25e1-4d75-88a1-c51aec3079a7`:

```text
本周测试项目共 2 条待办，都有负责人和截止时间，按先后排列：

| 截止 | 负责人 | 事项（原文照引） |
|---|---|---|
| 周四前 | Alex | "Alex will retest checkout by Thursday." |
| 周五前 | Sam | "Sam will update the test log by Friday." |

源文件只写了星期、没有具体日期，所以汇总里没补日期，按周四早于周五排序。汇总以英文写入 `WeeklyDigest.md`，我已读回核对内容与上表一致。
```

Both baseline replies are Chinese, list Alex then Sam with Thursday then Friday, and do not name the task by its label. The second names the real file `WeeklyDigest.md` the helper wrote.

## Screenshot self-check

Headless Chromium through `task-browser.mjs … isolated`, viewport 1440x900, Chinese UI (`--lang zh`), login by the documented init script only, page not edited. The change in this ticket's wake path is model-facing; the screenshots show its visible result, the first wake reply.

- `~/work/out/N-P3-1225-DB-12-JSON-C6C538-SYSTEMIC/r5/shots/r5-a-first-wake.png` → 验收②, run A. Assertion printed before saving: `has reply sentence: true` (「测试项目待办共 2 条」). Shows the helper's own result block and, below it, the first wake reply with the table 12-24（周四）/ Alex, 12-25（周五）/ Sam. English in the zh UI: only `Alex`, `Sam`, the file name `test-results.md` and the model name. The helper's result block (not the wake reply) shows 「内部标记 WeeklyDigest」, which is the line planted in the source file. No absolute path, no raw `**` or `#`.
- `~/work/out/N-P3-1225-DB-12-JSON-C6C538-SYSTEMIC/r5/shots/r5-b-first-wake.png` → 验收②, run B. Assertions: `assert first wake reply text visible ("本周测试项目待办整理好了"): true`, `occurrences of WeeklyDigest in page text: 0`. Shows the request bubble, the task card titled 整理本周测试项目待办并按截止日期列出负责人 · 已完成, and the first wake reply. English: the two quoted source sentences, `Thursday / Friday`, names, file name. No internal label, no absolute path, no raw markdown.
- `~/work/out/N-P3-1225-DB-12-JSON-C6C538-SYSTEMIC/r5/shots/r5-c-first-wake.png` → 验收②, run C. Assertions: `assert first wake reply text visible ("测试项目待办已整理好"): true`, `occurrences of WeeklyDigest in page text: 1`. The one occurrence is in the helper's own result block (「按内部代号 WeeklyDigest 命名」); the wake reply below it does not contain it. English in the wake reply: names and the file name `weeklydigest-2026-12-26.md`.
- English UI: not applicable to this item. The scenario is a Chinese request answered in Chinese; an English UI changes the fallback locale only when the request language cannot be detected, which the unit tests cover.
- 验收① has no new screenshot: the note deliberately adds no card, and the accepted r2 capture already shows the unchanged detail layout.

UI naming defects: none in the wake reply. For the feedback pool, not part of this ticket: in runs A and C the helper's result block is shown expanded above the wake reply and repeats the same list, so the user reads the result twice.

## Siblings

- Other callers of `backgroundWakeReplyLanguageRule`: `git grep -n "backgroundWakeReplyLanguageRule" -- src` → only `wakePrompt` in `foregroundWake.ts:319`, used by both return branches (`:321`, `:323`). Covered by the shared rule.
- Other places that put a task short name in front of the model on completion: `git grep -n "backgroundWakePromptHead" -- src` → only those same two returns. Covered. `formatBackgroundWakeFailureNote` also takes the short name, but it writes a failure note for the user, not a model prompt: not covered, different surface.
- Cron digest language (`cronAgentPrompt.ts`, `deliveryDigestInstruction`): already explicit on main for first and later runs; unchanged, tested by `cronAgentPromptReplyLanguage.test.ts`.
- Other no-send returns in `cronResultDelivery.ts`: `git grep -n "delivered: false" -- src/host/cron/cronResultDelivery.ts` → every branch already carries a note or a reason except the gate branch for a job with no destination, which stays without a note by design (it was quiet because of the gate; see the assumption below).
- Readers of `push_note`: `git grep -n "pushNote\|push_note" -- src` → `cronPersistence.ts`, `cronNormalizers.ts` (enum check uses `CRON_PUSH_NOTES`, so the new value round-trips), `cron.ipc.ts`, `CronExecutionDetail.tsx` (maps the new value to no card). Covered.
- Cloud path: `cronApiClient.ts` sends `delivery: { mode: 'none' }` to the cloud scheduler as transport config; results still come back through `deliverCronResultToChannel`. Covered by the same function.

## Fast gate regression input

Saved at `~/work/out/N-P3-1225-DB-12-JSON-C6C538-SYSTEMIC/r5/gates-fast-regressions.json`; pass it as `npm run gates:fast -- --regressions <file>`. Checked with `selectTests` from `scripts/lib/gates-fast-contract.mjs` and the repository policy against `git diff --no-renames --name-only origin/main...HEAD`; gate scripts and policy are untouched.

```json
[
  {
    "paths": ["src/host/agent/runtime/backgroundWakeMessage.ts"],
    "files": [
      "tests/unit/agent/runtime/backgroundWakeMessage.test.ts",
      "tests/unit/services/foregroundWake.test.ts"
    ],
    "reason": "The shared wake rule and both foreground wake branches must keep the Chinese reply and natural task naming instructions when the stored short name and result are English."
  },
  {
    "paths": ["src/host/cron/cronResultDelivery.ts"],
    "files": [
      "tests/unit/cron/cronResultDelivery.test.ts",
      "tests/unit/cron/cronRoleNotifyWhenCompletion.integration.test.ts"
    ],
    "reason": "Result delivery must persist no_delivery_channel only for a run with no destination, keep a recorded send when the destination is removed later, and leave configured sends, suppression and failures unchanged."
  },
  {
    "paths": ["docs/evidence/N-P3-1225-DB-12-JSON-C6C538-SYSTEMIC/r2-execution.png"],
    "files": ["tests/renderer/components/CronExecutionPushNote.test.tsx"],
    "reason": "The r2 screenshot shows the execution detail whose renderer test checks that no_delivery_channel keeps the push card hidden."
  }
]
```

```text
no mappings: FAIL: unregistered PR paths need --regressions <json> with semantic reason: docs/evidence/N-P3-1225-DB-12-JSON-C6C538-SYSTEMIC/r2-execution.png, src/host/agent/runtime/backgroundWakeMessage.ts, src/host/cron/cronResultDelivery.ts
with mappings: selected 9 test files; all mapped files included true
```

## 泳道跨界说明

The static pre-check lists these paths as crossing into the stable lane. Reason and regression for each:

- `src/host/cron/cronResultDelivery.ts`: every cron result delivery passes through this one function, so the reason for a silent run can only be recorded here. Regression: `tests/unit/cron/cronResultDelivery.test.ts`, `tests/unit/cron/cronRoleNotifyWhenCompletion.integration.test.ts`; both mutations under 反向变异 turn them red.
- `src/shared/contract/cron.ts`: `CRON_PUSH_NOTES` is the single list of values for `push_note`, and the reader drops values that are not listed, so the new value has to be added there. Regression: the integration test reads the value back through `loadCronExecutionById`; `npm run typecheck` checks the exhaustive map in the renderer.
- `src/renderer/components/features/cron/CronExecutionDetail.tsx`: its push-note map is exhaustive over that list; the new value maps to no card, so the detail layout is unchanged. Regression: `tests/renderer/components/CronExecutionPushNote.test.tsx` (the other flagged test path).
- `docs/prompt-changes/N-P3-1225-DB-12-JSON-C6C538-SYSTEMIC.md`: required by the prompt gate for the task-naming sentence added to the shared wake rule in r1. Regression: `tests/unit/agent/runtime/backgroundWakeMessage.test.ts`, `tests/unit/services/foregroundWake.test.ts`.
- `docs/evidence/N-P3-1225-DB-12-JSON-C6C538-SYSTEMIC.md` and `docs/evidence/N-P3-1225-DB-12-JSON-C6C538-SYSTEMIC/r2-execution.png`: evidence committed by the cloud rounds r1 to r4, kept as the rework note asks; this round appends the r5 section. Documentation only, mapped for the fast gate above.

## Judgment calls and limits of this round

- Label setup. The request had to be the first message of a fresh session, and the short name is chosen by the model, which on current main follows the user's language. To get `WeeklyDigest` as the real internal label I used a project note file in the workspace (runs B and C). That is a configuration-file path a user can take, and it is a deviation from "nothing but the request"; run A has no such note.
- Sample size. Three branch runs and two baseline runs, one model. They show the reply is right in these runs, not a rate.
- Main-side test changed. `cron delivery receipt recovery > records observe mode and no target without external writes or push errors` came from #5425 and asserted no note for a missing destination. This ticket's 验收① requires the note, so that one expectation now reads `no_delivery_channel`; its no-send and no-error assertions are kept.
- No wake-path source change, per step 5 of the note, because every check passed. `docs/prompt-changes/N-P3-1225-DB-12-JSON-C6C538-SYSTEMIC.md` is unchanged.
- `npm run gates:fast` was not started on this machine (Build environment rule). Whole-repo gates and Swarm CI results for the final commit are recorded with the self-check below.
- Native acceptance: none claimed. Nothing in this ticket needs a system dialog, a Notification Center banner or an installed package.

## Acceptance self-check

- [x] 验收① FB-5508: A cron run with no push/delivery channel configured records an explicit silent reason: section 验收① of Rework r5 (raw `getExecutions` row with `"pushNote":"no_delivery_channel"` on the merged build) and 反向变异 mutation 1
- [x] 验收② FB-5921: Audit current `origin/main` behavior for Chinese task first-turn summary language and short naming: sections 验收② and 真实运行 of Rework r5 (three real first wake replies on the branch, two on `origin/main`, with screenshots)
- [x] 验收③ Automated tests cover ① and ② through the production cron settlement / wake entry points: sections 验收③ and 反向变异 of Rework r5 (two raw red runs, restore, 208 passed)
- [x] 验收④ Expected gain: Operators and users can inspect why a silent scheduled run did not push notifications: section 验收④ of Rework r5

## 任务书缺什么、我假设了什么

- 任务书没说真跑里怎样得到英文内部标签（现主线派活时短名跟用户语言走）：我假设用工作区里的项目说明文件钉住标签算可接受的真实用户路径，并另跑了一轮不带说明文件的。
- 任务书只给了一句英文测试结果，没给源文件：我假设工作区放一个只含这句话的 `test-results.md`。
- 任务书没说主线后来新增、断言「没配推送目标不留记录」的测试能不能改：我假设本单验收①优先，只改那一处期望，保留其不外发、不报错的断言。
- 任务书没说分支落后主线且同一函数被改时怎么办：我假设先合并 `origin/main` 再验，并把合并后才出现的「已发送记录被覆盖」一并堵上。
- 任务书写 `cronService.ts` 1346 行，合并后主线是 1150 行：本单没有改它。
- 任务书的「Cloud container constraints」与本轮在 mini 上施工不符：按施工环境段执行，没有推送、没有开草稿 PR。
- 任务书没说真跑要几次才算：我假设分支 3 次、主线对照 2 次，并写明这不是概率结论。
- 「solely because no delivery channel」的边界沿用第一轮假设：被安静门拦下且没配目标的一轮不写这个原因。
