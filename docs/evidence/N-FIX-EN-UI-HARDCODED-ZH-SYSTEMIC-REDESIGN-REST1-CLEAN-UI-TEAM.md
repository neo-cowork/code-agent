# N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-TEAM — Integration Rework Evidence

Branch: `mq/fix-en-ui-hardcoded-zh-systemic-redesign-rest1-clean-ui-team`
PR: `https://github.com/neo-cowork/code-agent/pull/5378`
Starting branch tip: `5559dc898747af9323f10272addda8dba18530a7`
Merged `origin/main`: `cf373bb54f4a578d77ac69defe6a11899f952011`
Merge commit: `b362a332` (followed by `ROLE_PROACTIVITY` import restoration and this evidence file)

## Conflict Resolution Summary

1. `packages/internal/evaluation-center/snapshots/request-replay/README.md` — kept both `origin/main` entries (`N-PTC-04A`, `N-P3-1220-DB-13-JSON-4A2BDC-SYSTEMIC-REPLYLANG`, `N-QA26-05-EMPTY-FINAL`) and this branch's entries for `N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-TEAM`.
2. `src/host/agent/runtime/backgroundWakeMessage.ts` — kept `origin/main`'s `backgroundWakeReplyLanguageRule` and this branch's `parseForegroundWakeOutcome`, preserving the capturing group in `FOREGROUND_WAKE_PROMPT_RE` (`/^后台任务 [^\n]* 已(完成|失败)，结果摘要：/u`) so `parseForegroundWakeOutcome` extracts the outcome accurately.
3. `scripts/ci/renderer-cjk-expanded-baseline.json` — checked out `origin/main` and regenerated with `node scripts/ci/renderer-cjk-expanded-ratchet.mjs --update-baseline` (`290` entries, strictly deletions relative to `origin/main`).
4. `scripts/renderer-cjk-literal-baseline.json` — checked out `origin/main` and regenerated with `node scripts/renderer-cjk-literal-ratchet.mjs --update-baseline` (`14/14` files, `84/84` targets, down from `19` files / `110` targets on `origin/main`).
5. Post-merge typecheck fix: restored `ROLE_PROACTIVITY` import in `src/renderer/components/features/expert/roleHistoryPresentation.ts` (line 1) which had been dropped by auto-merge with `origin/main`.

## 验收条件对照

- **① Baseline scope counts & ratchet green**: PASS.
  - `node -e` over `scripts/ci/renderer-cjk-expanded-baseline.json`: `total baseline entries: 290`, `scope todo (excluding useRunWorkbenchModel.ts): 0`, `useRunWorkbenchModel.ts todo: 0`.
  - `git diff origin/main -- scripts/ci/renderer-cjk-expanded-baseline.json` has zero added (`+`) lines.
  - `node scripts/ci/renderer-cjk-expanded-ratchet.mjs`: `✓ 290 条与基线一致`.
  - `node scripts/renderer-cjk-literal-ratchet.mjs`: `汇总：files=14/14 targets=84/84` / `✓ 等于基线，通过（未新增）`.
- **② Chinese unchanged**: Covered by existing branch commits and unit assertions in `tests/renderer/utils/swarmTimeline.i18n.test.tsx`, `tests/renderer/components/connectorDisplayName.i18n.test.tsx`, `tests/unit/agent/orchestratorDagSync.test.ts`. Scratch literal comparison script was not re-run in this integration rework.
- **③ Timeline tests (`buildTimelineEntry`, `DiscussionStream`, `turnTimelineProjection.ts`)**: PASS (`tests/renderer/utils/swarmTimeline.i18n.test.tsx`, `tests/renderer/stores/swarmStore.test.ts` included in the 16/16, 400/400 green vitest run).
- **④ Connector tests in both languages**: PASS (`tests/renderer/components/connectorDisplayName.i18n.test.tsx` included in the 16/16, 400/400 green vitest run).
- **⑤ Workflow page tests (`initRunDag`, `runAutoAgentMode`, `roleRecordsPresentation.test.tsx`)**: PASS (`tests/unit/agent/orchestratorDagSync.test.ts`, `tests/unit/agent/autoAgentRunner.locale.test.ts`, `tests/renderer/components/roleRecordsPresentation.test.tsx` included in the 16/16, 400/400 green vitest run).
- **⑥ Reverse mutation**: PASS (fresh merge-conflict negative control recorded below; original PR mutations remain in PR #5378 history).
- **⑦–⑩ Real-run verification (`neo-realrun.mjs` / xiaomi live model / desktop-local screenshots)**: NOT RUN in this Linux cloud sandbox (no `~/work/fleet-console/mini/bin/neo-realrun.mjs`, no xiaomi API keys). Recorded honestly as pending local/dogfood verification if required.

## 反向变异

Negative control on the merge-conflict resolution in `src/host/agent/runtime/backgroundWakeMessage.ts`:
- Backed up `src/host/agent/runtime/backgroundWakeMessage.ts` to `/tmp/backgroundWakeMessage.ts.bak`.
- Mutated `已(完成|失败)，结果摘要：` to `origin/main`'s non-capturing `已(?:完成|失败)，结果摘要：`.
- Ran `npx vitest run tests/unit/agent/orchestratorDagSync.test.ts`:
  - `FAIL tests/unit/agent/orchestratorDagSync.test.ts > initRunDag > replaces foregroundWake prompt with localized summary for foregroundWake failed (en) while preserving payload.prompt` — `AssertionError: expected 'Background task completed' to be 'Background task failed'`
  - `FAIL tests/unit/agent/orchestratorDagSync.test.ts > initRunDag > replaces foregroundWake prompt with localized summary for foregroundWake failed (zh) while preserving payload.prompt` — `AssertionError: expected '后台任务已完成' to be '后台任务执行失败'`
  - `Test Files 1 failed (1) | Tests 2 failed | 25 passed (27)`
- Restored from backup (`cp /tmp/backgroundWakeMessage.ts.bak src/host/agent/runtime/backgroundWakeMessage.ts`) and re-ran:
  - `Test Files 1 passed (1) | Tests 27 passed (27)`

## Checks Run

- `npm run -s typecheck` — PASS (exit 0)
- `node scripts/host-chinese-error-ratchet.mjs` — `✓ 等于基线，通过（未新增）`
- `node scripts/attention-budget-ratchet.mjs` — `✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线`
- `node scripts/check-copy.mjs` — `✓ 文案门通过`
- `node scripts/ci/host-user-copy-cjk-ratchet.mjs` — `汇总：files=258/258 targets=1279/1279` / `✓ 等于基线，通过（未新增）`
- `node scripts/renderer-cjk-literal-ratchet.mjs` — `汇总：files=14/14 targets=84/84` / `✓ 等于基线，通过（未新增）`
- `node scripts/ci/renderer-cjk-expanded-ratchet.mjs` — `✓ 290 条与基线一致`
- `node scripts/check-design-system.mjs` — `✓ 设计系统门通过`
- `npx eslint src/host/agent/runtime/backgroundWakeMessage.ts src/renderer/components/features/expert/roleHistoryPresentation.ts` — PASS (0 errors)
- `git diff --check origin/main..HEAD` — PASS (0 errors)
- `npx vitest run` (16 targeted test files covering renderer components/stores/utils, unit agent/tools, and `rendererCjkExpandedRatchet.test.ts`) — `Test Files 16 passed (16) | Tests 400 passed (400)`
- `npx vitest run tests/unit/agent/conversationRuntime.test.ts tests/unit/agent/runtime/desktopActionClaimGate.test.ts` — `Test Files 2 passed (2) | Tests 154 passed (154)`
- `npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` — `docs/eval/prompt-receipts/20117261dc7a6745a47de814571349338034eaf0cb2e0512f1e4bd4f3a330891.json` (not yet generated; owned by queue gate `npm run eval:prompt-gate`)
- `npm run gates:fast` — FAILED at first gate `inputs` (`FAIL: private inputs missing. receipt=528d6361-0eaf-4c73-bff4-9a92afbfc243`); expected in Linux cloud sandbox without private inputs.

## Acceptance self-check

- Branch descends from `5559dc898747af9323f10272addda8dba18530a7` without rebase or force-push: yes.
- Merged `origin/main` cleanly with all 4 conflicts resolved and `main`'s tests preserved: yes.
- Typecheck, ESLint (rework-touched files), 7 ratchets/design gates, and 18 vitest files (554 tests) green: yes.
- Prompt change doc present at `docs/prompt-changes/N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-TEAM.md` without editing `PROMPT_VERSION` or fabricating receipts: yes.
- Evidence tier: `static-contract + hermetic-protocol + fault-injection` (no `real-runtime` in this cloud sandbox).

## 任务书缺什么、我假设了什么

- The cloud sandbox does not have `~/work/fleet-console/mini/bin/neo-realrun.mjs`, xiaomi API keys, or `gates:fast` private inputs; therefore real-run items ⑦–⑩ and `gates:fast` could not be executed here and are left pending authoritative CI / local runner.
- `docs/eval/prompt-receipts/20117261dc7a6745a47de814571349338034eaf0cb2e0512f1e4bd4f3a330891.json` is not generated or edited manually, per the cloud sandbox prompt-gate rules (the queue gate runs `npm run eval:prompt-gate`).
- Did not touch `src/renderer/utils/swarmTimeline.ts` (the non-blocking Nit from the earlier `ai-review`) because rework instructions specify fixing only demonstrated gaps.
