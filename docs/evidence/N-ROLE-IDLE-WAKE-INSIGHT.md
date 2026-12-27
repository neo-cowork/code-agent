# N-ROLE-IDLE-WAKE-INSIGHT

The `origin/main` acceptance baseline fetched at start is `c28f9579136dc4ca913b4befc68a37386861d0bf`.

## 验收条件对照

> ① Wake ledger records the wake source (schedule, event, or specific source role) on new decisions while remaining backward-compatible with legacy records.

The ledger persists all three kinds and recent wake IPC returns the optional field. The IPC test reads raw JSONL and checks all source types plus a legacy entry. The event-trigger chain test exercises attribution from a bound role conversation.

> ② Roster and role wake panel summarize weekly idle wakes and primary source, and provide a localized action button that starts a conversation for the role to propose a cadence adjustment; all cadence changes still require confirmation-card approval.

The IPC test covers the rolling seven-day cutoff and source counts. Component tests cover the schedule and a named delegating role, Chinese and English handoff labels, and a role chat seed that asks for confirmation. The handoff uses the existing `set_role_proactivity` tool for proposals.

> ③ Reverse checks: a role cannot bypass confirmation cards to auto-change cadence; when idle wakes equal 0, no misleading idle-wake prompt is displayed.

Both component suites assert zero suppression. The roster test asserts the action opens a role conversation without invoking `setProactivity`. The tool suite exercises forced confirmation, user denial with byte-identical settings and no cron sync, approval-system errors without `denialSource` preserving failure semantics, and rejection in unattended sessions. `taskDeliveryVerdict.ts` and `runTerminalConclusion.test.ts` verify an answered user decline in an attended conversation settles cleanly as completed without a spurious background failure banner while preserving real write errors and unattended denials.

> ④ Automated tests cover ①–③ (ledger unit tests + `RoleWakeLedger` / `RosterPage` component tests; Playwright check with pre-installed Chromium if web build runs). Reverse mutation: omit `wakeSource` recording or break the zero-idle guard on a backed-up copy, run vitest to paste raw red lines, restore from backup, and rerun to green.

Commands and results are listed below. The mutation transcript is under 反向变异.

> ⑤ Expected gain: Users can spot frequently idle roles and their wake sources at a glance and delegate cadence tuning through the safe confirmation flow, proven by ledger and UI tests.

The UI tests exercise a role with repeat idle wakes and verify that the handoff targets its existing conversation with the review request.

## 反向变异

Backed up `RoleIdleWakeInsight.tsx` and removed only the `summary.count <= 0` guard. Ran `npx vitest run --maxWorkers=2 tests/renderer/components/RoleWakeLedger.test.tsx -t 'hides the idle insight'`. The failing render included “过去 7 天有 0 次空转唤醒” and the handoff button. Restored the backed-up file, checked it against Git, and reran the same command.

```text
 FAIL  tests/renderer/components/RoleWakeLedger.test.tsx > RoleWakeLedger > hides the idle insight and its action when the count is zero
AssertionError: expected <div …(2)><p></p>
…(1)</div> to be null
 Test Files  1 failed (1)
      Tests  1 failed | 12 skipped (13)
```

```text
 Test Files  1 passed (1)
      Tests  1 passed | 12 skipped (13)
```

## Acceptance self-check

- `npm run typecheck` exited 0 after running `node node_modules/typescript7/bin/tsc --noEmit`.
- `npx eslint $(git diff --name-only origin/main...HEAD -- '*.ts' '*.tsx')` exited 0 with no diagnostics.
- `npm run verify:browser-runtime -- --config tests/e2e/playwright.e2e.config.ts --channel chrome --require-system-chrome` exited 0. The targeted Playwright spec used pre-installed `/usr/bin/chromium` (156.0.8078.79) through a temporary Cloud config with `launchOptions.executablePath`, and ran against the web and renderer builds. Ran `npx playwright test --config tests/e2e/.playwright-idle-wake-cloud.config.ts tests/e2e/roles-tab.spec.ts --grep 'weekly idle wakes'`. It reported `1 passed (1.2m)`. The non-failing axe report recorded one page scan, three rules with violations, and eight violating nodes.
- The first browser attempt reached the Playwright web-server setup deadline during concurrent compilation. Starting the built server exposed a missing `pty.node` after the install that skipped scripts. Ran `npm rebuild node-pty` and then reran the targeted browser check against the built bundles.
- The combined Vitest run completed with 81 passes and 11 hook timeouts, all at the existing approval suite's 10-second `beforeEach`. Reran `npx vitest run --maxWorkers=2 --hookTimeout=60000 --reporter=verbose tests/unit/tools/roleAuthoring/setRoleProactivity.test.ts`. It reported `Test Files  1 passed (1)` and `Tests  15 passed (15)`. This included confirmation, denial and unattended rejection.
- `npx vitest run --maxWorkers=2 --hookTimeout=60000 tests/unit/services/roleAssets/roleProactivity.test.ts tests/unit/services/roleAssets/roleWakeLedgerRecent.ipc.test.ts tests/unit/tools/roleAuthoring/setRoleProactivity.test.ts tests/unit/task/runTerminalConclusion.test.ts tests/unit/task/taskManagerDeliveryVerdict.test.ts tests/unit/agent/deferredToolPreload.test.ts tests/renderer/components/RoleWakeLedger.test.tsx tests/renderer/components/RosterPage.test.tsx` passed: `Test Files 8 passed (8)`, `Tests 378 passed (378)`.
- `roleProactivity.ts` is 980 lines, up 3 from `origin/main`.
- `PROMPT_RECEIPTS=1 npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` resolved the existing tracked `docs/eval/prompt-receipts/b1af60352df5ed5f63be897b995755d16e6429e8a22562b3720a9bc82ec8bc0b.json`. No receipt generation or manual edits.
- `PROMPT_RECEIPTS=1 npm run gates:fast` stopped in `inputs` with `FAIL: private inputs missing`. This Cloud checkout has no `code-agent-private-archive/eval` answer-side directory and no configured alternate answer-side root. The fast gate stopped before selecting or running downstream gates.

Ran `node scripts/host-chinese-error-ratchet.mjs && node scripts/check-design-system.mjs && node scripts/renderer-cjk-literal-ratchet.mjs && node scripts/attention-budget-ratchet.mjs` and `node scripts/check-copy.mjs`. All exited 0.

```text
[host-chinese-error-ratchet] ✓ 等于基线，通过（未新增）
✓ 设计系统门通过
[renderer-cjk-literal-ratchet] ✓ 等于基线，通过（未新增）
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
[check-copy] ✓ 文案门通过
```

## 任务书缺什么、我假设了什么

- Idle means a `silent` ledger decision. The seven-day count includes silent legacy records. Source attribution uses recorded sources only, with the latest wake breaking a source-count tie. A role with only unattributed idle decisions shows an unrecorded source. No-delta skips and duplicate reports retain their separate funnel counts.
- For event wakes, a source conversation bound to a role provides the role attribution. An explicit source takes precedence, and an unavailable or ordinary source conversation is attributed to the event. Recovery keeps the source fields for decisions recorded after a resumed wake.
- The handoff reuses the existing role chat and approved frequency options in `set_role_proactivity`. The wake decision prompt and prompt version file are unchanged. The model-visible chat seed is described in `docs/prompt-changes/N-ROLE-IDLE-WAKE-INSIGHT.md`.
