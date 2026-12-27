# N-FIX-EN-UI-HOST-HARDCODED-ZH-SYSTEMIC-FU2-WAKE-REPLY-LANG

Baseline `origin/main` at `e720f6fbe89ab89d2969c25f5b727122c6b8a82b`. FB-3048 and FB-3398 concern what the model writes. The host supplies the wake instructions and reuses the response in chat and notifications, so this UIUX fix belongs in `src/host`. Regression scope includes wake decisions, history filtering, goal dispatch, first-wake suggestions, silence routing and seen-item persistence.

## 验收条件对照

① In the English UI the wake prompts explicitly require English replies: `buildWakePrompt` in `roleProactivity.ts` (cadence and event) and `FIRST_WAKE_PROMPT_CONNECTED` in `roleFirstWake.ts`. The language is selected by `getHostUiLocale()`, as for `formatFirstWeekFindWorkPrompt`; a reply-language preference saved in Settings wins. The decision, rationale, evidence, goal and verify tags and the four decision words are unchanged and still parse. `ROLE_ASSETS.WAKE_TASK_PROMPT_PATTERN` still recognizes the internal instruction. Chinese-UI prompts are byte-identical to before.

**Pass at the prompt and parser boundaries.** The host uses `getHostUiLocale()` for all four paths. English instructions defer to Settings. Cadence and event keep their original heads, append the rule after context and still match the history pattern. Connected first wake substitutes an English sample and language instruction. Goal continuation uses the same suffix as cadence. The tests below compare all four Chinese strings against outputs captured by instrumenting the baseline tests before editing the builders. The goal fixture came from the second sendMessage call.

② Unit tests.
   - Cadence, event, and first wake with connected sources: one case each asserting the English rule in the English UI and the exact original prompt in the Chinese UI. Take the expected Chinese text from the baseline commit, not from the new code. For the event case pass a Chinese run summary and assert the rule still comes last.
   - Goal continuation: English rule present in `en`, original text in `zh`, asserted on the message actually sent.
   - Unread marker: every connected source reported as "Not read: <source>" plus `silence` still becomes `report`; the checkpoint is not committed when the output contains "Not read:"; the Chinese marker cases stay green; an ordinary English reply without the marker still commits.
   - Existing `parseWakeDecision`, `parseWakeRationale` and history-filter cases (`grep -nF -e 'hides real buildWakePrompt instructions' -- 'tests/unit/ipc/rolesIpc.test.ts'`) are all green; add an English reply with the original tags to the parse cases.
   - Reverse mutation: back up each source file, remove the language rule in one place at a time (cadence/event, first wake, goal continuation) and each marker change, paste the raw red lines under `## 反向变异`, restore from the backup copy (not `git checkout -- <file>`), show green.

**Pass.** `roleProactivity.test.ts` checks both full prompts including the event summary “已完成需求清单。”, English suggest and rationale parsing, and actual goal messages with shell verification. `roleFirstWake.test.ts` checks both connected prompts and the three-item English JSON sample. `roleWakeFindWork.test.ts` covers two unread sources. `roleWakePreflight.test.ts` checks disk state with both markers and a normal English response. The targeted run includes the existing IPC history test and language gate.

③ English-UI web-build real run with the current dogfood model: one cadence wake and one event wake, pasting the final session reply and the title and body of the wake-complete notification, with no Chinese; plus one Chinese-UI cadence wake whose reply and notification are still Chinese. Screenshots for all three.

**Pending mini.** `npm run build:renderer` passed. This cloud checkout lacks REALRUN-RECIPE.md, WEB-SHOT-RECIPE.md and a configured dogfood model credential. The local recorder reported no model keys. No dogfood sessions ran. No wake logs, approval receipts, replies, dry-run notification records, Han scans or screenshots are available. Connected first wake is unit-only as requested because it needs a connected mailbox or calendar.

UI naming defects: No observations available without the three live runs.

④ Expected gain: English-UI users get experts' check-in replies and notifications in English (the reply-language part of FB-3048 and FB-3398) — proven by the ③ real runs. The parent ticket N-FIX-EN-UI-HOST-HARDCODED-ZH-SYSTEMIC-FU2 can then be re-judged.

**Pending ③.** The tests prove the instructions reach the model boundary. Actual output language and parent reassessment remain open.

## 反向变异

Copied all five source files to a temporary backup directory. Applied one deletion per run, ran the affected Vitest file with a test-name filter, then copied its original back from backup. The shared helper stayed intact. Confirmed `git diff --exit-code -- src` before the green rerun.


Removed the shared cadence/event append.
~~~text
 FAIL  tests/unit/services/roleAssets/roleProactivity.test.ts > roleProactivity > 配置与决策解析 > cadence wake language follows the UI after all context
AssertionError: expected '你被定时唤醒。这不是用户发来的消息，用户现在不在。\n\n你的任务：\n1…' to be '你被定时唤醒。这不是用户发来的消息，用户现在不在。\n\n你的任务：\n1…' // Object.is equality
 FAIL  tests/unit/services/roleAssets/roleProactivity.test.ts > roleProactivity > 配置与决策解析 > event wake language follows the UI after all context
AssertionError: expected '你被任务结束事件唤醒。这不是用户发来的消息，用户现在不在。\n\n你的任务…' to be '你被任务结束事件唤醒。这不是用户发来的消息，用户现在不在。\n\n你的任务…' // Object.is equality
      Tests  2 failed | 71 skipped (73)
~~~

Emptied the English connected first-wake rule.
~~~text
 FAIL  tests/unit/services/roleAssets/roleFirstWake.test.ts > enqueueFirstWake → runFirstWake 完整链路 > connected first wake uses English for text and suggestions unless Settings override it
AssertionError: expected '你刚被用户创建为一位持久化专家，此刻是创建后的第一次巡览。这不是用户发来的…' to contain 'Write the message body, suggestion ti…'
      Tests  1 failed | 44 skipped (45)
~~~

Removed the goal continuation append.
~~~text
 FAIL  tests/unit/services/roleAssets/roleProactivity.test.ts > roleProactivity > wakeRole 醒来循环 > advance + <goal> 提案 → 升级为 goal run，回填 advanceGoalStatus（单测版 E2E AC4） en
AssertionError: expected '你之前巡检产物时判定需要多步推进，现进入 goal 模式正式执行这个目标：…' to be '你之前巡检产物时判定需要多步推进，现进入 goal 模式正式执行这个目标：…' // Object.is equality
      Tests  1 failed | 1 passed | 71 skipped (73)
~~~

Removed the English alternative from the all-source matcher.
~~~text
 FAIL  tests/unit/services/roleAssets/roleWakeFindWork.test.ts > roleWakeFindWork — ① wakeRole 行为 > reports all unread sources despite silence with English markers in either case
AssertionError: expected 'silence' to be 'report' // Object.is equality
      Tests  1 failed | 28 skipped (29)
~~~

Removed the English checkpoint guard.
~~~text
 FAIL  tests/unit/services/roleAssets/roleWakePreflight.test.ts > checkpoint commit for Not read: Mail
 FAIL  tests/unit/services/roleAssets/roleWakePreflight.test.ts > checkpoint commit for NOT READ: Calendar
AssertionError: expected { at: 1, hash: 'snapshot', …(1) } to deeply equal { pending: 'run' }
      Tests  2 failed | 2 passed (4)
~~~

After restoration, ran `npx vitest run tests/unit/services/roleAssets/{roleFirstWake,roleProactivity,roleWakeFindWork,roleWakePreflight}.test.ts tests/unit/ipc/rolesIpc.test.ts tests/unit/prompts/replyLanguageGate.test.ts`.

~~~text
 Test Files  6 passed (6)
      Tests  208 passed (208)
~~~

## Acceptance self-check

- [x] ① Prompt language, original Chinese bytes, saved preference instruction and protocol
- [x] ② Unit and mutation coverage
- [ ] ③ English cadence and event, Chinese cadence, dry-run notification and session evidence
- [ ] ④ Real-world gain and parent reassessment

**Local checks**

- `npm run build:renderer` — ✓ built in 8.62s
- `npm run typecheck` — `node node_modules/typescript7/bin/tsc --noEmit`, exit 0. CI on final HEAD pending separately.
- `npx eslint $(git diff --name-only origin/main -- '*.ts')` — 9 files, exit 0, no diagnostics.
- `node scripts/host-chinese-error-ratchet.mjs`, `node scripts/attention-budget-ratchet.mjs`, `node scripts/check-copy.mjs`, `npm run acceptance:snapshot-replay:record`, `npm run -s check:snapshot-replay-sync` all passed after the replay refresh.

~~~text
[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
[check-copy] ✓ 文案门通过
snapshot replay corpus recorded: 8 条会话 17 轮 → packages/internal/evaluation-center/snapshots/request-replay
[snapshot-replay-sync-gate] ✓ 快照基线与模型可见行为面同步（base=e720f6fbe8，敏感变更 1 个，快照变更 1 个（渲染 0，持久 0），用例 8 条，三层旁路 write-file 齐全）
~~~

The new prompt file triggered the snapshot gate. After `npm ci` hit `getaddrinfo EAI_AGAIN api.nuget.org`, used the repository cloud bootstrap with scripts disabled and `npm run rebuild-native:system`. The first recording needed `pty.node`, resolved with `npm rebuild node-pty`. All 17 canonical requests matched the baseline byte for byte after normalizing OS, shell, time zone and key-dependent tool discovery. Recorded that result in the gate's snapshot README and kept the existing fixtures.

`npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` returned `docs/eval/prompt-receipts/04d0cab52c941091169c130ce848740b44d1059c4877ea345228b7d8caf19136.json`. Queue prompt evaluation and receipt generation pending. No manual receipt or version edits.

Private input probe `resolveAnswerSideRoot(process.cwd())` returned `MISSING`.

NOT_RUN gates:fast / private-inputs / mini

Downstream verification on the delivered HEAD is required. No renderer or interaction code changed, so the conditional Playwright swarm suite does not apply. The required dogfood runs remain separate.

## 任务书缺什么、我假设了什么

The mini runner and its recipes are unavailable here. Used direct Vitest for the requested directories. The snapshot gate's required comparison note is part of the requested recording result. Preserved no-source and first-week prompts, notification titles, history summaries and automation records. No translation of task instructions or changes to tag visibility.

### Directory checks

`mq-focus.py` was absent. Ran `npx vitest run tests/unit/services/roleAssets tests/unit/prompts tests/unit/ipc --maxWorkers=3`. Initial unrelated failure at taskIpc.backgroundShell.test.ts:134, then `npx vitest run tests/unit/ipc/taskIpc.backgroundShell.test.ts` passed in isolation and the unchanged full selection passed on rerun.

~~~text
 FAIL  tests/unit/ipc/taskIpc.backgroundShell.test.ts > task.ipc — real background Bash row stop > real bashModule background exit 3 reaches the ledger as failed
AssertionError: expected { …(24) } to match object { status: 'failed', …(1) }
-       "size": 0,
+       "size": undefined,
 Test Files  1 failed | 218 passed (219)
      Tests  1 failed | 2717 passed | 6 skipped (2724)
 Test Files  1 passed (1)
      Tests  3 passed (3)
 Test Files  219 passed (219)
      Tests  2718 passed | 6 skipped (2724)
~~~
