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
