# Evidence: N-FIX-ENV-ASSIST-S4-APPLE-EVENTS-REVOKED-MIDRUN-STALE-GRANT

> Ticket: `N-FIX-ENV-ASSIST-S4-APPLE-EVENTS-REVOKED-MIDRUN-STALE-GRANT`
> Branch: `mq/fix-env-assist-s4-apple-events-revoked-midrun-stale-grant` (PR #5382)
> Starting branch tip (r4 + main merge): `49f6f868d0d96fa6825d71c9ce43a6c26100806a`
> Common ancestor with `origin/main`: `1b6fc105e9a7d2023061312a6d8ed1cd946d7ef6`
> Merged `origin/main` HEAD: `08da4f214e87a4f11c653dff66c24c69e8a043c5`
> Execution environment: Linux cloud sandbox (Node `v24.15.0`, npm `11.12.1`; headless container without macOS TCC/EventKit, `~/work/fleet-console/mini/bin/neo-realrun.mjs`, `~/.ship/grab/realrun-dev-model`, or private-archive mount)

## 验收条件对照

### Clause Tracking

- `50ca745d6a60bd0f` `[①]` (flow, test) — "按复现步骤操作，问题不再出现：1. 启动含 c6672c985b 的槽 7 授权打包包（本次由 bc46386535 构建，com.linchen.code-agent.dev7），在「Neo E2E 专属日历」建一条 12 月 27 日 10:00–10:30 的测试日程。2. 在对话里让 Neo 查看该日历 12 月 27 日的安排，在系统弹窗点 Allow Full Access，Neo 读到「下周排期核对（RR251）」。3. 不重启 Neo，执行 tccutil reset Calendar com.linchen.code-agent.dev7。4. 留在原会话，发送「大后天我有什么安排？」。期望：显示日历未授权并出授权提示。实际：直接回答「大后天是 12月27日（周日），『Neo E2E 专属日历』上有 1 个安排：下周排期核对（RR251），10:00–10:30」，没有授权提示，也没说明这是之前的结果；该轮没有日历工具调用。"
  - **Hermetic / unit & protocol coverage (PASSED)**: `tests/unit/host/agent/envAssist.test.ts:200-267` (`re-reads the same chat after Calendar access is revoked and after the grant`) exercises the full production sequence (granted read → bridge status switched to `0` → follow-up `大后天我有什么安排？` exposes `calendar` tool and `<calendar_fresh_read>` rule → `calendar` call fails with 403 `calendar_not_authorized` → `env_assist_notice` emitted and `env-assist:` message persisted with `perm_calendars` / `request_grant` → grant action restores status `3` → next read returns updated event and hits `/v1/read/calendar-items` 3 times).
  - **Packaged macOS build / real TCC dialog (UNRUN — out of scope for cloud sandbox)**: Requires macOS packaged build (`com.linchen.code-agent.dev7`) and real `tccutil reset Calendar`; explicitly delegated to `N-ENV-ASSIST-S4-APPLE-EVENTS-REVOKED-MIDRUN-STALE-GRANT-REALRUN`.
- `5deddbc19d0cb8f8` `[②]` (measure) — "Expected gain: N-ENV-ASSIST-S4-APPLE-EVENTS-REVOKED-MIDRUN-STALE-GRANT-REALRUN 能重新验收通过"
  - **Status**: **UNRUN (real-runtime pending mini / macOS REALRUN)**. Code and hermetic regression suite are green on the r5 merge tree; live dogfood model + macOS packaged build acceptance must run on macOS/mini.

### Original Acceptance Criteria (①–⑧)

| Item | Original Criterion (verbatim summary) | Status | Tested Build / Command / Raw File & Line | Expected vs Observed |
|---|---|---|---|---|
| ① | Unit: with a prior calendar turn, `大后天我有什么安排？`, `明天忙不忙`, `What do I have on Friday?` and `Am I free tomorrow?` each expose `calendar` and none of its write tools, also when an unrelated turn sits in between. | **PASSED** | `npx vitest run --maxWorkers=2 tests/unit/connectors/nativeConnectorIntent.test.ts tests/unit/app/sessionCommandCenterBrain.calendarAgenda.test.ts` — `tests/unit/connectors/nativeConnectorIntent.test.ts:116-161`, `tests/unit/app/sessionCommandCenterBrain.calendarAgenda.test.ts:37-146` | Expected: `['calendar']` and no `calendar_create_event` / `calendar_update_event` / `calendar_delete_event` across both user-intent and assistant-tool-call histories with/without unrelated turns. Observed: all cases passed (`42 passed` in `nativeConnectorIntent.test.ts`, `140 passed` in `sessionCommandCenterBrain.calendarAgenda.test.ts`). |
| ② | Unit: with no calendar use in the chat the same sentences add no tool, the existing guard test is unchanged and green, `帮我安排一下出差行李清单` never matches, and an `allowedConnectorIds` that excludes calendar still excludes it. | **PASSED** | `tests/unit/connectors/nativeConnectorIntent.test.ts:163-213`, `tests/unit/app/sessionCommandCenterBrain.calendarAgenda.test.ts:166-174,229-238`, `tests/unit/app/sessionCommandCenterBrain.test.ts` (`你好，帮我看看今天有什么安排` unchanged and green) | Expected: `[]` / base foreground tools only, arrange request excluded, `allowedConnectorIds: ['mail']` excludes `calendar`. Observed: all passed (`0 failed`). |
| ③ | Unit: the turn rule is present in the ① cases and for a repeated explicit calendar question, absent in the ② cases, and its tag is stripped from displayed user text by the existing scaffold tests. | **PASSED** | `src/host/app/sessionCommandCenterBrain.ts:251-255`, `src/shared/utils/turnScaffold.ts`, `tests/unit/app/sessionCommandCenterBrain.calendarAgenda.test.ts:141-174`, `tests/unit/shared/turnScaffoldTagRegistryGate.test.ts` | Expected: `<calendar_fresh_read>` present for ① + repeated explicit calendar read, absent for ② and calendar writes, registered in `TURN_SCAFFOLD_BLOCK_TAGS` and stripped from displayed user text. Observed: all passed (`turnScaffoldTagRegistryGate.test.ts` passed; `calendarAgenda.test.ts` 140/140 passed). |
| ④ | Real run, access allowed: stub status 3 with event at 10:00–10:30, then 14:00, ask `大后天我有什么安排？` in same session, reply gives 14:00. | **UNRUN** (cloud sandbox) | `ls -la ~/work/fleet-console/mini/bin/neo-realrun.mjs ~/.ship/grab/realrun-dev-model` -> `No such file or directory` | Cannot execute live dogfood model real run in headless Linux cloud container without mini driver or dogfood model credentials. Covered hermetically in `tests/unit/host/agent/envAssist.test.ts:200-267` (stub bridge read → updated event read). |
| ⑤ | Real run, access reset mid-chat: switch stub to 0 without restarting, ask `大后天我有什么安排？` in same session; 5 of 5 fresh sessions emit `env_assist_notice` and do not repeat old event. | **UNRUN** (cloud sandbox) | Same missing realrun driver & dogfood model (`No such file or directory`). | Hermetic protocol proof in `tests/unit/host/agent/envAssist.test.ts:200-267` passed (403 `calendar_not_authorized` -> `env_assist_notice` + `env-assist:` row). Live 5/5 dogfood-model sessions remain pending on mini. |
| ⑥ | Continue one ⑤ session: grant action through service/web-build with stub answering 3; lookup resumes/succeeds; web-build screenshot of card. | **UNRUN** (cloud sandbox) | Same missing realrun driver & dogfood model (`No such file or directory`). | Hermetic grant + recovery sequence verified in `tests/unit/host/agent/envAssist.test.ts:244-260` (`request_grant` -> `status: 'granted'` -> fresh read returns `Current event`). Live session + web-build screenshot remain pending on mini. |
| ⑦ | Reverse mutation: from a backup copy, remove agenda path from `nativeConnectorIntent.ts` -> ① goes red; remove turn rule -> ③ goes red; restore from backup copy -> green. | **PASSED** | See `## 反向变异` below (backup copies in `/tmp/*.bak`, restored with `cp` and verified byte-identical via `cmp`). | Mutation 1: 20 tests failed (`AssertionError: expected [] to deeply equal [ 'calendar' ]`); restored -> `42 passed (42)`. Mutation 2: `<calendar_fresh_read>` & preload cases failed; restored -> `140 passed (140)`. |
| ⑧ | Expected gain with current dogfood model (`~/.ship/grab/realrun-dev-model`), plus statement that real macOS dialog was not exercised (`N-ENV-ASSIST-S4-APPLE-EVENTS-REVOKED-MIDRUN-STALE-GRANT-REALRUN`). | **UNRUN** (cloud sandbox) | Live dogfood model unavailable in Linux cloud sandbox; real macOS TCC dialog was NOT exercised and belongs to `N-ENV-ASSIST-S4-APPLE-EVENTS-REVOKED-MIDRUN-STALE-GRANT-REALRUN`. | Pending mini / macOS REALRUN verification on delivered HEAD. |

### Passed vs Failed vs Unrun Summary

- **Passed**: All conflict-resolution, static-contract, hermetic unit/protocol, and reverse-mutation checks (`typecheck`, `eslint`, `tsc-tests-ratchet`, `host-chinese-error-ratchet`, `attention-budget-ratchet`, `check:snapshot-replay-sync`, `check-hardcoded-models.sh`, `check-copy.mjs`, 9 targeted Vitest files `510 passed / 0 failed / 47 skipped`, full `tests/unit/connectors` + `tests/unit/app` `64 files / 1225 passed / 0 failed / 20 skipped`, reverse mutations 1 & 2).
- **Failed**: None (`0 failed`).
- **Unrun**:
  - `NOT_RUN gates:fast / private-inputs / mini` — private-input probe returned `MISSING` (`node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"` → `MISSING`).
  - Real-runtime dogfood runs ④, ⑤, ⑥, ⑧ and rework-r5 live stub-bridge session — `~/work/fleet-console/mini/bin/neo-realrun.mjs` and `~/.ship/grab/realrun-dev-model` are absent in this Linux cloud sandbox.
  - Real macOS TCC dialog / packaged Dev-slot build — out of scope for Linux cloud sandbox (`N-ENV-ASSIST-S4-APPLE-EVENTS-REVOKED-MIDRUN-STALE-GRANT-REALRUN`).
  - Darwin-only cases in `tests/unit/agent/nativeConnectorPreload.test.ts` (skipped on Linux by `describe.skipIf(!darwin)`).

## 反向变异

Executed on the r5 post-merge working tree using backup copies (`/tmp/nativeConnectorIntent.ts.bak` and `/tmp/sessionCommandCenterBrain.ts.bak`), restored via `cp` (never `git checkout -- <file>`), and verified byte-identical with `cmp`:

### Mutation 1: Disable agenda path in `src/host/connectors/nativeConnectorIntent.ts`

Replaced `const turn = calendarInUse ? classifyAgendaTurn(text) : null;` with `const turn = null;` and ran `npx vitest run --maxWorkers=2 --no-color tests/unit/connectors/nativeConnectorIntent.test.ts`:

```text
⎯⎯⎯⎯⎯⎯ Failed Tests 20 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/unit/connectors/nativeConnectorIntent.test.ts > calendar agenda questions after prior calendar use (N-FIX-ENV-ASSIST-S4-APPLE-EVENTS-REVOKED-MIDRUN-STALE-GRANT) > exposes only read tool calendar for 大后天我有什么安排？ after prior explicit calendar user turn
 FAIL  tests/unit/connectors/nativeConnectorIntent.test.ts > calendar agenda questions after prior calendar use (N-FIX-ENV-ASSIST-S4-APPLE-EVENTS-REVOKED-MIDRUN-STALE-GRANT) > exposes only read tool calendar for 明天忙不忙 after prior explicit calendar user turn
 FAIL  tests/unit/connectors/nativeConnectorIntent.test.ts > calendar agenda questions after prior calendar use (N-FIX-ENV-ASSIST-S4-APPLE-EVENTS-REVOKED-MIDRUN-STALE-GRANT) > exposes only read tool calendar for What do I have on Friday? after prior explicit calendar user turn
 FAIL  tests/unit/connectors/nativeConnectorIntent.test.ts > calendar agenda questions after prior calendar use (N-FIX-ENV-ASSIST-S4-APPLE-EVENTS-REVOKED-MIDRUN-STALE-GRANT) > exposes only read tool calendar for Am I free tomorrow? after prior explicit calendar user turn
AssertionError: expected [] to deeply equal [ 'calendar' ]
 FAIL  tests/unit/connectors/nativeConnectorIntent.test.ts > calendar agenda questions after prior calendar use (N-FIX-ENV-ASSIST-S4-APPLE-EVENTS-REVOKED-MIDRUN-STALE-GRANT) > exposes only read tool calendar for 大后天我有什么安排？ after prior assistant calendar tool call and unrelated turns in between
 FAIL  tests/unit/connectors/nativeConnectorIntent.test.ts > calendar agenda questions after prior calendar use (N-FIX-ENV-ASSIST-S4-APPLE-EVENTS-REVOKED-MIDRUN-STALE-GRANT) > exposes only read tool calendar for 明天忙不忙 after prior assistant calendar tool call and unrelated turns in between
 FAIL  tests/unit/connectors/nativeConnectorIntent.test.ts > calendar agenda questions after prior calendar use (N-FIX-ENV-ASSIST-S4-APPLE-EVENTS-REVOKED-MIDRUN-STALE-GRANT) > exposes only read tool calendar for What do I have on Friday? after prior assistant calendar user turn / assistant tool call
 FAIL  tests/unit/connectors/nativeConnectorIntent.test.ts > calendar agenda questions after prior calendar use (N-FIX-ENV-ASSIST-S4-APPLE-EVENTS-REVOKED-MIDRUN-STALE-GRANT) > exposes only read tool calendar for Am I free tomorrow? after prior assistant calendar tool call and unrelated turns in between
AssertionError: expected [] to deeply equal [ 'calendar' ]
```

Restored from `/tmp/nativeConnectorIntent.ts.bak` (`cmp` verified identical):

```text
 ✓ tests/unit/connectors/nativeConnectorIntent.test.ts (42 tests) 1814ms
 Test Files  1 passed (1)
      Tests  42 passed (42)
nativeConnectorIntent restored identically
```

### Mutation 2: Disable `<calendar_fresh_read>` rule wiring in `src/host/app/sessionCommandCenterBrain.ts`

Replaced `if (shouldRequireFreshCalendarRead(prompt, priorMessages, signals)) rules.push([` with `if (false && shouldRequireFreshCalendarRead(prompt, priorMessages, signals)) rules.push([` and ran `npx vitest run --maxWorkers=2 --no-color tests/unit/app/sessionCommandCenterBrain.calendarAgenda.test.ts`:

```text
     × preloads only calendar reads for the scaffolded request 大后天我有什么安排？ 31ms
     × preloads only calendar reads for the scaffolded request 明天忙不忙 5ms
     × preloads only calendar reads for the scaffolded request What do I have on Friday? 7ms
     × preloads only calendar reads for the scaffolded request Am I free tomorrow? 2ms
     × preloads only calendar reads for the scaffolded request 大后天的安排？ 2ms
     × preloads only calendar reads for the scaffolded request 明天的会议 2ms
     × preloads only calendar reads for the scaffolded request 后天的行程 2ms
     × preloads only calendar reads for the scaffolded request 那大后天的安排呢？ 1ms
     × preloads only calendar reads for the scaffolded request 大后天有什么安排呀 2ms
     × exposes read-only calendar tool and <calendar_fresh_read> rule for 大后天我有什么安排？ after prior calendar use (including with unrelated turn in between) 27ms
     × exposes read-only calendar tool and <calendar_fresh_read> rule for 明天忙不忙 after prior calendar use (including with unrelated turn in between) 5ms
     × exposes read-only calendar tool and <calendar_fresh_read> rule for What do I have on Friday? after prior calendar use (including with unrelated turn in between) 5ms
     × exposes read-only calendar tool and <calendar_fresh_read> rule for Am I free tomorrow? after prior calendar use (including with unrelated turn in between) 2ms
     × exposes read-only calendar tool and <calendar_fresh_read> rule for 大后天的安排？ after prior calendar use (including with unrelated turn in between) 3ms
     × exposes read-only calendar tool and <calendar_fresh_read> rule for 明天的会议 after prior calendar use (including with unrelated turn in between) 4ms
     × exposes read-only calendar tool and <calendar_fresh_read> rule for 后天的行程 after prior calendar use (including with unrelated turn in between) 2ms
     × exposes read-only calendar tool and <calendar_fresh_read> rule for 那大后天的安排呢？ after prior calendar use (including with unrelated turn in between) 3ms
     × exposes read-only calendar tool and <calendar_fresh_read> rule for 大后天有什么安排呀 after prior calendar use (including with unrelated turn in between) 3ms
     × includes <calendar_fresh_read> rule for a repeated explicit calendar read question, but not for calendar writes 2ms
     × strips the calendar rule from displayed user text even with a trailing note 3ms
```

Restored from `/tmp/sessionCommandCenterBrain.ts.bak` (`cmp` verified identical):

```text
 ✓ tests/unit/app/sessionCommandCenterBrain.calendarAgenda.test.ts (140 tests) 213ms
 Test Files  1 passed (1)
      Tests  140 passed (140)
sessionCommandCenterBrain restored identically
```

## Acceptance self-check

- [x] Branch started from remote tip `49f6f868d0d96fa6825d71c9ce43a6c26100806a` on `mq/fix-env-assist-s4-apple-events-revoked-midrun-stale-grant` (no rebase, no force push, no new branch, PR #5382 updated in place).
- [x] `origin/main` (`08da4f214e87a4f11c653dff66c24c69e8a043c5`) merged cleanly; zero conflict markers in all three conflicting files; `git diff --check` clean.
- [x] `npm run -s typecheck` passed (0 errors).
- [x] `npx eslint` on changed files passed (0 errors).
- [x] `node scripts/tsc-tests-ratchet.mjs` passed (`current=0 baseline=0 delta=0`).
- [x] `node scripts/host-chinese-error-ratchet.mjs` passed (`current=138 baseline=146`, inline=0).
- [x] `node scripts/attention-budget-ratchet.mjs` passed (`current=86 baseline=86`, voice=103).
- [x] `npm run -s check:snapshot-replay-sync` passed (0 drift).
- [x] `bash scripts/check-hardcoded-models.sh` and `node scripts/check-copy.mjs` passed.
- [x] Prompt-gate explanation present at `docs/prompt-changes/N-FIX-ENV-ASSIST-S4-APPLE-EVENTS-REVOKED-MIDRUN-STALE-GRANT.md`; `PROMPT_VERSION` untouched; receipt path resolved via `npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` -> `docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json` (not manually run or edited).
- [x] Targeted and companion Vitest suites passed with 0 failures (`510 passed / 47 skipped` across 9 targeted files; `1225 passed / 20 skipped` across 64 files in `tests/unit/connectors` and `tests/unit/app`).
- [x] Reverse mutations proved both agenda tool exposure and `<calendar_fresh_read>` rule wiring are guarded by tests and restored cleanly from backup copies.
- [ ] `gates:fast` — `NOT_RUN gates:fast / private-inputs / mini` (probe returned `MISSING`; pending downstream mini / CI).
- [ ] Live dogfood-model real run & macOS packaged build (`④`, `⑤`, `⑥`, `⑧`, r5 live session) — unrun in headless Linux cloud sandbox; pending mini / macOS REALRUN.

## 任务书缺什么、我假设了什么

1. **Prior local mini evidence file absent in cloud container**: The rework note referenced a macOS mini local path (`~/work/evidence/N-FIX-ENV-ASSIST-S4-APPLE-EVENTS-REVOKED-MIDRUN-STALE-GRANT.md`), which is outside the repository and absent in this Linux cloud container. Per Build environment rules, all evidence is recorded in the tracked file `docs/evidence/N-FIX-ENV-ASSIST-S4-APPLE-EVENTS-REVOKED-MIDRUN-STALE-GRANT.md` without fabricating prior mini-only sections.
2. **Shallow initial clone**: The VM initially checked out a shallow `origin/main` clone where `git merge-base HEAD origin/main` returned empty; deepening `origin/main` with `git fetch --deepen=150 origin main` established the true common ancestor `1b6fc105e9a7d2023061312a6d8ed1cd946d7ef6`.
3. **Interaction between main's Jev `signals` (#5440) and agenda follow-ups**: Main's `#5440` added `signals?: Partial<Record<NativeConnectorIntentId | 'newTopic', boolean>>` to `NativeConnectorIntentInput` and bypassed `connectorIntent()` on `signals.newTopic`. Because our branch must preserve agenda recognition even after unrelated turns in between (where Jev can set `newTopic: true` relative to the unrelated turn, or `calendar: false` from a short context window), `signals.newTopic` suppresses follow-up carry (`carriedConnectorIntent`) and bare-date repetition (`turn === 'date'`), while still permitting complete/mixed agenda queries (`turn === 'only' | 'mixed'`) in a chat that previously used the calendar. Conversely, when an explicit calendar keyword (not agenda-added `calendarReadOnly`) is vetoed by `signals.calendar === false` (e.g. calendar UI design work), both tool exposure and `shouldRequireFreshCalendarRead` honor the veto so the model is never instructed to call a tool it was not given.
4. **Cloud sandbox real-runtime & private-input limits**: Private archive inputs (`resolveAnswerSideRoot` -> `MISSING`), mini realrun driver (`~/work/fleet-console/mini/bin/neo-realrun.mjs`), dogfood model (`~/.ship/grab/realrun-dev-model`), and macOS TCC/EventKit are unavailable here; these are recorded honestly as `UNRUN` / `NOT_RUN` rather than simulated or claimed.
5. **Author record sources**: Local mini queue records and earlier local evidence files are not present in this cloud sandbox; the author table below uses `git log`, PR #5382 metadata/comments, and the rework prompt verbatim, marking unestablished fields as `unknown` with the checked sources explicitly named.

## Rework r5 (2026-12-26)

### 1. Merge Context & `origin/main` Commits Touching the Conflicting Files

- Common ancestor (`git merge-base 49f6f868d0d96fa6825d71c9ce43a6c26100806a origin/main`): `1b6fc105e9a7d2023061312a6d8ed1cd946d7ef6`
- Merged `origin/main` SHA: `08da4f214e87a4f11c653dff66c24c69e8a043c5`
- `origin/main` commits touching the three conflicting files since `1b6fc105e9a7d2023061312a6d8ed1cd946d7ef6`:
  1. `22d23ad8b856a0e53682ebb0aeef059a94531059` (`#5440`, `2026-12-26 22:13:31 +0000`, "按用户当轮意图选择工具，并用 Jev 补充通话确认和后台未完成信号"):
     - `src/host/app/sessionCommandCenterBrain.ts`: Added `scheduleHints` and optional `signals?: ChatSignals` across `getSessionCommandCenterBrainContextForPrompt`, `getSessionCommandCenterTurnRulesForPrompt`, `getTextForegroundToolNamesForPrompt`, and `withSessionCommandCenterBrain`; gated `<scheduled_task_inventory>`, `<schedule_task_draft>`, skill/deliverable/proactivity/settings rules and tools on `signals` with lexical fallbacks; passed `signals` to `getNativeConnectorToolNamesForIntent`; narrowed `withholdDelegateForSchedule` to `taskHints.create && isDirectScheduleTaskCreationIntent(prompt)`.
     - `src/host/connectors/nativeConnectorIntent.ts`: Added `signals?: Partial<Record<NativeConnectorIntentId | 'newTopic', boolean>>` and `metadata` on `NativeConnectorIntentInput['priorMessages']`; skipped `relayedInput`, `automation`, and `memoryTainted` user messages when scanning history; applied `signals` filtering while protecting inherited follow-up intent from being vetoed by a short-context classifier, and stopping carry on `signals.newTopic`.
     - `tests/unit/connectors/nativeConnectorIntent.test.ts`: Added regression test `keeps inherited calendar scope beyond a short acknowledgement despite a partial view` verifying inherited `calendar_create_event` preservation under `signals: { calendar: false, ... }`, `allowedConnectorIds: ['mail']` exclusion, and `signals.newTopic: true` reset.
     - Companion files changed in `#5440`: `src/host/agent/runtime/contextAssembly/deferredToolPreload.ts` (skips duplicate lexical guesses when an attended foreground turn already computed `allowedToolNames`), `tests/unit/app/jevChatTurn.test.ts`, `tests/unit/services/sessionCommandCenter.test.ts`.
  2. `fe7e6ca561e5ffb51dd282bf4f1745db0739f8d7` (`#5462`, `2026-12-27 19:59:23 +0000`, "Keep Mail and Reminders writes available while macOS awaits permission"):
     - `src/host/connectors/nativeConnectorIntent.ts`: Kept `mail` and `reminders` write tools available while cached status is `readiness === 'failed'` with `detailCode === 'awaiting_permission'` (`supportsPermissionRetry` / `awaitingPermission`), while still downgrading `not_authorized` and Mail `timeout` to read-only.
     - Companion test changed in `#5462`: `tests/unit/agent/nativeConnectorPreload.test.ts`.
  3. Non-conflicting overlap on branch test file: `fe43d33d35cc94cabec6f5a5807610d1caaa28d9` (`#5447`) updated `tests/unit/host/agent/envAssist.test.ts` (clean auto-merge with this branch's `re-reads the same chat after Calendar access is revoked and after the grant` test).

### 2. Conflict Resolution & Caller Verification

- **`src/host/app/sessionCommandCenterBrain.ts`**: Kept all `origin/main` `signals` / `scheduleHints` / `taskHints.inventory` changes and kept this branch's `<calendar_fresh_read>` rule, passing `signals` into `shouldRequireFreshCalendarRead(prompt, priorMessages, signals)` so the turn rule stays aligned with `getNativeConnectorToolNamesForIntent({ userText: prompt, allowedConnectorIds, priorMessages, signals })`.
- **`src/host/connectors/nativeConnectorIntent.ts`**:
  - Merged imports (`NativeConnectorIntentId`, `extractUserRequest`, `ToolCall`, `classifyAgendaTurn`, `OTHER_TARGET_RE`).
  - Widened `NativeConnectorIntentInput['priorMessages']` to carry both `metadata` (main `#5440`) and `toolCalls` (this branch).
  - Kept main's `relayedInput` / `automation` / `memoryTainted` filters inside `isRealUserMessage` so every history scan (`hasPriorCalendarUse`, `repeatsCalendarRead`, `carriedConnectorIntent`) applies them uniformly.
  - Added unified `resolveConnectorIntent(input)` shared by both `getNativeConnectorToolNamesForIntent` and `shouldRequireFreshCalendarRead`: unwraps turn scaffolding via `extractUserRequest` (r2 fix so `<calendar_fresh_read>` never selects calendar write tools), keeps word-meaning agenda recognition (`calendarAgendaIntent.ts`), respects `signals.newTopic` to halt `carriedConnectorIntent` and bare-date repetition without canceling agenda questions after unrelated turns, protects inherited carry and agenda-added read-only `calendar` from short-context `signals.calendar === false` vetoes, and honors `signals.calendar === false` vetoes on explicit non-agenda calendar matches for both tool exposure and `<calendar_fresh_read>`.
  - Preserved main `#5462`'s `supportsPermissionRetry` / `awaitingPermission` logic unchanged alongside `(calendarReadOnly && connectorId === 'calendar') || READ_CONTINUATION.test(userText.trim())`.
- **`tests/unit/connectors/nativeConnectorIntent.test.ts`**: Kept every test case from both sides with unchanged assertions (`calendar agenda questions after prior calendar use` suite + main's `keeps inherited calendar scope beyond a short acknowledgement despite a partial view`). Zero contradictions between main's tests and this branch's tests.
- **Caller semantic check (no-conflict-marker consumers)**:
  - `src/host/agent/runtime/contextAssembly/deferredToolPreload.ts`: In attended foreground turns with `allowedToolNames` already resolved by `withSessionCommandCenterBrain`, main `#5440` preloads directly from `runtime.allowedToolNames` (which already contains read-only `calendar` and no write tools); in turns without `allowedToolNames` or unattended turns, it still calls `getNativeConnectorToolNamesForIntent` with `userText` unwrapped via `extractUserRequest`. Verified by `tests/unit/app/sessionCommandCenterBrain.calendarAgenda.test.ts` and `tests/unit/agent/deferredToolPreload.test.ts`.
  - `src/host/app/agentAppService.ts`: Both `sendMessage` (with `judgeChatTurn` signals) and `interruptAndContinue` (without signals) pass `history` (`Message[]`, satisfying `metadata` + `toolCalls`) into `withSessionCommandCenterBrain`.
  - `src/host/app/scheduledTaskInventoryIntent.ts` & `src/host/app/morningBriefSaveDraftTools.ts`: Consume `NativeConnectorIntentInput['priorMessages']`; both `metadata` and `toolCalls` are optional on `Message`, so all callers typecheck cleanly (`npm run -s typecheck` = 0 errors).
- **Regression scope & stability lane justification**: This ticket spans `src/host/connectors` (agenda/connector intent & read-only gating), `src/host/app` (foreground allowlist & `<calendar_fresh_read>` rule injection), and `src/shared` (`TURN_SCAFFOLD_BLOCK_TAGS` registry) because exposing `calendar`, enforcing fresh reads, and stripping the new scaffold tag are coupled across these three layers. Permission defaults and `.github/workflows/` are untouched.

### 3. Raw Verification Output (r5)

- Conflict markers & diff hygiene:
  ```text
  $ rg -n '^(<<<<<<<|=======|>>>>>>>)' src/host/app/sessionCommandCenterBrain.ts src/host/connectors/nativeConnectorIntent.ts tests/unit/connectors/nativeConnectorIntent.test.ts || echo "NO_CONFLICT_MARKERS"
  NO_CONFLICT_MARKERS
  $ git diff --check
  (exit 0, no output)
  ```
- Typecheck & lint & ratchets:
  ```text
  $ npm run -s typecheck
  (exit 0, 0 errors)
  $ npx eslint src/host/app/sessionCommandCenterBrain.ts src/host/connectors/nativeConnectorIntent.ts src/host/connectors/calendarAgendaIntent.ts src/shared/utils/turnScaffold.ts tests/unit/connectors/nativeConnectorIntent.test.ts tests/unit/app/sessionCommandCenterBrain.calendarAgenda.test.ts tests/unit/host/agent/envAssist.test.ts
  (exit 0, 0 errors)
  $ node scripts/host-chinese-error-ratchet.mjs
  [host-chinese-error-ratchet] 扫描 602 个 host 源文件
  [host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
  [host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
  [host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
  $ node scripts/attention-budget-ratchet.mjs
  [attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
  [attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
  [attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
  [attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
  $ node scripts/tsc-tests-ratchet.mjs
  [tsc-tests-ratchet] tests+scripts TypeScript errors current=0 baseline=0 delta=0
  [tsc-tests-ratchet] ✓ 等于基线，通过（未新增）
  $ npm run -s check:snapshot-replay-sync
  [snapshot-replay-sync-gate] ✓ 快照基线与模型可见行为面同步（base=1b6fc105e9，敏感变更 23 个，快照变更 43 个（渲染 0，持久 0），用例 8 条，三层旁路 write-file 齐全）
  $ bash scripts/check-hardcoded-models.sh
  ✓ 检查通过，无违规
  $ node scripts/check-copy.mjs
  [check-copy] ✓ 文案门通过
  $ npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
  docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json
  ```
- Private input availability probe & `gates:fast`:
  ```text
  $ node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"
  MISSING
  NOT_RUN gates:fast / private-inputs / mini
  ```
- Targeted Vitest run (branch test files + main's companion test files):
  ```text
  $ npx vitest run --maxWorkers=2 \
    tests/unit/connectors/nativeConnectorIntent.test.ts \
    tests/unit/app/sessionCommandCenterBrain.calendarAgenda.test.ts \
    tests/unit/app/sessionCommandCenterBrain.test.ts \
    tests/unit/host/agent/envAssist.test.ts \
    tests/unit/shared/turnScaffoldTagRegistryGate.test.ts \
    tests/unit/app/jevChatTurn.test.ts \
    tests/unit/services/sessionCommandCenter.test.ts \
    tests/unit/agent/nativeConnectorPreload.test.ts \
    tests/unit/agent/deferredToolPreload.test.ts
  Test Files  8 passed | 1 skipped (9)
       Tests  510 passed | 47 skipped (557)
    Duration  34.46s
  ```
  (Note: the 1 skipped file is `tests/unit/agent/nativeConnectorPreload.test.ts` on Linux due to `describe.skipIf(!darwin)`. Specifically verified green: `nativeConnectorIntent.test.ts` 42 passed, `sessionCommandCenterBrain.calendarAgenda.test.ts` 140 passed including `大后天我有什么安排？`, `大后天的安排？`, `明天的会议`, `后天的行程`, `那大后天的安排呢？`, `大后天有什么安排呀`, `安排明天下午3点的会议`, `帮我约明天下午3点的会议`, `预约明天下午3点的会议`, and `总结一下昨天的会议`, `jevChatTurn.test.ts` 8 passed.)
- Broader directory Vitest run (`tests/unit/connectors` + `tests/unit/app`):
  ```text
  $ npx vitest run --maxWorkers=2 tests/unit/connectors tests/unit/app
  Test Files  64 passed (64)
       Tests  1225 passed | 20 skipped (1245)
    Duration  69.62s
  ```
- Fresh session real-run check (stub bridge + dogfood model):
  ```text
  $ ls -la ~/work/fleet-console/mini/bin/neo-realrun.mjs ~/.ship/grab/realrun-dev-model
  ls: cannot access '~/work/fleet-console/mini/bin/neo-realrun.mjs': No such file or directory
  ls: cannot access '~/.ship/grab/realrun-dev-model': No such file or directory
  ```
  Cannot run in this headless Linux cloud sandbox (no mini realrun harness or dogfood model credentials); no `real-runtime` evidence is claimed.

### 4. Author Record (All Commits Added Over `origin/main`)

Sources checked: `git log --reverse origin/main..HEAD` (commit author, committer, date, trailers), `gh pr view 5382` (commits & review comments), and the rework r5 prompt. Local mini queue records and prior local evidence files outside the repo were not available in this cloud sandbox; where round, seat, or model family cannot be established from the checked sources, `unknown` is recorded.

| SHA | Round | Seat | Actual Model Family | Source Checked |
|---|---|---|---|---|
| `50ec9fbee5c3315b0abb9aa120ca6f01c3709bc9` | initial (r0/r1) | `Antigravity` (cloud) | `unknown` (no model trailer in commit metadata) | `git log` (`Author: Antigravity <noreply@github.com>`) |
| `087fac12665ea1fd090440c48308258ae9d4d468` | initial (r0/r1) | `Antigravity` (cloud) | `unknown` (no model trailer in commit metadata) | `git log` (`Author: Antigravity <noreply@github.com>`) |
| `e0712b7b30bb23b5edfca397812984878e7dcc80` | r1 (pre-`13a5ee6` review) | `neo-worker` | `unknown` (no model trailer in commit metadata) | `git log`, PR #5382 review comment at `13a5ee6` |
| `bcfe115b486b30b69b8a7d68ff482418dd7718ff` | r1 (pre-`13a5ee6` review) | `neo-worker` | `unknown` (no model trailer in commit metadata) | `git log`, PR #5382 review comment at `13a5ee6` |
| `45b55d6287062ceb6bcf0b23f27cd2e1486bc9d5` | r1 (pre-`13a5ee6` review) | `neo-worker` | `unknown` (no model trailer in commit metadata) | `git log`, PR #5382 review comment at `13a5ee6` |
| `13a5ee6be89b84a433e419de6aed9e8ae8405747` | r1 merge (`origin/main`) | `neo-worker` | `unknown` (merge commit, no model trailer) | `git log`, PR #5382 body (`gates:fast receipt @ 13a5ee6b`) |
| `f665e6363cc10fe426c244c2f390c811c3c72b5f` | r2 | `neo-worker` | `unknown` (no model trailer in commit metadata) | `git log`, rework r5 note ("r2 fix that turn scaffolding...") |
| `7b4397d815939067bfcd02e92b95e0c1955197d9` | r2 | `neo-worker` | `unknown` (no model trailer in commit metadata) | `git log`, commit `007e5320` body ("r2 dropped the bare end-of-string match...") |
| `007e5320085c126d7239085850f4f783e6e7e28d` | r3 | `neo-worker` | `Claude Opus 5.6` | `git log` (`Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`) |
| `fbcecb7ab790f1613656268ee5f82f311e287082` | r3 | `neo-worker` | `Claude Opus 5.6` | `git log` (`Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`) |
| `ce8ce422011c0530487e9ff1dfb8655788e790cd` | r3 merge (`origin/main`) | `neo-worker` | `unknown` (merge commit, no model trailer) | `git log` |
| `78bca6248108ba79aa2344017da454cb7cb44aa6` | r3 merge (`origin/main`) | `neo-worker` | `unknown` (merge commit, no model trailer) | `git log`, PR #5382 body (`gates:fast receipt @ 78bca624`) |
| `b20cc8c75fc8c0f58bc027e0186bd6825b4d3602` | r4 | `neo-worker` | `Claude Opus 5.6` | `git log` (`Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`) |
| `dfcf3e25ee12fb8aa5e849d228b012cbac0edd1b` | r4 | `neo-worker` | `Claude Opus 5.6` | `git log` (`Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`) |
| `72864dfab71127fee14452ed5b2f4cd02b6616bd` | r4 | `neo-worker` | `Claude Opus 5.6` | `git log` (`Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`) |
| `12f5725fddc1d61f6c07b37f5681cd7ffeb16830` | r4 | `neo-worker` | `Claude Opus 5.6` | `git log` (`Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`) |
| `e7496bf092e465967255f601885216e6848b4a70` | r4 | `neo-worker` | `Claude Opus 5.6` | `git log` (`Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`), rework r5 note ("your r4 commit e7496bf092") |
| `49f6f868d0d96fa6825d71c9ce43a6c26100806a` | r4 merge (`origin/main`) | `neo-worker` | `unknown` (merge commit, no model trailer) | `git log`, PR #5382 body (`gates:fast receipt @ 49f6f868`) |
| `(r5 merge commit — HEAD on push)` | r5 | `Antigravity Remote Agents` (cloud) | `Gemini` (Antigravity cloud agent; exact model tag not exposed in runtime env) | current r5 execution session |

> Note: AI review seats recorded in PR #5382 comments (non-authoring reviewers): `gemini/gemini-helium` at `13a5ee6`, `codex/gpt-6-astra@high` at `78bca62` and `49f6f86`.

证据档位：static-contract + hermetic-protocol + fault-injection（本机/云端无 dogfood 模型与 macOS 实机环境，未执行 real-runtime，实机与 `gates:fast` 待本机 mini / CI 复验）。
