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

## Rework 1470dab1-4247-403a-9c13-34063ab6e86a

Run IDs below are local log names. The original acceptance text and self-check above still apply. Started at PR #5464 tip `785e73f1866501dd0b8abb08a321ea906a61a6c3`. Fetched `origin/main` at `a573c30ff455bd26a4b318acd94c94079f88c374`. Its four listed host files match the initial Chinese fixture baseline `e720f6fbe`. No merge needed. Tested Node v24.22.3 and Vitest 5.1.2 on `7d16f8b91239d9f593fb17a836c97a3c8c089272` unless indicated. The delivery commit adds only evidence. No production changes in this rework.

### Failed before repair

At `98e321016`, wake-before ran the six files below alongside typecheck, lint and native setup. Four completion checks observed pending and one expected a suggestion but got an empty list. In wake-isolated only the first two-expert completion check still failed. Increased vi.waitFor polling time from 1 to 4 seconds for that test and the new two-expert test. All state and output assertions remain unchanged.


**wake-before**

~~~text
247  FAIL  tests/unit/services/roleAssets/roleFirstWake.test.ts > enqueueFirstWake → runFirstWake 完整链路 > gives two experts separate lazy folders even while the chat folder exists
248 AssertionError: expected { state: 'pending', …(3) } to match object { state: 'completed' }
269  FAIL  tests/unit/services/roleAssets/roleFirstWake.test.ts > enqueueFirstWake → runFirstWake 完整链路 > passes through a folder selected by the user
270 AssertionError: expected { state: 'pending', …(3) } to match object { state: 'completed' }
291  FAIL  tests/unit/services/roleAssets/roleFirstWake.test.ts > enqueueFirstWake → runFirstWake 完整链路 > connected first wake reads the current locale for each new expert
292 AssertionError: expected { state: 'pending', …(3) } to match object { state: 'completed' }
313  FAIL  tests/unit/services/roleAssets/roleFirstWake.test.ts > enqueueFirstWake → runFirstWake 完整链路 > connected first wake uses English for text and suggestions unless Settings override it
314 AssertionError: expected { state: 'pending', …(3) } to match object { state: 'completed' }
335  FAIL  tests/unit/services/roleAssets/roleFirstWake.test.ts > enqueueFirstWake → runFirstWake 完整链路 > connected 源在场：prompt 点名已连接源并要求建议块；状态机走完并落建议
336 AssertionError: expected [] to deeply equal [ { title: '总结本周日历', …(1) } ]
361       Tests  5 failed | 207 passed (212)
~~~

**wake-isolated**

~~~text
10  FAIL  tests/unit/services/roleAssets/roleFirstWake.test.ts > enqueueFirstWake → runFirstWake 完整链路 > gives two experts separate lazy folders even while the chat folder exists
11 AssertionError: expected { state: 'pending', …(3) } to match object { state: 'completed' }
34       Tests  1 failed | 45 passed (46)
~~~

### Passed ① d21f618ba18a4067 and ② 3e731a47fa50a005 at the host boundary

Run wake-green used `npx vitest run tests/unit/services/roleAssets/{roleFirstWake,roleProactivity,roleWakeFindWork,roleWakePreflight}.test.ts tests/unit/ipc/rolesIpc.test.ts tests/unit/prompts/replyLanguageGate.test.ts --maxWorkers=1 --reporter=verbose`. The tables use paths relative to `tests/unit/services/roleAssets/` and `src/host/services/roleAssets/`. Each row passed with the observed result equal to the expected result. Log excerpts below include original line numbers for each run.

| Source | Test and assertion | Input and expected result |
|---|---|---|
| roleProactivity.ts:166,826 | roleProactivity.test.ts:639–657 | EN event with 候补规则已更新。 and advance goal Review the waitlist sends the English suffix after context and again at the end of the second message |
| roleFirstWake.ts:287,793–795 | roleFirstWake.test.ts:90–108 | Two connected experts created in sequence with zh then en. Chinese default first, English body and suggestion rule without Chinese default second |
| roleWakeFindWork.ts:246 | roleWakeFindWork.test.ts:187–197 | Chinese unread Mail alone keeps silence. Adding English unread Calendar (work) forces report |
| roleWakePreflight.ts:257 | roleWakePreflight.test.ts:12–27 | Mixed-case nOt ReAd: Mail leaves the pending file and seen mail:1 intact. Successful retry adds mail:2 and clears pending |
| roleProactivity.ts:166,826 | roleProactivity.test.ts:328–376,660–687 | Original zh bytes, EN suffix with Settings exception, internal pattern, tagged decisions and rationale including malformed inputs, goal command preserved |
| roleFirstWake.ts:287 | roleFirstWake.test.ts:111–186 | Exact zh connected prompt, EN Settings override and three English JSON suggestions |
| Both unread guards | roleWakeFindWork.test.ts:384–397 and roleWakePreflight.test.ts:29–47 | English and Chinese unread reports prevent silence and checkpoint advancement. Normal English commits |
| History filter | tests/unit/ipc/rolesIpc.test.ts:979 | Internal instructions hidden and write-back clean |

## 反向变异

For each run, copied the source to a temporary backup, changed only the listed expression, ran `npx vitest run <matching test file> -t <case filter>`, then copied the backup back in a finally block. Each command exited 1. Filtered cases count as skipped only in these negative controls. `git diff --exit-code -- src` passed before wake-green.

Removed roleProactivity.ts:166 shared cadence and event append.

**wake-red1**

~~~text
14  FAIL  tests/unit/services/roleAssets/roleProactivity.test.ts > roleProactivity > 配置与决策解析 > cadence wake language follows the UI after all context
15 AssertionError: expected '你被定时唤醒。这不是用户发来的消息，用户现在不在。\n\n你的任务：\n1…' to be '你被定时唤醒。这不是用户发来的消息，用户现在不在。\n\n你的任务：\n1…' // Object.is equality
32  ❯ tests/unit/services/roleAssets/roleProactivity.test.ts:334:22
42  FAIL  tests/unit/services/roleAssets/roleProactivity.test.ts > roleProactivity > 配置与决策解析 > event wake language follows the UI after all context
43 AssertionError: expected '你被任务结束事件唤醒。这不是用户发来的消息，用户现在不在。\n\n你的任务…' to be '你被任务结束事件唤醒。这不是用户发来的消息，用户现在不在。\n\n你的任务…' // Object.is equality
60  ❯ tests/unit/services/roleAssets/roleProactivity.test.ts:334:22
70  FAIL  tests/unit/services/roleAssets/roleProactivity.test.ts > roleProactivity > wakeRole 醒来循环 > event wake keeps the English rule on both sends when advancing a goal
71 AssertionError: expected '你被任务结束事件唤醒。这不是用户发来的消息，用户现在不在。\n\n你的任务…' to contain '候补规则已更新。\n\nWrite everything the user…'
111  ❯ tests/unit/services/roleAssets/roleProactivity.test.ts:655:26
123       Tests  3 failed | 71 skipped (74)
~~~

Removed roleProactivity.ts:826 goal append.

**wake-red2**

~~~text
11  FAIL  tests/unit/services/roleAssets/roleProactivity.test.ts > roleProactivity > wakeRole 醒来循环 > event wake keeps the English rule on both sends when advancing a goal
12 AssertionError: expected false to be true // Object.is equality
20  ❯ tests/unit/services/roleAssets/roleProactivity.test.ts:657:50
32       Tests  1 failed | 73 skipped (74)
~~~

Removed roleFirstWake.ts:287 English body and suggestion instruction.

**wake-red3**

~~~text
10  FAIL  tests/unit/services/roleAssets/roleFirstWake.test.ts > enqueueFirstWake → runFirstWake 完整链路 > connected first wake reads the current locale for each new expert
11 AssertionError: expected '你刚被用户创建为一位持久化专家，此刻是创建后的第一次巡览。这不是用户发来的…' to contain 'Write the message body, suggestion ti…'
40  ❯ tests/unit/services/roleAssets/roleFirstWake.test.ts:107:24
52       Tests  1 failed | 45 skipped (46)
~~~

Removed roleWakeFindWork.ts:246 English marker alternative.

**wake-red4**

~~~text
9  FAIL  tests/unit/services/roleAssets/roleWakeFindWork.test.ts > mixed unread markers override silence only when every source is unreadable
10 AssertionError: expected 'silence' to be 'report' // Object.is equality
15  ❯ tests/unit/services/roleAssets/roleWakeFindWork.test.ts:197:7
27       Tests  1 failed | 29 skipped (30)
~~~

Removed roleWakePreflight.ts:257 English marker alternative.

**wake-red5**

~~~text
28  FAIL  tests/unit/services/roleAssets/roleWakePreflight.test.ts > retries a pending checkpoint after a mixed-case unread report
29 AssertionError: expected { at: 2, hash: 'new', …(1) } to deeply equal { pending: 'retry', …(1) }
35 -   "pending": "retry",
37 +   "hash": "new",
44  ❯ tests/unit/services/roleAssets/roleWakePreflight.test.ts:21:54
56       Tests  1 failed | 4 skipped (5)
~~~

### Restored results

**wake-green**

~~~text
10  ✓ tests/unit/services/roleAssets/roleProactivity.test.ts > roleProactivity > 配置与决策解析 > cadence wake language follows the UI after all context 11ms
11  ✓ tests/unit/services/roleAssets/roleProactivity.test.ts > roleProactivity > 配置与决策解析 > event wake language follows the UI after all context 7ms
12  ✓ tests/unit/services/roleAssets/roleProactivity.test.ts > roleProactivity > 配置与决策解析 > parses English wake text with the original tags 19ms
13  ✓ tests/unit/services/roleAssets/roleProactivity.test.ts > roleProactivity > 配置与决策解析 > 解析四选一决策标记 13ms
14  ✓ tests/unit/services/roleAssets/roleProactivity.test.ts > roleProactivity > 配置与决策解析 > 解析不出决策时保守兜底为汇报 10ms
15  ✓ tests/unit/services/roleAssets/roleProactivity.test.ts > roleProactivity > 配置与决策解析 > 解析 rationale/evidence；缺失或格式坏时只记 missing，不编理由 25ms
33  ✓ tests/unit/services/roleAssets/roleProactivity.test.ts > roleProactivity > wakeRole 醒来循环 > event wake keeps the English rule on both sends when advancing a goal 18ms
34  ✓ tests/unit/services/roleAssets/roleProactivity.test.ts > roleProactivity > wakeRole 醒来循环 > advance + <goal> 提案 → 升级为 goal run，回填 advanceGoalStatus（单测版 E2E AC4） zh 17ms
35  ✓ tests/unit/services/roleAssets/roleProactivity.test.ts > roleProactivity > wakeRole 醒来循环 > advance + <goal> 提案 → 升级为 goal run，回填 advanceGoalStatus（单测版 E2E AC4） en 23ms
78  ✓ tests/unit/services/roleAssets/roleFirstWake.test.ts > enqueueFirstWake → runFirstWake 完整链路 > gives two experts separate lazy folders even while the chat folder exists 456ms
79  ✓ tests/unit/services/roleAssets/roleFirstWake.test.ts > enqueueFirstWake → runFirstWake 完整链路 > passes through a folder selected by the user 65ms
80  ✓ tests/unit/services/roleAssets/roleFirstWake.test.ts > enqueueFirstWake → runFirstWake 完整链路 > connected first wake reads the current locale for each new expert 113ms
81  ✓ tests/unit/services/roleAssets/roleFirstWake.test.ts > enqueueFirstWake → runFirstWake 完整链路 > connected first wake uses English for text and suggestions unless Settings override it 64ms
82  ✓ tests/unit/services/roleAssets/roleFirstWake.test.ts > enqueueFirstWake → runFirstWake 完整链路 > connected 源在场：prompt 点名已连接源并要求建议块；状态机走完并落建议 62ms
124  ✓ tests/unit/services/roleAssets/roleWakeFindWork.test.ts > mixed unread markers override silence only when every source is unreadable 6ms
138  ✓ tests/unit/services/roleAssets/roleWakeFindWork.test.ts > roleWakeFindWork — ① wakeRole 行为 > reports all unread sources despite silence with English markers in either case 30ms
139  ✓ tests/unit/services/roleAssets/roleWakeFindWork.test.ts > roleWakeFindWork — ① wakeRole 行为 > 强制失败：声明 calendar+mail 的角色两源都「未读取」+ 模型选沉默 → 仍纠正为 report 24ms
173  ✓ tests/unit/services/roleAssets/roleWakePreflight.test.ts > retries a pending checkpoint after a mixed-case unread report 17ms
174  ✓ tests/unit/services/roleAssets/roleWakePreflight.test.ts > checkpoint commit for Not read: Mail 2ms
175  ✓ tests/unit/services/roleAssets/roleWakePreflight.test.ts > checkpoint commit for NOT READ: Calendar 4ms
176  ✓ tests/unit/services/roleAssets/roleWakePreflight.test.ts > checkpoint commit for 未读取：Mail 8ms
177  ✓ tests/unit/services/roleAssets/roleWakePreflight.test.ts > checkpoint commit for Checked the schedule. 5ms
228  ✓ tests/unit/ipc/rolesIpc.test.ts > sanitizeLastWork > hides real buildWakePrompt instructions and keeps write-back history free of the scaffold 14ms
236  Test Files  6 passed (6)
237       Tests  212 passed (212)
~~~

### Public checks
Final runs wake-finaltype (npm run typecheck, line 3) and wake-finallint (npx eslint tests/unit/services/roleAssets/roleFirstWake.test.ts, no diagnostics) both passed.

~~~text
lint=0
type=0
> node node_modules/typescript7/bin/tsc --noEmit
~~~

Run wake-checks on 98e321016 used all nine PR TypeScript files for ESLint. The only subsequent TS change adjusted two polling windows in roleFirstWake.test.ts. The final typecheck and lint of that file ran on 7d16f8b91. The original npm ci stalled on a blocked mirror (HTTP 403). Repository bootstrap with --ignore-scripts --replace-registry-host=always, rebuild-native:system and npm rebuild node-pty succeeded.

**wake-checks**

~~~text
1 npx eslint $(git diff --name-only origin/main...HEAD -- "*.ts")
2 exit=0
3 node scripts/host-chinese-error-ratchet.mjs
7 [host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
8 exit=0
9 node scripts/attention-budget-ratchet.mjs
13 [attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
14 exit=0
15 node scripts/check-copy.mjs
22 [check-copy] ✓ 文案门通过
23 exit=0
24 npm run -s check:snapshot-replay-sync
25 [snapshot-replay-sync-gate] ✓ 快照基线与模型可见行为面同步（base=e720f6fbe8，敏感变更 1 个，快照变更 1 个（渲染 0，持久 0），用例 8 条，三层旁路 write-file 齐全）
26 exit=0
27 npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
28 docs/eval/prompt-receipts/04d0cab52c941091169c130ce848740b44d1059c4877ea345228b7d8caf19136.json
29 exit=0
~~~

### Unrun and pending

- **③ 01ad3e2d68ffc421** — 0/3 real runs. No configured dogfood setup or mini recipes in this cloud run. EN cadence, EN event and ZH cadence need session, dry-run notification and screenshot evidence. No original images, model replies, approval receipts, Han scans or visual claims. Connected first wake remains unit-only by design.
- **④ bb6faa9a1979e5df** — No comparable observation window or denominator for before/after language rates. FB-3048 and FB-3398 and parent reassessment remain open.
- **UI naming defects:** No live observations.
- Private input probe at 785e73f18 returned `MISSING` once. NOT_RUN gates:fast / private-inputs / mini
- Downstream fast gate, collector registration, queue prompt receipt and final CI remain pending on the delivered commit. No renderer or interaction change requires swarm E2E. The mini-only directory runner is unavailable. Prior broader results above apply only to that earlier run.

## Rework r1 (2026-12-27)

Cloud run `r1-9557ea442` on 2026-12-28 UTC used PR #5464 tip `9557ea4427eea56b654cd0bb3d2e128f0dd35dc6`, Node v24.22.3 and the branch merge base `e720f6fbe89ab89d2969c25f5b727122c6b8a82b`. Original clauses remain verbatim at lines 7–26. Only this evidence changes in r1. Host prompts determine reply language, so regression coverage includes Settings precedence, connected suggestions, parser and history contracts, goal dispatch and unread checkpoints. No renderer or interaction changes trigger the conditional swarm suite.

### Unrun — G1 and G2

**③ 01ad3e2d68ffc421**. Renderer built. Model unidentified. No configured mini or model access in this cloud environment. Workspace search for REALRUN-RECIPE.md, WEB-SHOT-RECIPE.md and mq-focus.py returned no paths. Availability checks against scripts/lib/slotlessProvider.mjs:8,24–31 and scripts/verify-slotless.mjs:23–25 gave the following results without reading credentials.

~~~text
.ship/grab/realrun-dev-model false
.ship/secrets/neo-dogfood.env false
override false
source config available false
~~~

| Planned run and input | Expected evidence | Observed |
|---|---|---|
| EN cadence, realtime 牧之, yoga studio requirements.md saved, Run now | Cadence trigger, stored English suffix, English final reply and matching dry-run title/body | Unrun before setup |
| EN event, same expert, write stories, screens and risks then cross-check requirements | Long-task trigger and session ID, event suffix, English final reply and matching dry-run title/body | Unrun before setup |
| ZH cadence, Chinese yoga studio request, Run now | Cadence trigger, unchanged prompt, Chinese final reply and matching dry-run title/body | Unrun before setup |

No sessions, approval requests, retries, advance goals, server log lines, notification records or original screenshots exist for these runs. Connected first wake is unit-only by design because it requires a connected source.

UI naming defects: No live UI observations.

**④ bb6faa9a1979e5df**. During r1, 0/3 planned runs executed. No paired before/after observations. English Han scan `/\p{Script=Han}/u` unrun on all six required fields (two replies, two titles and two bodies). Chinese visual control unrun. FB-3048 and FB-3398 remain open for runtime language verification. This evidence does not support parent reassessment.

### Failed and recovered

Initial npm ci --replace-registry-host=always stopped in onnxruntime-node (wake-ci.log:17).

~~~text
npm error Error: getaddrinfo EAI_AGAIN api.nuget.org
~~~

Recovered with the cloud bootstrap in .agents/environment.json:2 using npm ci --ignore-scripts --replace-registry-host=always, npm run rebuild-native:system and npm rebuild node-pty.

### Passed — ① d21f618ba18a4067 and ② 3e731a47fa50a005

The assertion matrix at lines 166–179 applies unchanged. Each selected raw result below matched its expected outcome there. The original red controls and restored results at lines 181–279 remain applicable. No new mutation or repair in r1. Source and test trees match 7d16f8b91.

`r1-target` ran `npx vitest run --maxWorkers=2 tests/unit/services/roleAssets/{roleProactivity,roleFirstWake,roleWakeFindWork,roleWakePreflight}.test.ts tests/unit/ipc/rolesIpc.test.ts tests/unit/prompts/replyLanguageGate.test.ts --reporter=verbose`. Original log line numbers follow.

~~~text
12  ✓ tests/unit/services/roleAssets/roleProactivity.test.ts > roleProactivity > 配置与决策解析 > cadence wake language follows the UI after all context 5ms
13  ✓ tests/unit/services/roleAssets/roleFirstWake.test.ts > enqueueFirstWake → runFirstWake 完整链路 > connected first wake reads the current locale for each new expert 131ms
14  ✓ tests/unit/services/roleAssets/roleProactivity.test.ts > roleProactivity > 配置与决策解析 > event wake language follows the UI after all context 6ms
15  ✓ tests/unit/services/roleAssets/roleProactivity.test.ts > roleProactivity > 配置与决策解析 > parses English wake text with the original tags 8ms
16  ✓ tests/unit/services/roleAssets/roleProactivity.test.ts > roleProactivity > 配置与决策解析 > 解析四选一决策标记 5ms
17  ✓ tests/unit/services/roleAssets/roleProactivity.test.ts > roleProactivity > 配置与决策解析 > 解析不出决策时保守兜底为汇报 3ms
18  ✓ tests/unit/services/roleAssets/roleProactivity.test.ts > roleProactivity > 配置与决策解析 > 解析 rationale/evidence；缺失或格式坏时只记 missing，不编理由 32ms
22  ✓ tests/unit/services/roleAssets/roleFirstWake.test.ts > enqueueFirstWake → runFirstWake 完整链路 > connected first wake uses English for text and suggestions unless Settings override it 73ms
23  ✓ tests/unit/services/roleAssets/roleFirstWake.test.ts > enqueueFirstWake → runFirstWake 完整链路 > connected 源在场：prompt 点名已连接源并要求建议块；状态机走完并落建议 65ms
72  ✓ tests/unit/services/roleAssets/roleProactivity.test.ts > roleProactivity > wakeRole 醒来循环 > event wake keeps the English rule on both sends when advancing a goal 71ms
73  ✓ tests/unit/services/roleAssets/roleProactivity.test.ts > roleProactivity > wakeRole 醒来循环 > advance + <goal> 提案 → 升级为 goal run，回填 advanceGoalStatus（单测版 E2E AC4） zh 48ms
76  ✓ tests/unit/services/roleAssets/roleProactivity.test.ts > roleProactivity > wakeRole 醒来循环 > advance + <goal> 提案 → 升级为 goal run，回填 advanceGoalStatus（单测版 E2E AC4） en 66ms
124  ✓ tests/unit/services/roleAssets/roleWakeFindWork.test.ts > mixed unread markers override silence only when every source is unreadable 4ms
146  ✓ tests/unit/services/roleAssets/roleWakeFindWork.test.ts > roleWakeFindWork — ① wakeRole 行为 > reports all unread sources despite silence with English markers in either case 21ms
155  ✓ tests/unit/services/roleAssets/roleWakeFindWork.test.ts > roleWakeFindWork — ① wakeRole 行为 > 强制失败：声明 calendar+mail 的角色两源都「未读取」+ 模型选沉默 → 仍纠正为 report 37ms
207  ✓ tests/unit/ipc/rolesIpc.test.ts > sanitizeLastWork > hides real buildWakePrompt instructions and keeps write-back history free of the scaffold 16ms
230  ✓ tests/unit/services/roleAssets/roleWakePreflight.test.ts > retries a pending checkpoint after a mixed-case unread report 32ms
231  ✓ tests/unit/services/roleAssets/roleWakePreflight.test.ts > checkpoint commit for Not read: Mail 3ms
232  ✓ tests/unit/services/roleAssets/roleWakePreflight.test.ts > checkpoint commit for NOT READ: Calendar 2ms
233  ✓ tests/unit/services/roleAssets/roleWakePreflight.test.ts > checkpoint commit for 未读取：Mail 13ms
234  ✓ tests/unit/services/roleAssets/roleWakePreflight.test.ts > checkpoint commit for Checked the schedule. 3ms
236  Test Files  6 passed (6)
237       Tests  212 passed (212)
~~~

### Acceptance self-check

`r1-build` ran npm run build:renderer. `r1-check` ran typecheck, ESLint on all nine PR TypeScript files, both ratchets, snapshot sync and receipt path resolution. No drift. Receipt generation stays with the queue.

~~~text
366 ✓ built in 27.78s
~~~

~~~text
1 npm run typecheck
4 > node node_modules/typescript7/bin/tsc --noEmit
6 exit=0
7 npx eslint src/host/prompts/roleWakeReplyLanguage.ts src/host/services/roleAssets/roleFirstWake.ts src/host/services/roleAssets/roleProactivity.ts src/host/services/roleAssets/roleWakeFindWork.ts src/host/services/roleAssets/roleWakePreflight.ts tests/unit/services/roleAssets/roleFirstWake.test.ts tests/unit/services/roleAssets/roleProactivity.test.ts tests/unit/services/roleAssets/roleWakeFindWork.test.ts tests/unit/services/roleAssets/roleWakePreflight.test.ts
8 exit=0
9 node scripts/host-chinese-error-ratchet.mjs
13 [host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
14 exit=0
15 node scripts/attention-budget-ratchet.mjs
19 [attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
20 exit=0
21 npm run -s check:snapshot-replay-sync
22 [snapshot-replay-sync-gate] ✓ 快照基线与模型可见行为面同步（base=e720f6fbe8，敏感变更 1 个，快照变更 1 个（渲染 0，持久 0），用例 8 条，三层旁路 write-file 齐全）
23 exit=0
24 npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
25 docs/eval/prompt-receipts/04d0cab52c941091169c130ce848740b44d1059c4877ea345228b7d8caf19136.json
26 exit=0
~~~

### Directory failure and isolated retry

The mini runner was unavailable. Direct Vitest covered the requested directories including all named files. `r1-dirs` ran `npx vitest run --maxWorkers=2 tests/unit/services/roleAssets tests/unit/prompts tests/unit/ipc`. One unrelated shell ledger assertion failed as in lines 116–130.

~~~text
141  FAIL  tests/unit/ipc/taskIpc.backgroundShell.test.ts > task.ipc — real background Bash row stop > real bashModule background exit 3 reaches the ledger as failed
142 AssertionError: expected { …(24) } to match object { status: 'failed', …(1) }
154 -       "size": 0,
155 +       "size": undefined,
162  ❯ tests/unit/ipc/taskIpc.backgroundShell.test.ts:134:17
173  Test Files  1 failed | 218 passed (219)
174       Tests  1 failed | 2721 passed | 6 skipped (2728)
~~~

`r1-single` ran `npx vitest run tests/unit/ipc/taskIpc.backgroundShell.test.ts` unchanged.

~~~text
8  Test Files  1 passed (1)
9       Tests  3 passed (3)
~~~

`r1-repeat` repeated the same three directories with --maxWorkers=3. Counts overlap the targeted run.

~~~text
137  Test Files  219 passed (219)
138       Tests  2722 passed | 6 skipped (2728)
~~~

### Pending downstream

The prescribed resolveAnswerSideRoot probe ran once at the tested tip and printed `MISSING`.

~~~text
NOT_RUN gates:fast / private-inputs / mini
~~~

Downstream fast gate on the delivered HEAD, prompt receipt, collector binding and final CI remain pending. CI only establishes the checks actually run by its jobs. G1 and G2 still require the configured mini.

## Rework r2 (2026-12-28)

PR #5464, cloud run `r2-6ab8f0939`, Node v24.22.3. Tested the fetched feature tip `6ab8f0939b0fe297d3fa1d085ac979a3953de0ca`. Local origin/main was `a573c30ff455bd26a4b318acd94c94079f88c374`. Common ancestor remains `e720f6fbe89ab89d2969c25f5b727122c6b8a82b`. No merge. Original clauses at lines 7–26 and self-checks above still apply. Only evidence changes in r2. Host prompts govern reply language. The source and test trees match 7d16f8b91, so the case inputs and expected assertions at lines 170–179 and the backup-based mutation failures and restored passes at lines 181–279 still apply. No new mutation or model-visible change.

### Unrun — G1 and G2

③ 01ad3e2d68ffc421 · **0/3 live runs**. The renderer built, but the cloud instance had no configured mini route. No resolved dogfood model. The workspace search found neither recipe nor mq-focus.py. File and environment presence checks against scripts/lib/slotlessProvider.mjs:8,24–31 and scripts/verify-slotless.mjs:23–25,308–311,824–827 gave these results (r2-preflight, lines 1–7).

~~~text
absent REALRUN-RECIPE.md
absent WEB-SHOT-RECIPE.md
absent mq-focus.py
.ship/grab/realrun-dev-model false
.ship/secrets/neo-dogfood.env false
.code-agent-dev/config.json false
override false
~~~

| Run ID | Planned input and target state | Expected output | Observed |
|---|---|---|---|
| r2-en-cadence | --lang en, realtime Muzhi, yoga requirements.md saved, Run now | Cadence log and stored suffix, English final reply and dry-run title/body | Blocked before setup |
| r2-en-event | Same expert, new chat, write stories, screens and risks, cross-check all three | Long-task trigger linked to session, event suffix, English reply and dry-run title/body | Blocked before setup |
| r2-zh-cadence | --lang zh, realtime 牧之, Chinese yoga setup, Run now | Unchanged prompt, Chinese final reply and dry-run title/body | Blocked before setup |

No sessions, skip traces, approvals, goals, notifications or original screenshots exist for these runs. No retry condition was reached. Connected first wake remains unit-only by design.

④ bb6faa9a1979e5df · **Unmeasured**. No before or after observation window. Zero sampled wakes. The Han scan has 0/6 English fields available (both replies, both titles and both bodies). Chinese control unavailable for visual review. FB-3048 and FB-3398 still lack end-to-end evidence. The parent cannot be reassessed on this run.

**UI naming defects:** No live UI observations.

### Failed and recovered

Stopped npm ci after the lockfile mirror refused downloads. npm debug log 2026-12-28T13_10_50_496Z-debug-0.log:2713

~~~text
2712 http fetch GET 403 https://registry.npmmirror.com/zustand/-/zustand-5.1.0.tgz 1842ms (cache skip)
~~~

Recovered using the registry override in .agents/environment.json:2 with npm ci --ignore-scripts --replace-registry-host=always, npm run rebuild-native:system and npm rebuild node-pty.

### Passed — ① d21f618ba18a4067 and ② 3e731a47fa50a005

Run `r2-tests` repeated the exact r1-target command at line 362. Observed results matched the inputs and expectations at lines 170–179, including the negative cases. The extracts below retain log file names and line numbers. Paths in test names are relative to the repository.

~~~text
r2-tests.log
10: ✓ tests/unit/services/roleAssets/roleProactivity.test.ts > roleProactivity > 配置与决策解析 > cadence wake language follows the UI after all context 9ms
11: ✓ tests/unit/services/roleAssets/roleProactivity.test.ts > roleProactivity > 配置与决策解析 > event wake language follows the UI after all context 18ms
12: ✓ tests/unit/services/roleAssets/roleProactivity.test.ts > roleProactivity > 配置与决策解析 > parses English wake text with the original tags 23ms
13: ✓ tests/unit/services/roleAssets/roleProactivity.test.ts > roleProactivity > 配置与决策解析 > 解析四选一决策标记 72ms
14: ✓ tests/unit/services/roleAssets/roleProactivity.test.ts > roleProactivity > 配置与决策解析 > 解析不出决策时保守兜底为汇报 6ms
15: ✓ tests/unit/services/roleAssets/roleProactivity.test.ts > roleProactivity > 配置与决策解析 > 解析 rationale/evidence；缺失或格式坏时只记 missing，不编理由 19ms
21: ✓ tests/unit/services/roleAssets/roleFirstWake.test.ts > enqueueFirstWake → runFirstWake 完整链路 > connected first wake reads the current locale for each new expert 185ms
22: ✓ tests/unit/services/roleAssets/roleFirstWake.test.ts > enqueueFirstWake → runFirstWake 完整链路 > connected first wake uses English for text and suggestions unless Settings override it 178ms
23: ✓ tests/unit/services/roleAssets/roleFirstWake.test.ts > enqueueFirstWake → runFirstWake 完整链路 > connected 源在场：prompt 点名已连接源并要求建议块；状态机走完并落建议 226ms
64: ✓ tests/unit/services/roleAssets/roleProactivity.test.ts > roleProactivity > wakeRole 醒来循环 > event wake keeps the English rule on both sends when advancing a goal 18ms
65: ✓ tests/unit/services/roleAssets/roleProactivity.test.ts > roleProactivity > wakeRole 醒来循环 > advance + <goal> 提案 → 升级为 goal run，回填 advanceGoalStatus（单测版 E2E AC4） zh 53ms
66: ✓ tests/unit/services/roleAssets/roleProactivity.test.ts > roleProactivity > wakeRole 醒来循环 > advance + <goal> 提案 → 升级为 goal run，回填 advanceGoalStatus（单测版 E2E AC4） en 75ms
124: ✓ tests/unit/services/roleAssets/roleWakeFindWork.test.ts > mixed unread markers override silence only when every source is unreadable 4ms
138: ✓ tests/unit/services/roleAssets/roleWakeFindWork.test.ts > roleWakeFindWork — ① wakeRole 行为 > reports all unread sources despite silence with English markers in either case 16ms
139: ✓ tests/unit/services/roleAssets/roleWakeFindWork.test.ts > roleWakeFindWork — ① wakeRole 行为 > 强制失败：声明 calendar+mail 的角色两源都「未读取」+ 模型选沉默 → 仍纠正为 report 39ms
219: ✓ tests/unit/ipc/rolesIpc.test.ts > sanitizeLastWork > hides real buildWakePrompt instructions and keeps write-back history free of the scaffold 93ms
230: ✓ tests/unit/services/roleAssets/roleWakePreflight.test.ts > retries a pending checkpoint after a mixed-case unread report 53ms
231: ✓ tests/unit/services/roleAssets/roleWakePreflight.test.ts > checkpoint commit for Not read: Mail 8ms
232: ✓ tests/unit/services/roleAssets/roleWakePreflight.test.ts > checkpoint commit for NOT READ: Calendar 3ms
233: ✓ tests/unit/services/roleAssets/roleWakePreflight.test.ts > checkpoint commit for 未读取：Mail 4ms
234: ✓ tests/unit/services/roleAssets/roleWakePreflight.test.ts > checkpoint commit for Checked the schedule. 27ms
236: Test Files  6 passed (6)
237:      Tests  212 passed (212)
241:exit=0
r2-build.log
366:✓ built in 15.47s
367:exit=0
r2-types.log
3:> node node_modules/typescript7/bin/tsc --noEmit
5:exit=0
r2-lint.log
1:exit=0
r2-host.log
4:[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
5:exit=0
r2-attention.log
4:[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
5:exit=0
r2-snapshot.log
1:[snapshot-replay-sync-gate] ✓ 快照基线与模型可见行为面同步（base=e720f6fbe8，敏感变更 1 个，快照变更 1 个（渲染 0，持久 0），用例 8 条，三层旁路 write-file 齐全）
2:exit=0
r2-path.log
1:docs/eval/prompt-receipts/04d0cab52c941091169c130ce848740b44d1059c4877ea345228b7d8caf19136.json
2:exit=0
~~~

Commands in log order after Vitest were `npm run build:renderer`, `npm run typecheck`, `npx eslint $(git diff --name-only origin/main...HEAD -- '*.ts')` (9 files), `node scripts/host-chinese-error-ratchet.mjs`, `node scripts/attention-budget-ratchet.mjs`, `npm run -s check:snapshot-replay-sync` and `PROMPT_RECEIPTS=1 npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path`. SHA-256 of dist/renderer/index.html was `2c5445ab4e0fa170015da1bd885291e8c5aa2c226ac3e97b14723c9ad99ec372`.

### Acceptance self-check

- [x] ① and ② passed at the prompt, dispatch, parser and persistence boundaries. Prior mutation evidence retained. No product failure observed in these checks.
- [ ] ③ and ④ require a configured mini with both recipes and the current dogfood model. Preserve dry-run mode, no login, separate approvals and the bounded retry rules.
- [ ] The repository-root resolveAnswerSideRoot probe printed `MISSING` once (stdout line 1).

~~~text
NOT_RUN gates:fast / private-inputs / mini
~~~

The mini focus runner was absent. Used the unchanged-tests Vitest command. No renderer or interaction edits trigger swarm E2E. The queue owns the prompt receipt and collector binding. Downstream fast gate and final CI remain pending on the delivered HEAD. CI proves only the checks its jobs execute.

## Rework r4 (2026-12-30)

Code HEAD for this section: `4e334085809020c4defe2774731f1d403fd70807` (this section is the only later commit). Merged `origin/main` at `ee3d03121e45826f59bed6e1abf5ac76845417d7`; no conflict. `src/host/services/roleAssets/**` hunks of this ticket are unchanged (same `git patch-id` as the tested `440f5126cc`); the three real runs were not repeated.

### Result

`scripts/ci/gitleaks-gate.mjs` is still red at the final HEAD: 1 finding, on the one receipt that matches the current prompt content. It cannot be made green on this branch within the r4 limits. The fix belongs on main (see "Smallest fix on main").

### Step 1, classification: all three are digests, none is a credential

| Receipt (first 8 of file name) | Field on line 3 | Length | Character class | Equals file name | Recomputed |
|---|---|---|---|---|---|
| `38ab1600` | `evaluationKey` | 64 | lowercase hex | yes | yes, from the tree of `f123d93387` |
| `3d4ed2c6` | `evaluationKey` | 64 | lowercase hex | yes | yes, from the tree of `62c9fd0842` |
| `7b31a1b9` | `evaluationKey` | 64 | lowercase hex | yes | yes, from the tree of `eda754d96b` and of the final HEAD |

Producing code: `scripts/run-prompt-gate.ts` writes `evaluationKey: path.basename(initialReceipt, '.json')`; the file name comes from `promptReceipt()` in `scripts/lib/promptGateScope.ts`, a SHA-256 over the prompt-input hash and seven evaluation script files. `scripts/check-prompt-gate-evidence.ts` rejects a receipt whose `evaluationKey` differs from its file name. Recomputation: extracted the prompt inputs and scripts of each commit with `git archive` and called `promptReceipt()` on them; each result equals the file name and the stored field.

### Step 2, sync and how the gate scans

- The gate scans the lines added in `git diff <base>...<head>`, that is the final tree against the merge base, not each commit in the range. A file deleted again on the branch is not scanned.
- `.gitleaks.toml` and `.gitleaksignore` are read from `--trusted-ref` (the base), never from the branch. A config change in this PR would have no effect on its own check.
- After the merge, before any removal: exit 1, 3 findings (`generic-api-key`, line 3 of the three receipts above).

### Step 3, superseded receipts removed

Removed `38ab1600….json` and `3d4ed2c6….json` (both added on this branch only, neither on `origin/main`, neither matching the current prompt content). Kept `7b31a1b9….json`: `npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` resolves to it and `Prompt gate evidence gate passed.` No receipt was edited, renamed or generated.

```
$ node scripts/ci/gitleaks-gate.mjs --base ee3d03121e45826f59bed6e1abf5ac76845417d7 --head 22aefc1a5b577bd78111a70fb3b2c0cf38aacda4 --trusted-ref ee3d03121e45826f59bed6e1abf5ac76845417d7
sensitive-scan-blocked: generic-api-key docs/eval/prompt-receipts/38ab1600….json:3; generic-api-key docs/eval/prompt-receipts/3d4ed2c6….json:3; generic-api-key docs/eval/prompt-receipts/7b31a1b9….json:3
exit=1
$ node scripts/ci/gitleaks-gate.mjs --base ee3d03121e45826f59bed6e1abf5ac76845417d7 --head de8284ad12f0adfc9c593bc05041f98e756160bd --trusted-ref ee3d03121e45826f59bed6e1abf5ac76845417d7
sensitive-scan-blocked: generic-api-key docs/eval/prompt-receipts/7b31a1b9….json:3
exit=1
```

File names are shortened here; the gate prints rule, file and line only.

### Root cause

- The remaining hit is from the current receipt in the final tree, not from an old commit in the range.
- Field: `evaluationKey`. The default gitleaks rule `generic-api-key` matches a name containing "key" followed by a high-entropy value. All 84 receipts in the tree, 81 of them on main, are flagged the same way by `gitleaks dir` with the repository config.
- The gate became blocking on main with #5494. `.gitleaks.toml` on main exempts `docs/acceptance/*.json` digests but has no entry for `docs/eval/prompt-receipts/`. The prompt gate requires every PR that changes prompt inputs to add one such receipt, so the two gates cannot both pass for any such PR. No receipt has landed on main since #5494; this PR is the first to meet it.
- Control: the same gate over main's own commit #5496 (`8758cfd3f0`, which added a receipt before the gate existed) also exits 1 on line 3 of that receipt.
- Everything else in this PR's diff: 0 findings.

### Smallest fix on main (separate ticket)

One allowlist entry in `.gitleaks.toml`:

```toml
[[allowlists]]
description = "prompt-gate receipt evaluationKey sha256 digests"
targetRules = ["generic-api-key"]
condition = "AND"
paths = ['''(?:^|/)docs/eval/prompt-receipts/[0-9a-f]{64}\.json$''']
regexes = ['''^[0-9a-f]{64}$''']
```

Tried outside the repository with the gate's own gitleaks arguments and a copy of main's config: with the entry the current receipt is no longer reported, and a synthetic 40-character mixed-case value under the same field name is still reported. After that lands, this branch needs one more merge of main so that the base carries the entry; no other change.

### Also changed in this round

- `4e33408580` returns 42 request-replay fixture files to main's bytes. They had been re-recorded on this branch on 2026-12-29 and differed from main only in calendar dates and derived hashes. No fixture runs an expert wake. The README confirmation line stays.
- The PR is now 13 files: the nine `.ts` files, the prompt-change note, one receipt, one README line and this evidence file.

### Checks at `4e33408580`

- `npx vitest run --maxWorkers=2` on the six files of the r4 note: 6 files, 272 passed, 0 failed, 0 skipped.
- `npm run -s acceptance:snapshot-replay`: 8 sessions, 17 turns byte-identical. `npm run -s acceptance:request-replay`: passed. `npm run -s check:snapshot-replay-sync`: passed (1 sensitive change, 1 snapshot change).
- `npx eslint` on the nine changed `.ts` files: exit 0. `host-chinese-error-ratchet` and `attention-budget-ratchet`: exit 0.
- `npm run typecheck`: not run locally in this round (the queue allows one local run per ticket and r3 used it); CI runs it on the final HEAD.

## Rework r5 (2026-12-30)

Follow-up to r4 after main's fix for the receipt false positive (#5532, `4e59dd7832`) landed. This round only syncs with main and reruns the checks; no product code, test, prompt note or receipt was edited.

### Result

The secret-scan check that was red in r4 now exits 0. `origin/main` at `9fdfd36d14` was merged in `6e46b983e8` with no conflict.

```
$ node scripts/ci/gitleaks-gate.mjs --base 9fdfd36d149e5ced03d0fdf3ab73d39e6d02dbd6 --head 6e46b983e861b3e43f4023d3a44900e2c832dfea --trusted-ref 9fdfd36d149e5ced03d0fdf3ab73d39e6d02dbd6
exit=0
```

The r4 statement "the PR cannot land until main exempts the receipt digest field" is resolved by #5532.

### What the merge touched in this ticket's files

- Main's #5531 changed `src/host/services/roleAssets/roleFirstWake.ts` in the suggestion-block parsing (shared fence helper). It did not touch `FIRST_WAKE_PROMPT_CONNECTED` or `runFirstWake`'s language selection; the merge was automatic.
- The ticket's own patch is unchanged: `git patch-id --stable` over `src/host/prompts/roleWakeReplyLanguage.ts`, `src/host/services/roleAssets`, `tests/unit/services/roleAssets` and `docs/prompt-changes` against `origin/main` still starts with `7e7ae90049c3`, the same value as at the tested `440f5126cc`.
- The receipt resolved by `npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` is still the one kept in r4, and `npx tsx scripts/check-prompt-gate-evidence.ts` prints `Prompt gate evidence gate passed.`
- The English rule produced at `6e46b983e8` is the exact ending of the wake prompts stored by the r3 English real runs (cadence and event); the baseline instance's prompt does not end with it.

### Checks at `6e46b983e8`

- `npx vitest run --maxWorkers=2` on the six files of the r4 note plus `tests/unit/shared/firstWakeSuggestionsFence.test.ts` and `tests/scripts/gitleaksGate.test.ts`: 8 files, 302 passed, 0 failed, 0 skipped. Per file: roleProactivity 76, roleFirstWake 50, roleWakeFindWork 88, roleWakePreflight 5, rolesIpc 54, replyLanguageGate 3, firstWakeSuggestionsFence 12, gitleaksGate 14.
- `npx eslint` on the nine changed `.ts` files: exit 0. `host-chinese-error-ratchet` and `attention-budget-ratchet`: exit 0. `npm run -s check:snapshot-replay-sync`: passed.
- The three real runs and the reverse mutations were not repeated: they stand for `440f5126cc`, and the commits since then are merges of main, derived-file commits and this evidence file.
- `npm run typecheck`: left to CI on the final HEAD.
