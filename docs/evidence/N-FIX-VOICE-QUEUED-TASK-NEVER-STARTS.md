# N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS

Baseline `origin/main` a14e79c39f262bbb8b60fb77bfc3f436e6c6039b. Linux x64, Node v24.22.3. Unless otherwise specified, all clause references below use tested build 668e8378232fedf2922ce7a33eab08dbce0693fe, including the tests. R removes one line from that build. G restores it. S runs the focused suites. L covers public static checks. B builds the renderer. Raw excerpts below retain original run-local line numbers where indicated. C = src/host/services/voice/voiceAgentCoordinator.ts, T = tests/unit/voiceMultiSlotCoordinator.test.ts, P = src/host/services/commandCenter/sessionTaskSlotLedger.ts.

## 验收条件对照

> 1. At VoiceTaskSlotLedger creation in voiceAgentCoordinator.ts connect onCapacityAvailable following sessionCommandCenter.ts. When global capacity returns, send each still-pending, nonterminal admitted item through launchAdmittedRun. Trace IDs and show the callback uses the existing reservation.

**03a598315264d9e5 [①] runtime** — “src/host/services/voice/voiceAgentCoordinator.ts 第 108 行附近创建 VoiceTaskSlotLedger 时接上 onCapacityAvailable（参照 sessionCommandCenter.ts 第 540 行的做法），全局池有空位后，对仍未终结的排队工作项调用 launchAdmittedRun”

S/G pass at coordinator boundary. Entry C106–110 (following src/host/services/commandCenter/sessionCommandCenter.ts:543) and C740. With job-0 released, P85,129–130,255,271 drain and acquire before notifying. C956 stores the original request. C343–350 checks the captured binding and queued ID, then uses C866–911 directly. Local settlement C276,338 uses the same helper. Expected and observed in T259–293: one acquire for the queued ID, one manager call with that ID and voiceDispatch.workItemId, job-1/2/3 still running. No second admission. See S and G raw output below.

> 2. Add a regression named “external session release starts queued voice work once”. Four different other session ledgers each admit one job in the shared pool. No local work. Answer 排队 / Queue for the report, observe queued and zero starts, then settle exactly one external job as cancelled or completed. Parameterize both outcomes. Assert running on the same ID, one manager invocation with the original session and prompt, three holders plus that job, never over four. Repeated settlement must not start it again. No manual wake, local settlement, timeout advancement or injected running event. It must fail without the fix.

**fccd50b296a3044e [②] test** — “新增回归测试：全局 4 个槽被其他会话账本占满，语音任务选「排队」，其中一个其他会话的任务结束或取消后，该语音工作项由 queued 变为 running 且只启动一次；去掉修复后该测试失败”

T215–246,259–280. S and G passed both cases. Cancelled uses 排队, completed uses Queue. Expected and observed 4 → 3 → 4 occupied, queued/zero starts → running/one start with session-1 and “Write the weekly report”. Repeating settlement and flushing the event loop left one invocation. R failed both at T268 after the three-holder checks. See raw R/G under 反向变异.

> 3. Independently verify 暂不创建 / Not now creates nothing, targeted cancel_task while queued prevents later startup, and a local voice completion still starts its successor exactly once after global wakeups flush. Check one opening with two waiters, no stale launch after forced disposal, and capacity reuse on setup failure. Keep the existing recovery cases green.

**c2ea6d5e28bc5449 [③] runtime** — “相邻场景不受影响：选「暂不创建」不派单；排队中被用户取消的工作项在槽位释放后不启动；本语音会话自己的任务结束时照常接续且不重复启动”

S passed via C106,740. Expected and observed per T case and S raw lines below.

- T441–462 decline with 0/1 local jobs and timeout with 0 created and stopped nothing. T310 targeted 周报 cancellation stayed cancelled and left three holders after release.
- T464–489 local completion started the successor once after flush. T321 one opening ran only the first waiter. T338 manager lookup failure settled failed, freed capacity and allowed the next task.
- T295 late choice left capacity free. T352 manager and payload disposal each left zero listeners, observers, permission holds and launches. C166–192 uses the loaded manager synchronously. C873,878 check binding and queued status after async work. T601 timeout recovery failed the expired task and ran its successor.

> 4. With the call active after item 2, feed a task-ID-specific assistant conclusion through the registered observer, then task_completed twice. Assert one attributed narration with that conclusion and one chat projection, never the queue acknowledgement. Test endVoiceDispatch while queued separately. The explicitly queued ordinary task survives and starts once after release if no new call replaces it. Expect terminal projection and one post-call notification, no speech or replacement launch. Preserve the evidence check. Item 5 must demonstrate the active-call chat result beyond mocks.

**e24937bae1e1c8c9 [④] test** — “通话仍在时排队任务启动后结果能在通话或聊天里回报；排队期间挂断的处理沿用现有产品约定，并有测试写明该行为”

S/G pass for active calls. T248–293 emitted assistant message answer for the admitted ID then duplicate completion. Expected and observed one attributed done narration and one projector call with “已通过 18 项，还剩 6 项。” and zero notifications. T76–81 stubs the storage read with a fresh changed file, leaving resolveVoiceWorkOutcome real. S passed T372–391 via C198 hangup, one original start, one projection and notification, zero speech, listener cleanup. tests/unit/voiceReplaceCurrent.test.ts:259 checks pending replacement suppression. Actual rendered chat remains pending in item 5.

> 5. Expected gain: The caller who chose Queue gets the report when capacity returns without asking again — proven by the isolated bilingual Web runs below through voiceAgentCoordinator.ts launchAdmittedRun, with the real dogfood executor and a controlled realtime peer.
>    Set workspace to the directory printed by start. Read `cat ~/work/fleet-console/mini/fixtures/realrun/README.md` and stage `cp ~/work/fleet-console/mini/fixtures/realrun/项目周报.md "$workspace/"`. Use only this copy. Original utterance ZH「帮我整理本周周报」 / EN “Help me prepare this week's report.” Give the voice tool the explicit execution prompt ZH「从项目周报.md 提炼本周进展、待测数量和灰度前提，写入 summary.md 并在聊天里汇报这三点。」 / EN “Extract this week's progress, remaining test count and rollout prerequisites from 项目周报.md, write summary.md and report the three points in chat.”
>    On 任务已满 / Background tasks full select 排队 / Queue then 提交回答 / Submit answer. Prove queued before freeing one holder. While the socket is still live, require queued → running → terminal work.upsert, exactly one “voice work dispatched” log, matching voiceDispatch.workItemId and voiceWorkSettled.workItemId, plus the actual visible chat answer and new summary.md. Check 18 of 24 passed, six remaining, finish testing and confirm rollback guidance before rollout. Quote timestamped raw frames, holder transitions, DB messages, file content and screenshots. A DB stamp, status alone or missing capture fails.

**070d7d187c75ecd1 [⑤] measure** — “Expected gain: 语音里选了排队的任务会在有空位时真正开始并回报结果，不再无声卡住”

Unrun Web ZH/EN, 0/2 executed. No runtime gain claimed. Comparable protocol measurement only, T259–293, R/G below. From release through the default vi.waitFor window (1 s), 0/2 starts without registration versus 2/2 exactly once restored. After injecting a conclusion and duplicate completion, 2/2 restored cases projected and narrated once. R never reached completion. No extrapolation to realrun272 or user latency.

> 6. Back up the edited coordinator outside the repo. Remove just the new registration, rerun `npx vitest run --maxWorkers=2 tests/unit/voiceMultiSlotCoordinator.test.ts -t "external session release starts queued voice work once"`, and require a missing start after confirmed external release. Paste raw red lines under ## 反向变异 and cite them here and in item 2. Restore from the backup without checkout and rerun to green.

R/G passed as a negative control. See R/G below and T259–280.

## 反向变异

Fault-injection R and G, 2026-12-29 UTC, same T and command in both runs. Copied C to /tmp/v-coordinator2.backup, deleted only C109, then restored with cp and verified byte equality with cmp before G. No checkout. /tmp/v-mut2:9 and /tmp/v-red2:9–10,14–23,28–31, /tmp/v-green2:5–8 follow.

```sh
npx vitest run --maxWorkers=2 tests/unit/voiceMultiSlotCoordinator.test.ts -t "external session release starts queued voice work once"
```

```text
-    onCapacityAvailable: (slots) => launchQueuedSlots(state, slots),
     × external session release starts queued voice work once (cancelled) 1017ms
     × external session release starts queued voice work once (completed) 1025ms
 FAIL  tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > external session release starts queued voice work once (cancelled)
 FAIL  tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > external session release starts queued voice work once (completed)
AssertionError: expected "vi.fn()" to be called once, but got 0 times
 ❯ tests/unit/voiceMultiSlotCoordinator.test.ts:268:66
    266|       expect(pool.runningCount()).toBe(3);
    267|       expect(holders[0].running()).toEqual([]);
    268|       await vi.waitFor(() => expect(runtime.startBackgroundTask).toHav…
       |                                                                  ^
    269|       holders[0].settle('job-0', outcome);
    270|       await flush();
 Test Files  1 failed (1)
      Tests  2 failed | 27 skipped (29)
   Start at  15:26:31
   Duration  5.37s (tests 40%, import 30%, transform 29%)
 Test Files  1 passed (1)
      Tests  2 passed | 27 skipped (29)
   Start at  15:26:37
   Duration  3.36s (import 53%, transform 39%, tests 7%, setup 1%)
```

## Local public checks

### Passed

L, exit codes appended by shell. Raw /tmp/v-type2:2–5, /tmp/v-static2:1–13.

```sh
npm run typecheck
npx eslint src/host/services/voice/voiceAgentCoordinator.ts tests/unit/voiceMultiSlotCoordinator.test.ts
node scripts/host-chinese-error-ratchet.mjs
node scripts/attention-budget-ratchet.mjs
npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
```

```text

> code-agent@0.35.0 typecheck
> node node_modules/typescript7/bin/tsc --noEmit

type=0
eslint=0
[host-chinese-error-ratchet] 扫描 602 个 host 源文件
[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
[host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
host=0
[attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
attention=0
docs/eval/prompt-receipts/85e5648e8ad8f0449e06f19ad3756eb00c366e37cd54d89530427b1acf3c33f2.json
receipt=0
```

S, hermetic-protocol, Linux settings from AGENTS.md §8.

```sh
CI=true CODE_AGENT_KEYCHAIN_DISABLED=1 CODE_AGENT_SKIP_CLOUD_SESSION_LIST=1 OS_SANDBOX_ENABLED=false npx vitest run --maxWorkers=2 tests/unit/services/voice tests/unit/services/commandCenter tests/unit/voiceMultiSlotCoordinator.test.ts tests/unit/services/commandCenter/crossSessionCapacity.test.ts tests/unit/voiceTaskSlotLedger.test.ts tests/unit/voiceDirectedSteerCancel.test.ts tests/unit/voiceSpeakerProtocol.test.ts tests/unit/voiceWorkEvidenceGate.test.ts tests/unit/voiceTaskResultProjector.test.ts tests/unit/voiceReplaceCurrent.test.ts tests/unit/voiceEarlyFirstStep.test.ts --reporter=verbose
```

Raw /tmp/v-final lines. 29 coordinator cases, 561 total passed, 0 failed, 0 skipped. The negative evidence case at tests/unit/voiceWorkEvidenceGate.test.ts:205 confirms absent evidence yields unverified.

```text
171: ✓ tests/unit/services/commandCenter/terminalResultProjection.artifacts.test.ts > projectTerminalResult carries background-run file artifacts > puts the .docx written by a Bash step on backgroundTaskResult.artifacts 181ms
172: ✓ tests/unit/services/commandCenter/terminalResultProjection.artifacts.test.ts > projectTerminalResult carries background-run file artifacts > puts the .pptx written by a Bash step on backgroundTaskResult.artifacts 106ms
52209: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > starts two different lanes in parallel 8ms
52210: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > external session release starts queued voice work once (cancelled) 107ms
52211: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > external session release starts queued voice work once (completed) 106ms
52212: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > ignores a late Queue answer after the original binding was disposed 1ms
52213: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > never launches a targeted queued cancellation on external release 3ms
52214: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > reserves one opening for only the first of two waiters 51ms
52215: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > reuses the reservation after manager setup fails 53ms
52216: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > drops a replaced binding during manager setup 2ms
52217: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > drops a replaced binding during payload setup 52ms
52218: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > keeps ordinary queued work after hangup and notifies once without speech 103ms
52219: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > offers Queue and Don't create in that order when other sessions hold all slots 2ms
52220: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > keeps Don't create last with 1 running tasks and at most two replacements 1ms
52221: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > keeps Don't create last with 3 running tasks and at most two replacements 1ms
52222: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > creates and stops nothing after overflow answer 暂不创建 with 0 running tasks 1ms
52223: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > creates and stops nothing after overflow answer 暂不创建 with 1 running tasks 1ms
52224: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > creates and stops nothing after overflow answer timeout with 0 running tasks 1ms
52225: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > queues only after the Queue answer and starts when a slot frees 52ms
52226: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > queues after the English Queue answer when the UI language is English 52ms
52227: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > waits for the selected replacement to stop before starting the new task 104ms
52231: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > serializes the same lane until the first task settles 54ms
52232: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > settles a browser handoff and admits the queued voice task in the same lane 112ms
52233: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > clears the run approval hold and sends a browser needs-input notice after hangup 52ms
52234: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > fails loudly and starts the same-lane successor when a voice run stops reporting terminal events 5ms
52235: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > reuses a duplicate submission key 1ms
52236: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > a failed voice task stays retryable under the same submission key 1ms
52237: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > cancels one task by short name without touching its sibling 3ms
52238: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > asks a voice-rendered question when the target is ambiguous 1ms
52239: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > deduplicates terminal events per task and prefixes each result with its short name 51ms
52240: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > keeps concurrent tool result ledgers isolated by background task id 51ms
57923: ✓ tests/unit/services/voice/voiceEarlyFirstStepReject.test.ts > voice early first-step rejection receipts (production path) > emits no reject receipt after acceptance 35ms
58485: ✓ tests/unit/voiceReplaceCurrent.test.ts > replace_current — 正对照与边界 > 挂断作废在途的替换：终态再到也不派新活 2ms
58697: ✓ tests/unit/voiceWorkEvidenceGate.test.ts > 接线：task_completed 之后真的去查了证据 > 零产物 → 四条出口一致落 unverified，绝不出现 done 5ms
58729: Test Files  39 passed (39)
58730:      Tests  561 passed (561)
58731:   Start at  15:28:10
58732:   Duration  78.39s (import 56%, tests 29%, transform 14%, setup 1%)
```

### Failed earlier runs

Initial bootstrap `npm ci --replace-registry-host=always` hit `getaddrinfo EAI_AGAIN api.nuget.org` in onnxruntime-node. Recovered using the repository cloud procedure `npm ci --ignore-scripts --replace-registry-host=always` and `npm run rebuild-native:system` (SQLite smoke passed). No ONNX runtime claim.

F1 on f6e1668fd, typecheck and the first selection (S without the extra voiceEarlyFirstStep.test.ts and without the Linux variables). The coordinator had changed a shared listener signature. Restored the asynchronous entry for early first steps and shared synchronous attachment. The first suite was still running when that source correction landed. Its results are diagnostic only. /tmp/v-type:5–7 and /tmp/v-suite line numbers follow.

```text
src/host/services/voice/voiceAgentCoordinator.ts(751,86): error TS2322: Type '(state: LedgerState, tm: TaskManager) => void' is not assignable to type '(state: LedgerState) => Promise<void>'.
  Target signature provides too few arguments. Expected 2 or more, but got 1.
type=1
81: × tests/unit/services/voice/voiceEarlyFirstStepReject.test.ts > voice early first-step rejection receipts (production path) > emits no reject receipt after acceptance 13ms
52516: × tests/unit/services/voice/voiceOpenAdmission.test.ts > one admission and navigation through attachVoiceClient early=true 39ms
52520: × tests/unit/services/voice/voiceOpenAdmission.test.ts > an early open does not own remaining work in a multi-action request 7ms
57056: × tests/unit/services/voice/voiceDriverLifetime.test.ts > cold call registers launch_app through discovery while media stays live 68ms
58455: × tests/unit/services/commandCenter/terminalResultProjection.artifacts.test.ts > projectTerminalResult carries background-run file artifacts > puts the .docx written by a Bash step on backgroundTaskResult.artifacts 82ms
58457: × tests/unit/services/commandCenter/terminalResultProjection.artifacts.test.ts > projectTerminalResult carries background-run file artifacts > puts the .pptx written by a Bash step on backgroundTaskResult.artifacts 31ms
58545:TypeError: Cannot read properties of undefined (reading 'on')
58625:TypeError: Cannot read properties of undefined (reading 'on')
58643:TypeError: Cannot read properties of undefined (reading 'on')
58661:TypeError: Cannot read properties of undefined (reading 'on')
58680: Test Files  4 failed | 34 passed (38)
58681:      Tests  6 failed | 421 passed (427)
58682:     Errors  3 errors
```

F2 on 668e83782, same selection as S without the Linux variables. Only the two document-generation Bash assertions failed. Corrected test environment per AGENTS.md §8 for S, leaving application defaults and tests intact. /tmp/v-suite2 follows.

```text
1312: × tests/unit/services/commandCenter/terminalResultProjection.artifacts.test.ts > projectTerminalResult carries background-run file artifacts > puts the .docx written by a Bash step on backgroundTaskResult.artifacts 110ms
1314: × tests/unit/services/commandCenter/terminalResultProjection.artifacts.test.ts > projectTerminalResult carries background-run file artifacts > puts the .pptx written by a Bash step on backgroundTaskResult.artifacts 41ms
58734:AssertionError: expected false to be true // Object.is equality
58745:     58|     expect(bash.ok).toBe(true);
58753:AssertionError: expected false to be true // Object.is equality
58764:     76|     expect(bash.ok).toBe(true);
58772: Test Files  1 failed | 38 passed (39)
58773:      Tests  2 failed | 559 passed (561)
```

## 真实运行

B /tmp/v-build:366 ran `npm run build:renderer` on 45ad9eceb with unchanged renderer sources. The build emitted chunk-size and ineffective dynamic import warnings.

```text
✓ built in 21.96s
```

No ZH or EN dogfood run. The prescribed mini driver, recipes, staged source document and subscription are unavailable in this cloud checkout. The repository has no tracked neo-realrun.mjs, REALRUN-RECIPE.md, WEB-SHOT-RECIPE.md or 项目周报.md. XIAOMI_API_KEY absent in environment. Requested xiaomi / neohorse-1.5-flash-preview unresolved. No substitute inputs or retry. Simulated loopback voice upstream planned only. No service started, calls placed, external voice traffic, approvals granted, question answers submitted in Web, transcript, DB records, generated file or screenshots. No claims about provider, device or speech quality.

### UI naming defects

Unassessed in both locales. No live UI capture.

## Acceptance self-check

- [x] 1–4 coordinator behavior and tests, 6 negative control. Evidence classes static-contract, hermetic-protocol and fault-injection.
- [ ] 5 and the live chat part of 4 require mini replay. No real-runtime evidence.
- [ ] NOT_RUN gates:fast / private-inputs / mini. One root probe, raw stdout line 1 below.
- [ ] Mini focus wrapper `python3 -I ~/work/fleet-console/mini/bin/mq-focus.py tests/unit/services/voice tests/unit/services/commandCenter tests/unit/voiceMultiSlotCoordinator.test.ts tests/unit/services/commandCenter/crossSessionCapacity.test.ts tests/unit/voiceTaskSlotLedger.test.ts tests/unit/voiceDirectedSteerCancel.test.ts tests/unit/voiceSpeakerProtocol.test.ts tests/unit/voiceWorkEvidenceGate.test.ts tests/unit/voiceTaskResultProjector.test.ts` unavailable. Direct Vitest run S covers the named public paths.
- [ ] Full gate on delivered HEAD and CI pending. No CI results claimed. No renderer or interaction code changed, so browser E2E was not triggered. No platform-specific native replay performed.

```sh
node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"
MISSING
```

## 任务书缺什么、我假设了什么

Cloud instructions govern missing private inputs. Used real pool, ledgers, coordinator, evidence decision and narration builder. Manager, storage, notification, question UI and projection are test boundaries. App receipt and rendered result still need item 5. Run labels are local to this report. Filtered cases in R/G are excluded by -t and rerun in S. No model-facing text, schemas or prompt version changed. Existing receipt path resolved only, no prompt evaluation or receipt edit. No policy, capacity or provider changes.

## PR 5498 integration recheck

Tested merge 9649d5affd1d5a1cddfa845963061defd0d4e26b, Linux x64 Node v24.22.3. Fetched feature tip 9dcdb956b6883a6f3c31e4e20e35d665d898ad75 was already current when merged first. Fetched main 08da4f214e87a4f11c653dff66c24c69e8a043c5 merged cleanly as second parent. No conflicts, manual resolutions or test removals. Both ancestry checks passed. Relative to main only C, T, this evidence and the prompt note differ.

Compared original verified 668e8378232fedf2922ce7a33eab08dbce0693fe to the merge using git diff --exit-code. Items 1–4 and 6 have identical voice and commandCenter services, host task code and T. For 4–5, src/web, voice components, TurnCard.tsx, UserQuestionCard.tsx, Capability Hub components, voiceCallStore.ts, voice constants, overflow labels and planning/commandCenter tools also match. Main changed shared foreground inference and sessionCommandCenterPreannounce handling that can affect item 5 holder messages. Its renderer changes concern desktop demos and skill drafts, including the demo error in httpTransport.ts. No previous Web run or screenshot exists to reuse. Fresh 4–5 Web evidence remains required. No branch-specific UI or interaction surface edit.

### Acceptance self-check on the merge

Original verbatim clauses, source line references and checks above apply. New run IDs below use /tmp/voice5498 at execution time. Numbered excerpts are preserved here.

- [x] 03a598315264d9e5 [①] S2 suite:251–252. C106–110 and C343–350, T215–280. After holder-0 settles job-0, expected and observed one acquisition and launch for the same queued ID, with session-1 and the original report prompt.
- [x] fccd50b296a3044e [②] S2 suite:251–252, R2 red:14–20 and G2 green:5–6 below. Both cancelled and completed delivered queued/0 → running/1, occupancy 4 → 3 → 4. Repeated settlement did not duplicate. Both mutants missed the start.
- [x] c2ea6d5e28bc5449 [③] S2 suite:253–258,263–267,272. T295–370,441–529,601 onward. Expected and observed zero launches after stale choice, cancellation, decline, timeout or binding replacement during either setup phase. One waiter admitted per opening, failed setup released capacity, local completion and timeout recovery each admitted the successor once.
- [x] e24937bae1e1c8c9 [④] S2 suite:251–252,259. T248–293,372–391. With duplicate completion and the ID-specific answer, active speech and projection each received the conclusion once. Hangup retained one ordinary start and produced one projection, one notification and zero speech.
- [ ] 070d7d187c75ecd1 [⑤] and [④] visible result. R2/G2 T265–292 measured 0/2 versus 2/2 once-only starts within the same 1 s wait after release. Only G2 reached the two narration/projection checks. Web denominator 0 of 2 attempted. No field gain measured.
- [x] 6. R2 red:14–20,28–33 and G2 green:5–10. Only C109 removed after copying C to /tmp/voice5498/backup. Restored by copying back and checked byte equality with cmp before the other public checks.

## 反向变异

R2 expected failures and G2 restored passes, same command for both.

```sh
npx vitest run --maxWorkers=2 tests/unit/voiceMultiSlotCoordinator.test.ts -t "external session release starts queued voice work once"
```

```text
R2 red
14: FAIL  tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > external session release starts queued voice work once (cancelled)
15: FAIL  tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > external session release starts queued voice work once (completed)
16:AssertionError: expected "vi.fn()" to be called once, but got 0 times
17: ❯ tests/unit/voiceMultiSlotCoordinator.test.ts:268:66
18:    266|       expect(pool.runningCount()).toBe(3);
19:    267|       expect(holders[0].running()).toEqual([]);
20:    268|       await vi.waitFor(() => expect(runtime.startBackgroundTask).toHav…
28: Test Files  1 failed (1)
29:      Tests  2 failed | 27 skipped (29)
33:exit=1
G2 green
5: Test Files  1 passed (1)
6:      Tests  2 passed | 27 skipped (29)
10:exit=0
```

### Passed public checks on integration

L2 and B2 repeat the L and B commands above. Cloud bootstrap followed .agents/environment.json for the root install and native rebuild. Renderer emitted chunk size and ineffective dynamic import warnings. The receipt path below supersedes L after integrating main. No prompt evaluation or receipt modification.

```text
L2 type
2:> code-agent@0.35.0 typecheck
3:> node node_modules/typescript7/bin/tsc --noEmit
5:exit=0
L2 static
1:eslint=0
2:[host-chinese-error-ratchet] 扫描 602 个 host 源文件
3:[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
4:[host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
5:[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
6:host=0
7:[attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
8:[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
9:[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
10:[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
11:attention=0
12:docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json
13:receipt=0
B2 build
366:✓ built in 16.23s
367:exit=0
```

S2 repeated the exact S command above with the same Linux settings. 39 files, 561 passed including all 29 coordinator cases, 0 failed, 0 skipped. R2/G2 excluded 27 each by filter. No unexpected failures on the merge.

```text
S2 suite
250: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > starts two different lanes in parallel 11ms
251: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > external session release starts queued voice work once (cancelled) 108ms
252: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > external session release starts queued voice work once (completed) 106ms
253: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > ignores a late Queue answer after the original binding was disposed 1ms
254: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > never launches a targeted queued cancellation on external release 2ms
255: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > reserves one opening for only the first of two waiters 53ms
256: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > reuses the reservation after manager setup fails 52ms
257: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > drops a replaced binding during manager setup 2ms
258: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > drops a replaced binding during payload setup 53ms
259: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > keeps ordinary queued work after hangup and notifies once without speech 102ms
260: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > offers Queue and Don't create in that order when other sessions hold all slots 2ms
261: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > keeps Don't create last with 1 running tasks and at most two replacements 2ms
262: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > keeps Don't create last with 3 running tasks and at most two replacements 2ms
263: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > creates and stops nothing after overflow answer 暂不创建 with 0 running tasks 1ms
264: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > creates and stops nothing after overflow answer 暂不创建 with 1 running tasks 1ms
265: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > creates and stops nothing after overflow answer timeout with 0 running tasks 1ms
266: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > queues only after the Queue answer and starts when a slot frees 53ms
267: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > queues after the English Queue answer when the UI language is English 54ms
268: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > waits for the selected replacement to stop before starting the new task 104ms
269: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > serializes the same lane until the first task settles 52ms
270: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > settles a browser handoff and admits the queued voice task in the same lane 52ms
271: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > clears the run approval hold and sends a browser needs-input notice after hangup 59ms
272: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > fails loudly and starts the same-lane successor when a voice run stops reporting terminal events 8ms
273: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > reuses a duplicate submission key 1ms
274: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > a failed voice task stays retryable under the same submission key 2ms
275: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > cancels one task by short name without touching its sibling 1ms
276: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > asks a voice-rendered question when the target is ambiguous 1ms
277: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > deduplicates terminal events per task and prefixes each result with its short name 52ms
278: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > keeps concurrent tool result ledgers isolated by background task id 54ms
58719: ✓ tests/unit/services/commandCenter/crossSessionCapacity.test.ts > starts an unrelated queued session once when the shared pool frees up 4ms
58721: Test Files  39 passed (39)
58722:      Tests  561 passed (561)
58724:   Duration  95.71s (import 48%, transform 26%, tests 25%)
58730:exit=0
```

### Unrun and pending on integration

- P2 single repository root probe using resolveAnswerSideRoot(process.cwd()), stdout line 1 `MISSING`. NOT_RUN gates:fast / private-inputs / mini. Downstream full gate on delivered HEAD and CI pending. No CI credit assumed.
- Mini mq-focus wrapper unavailable. Direct S2 covered its named public paths. No affected renderer interaction change relative to fetched main, so no separate Playwright suite. No native replay.
- 真实运行 W2 ZH/EN pending. Repository search found no tracked driver, recipes or weekly report fixture. XIAOMI_API_KEY presence check returned absent. No resolved model, simulated peer, calls, approvals, question submissions, Web receipts, screenshots or UI naming observations. No substituted data or provider. Item 5 and rendered chat in item 4 remain unchecked.

Evidence classes for this recheck are static-contract, hermetic-protocol and fault-injection.

## Rework r1 (2026-12-29)

Tested PR 5498 tip e2805f9701b68dd6e48c44f395ae00e1acfe1340 on Linux x64, Node v24.22.3, Vitest 5.1.2. Fetched origin/main 08da4f214e87a4f11c653dff66c24c69e8a043c5 is already an ancestor. This update appends evidence only. Original acceptance quotes, C/T/P aliases and self-checks above still apply. Numbered excerpts below refer to run-local files in /tmp/voice5498.

### Acceptance self-check

- [x] 03a598315264d9e5 [①] S3, C106–110,343–350,866–911 and T215–280. beginVoiceDispatch → dispatchVoiceIntent with four occupied external slots and explicit Queue. Expected and observed one acquisition for the queued ID and one launch with that ID, session-1 and “Write the weekly report”. The callback consumes the drained slot directly.
- [x] fccd50b296a3044e [②] S3 and R3 red:14–20 vs G3 green:5–10 below. T259–280, job-0 cancelled (ZH) or completed (EN). Both restored cases went queued/0 → running/1 with 4 → 3 → 4 occupied. Repeated settlement left job-1/2/3 and one voice run. The mutant missed both starts after the three-holder assertions.
- [x] c2ea6d5e28bc5449 [③] S3 coordinator rows below, T295–370,441–529,601 onward. Decline, targeted cancellation and forced disposal prevented launch as expected. One opening admitted one waiter, failed setup returned capacity, local completion and recovery continued once.
- [x] e24937bae1e1c8c9 [④] S3 boundary cases, T247–292,372–391. Feeding “已通过 18 项，还剩 6 项。” on the same task followed by two completion events produced one attributed narration and one projection with that text. Hangup while queued retained one launch, one projection, one notification, no narration and zero remaining observers/listeners.
- [ ] G1 [④] rendered report during that call remains unobserved. Separate S3 renderer checks in tests/renderer/components/turnCard.voiceDispatch.test.tsx:97–125,235–279 exercise the fixture conclusion “已创建 test3.txt。” outside the card and settlement matching by workItemId. These cases have no live connection to T.
- [ ] G2 070d7d187c75ecd1 [⑤] W3-ZH and W3-EN unrun. Web attempts 0/2, no elapsed time or delivery rate. Only the coordinator start metric is available. With the same 1 s wait after job-0 release, R3 observed 0/2 once-only starts and G3 observed 2/2. The failed controls never reached the report assertions.
- [x] 6. R3/G3 below. Copied C to /tmp/voice5498/backup, removed only C109, restored by copy and verified with cmp.

## 反向变异

R3 and G3 ran `npx vitest run --maxWorkers=2 tests/unit/voiceMultiSlotCoordinator.test.ts -t "external session release starts queued voice work once"`. Expected failures only in R3. Each filter excluded 27 cases.

```text
red
14: FAIL  tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > external session release starts queued voice work once (cancelled)
15: FAIL  tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > external session release starts queued voice work once (completed)
16:AssertionError: expected "vi.fn()" to be called once, but got 0 times
17: ❯ tests/unit/voiceMultiSlotCoordinator.test.ts:268:66
18:    266|       expect(pool.runningCount()).toBe(3);
19:    267|       expect(holders[0].running()).toEqual([]);
20:    268|       await vi.waitFor(() => expect(runtime.startBackgroundTask).toHav…
28: Test Files  1 failed (1)
29:      Tests  2 failed | 27 skipped (29)
33:exit=1
green
2: RUN  v5.1.2 /workspace/code-agent
5: Test Files  1 passed (1)
6:      Tests  2 passed | 27 skipped (29)
7:   Start at  18:13:26
8:   Duration  2.81s (import 47%, transform 43%, tests 9%, setup 1%)
10:exit=0
```

### Passed public checks

S3 passed 572 tests in 40 files, 0 failed, 0 skipped. Renderer test warning at suite:58008 about MessageContextFrame updates outside act(...). B3 emitted a chunk size warning. Evidence classes are static-contract, hermetic-protocol and fault-injection. L3 ran npm run typecheck, the scoped ESLint, both ratchets and receipt path command above. B3 ran npm run build:renderer. Initial npm ci --replace-registry-host=always failed at bootstrap:10,17 in onnxruntime-node with `npm error Error: getaddrinfo EAI_AGAIN api.nuget.org`. Recovered using the cloud install with --ignore-scripts and npm run rebuild-native:system. S3 ran the command at line 117 with tests/renderer/components/turnCard.voiceDispatch.test.tsx added before --reporter=verbose.

```text
type
2:> code-agent@0.35.0 typecheck
3:> node node_modules/typescript7/bin/tsc --noEmit
5:exit=0
static
1:eslint=0
2:[host-chinese-error-ratchet] 扫描 602 个 host 源文件
3:[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
4:[host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
5:[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
6:host=0
7:[attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
8:[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
9:[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
10:[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
11:attention=0
12:docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json
13:receipt=0
build
361:✓ built in 18.40s
367:exit=0
suite
250: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > starts two different lanes in parallel 55ms
251: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > external session release starts queued voice work once (cancelled) 1081ms
252: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > external session release starts queued voice work once (completed) 119ms
253: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > reuses the reservation after manager setup fails 56ms
254: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > ignores a late Queue answer after the original binding was disposed 6ms
255: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > drops a replaced binding during manager setup 3ms
256: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > never launches a targeted queued cancellation on external release 7ms
257: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > reserves one opening for only the first of two waiters 71ms
258: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > drops a replaced binding during payload setup 339ms
259: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > keeps ordinary queued work after hangup and notifies once without speech 113ms
260: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > offers Queue and Don't create in that order when other sessions hold all slots 3ms
261: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > keeps Don't create last with 1 running tasks and at most two replacements 7ms
262: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > keeps Don't create last with 3 running tasks and at most two replacements 9ms
263: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > creates and stops nothing after overflow answer 暂不创建 with 0 running tasks 6ms
264: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > creates and stops nothing after overflow answer 暂不创建 with 1 running tasks 2ms
265: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > creates and stops nothing after overflow answer timeout with 0 running tasks 6ms
266: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > queues only after the Queue answer and starts when a slot frees 125ms
267: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > queues after the English Queue answer when the UI language is English 61ms
268: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > waits for the selected replacement to stop before starting the new task 122ms
269: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > serializes the same lane until the first task settles 56ms
270: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > settles a browser handoff and admits the queued voice task in the same lane 52ms
271: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > clears the run approval hold and sends a browser needs-input notice after hangup 52ms
272: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > fails loudly and starts the same-lane successor when a voice run stops reporting terminal events 12ms
273: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > reuses a duplicate submission key 1ms
274: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > a failed voice task stays retryable under the same submission key 1ms
275: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > cancels one task by short name without touching its sibling 6ms
276: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > asks a voice-rendered question when the target is ambiguous 2ms
277: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > deduplicates terminal events per task and prefixes each result with its short name 57ms
278: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > keeps concurrent tool result ledgers isolated by background task id 57ms
58008:An update to MessageContextFrame inside a test was not wrapped in act(...).
58019: ✓ tests/renderer/components/turnCard.voiceDispatch.test.tsx > 语音派活任务卡（W6-5） > 折成一张卡：卡头有标题、无任何状态徽章，过程默认不在文档里，点卡头展开后出现；结论始终留在卡外 179ms
58020: ✓ tests/renderer/components/turnCard.voiceDispatch.test.tsx > 语音派活任务卡（W6-5） > speaker 存在 → 卡头显示该专家显示名 18ms
58021: ✓ tests/renderer/components/turnCard.voiceDispatch.test.tsx > 语音派活任务卡（W6-5） > speaker 是内置专家：英文界面卡头显示拼音名，中文不变 123ms
58022: ✓ tests/renderer/components/turnCard.voiceDispatch.test.tsx > 语音派活任务卡（W6-5） > 卡头与正文同一左缘基线（R4b）：负 margin 抵消 Button 内边距，且不许再有 px-* 覆盖类 27ms
58023: ✓ tests/renderer/components/turnCard.voiceDispatch.test.tsx > 语音派活任务卡（W6-5） > speaker 不存在 → 卡头一个人名都不出现（不编默认署名） 16ms
58024: ✓ tests/renderer/components/turnCard.voiceDispatch.test.tsx > 语音派活任务卡（W6-5） > 失败的轮（真实 projectTurns：失败留痕按 workItemId 对回任务卡）→ 留痕进轮，但卡头照样不显示任何状态徽章（R4a） 32ms
58025: ✓ tests/renderer/components/turnCard.voiceDispatch.test.tsx > 语音派活任务卡（W6-5） > 没有 host 结局印章的轮：卡头同样没有状态徽章，标题照在 20ms
58026: ✓ tests/renderer/components/turnCard.voiceDispatch.test.tsx > 语音派活任务卡（W6-5） > 无印章的完整一轮：不显示徽章，结论正文照旧留在卡外 18ms
58027: ✓ tests/renderer/components/turnCard.voiceDispatch.test.tsx > 语音派活任务卡（W6-5） > 印章是 unverified：同样不显示徽章，一个「已结束 · 待核验」都没有 16ms
58028: ✓ tests/renderer/components/turnCard.voiceDispatch.test.tsx > 语音派活任务卡（W6-5） > 真实 projectTurns：结局印章按 workItemId 对回任务卡，且自己不占一条气泡 41ms
58029: ✓ tests/renderer/components/turnCard.voiceDispatch.test.tsx > 语音派活任务卡（W6-5） > 普通（非语音）turn 完全不受影响：无任务卡卡头，节点照常铺开 12ms
58174: ✓ tests/unit/voiceWorkEvidenceGate.test.ts > 接线：task_completed 之后真的去查了证据 > 证据读不出来时 fail-closed 落 unverified，不是默认放行 3ms
58175: ✓ tests/unit/voiceWorkEvidenceGate.test.ts > 接线：task_completed 之后真的去查了证据 > 挂断之后才落地的活：通知走待核验口径，一个「完成」字都没有 5ms
58742: ✓ tests/unit/services/commandCenter/crossSessionCapacity.test.ts > starts an unrelated queued session once when the shared pool frees up 4ms
58744: Test Files  40 passed (40)
58745:      Tests  572 passed (572)
58747:   Duration  138.85s (import 44%, transform 33%, tests 22%)
58753:exit=0
```

## 真实运行

W3-ZH and W3-EN stopped at prerequisite inspection before server startup. The mini driver neo-realrun.mjs, realrun fixture README and 项目周报.md, realrun-dev-model and mq-focus.py were absent at the supplied locations. No tracked mini recipes or driver were found. XIAOMI_API_KEY presence was false. The requested Xiaomi subscription model could not be resolved. No substitute fixture, executor or provider used.

No simulated upstream peer, external voice traffic, holder jobs, questions, approvals or calls. No frames, logs of dispatch, DB records, summary.md, screenshots or rendered report exist for these runs. The 18/24, six remaining, testing completion and rollback guidance checks remain open in both languages. UI naming defects were not assessed.

### Pending checks and assumptions

P3 ran the specified repository-root resolveAnswerSideRoot probe once. Raw stdout line 1 was `MISSING`. NOT_RUN gates:fast / private-inputs / mini. Full gate on delivered HEAD, mini focus wrapper and CI pending. S3 ran the public paths directly. No renderer or interaction changes requiring Playwright, no native replay. No model-visible edit, prompt evaluation or receipt change. G1/G2 require the prescribed environment, so this round leaves runtime and tests intact.


## Rework r2 (2026-12-29)

PR 5498 started at 05ed98ea3cadb713aa7ab871cb0d74d957a10179. Fetched main 08da4f214e87a4f11c653dff66c24c69e8a043c5 was already included. All R4/G4/S4/L4 entries refer to 1ba29266b082b7d62fc0c041a7ea345f0268bb9b on Linux x64, Node v24.22.3, Vitest 5.1.2. R4 alone removes C109. C, T and P retain the file aliases from the opening paragraph. Raw excerpts preserve run-local file and line numbers from /tmp/voice-r2. Original verbatim items 1–6 and clause IDs above remain in force.

### Acceptance self-check

Passed locally

- [x] 1 · 03a598315264d9e5 [①] S4 suite:20–21. beginVoiceDispatch C106–110 and dispatchVoiceIntent C740. With four other sessions occupied, choosing Queue retained the request. P129–130,255–271 reserved before notification. C343–350,866–914 launched the queued ID directly. T225–289 observed exactly one acquire and one start for that same ID, session-1 and “Write the weekly report”.
- [x] 2 · fccd50b296a3044e [②] S4 suite:20–21, R4 red:14–20 and G4 green:5–10 below. T268–320 confirmed queued with zero starts, job-0 cancelled (排队) or completed (Queue), then running once. Pool 4 → 3 → 4, job-1/2/3 retained, duplicate settlement had no effect. Both controls missed the start.
- [x] 3 · c2ea6d5e28bc5449 [③] S4 suite:22–27,35–39,48. T323–398,469–556,629–663. Decline, timeout, queued cancellation and replaced calls yielded no unwanted starts. One opening started just the first waiter. Setup failure released capacity. Local completion and timeout recovery each continued once.
- [x] 4 coordinator and projection portion · e24937bae1e1c8c9 [④] S4 suite:20–21,31. T258–320 uses the same dispatch metadata passed to the manager and the same assistant message sent to the observer. Two task_completed events produced one narration and one session write. The production projector (src/host/services/voice/voiceTaskResultProjector.ts:82–97) wrote voiceWorkSettled.workItemId and backgroundTaskResult.taskId equal to the queued ID, with summary “已通过 18 项，还剩 6 项。” The real projectTurns matched the done turn and getFoldAnchors selected message answer with that conclusion for the final text (src/renderer/hooks/useTurnProjection.ts:298–300, src/renderer/components/features/chat/TurnCard.tsx:210,582). T400–419 retained one start, projection and post-call notice, zero speech and no listeners after hangup.
- [x] 6 · R4/G4 below. Restored C from the external backup with cp, verified with cmp.

### Failed cases limited to deliberate mutation

## 反向变异

R4 and G4 used `npx vitest run --maxWorkers=2 tests/unit/voiceMultiSlotCoordinator.test.ts -t "external session release starts queued voice work once"`. Only the onCapacityAvailable registration was removed after copying C to /tmp/voice-r2/backup. The three-holder assertions passed before the bounded wait failed. Each run filtered 27 other tests.

```text
red
9:     × external session release starts queued voice work once (cancelled) 1022ms
10:     × external session release starts queued voice work once (completed) 1007ms
14: FAIL  tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > external session release starts queued voice work once (cancelled)
15: FAIL  tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > external session release starts queued voice work once (completed)
16:AssertionError: expected "vi.fn()" to be called once, but got 0 times
17: ❯ tests/unit/voiceMultiSlotCoordinator.test.ts:277:66
18:    275|       expect(pool.runningCount()).toBe(3);
19:    276|       expect(holders[0].running()).toEqual([]);
20:    277|       await vi.waitFor(() => expect(runtime.startBackgroundTask).toHav…
28: Test Files  1 failed (1)
29:      Tests  2 failed | 27 skipped (29)
30:   Start at  20:20:01
31:   Duration  5.75s (tests 37%, import 33%, transform 30%)
33:exit=1
green
2: RUN  v5.1.2 /workspace/code-agent
5: Test Files  1 passed (1)
6:      Tests  2 passed | 27 skipped (29)
7:   Start at  20:20:08
8:   Duration  3.70s (import 50%, transform 44%, tests 6%)
10:exit=0
```

### Passed public checks

S4 ran `npx vitest run --maxWorkers=2 tests/unit/services/voice tests/unit/services/commandCenter tests/unit/voiceMultiSlotCoordinator.test.ts tests/unit/services/commandCenter/crossSessionCapacity.test.ts tests/unit/voiceTaskSlotLedger.test.ts tests/unit/voiceDirectedSteerCancel.test.ts tests/unit/voiceSpeakerProtocol.test.ts tests/unit/voiceWorkEvidenceGate.test.ts tests/unit/voiceTaskResultProjector.test.ts tests/renderer/components/turnCard.voiceDispatch.test.tsx --reporter=verbose`. S4 also ran `npx vitest run --maxWorkers=2 tests/unit/voiceReplaceCurrent.test.ts tests/unit/voiceEarlyFirstStep.test.ts` to match r1 coverage. Total 572 passed across 40 files, 0 failed, 0 skipped. The separate renderer fixture emitted an act warning at suite:57753. Direct public coverage includes both directories, the explicit files and a separate renderer suite. The initial T run is included in the scope of S4 and counted only once. L4 ran `npm run typecheck`, `npx eslint src/host/services/voice/voiceAgentCoordinator.ts tests/unit/voiceMultiSlotCoordinator.test.ts`, `node scripts/host-chinese-error-ratchet.mjs`, `node scripts/attention-budget-ratchet.mjs` and `npm run build:renderer`. Typecheck and build exited 0. Build emitted chunk size and dynamic import warnings.

```text
first
2: RUN  v5.1.2 /workspace/code-agent
5: Test Files  1 passed (1)
6:      Tests  29 passed (29)
7:   Start at  20:19:11
8:   Duration  22.51s (transform 73%, import 22%, tests 5%)
suite
19: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > starts two different lanes in parallel 9ms
20: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > external session release starts queued voice work once (cancelled) 113ms
21: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > external session release starts queued voice work once (completed) 105ms
22: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > ignores a late Queue answer after the original binding was disposed 1ms
23: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > never launches a targeted queued cancellation on external release 1ms
24: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > reserves one opening for only the first of two waiters 55ms
25: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > reuses the reservation after manager setup fails 52ms
26: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > drops a replaced binding during manager setup 1ms
27: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > drops a replaced binding during payload setup 52ms
31: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > keeps ordinary queued work after hangup and notifies once without speech 101ms
32: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > offers Queue and Don't create in that order when other sessions hold all slots 1ms
33: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > keeps Don't create last with 1 running tasks and at most two replacements 1ms
34: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > keeps Don't create last with 3 running tasks and at most two replacements 3ms
35: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > creates and stops nothing after overflow answer 暂不创建 with 0 running tasks 1ms
36: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > creates and stops nothing after overflow answer 暂不创建 with 1 running tasks 0ms
37: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > creates and stops nothing after overflow answer timeout with 0 running tasks 0ms
38: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > queues only after the Queue answer and starts when a slot frees 53ms
39: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > queues after the English Queue answer when the UI language is English 51ms
44: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > waits for the selected replacement to stop before starting the new task 108ms
45: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > serializes the same lane until the first task settles 52ms
46: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > settles a browser handoff and admits the queued voice task in the same lane 51ms
47: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > clears the run approval hold and sends a browser needs-input notice after hangup 52ms
48: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > fails loudly and starts the same-lane successor when a voice run stops reporting terminal events 5ms
49: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > reuses a duplicate submission key 1ms
50: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > a failed voice task stays retryable under the same submission key 1ms
51: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > cancels one task by short name without touching its sibling 1ms
52: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > asks a voice-rendered question when the target is ambiguous 1ms
53: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > deduplicates terminal events per task and prefixes each result with its short name 52ms
54: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > keeps concurrent tool result ledgers isolated by background task id 52ms
57753:An update to MessageContextFrame inside a test was not wrapped in act(...).
58522: Test Files  38 passed (38)
58523:      Tests  423 passed (423)
58525:   Duration  86.15s (import 49%, tests 26%, transform 25%, environment 1%)
58531:exit=0
extra
2: RUN  v5.1.2 /workspace/code-agent
5: Test Files  2 passed (2)
6:      Tests  149 passed (149)
7:   Start at  20:21:53
8:   Duration  4.82s (import 45%, transform 38%, tests 15%, setup 2%)
10:exit=0
types
2:> code-agent@0.35.0 typecheck
3:> node node_modules/typescript7/bin/tsc --noEmit
static
1:eslint=0
2:[host-chinese-error-ratchet] 扫描 602 个 host 源文件
3:[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
4:[host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
5:[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
6:host=0
7:[attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
8:[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
9:[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
10:[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
11:attention=0
build
367:✓ built in 7.52s
```

证据档位：static-contract, hermetic-protocol, fault-injection.

## 真实运行

Unrun and pending

- [ ] G1 · e24937bae1e1c8c9 [④] Visible answer in the original chat during a live call. S4 uses in-memory history, an injected assistant reply, a simulated task manager and evidence record. The production projection and final text selection ran, but no live DOM or persistent chat was observed.
- [ ] G2 · 070d7d187c75ecd1 [⑤] W4-ZH and W4-EN on 1ba29266b. Preflight stdout:1–6 below. Both prescribed runs stopped before start. No authorized Xiaomi executor or resolved model, no peer, server, traffic, voice frames, holder questions, answers or approvals. No DB records, dispatch logs, summary.md or screenshots. UI naming defects unassessed. Web runs 0/2 attempted. No observation window or report rate. The 18/24, six remaining, testing and rollback prerequisites are all pending. Comparable local metric only, within the same one-second wait after release across two outcomes, R4 once-only starts 0/2 and G4 2/2.
- [ ] P4 root probe stdout:1 below. NOT_RUN gates:fast / private-inputs / mini. mq-focus.py unavailable. Downstream full gate and CI on delivery pending. No CI result inferred.

```text
W4 preflight (readability of prescribed files and Boolean(process.env.XIAOMI_API_KEY))
1:neo-realrun.mjs missing
2:mq-focus.py missing
3:README.md missing
4:项目周报.md missing
5:realrun-dev-model missing
6:false
P4
1:MISSING
```

### Judgment calls

Only T changed for G1. No runtime, UI behavior or model-visible change. Browser E2E was inapplicable to the test-only change. No substitute private inputs, provider or fixture. The first npm ci encountered HTTP 403 at the mirror. Cloud bootstrap succeeded with `npm ci --ignore-scripts --replace-registry-host=always` and `npm run rebuild-native:system`. The receipt path command resolved docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json. Evaluation and receipt writing remain with the queue.

## Rework r3 (2026-12-29)

Execution date 2026-12-30 UTC. The heading retains the ticket date. PR 5498, tested branch tip c3cd0a2a9c39b1e5be1f5cb5da4a3abbc4ef333a for every r3 entry below, Linux x64, Node v24.22.3, Vitest 5.1.2. Only R5 temporarily removed C109. Local origin/main 8c6a6899006f91b47db3fccc775b1e4ba71115ff, merge base 08da4f214e87a4f11c653dff66c24c69e8a043c5. No merge or product changes. Original verbatim criteria, IDs and C/T/P aliases above apply. Numbered excerpts preserve raw file lines from /tmp/voice-r3. Exit lines come from the command wrapper.

### 真实运行 — incomplete

W5-ZH and W5-EN both failed preflight on the cloud worker. No mini execution environment was attached. The capability IDs headless-web-build and dev-slots are from the brief. Their manifest could not be read. W5 preflight transcript below uses ~ for the home directory. Lines 1–8 are ls errors, line 9 is `node -p "!!process.env.XIAOMI_API_KEY"`. Repository search also found no tracked driver, recipes or fixture.

```text
W5
1:ls: cannot access '~/.ship/capabilities/WORKER-CAPS.md': No such file or directory
2:ls: cannot access '~/.ship/grab/realrun-dev-model': No such file or directory
3:ls: cannot access '~/work/fleet-console/mini/bin/neo-realrun.mjs': No such file or directory
4:ls: cannot access '~/work/fleet-console/mini/bin/mq-focus.py': No such file or directory
5:ls: cannot access '~/work/fleet-console/mini/fixtures/realrun/README.md': No such file or directory
6:ls: cannot access '~/work/fleet-console/mini/fixtures/realrun/项目周报.md': No such file or directory
7:ls: cannot access '~/work/fleet-console/mini/REALRUN-RECIPE.md': No such file or directory
8:ls: cannot access '~/work/fleet-console/mini/WEB-SHOT-RECIPE.md': No such file or directory
9:false
```

B5 headless-web-build, static-contract for builds and real-runtime only for standalone process health and Chromium launch. Ran `npm ci --ignore-scripts --replace-registry-host=always`, `npm run rebuild-native:system`, `npm run build:web`, `npm run build:renderer`. Renderer emitted chunk and dynamic import warnings. Playwright launched /usr/bin/chromium headless and checked a blank page's readyState. First `node dist/web/webServer.cjs` failed (first:1, captured prefix). `npm rebuild node-pty` repaired the missing dependency. Restarted that build with disposable HOME, CODE_AGENT_DATA_DIR and CODE_AGENT_WORKING_DIR, WEB_HOST=127.0.0.1 and a free WEB_PORT. Smoke lines 1–4 give time, PID, port, HTTP status, SHA-256 digests and shutdown. No authenticated renderer or ordinary model turn was exercised.

```text
web
9:  ✓ Web Server → dist/web/webServer.bundle.cjs (2623ms)
10:Done.
11:exit=0
renderer
367:✓ built in 5.52s
browser
1:156.0.8078.79 complete
2:exit=0
first
1:Error: Failed to load native module: pty.node, checked: build/Release, build/Debug, prebuilds/linux-x64: Error: Cannot find module './prebuilds/linux-x64//pty.n
4:server stopped 1
pty
2:rebuilt dependencies successfully
smoke
1:2026-12-30T01:56:10.573112+00:00 2433 47983 GET /api/health 200
2:dist/web/webServer.bundle.cjs e9717376683cf5a0bc9e5d13379ff571aafcda3a5266f0e2651f5503ee8bc872
3:dist/renderer/index.html 3ddc37d67b436f4aaeaee7337abbe758e2092666de76195d428eb13fac866030
4:server stopped 0
```

### Unrun

- [ ] W5-ZH · 070d7d187c75ecd1 [⑤] and e24937bae1e1c8c9 [④]. Planned `node ~/work/fleet-console/mini/bin/neo-realrun.mjs start --wt "$PWD" --out "$OUT_ZH" --lang zh`. 帮我整理本周周报 → 排队 → 上午. Blocked at W5:1–9. Approvals none.
- [ ] W5-EN · same SHA and clauses. Planned `node ~/work/fleet-console/mini/bin/neo-realrun.mjs start --wt "$PWD" --out "$OUT_EN" --lang en`. Help me prepare this week's report. → Queue → Morning. Blocked at W5:1–9. Approvals none.

Both required the staged 项目周报.md and authorized xiaomi / neohorse-1.5-flash-preview. No resolved model, substitute executor, simulated voice peer, question answers or approvals. Neither run produced holder IDs, release events, socket frames, work IDs, state transitions, dispatch counts, DB messages, summary.md or queued/final screenshots. Expected one dispatch and a visible same-ID conclusion with 18 of 24 passed, six remaining, testing finished and rollback guidance confirmed before rollout. All unobserved. UI naming defects unassessed. 0/2 language runs started, so no measured live window or success rate. No new defect established.

### Acceptance self-check — passed locally

- [x] 1 · 03a598315264d9e5 [①] S5 suite:20–21, static-contract and hermetic-protocol. beginVoiceDispatch C106–110 and dispatchVoiceIntent C740. With four external holders and Queue, P129–130,255–271 reserves the released slot before notification. C343–350 passes the still-queued ID and stored request through launchAdmittedRun C866–914. T225–289 observed the expected single acquisition and manager invocation for that ID.
- [x] 2 · fccd50b296a3044e [②] S5 suite:20–21 and R5/G5 below. T268–320, 排队 with job-0 cancelled and Queue with job-0 completed. Queued with zero starts → running once in session-1 with “Write the weekly report”. Pool 4 → 3 → 4, job-1/2/3 retained. Repeated settlement produced no duplicate.
- [x] 3 · c2ea6d5e28bc5449 [③] S5 suite:22–27,32–35,44. T323–398,469–556,629–663. No launch after decline, cancellation or disposal. One waiter started per opening. Failed setup released capacity. Local settlement and timeout recovery each started one successor.
- [x] 4 · e24937bae1e1c8c9 [④] coordinator only, S5 suite:20–21,28. T257–320,400–419. Duplicate completion yielded one narration and one projected message matching the queued ID and injected “已通过 18 项，还剩 6 项。” Hangup retained one ordinary start, one projection, one notice and no speech. Manager, assistant and history were simulated. Live chat remains unchecked above.
- [x] 6 · R5/G5 fault-injection. Same one-second wait from external release, one trial per outcome. Exactly-once starts increased from 0/2 to 2/2 in the coordinator test only.

### 反向变异 — expected failures and restored passes

Copied C to /tmp/voice-r3/backup, removed only C109, ran R5, restored via cp and verified with cmp before G5. Both used `npx vitest run --maxWorkers=2 tests/unit/voiceMultiSlotCoordinator.test.ts -t "external session release starts queued voice work once"`. R5 red:14–20 failed after confirming three remaining holders. G5 green:5–10 passed. Each excluded 27 cases by name.

```text
red
9:     × external session release starts queued voice work once (cancelled) 1026ms
10:     × external session release starts queued voice work once (completed) 1003ms
14: FAIL  tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > external session release starts queued voice work once (cancelled)
15: FAIL  tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > external session release starts queued voice work once (completed)
16:AssertionError: expected "vi.fn()" to be called once, but got 0 times
17: ❯ tests/unit/voiceMultiSlotCoordinator.test.ts:277:66
18:    275|       expect(pool.runningCount()).toBe(3);
19:    276|       expect(holders[0].running()).toEqual([]);
20:    277|       await vi.waitFor(() => expect(runtime.startBackgroundTask).toHav…
28: Test Files  1 failed (1)
29:      Tests  2 failed | 27 skipped (29)
30:   Start at  01:56:34
31:   Duration  4.93s (tests 43%, import 29%, transform 27%)
33:exit=1
green
2: RUN  v5.1.2 /workspace/code-agent
5: Test Files  1 passed (1)
6:      Tests  2 passed | 27 skipped (29)
7:   Start at  01:56:39
8:   Duration  3.07s (import 47%, transform 44%, tests 8%, setup 1%)
10:exit=0
```

### Public checks

Q5 `npx vitest run --maxWorkers=2 tests/unit/voiceMultiSlotCoordinator.test.ts tests/unit/voiceTaskSlotLedger.test.ts tests/unit/voiceTaskResultProjector.test.ts tests/unit/services/commandCenter/crossSessionCapacity.test.ts` passed 46/46. S5 `npx vitest run --maxWorkers=2 tests/unit/services/voice tests/unit/services/commandCenter tests/unit/voiceMultiSlotCoordinator.test.ts tests/unit/services/commandCenter/crossSessionCapacity.test.ts tests/unit/voiceTaskSlotLedger.test.ts tests/unit/voiceDirectedSteerCancel.test.ts tests/unit/voiceSpeakerProtocol.test.ts tests/unit/voiceWorkEvidenceGate.test.ts tests/unit/voiceTaskResultProjector.test.ts --reporter=verbose` passed 412/412 including Q5, 37 files, zero failed or skipped in both runs. S5 directly ran the listed public suites because mq-focus.py was absent. L5 ran `npm run typecheck`, `npx eslint src/host/services/voice/voiceAgentCoordinator.ts tests/unit/voiceMultiSlotCoordinator.test.ts`, `node scripts/host-chinese-error-ratchet.mjs`, `node scripts/attention-budget-ratchet.mjs` and `npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path`.

```text
targeted
2: RUN  v5.1.2 /workspace/code-agent
5: Test Files  4 passed (4)
6:      Tests  46 passed (46)
7:   Start at  01:55:00
8:   Duration  13.21s (transform 74%, import 19%, tests 6%)
10:exit=0
suite
20: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > external session release starts queued voice work once (cancelled) 116ms
21: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > external session release starts queued voice work once (completed) 104ms
22: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > ignores a late Queue answer after the original binding was disposed 1ms
23: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > never launches a targeted queued cancellation on external release 1ms
24: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > reserves one opening for only the first of two waiters 52ms
25: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > reuses the reservation after manager setup fails 53ms
26: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > drops a replaced binding during manager setup 1ms
27: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > drops a replaced binding during payload setup 52ms
28: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > keeps ordinary queued work after hangup and notifies once without speech 108ms
32: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > creates and stops nothing after overflow answer 暂不创建 with 0 running tasks 1ms
33: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > creates and stops nothing after overflow answer 暂不创建 with 1 running tasks 1ms
34: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > creates and stops nothing after overflow answer timeout with 0 running tasks 0ms
35: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > queues only after the Queue answer and starts when a slot frees 52ms
44: ✓ tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > fails loudly and starts the same-lane successor when a voice run stops reporting terminal events 4ms
58513: Test Files  37 passed (37)
58514:      Tests  412 passed (412)
58515:   Start at  01:55:15
58516:   Duration  76.09s (import 45%, transform 28%, tests 26%)
type
2:> code-agent@0.35.0 typecheck
3:> node node_modules/typescript7/bin/tsc --noEmit
5:exit=0
lint
1:exit=0
host
1:[host-chinese-error-ratchet] 扫描 602 个 host 源文件
2:[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
3:[host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
4:[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
5:exit=0
attention
1:[attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
2:[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
3:[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
4:[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
5:exit=0
receipt
1:docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json
2:exit=0
```

### Pending gates and judgment calls

P5 ran once at the repository root with `node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"`.

```text
P5 stdout
1:MISSING
NOT_RUN gates:fast / private-inputs / mini
```

Downstream full gate, mini focus wrapper and CI on the delivered commit pending. CI establishes only its explicit jobs. Evidence-only r3, no UI or model-visible change, so no affected browser E2E or new prompt receipt. Cloud delivery rules govern this update. The original mini-only acceptance remains open.

## Rework r4 (2026-12-29)

Ran on mini, 2026-12-30 UTC. Tested code `218797ab5da1cb1526155694aabf260c1f1449cc`. Commits after it change documents only. Voice upstream simulated on loopback in every run below. Host, slot pool, executor, model calls, database and renderer were real. No device, speech accuracy or paid voice provider claim.

### Why r1 to r3 did not pass

All three ran in a Linux cloud container. It had no driver, fixture, model configuration or capability list, so both Web runs stayed at 0 of 2 while unit tests were repeated. This round ran on mini and started from the live app. The live app then showed two defects that the unit tests could not show, because their fixtures differed from stored data.

1. The report file was correct, yet the job ended as failed. The delivery check read “待补测” (still to be tested) as the unfilled placeholder “待补”. Fixed in `9630c13fcf`, reusing the rule and test already in flight on `mq/p3-1220-deliverablediskcheck-ts-716418-systemic`.
2. The job succeeded, yet the chat stopped after point one with “…剩下的在屏幕上。”. A background answer is stored with `is_meta=1` and never rendered. The chat shows only the result row, and the host filled that row with the 120-character spoken text. Fixed in `218797ab5d`. The row now carries the cleaned full report with the 1,500-character limit already used for text jobs. Speech keeps its own short version.

`7d4922bab2` was a wrong first attempt at the second defect. It matched by message id, and its test used a visible answer, so it was green while the live run on that commit still showed the cut text (`~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-zh3/08-final-reopened.png`). `218797ab5d` removes it.

### Host check and preflight

- `~/.ship/capabilities/WORKER-CAPS.md` found. `headless-web-build` and `dev-slots` listed as passed.
- Driver `~/work/fleet-console/mini/bin/neo-realrun.mjs` found. Fixture `~/work/fleet-console/mini/fixtures/realrun/项目周报.md` found. Model choice `~/.ship/grab/realrun-dev-model` found, value xiaomi.
- `npm run build:renderer` exit 0 on the tested commit. The driver bundles the server from the worktree at start. `tested-sha.txt` in each run directory holds the commit and a clean `git status`.
- Resolved model in every driver run `neohorse-1.5-flash-preview`, HTTP 200.

### Runs, including the ones that did not count

| Directory | Commit | Result |
|---|---|---|
| r4-zh | 209ba43d37 | Queue, release, one start and running shown. Job ended failed, defect 1. Call closed by stopping the server, not by the end command |
| r4-zh2 | 9630c13fcf | Whole path ran. Chat showed point one only, defect 2 |
| r4-zh3 | 7d4922bab2 | Whole path ran. Chat still cut, first attempt wrong |
| r4-zh4 | 218797ab5d | **Chinese, complete** |
| r4-en | 218797ab5d | **English, complete**, then the three neighbouring cases of item 3 |
| r4-zh-control | 218797ab5d without the registration | Not counted. The holder was still finishing when my 60 s wait ended |
| r4-zh-control2 | 218797ab5d without the registration | Control. Never started in 90 s |

## 验收①

At VoiceTaskSlotLedger creation in voiceAgentCoordinator.ts connect onCapacityAvailable following sessionCommandCenter.ts. When global capacity returns, send each still-pending, nonterminal admitted item through launchAdmittedRun. Trace IDs and show the callback uses the existing reservation.

**03a598315264d9e5** “src/host/services/voice/voiceAgentCoordinator.ts 第 108 行附近创建 VoiceTaskSlotLedger 时接上 onCapacityAvailable（参照 sessionCommandCenter.ts 第 540 行的做法），全局池有空位后，对仍未终结的排队工作项调用 launchAdmittedRun”

Entry `src/host/services/voice/voiceAgentCoordinator.ts:109`, then `launchQueuedSlots` and `launchAdmittedRun`. Input, holder answered in its own session. Expected, the queued ID starts on the slot that opened. Observed output, `~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-zh4/transcript.txt`, tier real-runtime.

```text
2026-12-30T08:31:18.485Z client-frames.jsonl:11 host->client {"type":"work.upsert","item":{"id":"voice-work-1798619478484-80e3rh","title":"周报","shortName":"周报","laneKey":"weekly","submissionKey":"weekly-turn","dispatchOrigin":"function_call","status":"queued"}}
2026-12-30T08:31:23.517Z steps.jsonl:10 transition {"holders":{"session-work-1798619401221-zw0glr":"running","session-work-1798619408659-goxk7x":"running","session-work-1798619433145-0z4f9p":"running","session-work-1798619440850-5ww51n":"running"},"voice":"queued","socketOpen":true}
2026-12-30T08:31:32.974Z client-frames.jsonl:12 host->client {"type":"work.upsert","item":{"id":"voice-work-1798619478484-80e3rh","title":"周报","shortName":"周报","laneKey":"weekly","submissionKey":"weekly-turn","dispatchOrigin":"function_call","status":"running"}}
2026-12-30T08:31:32.974Z realrun/server-1.log:14144 INFO [VoiceCoordinator] voice work dispatched {  workItemId: 'voice-work-1798619478484-80e3rh', shortName: '周报', laneKey: 'weekly', voiceSessionId: 'voice-1798619476695-1', neoSessionId: 'session_1798619362749_f6a2ff03' }
2026-12-30T08:31:33.091Z steps.jsonl:11 transition {"holders":{"session-work-1798619401221-zw0glr":"running","session-work-1798619408659-goxk7x":"completed","session-work-1798619433145-0z4f9p":"running","session-work-1798619440850-5ww51n":"running"},"voice":"queued>running","socketOpen":true}
2026-12-30T08:32:42.728Z steps.jsonl:12 transition {"holders":{"session-work-1798619401221-zw0glr":"running","session-work-1798619408659-goxk7x":"completed","session-work-1798619433145-0z4f9p":"running","session-work-1798619440850-5ww51n":"running"},"voice":"queued>running>done","socketOpen":true}
2026-12-30T08:33:04.615Z steps.jsonl:17 transition {"holders":{"session-work-1798619401221-zw0glr":"running","session-work-1798619408659-goxk7x":"completed","session-work-1798619433145-0z4f9p":"running","session-work-1798619440850-5ww51n":"running"},"voice":"queued>running>done","socketOpen":false}
```

Four jobs ran before the release. One holder completed, three stayed, and the voice job took the free slot. The unit case checks the reservation itself, one `acquire` for this ID and never more than four running.

## 验收②

Add a regression named “external session release starts queued voice work once”. Four different other session ledgers each admit one job in the shared pool. No local work. Answer 排队 / Queue for the report, observe queued and zero starts, then settle exactly one external job as cancelled or completed. Parameterize both outcomes. Assert running on the same ID, one manager invocation with the original session and prompt, three holders plus that job, never over four. Repeated settlement must not start it again. No manual wake, local settlement, timeout advancement or injected running event. It must fail without the fix.

**fccd50b296a3044e** “新增回归测试：全局 4 个槽被其他会话账本占满，语音任务选「排队」，其中一个其他会话的任务结束或取消后，该语音工作项由 queued 变为 running 且只启动一次；去掉修复后该测试失败”

Both cases, cancelled and completed, passed on the tested commit. Both failed without the registration, see 反向变异 below. Raw `~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-checks/final-targeted.vitest.json`.

```text
 ✓ tests/unit/voiceTaskSlotLedger.test.ts (6 tests) 10ms
 ✓ tests/unit/voiceTaskResultProjector.test.ts (10 tests) 14ms
 ✓ tests/unit/services/commandCenter/crossSessionCapacity.test.ts (1 test) 6ms
 ✓ tests/unit/voiceMultiSlotCoordinator.test.ts (31 tests) 1182ms
 Test Files  4 passed (4)
      Tests  48 passed (48)
exit=0
```

## 验收③

Independently verify 暂不创建 / Not now creates nothing, targeted cancel_task while queued prevents later startup, and a local voice completion still starts its successor exactly once after global wakeups flush. Check one opening with two waiters, no stale launch after forced disposal, and capacity reuse on setup failure. Keep the existing recovery cases green.

**c2ea6d5e28bc5449** “相邻场景不受影响：选「暂不创建」不派单；排队中被用户取消的工作项在槽位释放后不启动；本语音会话自己的任务结束时照常接续且不重复启动”

Ran live in the English instance after its main run was saved. Entry, the same voice socket and question card. Raw `~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-en/neighbors.txt`, tier real-runtime. `base` 1 is the main run's own start.

- Not now. Expected no job. Observed dispatch count stayed 1, no work frame, no menu.md.
- Queue, then cancel_task, then a holder released its slot. Expected no start. Observed Gate stayed cancelled, count stayed 1, three jobs left running, no parking.md.
- Lunch took the last slot and Door waited. Expected one start when Lunch ended. Observed Lunch done 08:46:48.873Z, Door running 08:46:48.881Z, count 2 to 3, Door done 08:48:11.818Z.

```text
2026-12-30T08:43:29.979Z ui-requests.jsonl:13 POST /api/user-question/response {"requestId":"q-1798620208901-751acef0","answers":{"Background tasks full":"Not now"}}
2026-12-30T08:43:33.994Z steps.jsonl:22 not-now {"base": 1, "dispatched": 1, "upserts": [], "running": ["session-work-1798619670511-udzbly", "session-work-1798619703649-ccqvfo", "session-work-1798619905083-71wyxa", "session-work-1798620152769-ei8r6v"], "menuFile": false}
2026-12-30T08:43:34.580Z client-frames.jsonl:56 host->client {"type": "work.upsert", "item": {"id": "voice-work-1798620214579-4kfe09", "title": "Gate", "shortName": "Gate", "laneKey": "parking", "submissionKey": "parking-turn", "dispatchOrigin": "function_call", "status": "queued"}}
2026-12-30T08:43:34.630Z peer-frames.jsonl:97 peer->host cancel_task {"target":"Gate"}
2026-12-30T08:43:34.632Z client-frames.jsonl:59 host->client {"type": "work.upsert", "item": {"id": "voice-work-1798620214579-4kfe09", "title": "Gate", "shortName": "Gate", "laneKey": "parking", "submissionKey": "parking-turn", "dispatchOrigin": "function_call", "status": "cancelled"}}
2026-12-30T08:43:53.442Z steps.jsonl:27 cancelled-after-release {"dispatched": 1, "upserts": ["voice-work-1798620214579-4kfe09 Gate queued", "voice-work-1798620214579-4kfe09 Gate cancelled"], "running": ["session-work-1798619703649-ccqvfo", "session-work-1798619670511-udzbly", "session-work-1798619905083-71wyxa"], "parkingFile": false}
2026-12-30T08:43:53.741Z realrun/server-1.log:33857 INFO [VoiceCoordinator] voice work dispatched {  workItemId: 'voice-work-1798620233740-ggv2yz', shortName: 'Lunch', laneKey: 'lunch', voiceSessionId: 'voice-1798620177223-2', neoSessionId: 'session_1798619611484_808689e5' }
2026-12-30T08:43:53.742Z client-frames.jsonl:65 host->client {"type": "work.upsert", "item": {"id": "voice-work-1798620233740-ggv2yz", "title": "Lunch", "shortName": "Lunch", "laneKey": "lunch", "submissionKey": "lunch-turn", "dispatchOrigin": "function_call", "status": "queued"}}
2026-12-30T08:43:53.742Z client-frames.jsonl:67 host->client {"type": "work.upsert", "item": {"id": "voice-work-1798620233740-ggv2yz", "title": "Lunch", "shortName": "Lunch", "laneKey": "lunch", "submissionKey": "lunch-turn", "dispatchOrigin": "function_call", "status": "running"}}
2026-12-30T08:43:54.466Z client-frames.jsonl:77 host->client {"type": "work.upsert", "item": {"id": "voice-work-1798620234465-bkh9i3", "title": "Door", "shortName": "Door", "laneKey": "door", "submissionKey": "door-turn", "dispatchOrigin": "function_call", "status": "queued"}}
2026-12-30T08:46:48.873Z client-frames.jsonl:78 host->client {"type": "work.upsert", "item": {"id": "voice-work-1798620233740-ggv2yz", "title": "Lunch", "shortName": "Lunch", "laneKey": "lunch", "submissionKey": "lunch-turn", "dispatchOrigin": "function_call", "status": "done"}}
2026-12-30T08:46:48.881Z client-frames.jsonl:79 host->client {"type": "work.upsert", "item": {"id": "voice-work-1798620234465-bkh9i3", "title": "Door", "shortName": "Door", "laneKey": "door", "submissionKey": "door-turn", "dispatchOrigin": "function_call", "status": "running"}}
2026-12-30T08:46:48.881Z realrun/server-1.log:42583 INFO [VoiceCoordinator] voice work dispatched {  workItemId: 'voice-work-1798620234465-bkh9i3', shortName: 'Door', laneKey: 'door', voiceSessionId: 'voice-1798620177223-2', neoSessionId: 'session_1798619611484_808689e5' }
2026-12-30T08:48:11.818Z client-frames.jsonl:96 host->client {"type": "work.upsert", "item": {"id": "voice-work-1798620234465-bkh9i3", "title": "Door", "shortName": "Door", "laneKey": "door", "submissionKey": "door-turn", "dispatchOrigin": "function_call", "status": "done"}}
2026-12-30T08:48:17.110Z steps.jsonl:34 own-finished {"dispatched": 3, "upserts": ["voice-work-1798620214579-4kfe09 Gate queued", "voice-work-1798620214579-4kfe09 Gate cancelled", "voice-work-1798620233740-ggv2yz Lunch queued", "voice-work-1798620233740-ggv2yz Lunch running", "voice-work-1798620234465-bkh9i3 Door queued", "voice-work-1798620233740-ggv2yz Lunch done", "voice-work-1798620234465-bkh9i3 Door running", "voice-work-1798620234465-bkh9i3 Door done"], "running": ["session-work-1798619670511-udzbly", "session-work-1798619703649-ccqvfo", "session-work-1798619905083-71wyxa"], "socketOpen": true, "logs": ["server-1.log:16354:2026-12-30T08:39:33.662Z INFO [VoiceCoordinator] voice work dis…
```

One opening with two waiters, forced disposal during setup, and capacity reuse after a setup failure are unit cases in `tests/unit/voiceMultiSlotCoordinator.test.ts`, all passed in the same targeted run.

## 验收④

With the call active after item 2, feed a task-ID-specific assistant conclusion through the registered observer, then task_completed twice. Assert one attributed narration with that conclusion and one chat projection, never the queue acknowledgement. Test endVoiceDispatch while queued separately. The explicitly queued ordinary task survives and starts once after release if no new call replaces it. Expect terminal projection and one post-call notification, no speech or replacement launch. Preserve the evidence check. Item 5 must demonstrate the active-call chat result beyond mocks.

**e24937bae1e1c8c9** “通话仍在时排队任务启动后结果能在通话或聊天里回报；排队期间挂断的处理沿用现有产品约定，并有测试写明该行为”

- Active call, unit. “external session release starts queued voice work once” asserts one narration and one chat projection after a doubled completion.
- Active call, whole report. New cases “shows the whole report in chat while speech gets the short version (zh)” and “(en)” run queue, release, completion and chat projection with hidden rows as stored in production. Raw red and green under “Red and green for the two defects”.
- Hangup while queued. “keeps ordinary queued work after hangup and notifies once without speech” passed.
- Beyond mocks. In both live runs the socket was open when the reopened chat showed the full report, and the `end` command followed later. See 真实运行.

Raw `~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-checks/final-targeted.vitest.json`.

```text
 Test Files  5 passed (5)
      Tests  84 passed (84)
exit=0
```

## 验收⑤

Expected gain: The caller who chose Queue gets the report when capacity returns without asking again — proven by the isolated bilingual Web runs below through voiceAgentCoordinator.ts launchAdmittedRun, with the real dogfood executor and a controlled realtime peer. The setup text of this item is quoted in full in the first section of this file.

**070d7d187c75ecd1** “Expected gain: 语音里选了排队的任务会在有空位时真正开始并回报结果，不再无声卡住”

Same steps, same driver, same model. Window, 90 s after the released holder settled. Denominator, one queued voice job per run. Raw `~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-checks/measure.json`.

| Reading | Before, registration removed | After, Chinese | After, English |
|---|---|---|---|
| Holder settled | 2026-12-30T09:18:05.369Z | 2026-12-30T08:31:32.962Z | 2026-12-30T08:39:33.649Z |
| Queued job running | never in 90 s | 2026-12-30T08:31:32.974Z | 2026-12-30T08:39:33.662Z |
| Release to running | none | 12 ms | 13 ms |
| Starts | 0 | 1 | 1 |
| Report in chat | none | full | full |

Started and reported, 0 of 1 before and 2 of 2 after. Two runs show the behaviour, not a latency distribution. Control output `~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-zh-control2/control-window.json`, removed line `~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-zh-control2/control.diff`, page `~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-zh-control2/06-still-queued.png`.

```text
0s queued dispatched=0 running=3 socketOpen=true
10s queued dispatched=0 running=3 socketOpen=true
20s queued dispatched=0 running=3 socketOpen=true
30s queued dispatched=0 running=3 socketOpen=true
40s queued dispatched=0 running=3 socketOpen=true
50s queued dispatched=0 running=3 socketOpen=true
60s queued dispatched=0 running=3 socketOpen=true
70s queued dispatched=0 running=3 socketOpen=true
80s queued dispatched=0 running=3 socketOpen=true
90s last reading queued dispatched=0 running=3 socketOpen=true
```

## 验收⑥

Back up the edited coordinator outside the repo. Remove just the new registration, rerun `npx vitest run --maxWorkers=2 tests/unit/voiceMultiSlotCoordinator.test.ts -t "external session release starts queued voice work once"`, and require a missing start after confirmed external release. Paste raw red lines under ## 反向变异 and cite them here and in item 2. Restore from the backup without checkout and rerun to green.

Red with 2 failed, then restored byte-equal and green with 2 passed. Raw lines below in 反向变异.

## 反向变异

Tier hermetic-protocol. Registration removed on `218797ab5da1cb1526155694aabf260c1f1449cc`. Backup in /tmp, restored with cp. Raw `~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-mutation/red.txt`, `red.mutation.json`, `restore.txt`, `green.txt`, `green.vitest.json`.

```diff
--- a/src/host/services/voice/voiceAgentCoordinator.ts
+++ b/src/host/services/voice/voiceAgentCoordinator.ts
-    onCapacityAvailable: (slots) => launchQueuedSlots(state, slots),
```

```text
     × external session release starts queued voice work once (cancelled) 1010ms
     × external session release starts queued voice work once (completed) 1006ms
 FAIL  tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > external session release starts queued voice work once (cancelled)
 FAIL  tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > external session release starts queued voice work once (completed)
AssertionError: expected "vi.fn()" to be called once, but got 0 times
 ❯ tests/unit/voiceMultiSlotCoordinator.test.ts:277:66
exit=1
restored byte-equal
 Test Files  1 passed (1)
exit=0
```

The assertion at line 277 is the missing start. It comes after the test confirmed three remaining holders.

### Red and green for the two defects

Defect 2, whole report in chat. Host file put back to `9630c13fcf`, then restored. Raw `~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-checks/full-report-red.txt` and `full-report-green.txt`.

```text
     × shows the whole report in chat while speech gets the short version (zh) 109ms
     × shows the whole report in chat while speech gets the short version (en) 104ms
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > shows the whole report in chat while speech gets the short version (zh)
AssertionError: expected '周报已写入 summary.md，三点如下：\n1. 本周进展\n24 条…' to be '周报已写入 summary.md，三点如下：\n\n**1. 本周进展**…' // Object.is equality
 FAIL  tests/unit/voiceMultiSlotCoordinator.test.ts > voice multi-slot coordinator > shows the whole report in chat while speech gets the short version (en)
AssertionError: expected 'Saved summary.md. Three points:\n1. P…' to be 'Saved summary.md. Three points:\n\n**…' // Object.is equality
      Tests  2 failed | 82 passed (84)
exit=1
      Tests  84 passed (84)
exit=0
```

Defect 1, “待补测” read as a placeholder. Raw `~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-checks/pending-marker-red.txt` and `pending-marker-green.txt`.

```text
 × tests/unit/agent/runtime/deliverableDiskCheckPendingMarker.test.ts > report.md accepts status text 剩余 6 条待补测 16ms
 × tests/unit/agent/runtime/deliverableDiskCheckPendingMarker.test.ts > report.md accepts status text | 待补测 | 6 | 4ms
 × tests/unit/agent/runtime/deliverableDiskCheckPendingMarker.test.ts > report.md accepts status text 待补录、待补发 1ms
 × tests/unit/agent/runtime/deliverableDiskCheckPendingMarker.test.ts > report.docx accepts status text 待补测 139ms
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 4 ⎯⎯⎯⎯⎯⎯⎯
AssertionError: expected 'repair' to be 'pass' // Object.is equality
      Tests  4 failed | 4 passed (8)
exit=1
      Tests  8 passed (8)
exit=0
```

## 真实运行

Tier real-runtime. Model xiaomi/neohorse-1.5-flash-preview. Commands per language, run from the worktree.

```sh
CODE_AGENT_VOICE_UPSTREAM_URL_OVERRIDE=ws://127.0.0.1:<port> DASHSCOPE_API_KEY=<dummy> node ~/work/fleet-console/mini/bin/neo-realrun.mjs start --wt "$PWD" --out "$OUT" --lang zh   # and --lang en in a fresh directory
node ~/work/fleet-console/mini/bin/neo-realrun.mjs create-session --out "$OUT" --title "$TITLE" --working-directory "$workspace"   # five times
node ~/work/fleet-console/mini/bin/neo-realrun.mjs run --out "$OUT" --session "$ID" --prompt "$PROMPT"   # four holders
zsh ~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-tools/drive.sh r4-zh4   # dial, choose Queue, answer one holder, follow to the end, reopen the chat
```

Chinese, `~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-zh4/transcript.txt`. Each line gives time, captured file and line, then the record.

```text
voice session session_1798619362749_f6a2ff03
work item voice-work-1798619478484-80e3rh
occupied before release:
  session-work-1798619433145-0z4f9p running
  session-work-1798619408659-goxk7x running
  session-work-1798619440850-5ww51n running
  session-work-1798619401221-zw0glr running
queued: dispatched=0 upserts=queued socketOpen=true

2026-12-30T08:31:16.706Z realrun/server-1.log:13683 WARN [RealtimeVoice] voice upstream URL override active (dev only) { override: 'ws://127.0.0.1:60038' }
2026-12-30T08:31:16.743Z client-frames.jsonl:2 host->client {"type":"state","state":"live"}
2026-12-30T08:31:16.823Z client-frames.jsonl:3 client->host {"binaryBytes":640,"silentPcm16kMono":true}
2026-12-30T08:31:17.326Z peer-frames.jsonl:5 peer->host {"event_id":"evt_f15dd0af-ac54-46fd-a1c3-005d2118d2fa","type":"conversation.item.input_audio_transcription.completed","item_id":"item_weekly_1","transcript":"帮我整理本周周报"}
2026-12-30T08:31:17.330Z db:messages {"id":"voice-user-1798619477330-a5vl4u","role":"user","isMeta":0,"content":"帮我整理本周周报"}
2026-12-30T08:31:17.332Z peer-frames.jsonl:8 peer->host {"event_id":"evt_73cf78cb-27d5-4a00-a0a3-1a3c0e63aa6d","type":"response.function_call_arguments.done","response_id":"resp_1_2e759af1","call_id":"call_weekly_1","name":"delegate_task","arguments":"{\"title\":\"周报\",\"short_name\":\"周报\",\"lane_key\":\"weekly\",\"submission_key\":\"weekly-turn\",\"prompt\":\"从项目周报.md 提炼本周进展、待测数量和灰度前提，写入 summary.md 并在聊天里汇报这三点。\"}"}
2026-12-30T08:31:17.338Z realrun/server-1.log:13726 INFO [RealtimeVoice] realtime voice tool call accepted {  provider: 'dashscope-qwen-omni', responseId: 'resp_1_2e759af1', callId: 'call_weekly_1', origin: 'function_call', toolName: 'delegate_task' }
2026-12-30T08:31:18.484Z ui-requests.jsonl:5 POST /api/user-question/response {"requestId":"q-1798619477343-215f8032","answers":{"任务已满":"排队"}}
2026-12-30T08:31:18.485Z client-frames.jsonl:11 host->client {"type":"work.upsert","item":{"id":"voice-work-1798619478484-80e3rh","title":"周报","shortName":"周报","laneKey":"weekly","submissionKey":"weekly-turn","dispatchOrigin":"function_call","status":"queued"}}
2026-12-30T08:31:18.546Z ui-requests.jsonl:6 POST /api/user-question/response HTTP 200
2026-12-30T08:31:23.238Z ui-requests.jsonl:8 POST /api/user-question/response {"requestId":"q-1798619415848-991e64ac","answers":{"提醒时段":"上午"}}
2026-12-30T08:31:23.260Z ui-requests.jsonl:9 POST /api/user-question/response HTTP 200
2026-12-30T08:31:23.517Z steps.jsonl:10 transition {"holders":{"session-work-1798619401221-zw0glr":"running","session-work-1798619408659-goxk7x":"running","session-work-1798619433145-0z4f9p":"running","session-work-1798619440850-5ww51n":"running"},"voice":"queued","socketOpen":true}
2026-12-30T08:31:32.974Z client-frames.jsonl:12 host->client {"type":"work.upsert","item":{"id":"voice-work-1798619478484-80e3rh","title":"周报","shortName":"周报","laneKey":"weekly","submissionKey":"weekly-turn","dispatchOrigin":"function_call","status":"running"}}
2026-12-30T08:31:32.974Z realrun/server-1.log:14144 INFO [VoiceCoordinator] voice work dispatched {  workItemId: 'voice-work-1798619478484-80e3rh', shortName: '周报', laneKey: 'weekly', voiceSessionId: 'voice-1798619476695-1', neoSessionId: 'session_1798619362749_f6a2ff03' }
2026-12-30T08:31:33.000Z db:messages {"id":"18bf815e-58e1-46e6-a9a5-02d246dabb8f","role":"user","isMeta":1,"content":"从项目周报.md 提炼本周进展、待测数量和灰度前提，写入 summary.md 并在聊天里汇报这三点。","voiceDispatch":{"title":"周报","workItemId":"voice-work-1798619478484-80e3rh","origin":"function_call"}}
2026-12-30T08:31:33.091Z steps.jsonl:11 transition {"holders":{"session-work-1798619401221-zw0glr":"running","session-work-1798619408659-goxk7x":"completed","session-work-1798619433145-0z4f9p":"running","session-work-1798619440850-5ww51n":"running"},"voice":"queued>running","socketOpen":true}
2026-12-30T08:32:42.533Z client-frames.jsonl:13 host->client {"type":"work.upsert","item":{"id":"voice-work-1798619478484-80e3rh","title":"周报","shortName":"周报","laneKey":"weekly","submissionKey":"weekly-turn","dispatchOrigin":"function_call","status":"done"}}
2026-12-30T08:32:42.533Z db:messages {"id":"voice-task-result-1798619562533-9welug","role":"system","isMeta":0,"content":"[任务结果] 周报｜已完成｜已按 `项目周报.md`（周期 2026-12-07 至 12-11）提炼，写入 `summary.md`，回读核对无误。三点如下：\n\n**1. 本周进展**\n- 导入流程共 24 条，测试组已验证 18 条，全部通过\n- 文档组完成新手指南初稿\n- 客服组补充了工单升级说明，待导入测试结束后一起校对\n\n**2. 待测数量**\n- 剩余 6 条待补测：4 条涉及空字段，2 条涉及旧版本导出的附件\n\n**3. 灰度前提**\n- 前提一：完成剩余 6 条导入测试\n- 前提二：客服负责人确认新版回退指引\n- 时间点：周然 12/15 前补齐旧版样例，林青 12/16 前复核回退指引；灰度暂定 12/17，两个前提都满足后再发通知","voiceWorkSettled":{"workItemId":"voice-work-1798619478484-80e3rh","title":"周报","outcome":"done"}}
2026-12-30T08:32:42.533Z peer-frames.jsonl:18 host->peer {"type":"message","role":"user","content":[{"type":"input_text","text":"[BACKEND] 「周报」做完了。已按 项目周报.md（周期 2026-12-07 至 12-11）提炼，写入 summary.md，回读核对无误。三点如下：\n1.…剩下的在屏幕上。"}]}
2026-12-30T08:32:42.728Z steps.jsonl:12 transition {"holders":{"session-work-1798619401221-zw0glr":"running","session-work-1798619408659-goxk7x":"completed","session-work-1798619433145-0z4f9p":"running","session-work-1798619440850-5ww51n":"running"},"voice":"queued>running>done","socketOpen":true}
2026-12-30T08:33:02.894Z client-frames.jsonl:22 client->host {"type":"end"}
2026-12-30T08:33:04.615Z steps.jsonl:17 transition {"holders":{"session-work-1798619401221-zw0glr":"running","session-work-1798619408659-goxk7x":"completed","session-work-1798619433145-0z4f9p":"running","session-work-1798619440850-5ww51n":"running"},"voice":"queued>running>done","socketOpen":false}
2026-12-30T08:33:05.442Z steps.jsonl:18 ended {"liveBeforeEnd":true,"activeAfterEnd":false,"dispatched":1,"accepted":1,"override":1}
```

Visible chat in the reopened fifth session, socketOpen=true, call active=true, dispatch count 1, `~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-zh4/final.json`.

```text
00:31
语音
帮我整理本周周报
周报

从项目周报.md 提炼本周进展、待测数量和灰度前提，写入 summary.md 并在聊天里汇报这三点。

已按 项目周报.md（周期 2026-12-07 至 12-11）提炼，写入 summary.md
，回读核对无误。三点如下：

1. 本周进展

导入流程共 24 条，测试组已验证 18 条，全部通过
文档组完成新手指南初稿
客服组补充了工单升级说明，待导入测试结束后一起校对

2. 待测数量

剩余 6 条待补测：4 条涉及空字段，2 条涉及旧版本导出的附件

3. 灰度前提

前提一：完成剩余 6 条导入测试
前提二：客服负责人确认新版回退指引
时间点：周然 12/15 前补齐旧版样例，林青 12/16 前复核回退指引；灰度暂定 12/17，两个前提都满足后再发通知
summary.md
草稿
发布这一版
```

### 真实运行 English

Tier real-runtime, same commit and commands with `--lang en`, `~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-en/transcript.txt`.

```text
voice session session_1798619611484_808689e5
work item voice-work-1798619951955-s4kqf6
occupied before release:
  session-work-1798619693503-kmxead running
  session-work-1798619703649-ccqvfo running
  session-work-1798619670511-udzbly running
  session-work-1798619905083-71wyxa running
queued: dispatched=0 upserts=queued socketOpen=true

2026-12-30T08:39:10.219Z realrun/server-1.log:15969 WARN [RealtimeVoice] voice upstream URL override active (dev only) { override: 'ws://127.0.0.1:63200' }
2026-12-30T08:39:10.291Z client-frames.jsonl:2 host->client {"type":"state","state":"live"}
2026-12-30T08:39:10.399Z client-frames.jsonl:3 client->host {"binaryBytes":640,"silentPcm16kMono":true}
2026-12-30T08:39:10.900Z peer-frames.jsonl:5 peer->host {"event_id":"evt_be232c44-4189-4e54-82da-78118fe48bd0","type":"conversation.item.input_audio_transcription.completed","item_id":"item_weekly_1","transcript":"Help me prepare this week's report."}
2026-12-30T08:39:10.904Z db:messages {"id":"voice-user-1798619950904-6v766q","role":"user","isMeta":0,"content":"Help me prepare this week's report."}
2026-12-30T08:39:10.915Z peer-frames.jsonl:8 peer->host {"event_id":"evt_910cf3f3-1c1f-4bc3-b6d1-1d2924e0a494","type":"response.function_call_arguments.done","response_id":"resp_1_2ea31a0c","call_id":"call_weekly_1","name":"delegate_task","arguments":"{\"title\":\"Report\",\"short_name\":\"Report\",\"lane_key\":\"weekly\",\"submission_key\":\"weekly-turn\",\"prompt\":\"Extract this week's progress, remaining test count and rollout prerequisites from 项目周报.md, write summary.md and report the three points in chat.\"}"}
2026-12-30T08:39:10.917Z realrun/server-1.log:16017 INFO [RealtimeVoice] realtime voice tool call accepted {  provider: 'dashscope-qwen-omni', responseId: 'resp_1_2ea31a0c', callId: 'call_weekly_1', origin: 'function_call', toolName: 'delegate_task' }
2026-12-30T08:39:11.956Z client-frames.jsonl:11 host->client {"type":"work.upsert","item":{"id":"voice-work-1798619951955-s4kqf6","title":"Report","shortName":"Report","laneKey":"weekly","submissionKey":"weekly-turn","dispatchOrigin":"function_call","status":"queued"}}
2026-12-30T08:39:11.956Z ui-requests.jsonl:5 POST /api/user-question/response {"requestId":"q-1798619950922-89cacc5c","answers":{"Background tasks full":"Queue"}}
2026-12-30T08:39:12.056Z ui-requests.jsonl:6 POST /api/user-question/response HTTP 200
2026-12-30T08:39:16.448Z ui-requests.jsonl:8 POST /api/user-question/response {"requestId":"q-1798619735062-47e52979","answers":{"Time":"Morning"}}
2026-12-30T08:39:16.525Z ui-requests.jsonl:9 POST /api/user-question/response HTTP 200
2026-12-30T08:39:16.706Z steps.jsonl:10 transition {"holders":{"session-work-1798619670511-udzbly":"running","session-work-1798619693503-kmxead":"running","session-work-1798619703649-ccqvfo":"running","session-work-1798619905083-71wyxa":"running"},"voice":"queued","socketOpen":true}
2026-12-30T08:39:33.662Z client-frames.jsonl:12 host->client {"type":"work.upsert","item":{"id":"voice-work-1798619951955-s4kqf6","title":"Report","shortName":"Report","laneKey":"weekly","submissionKey":"weekly-turn","dispatchOrigin":"function_call","status":"running"}}
2026-12-30T08:39:33.662Z realrun/server-1.log:16354 INFO [VoiceCoordinator] voice work dispatched {  workItemId: 'voice-work-1798619951955-s4kqf6', shortName: 'Report', laneKey: 'weekly', voiceSessionId: 'voice-1798619950198-1', neoSessionId: 'session_1798619611484_808689e5' }
2026-12-30T08:39:33.675Z db:messages {"id":"6007476d-01a1-4574-a6ac-1e2185fbe8d5","role":"user","isMeta":1,"content":"Extract this week's progress, remaining test count and rollout prerequisites from 项目周报.md, write summary.md and report the three points in chat.","voiceDispatch":{"title":"Report","workItemId":"voice-work-1798619951955-s4kqf6","origin":"function_call"}}
2026-12-30T08:39:33.811Z steps.jsonl:11 transition {"holders":{"session-work-1798619670511-udzbly":"running","session-work-1798619693503-kmxead":"completed","session-work-1798619703649-ccqvfo":"running","session-work-1798619905083-71wyxa":"running"},"voice":"queued>running","socketOpen":true}
2026-12-30T08:41:29.877Z client-frames.jsonl:13 host->client {"type":"work.upsert","item":{"id":"voice-work-1798619951955-s4kqf6","title":"Report","shortName":"Report","laneKey":"weekly","submissionKey":"weekly-turn","dispatchOrigin":"function_call","status":"done"}}
2026-12-30T08:41:29.878Z peer-frames.jsonl:18 host->peer {"type":"message","role":"user","content":[{"type":"input_text","text":"[BACKEND] 「Report」做完了。Done — summary.md is written in the workspace. Here are the three points from 项目周报.md (Cloud Bridge project, Dec 7–11):\n…剩下的在屏幕上。"}]}
2026-12-30T08:41:29.879Z db:messages {"id":"voice-task-result-1798620089879-zgdzbv","role":"system","isMeta":0,"content":"[Task result] Report | finished | Done — `summary.md` is written in the workspace. Here are the three points from 项目周报.md (Cloud Bridge project, Dec 7–11):\n\n1. **This week's progress**: Testing validated 18 of 24 import workflows, all passed. The beginner's guide first draft is done, and support added ticket-escalation notes (proofreading waits for import testing to finish).\n2. **Remaining test count**: 6 tests left — 4 involving empty fields, 2 involving attachments from old-version exports.\n3. **Rollout prerequisites**: Finish the remaining 6 import tests, and have the support lead confirm the new rollback guide. Zhou Ran owes legacy samples by Dec 15, Lin Qing reviews the rollback guide by Dec 16; canary release is tentatively Dec 17, announced only after both prerequisites are met.","voiceWorkSettled":{"workItemId":"voice-work-1798619951955-s4kqf6","title":"Report","outcome":"done"}}
2026-12-30T08:41:30.059Z steps.jsonl:12 transition {"holders":{"session-work-1798619670511-udzbly":"running","session-work-1798619693503-kmxead":"completed","session-work-1798619703649-ccqvfo":"running","session-work-1798619905083-71wyxa":"running"},"voice":"queued>running>done","socketOpen":true}
```

Visible chat, socketOpen=true, `~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-en/visible-text.json`.

```text
00:39
Voice
Help me prepare this week's report.
Report

Extract this week's progress, remaining test count and rollout prerequisites from 项目周报.md, write summary.md and report the three points in chat.

Done — summary.md
 is written in the workspace. Here are the three points from 项目周报.md (Cloud Bridge project, Dec 7–11):

This week's progress: Testing validated 18 of 24 import workflows, all passed. The beginner's guide first draft is done, and support added ticket-escalation notes (proofreading waits for import testing to finish).
Remaining test count: 6 tests left — 4 involving empty fields, 2 involving attachments from old-version exports.
Rollout prerequisites: Finish the remaining 6 import tests, and have the support lead confirm the new rollback guide. Zhou Ran owes legacy samples by Dec 15, Lin Qing reviews the rollback guide by Dec 16; canary release is tentatively Dec 17, announced only after both prerequisites are met.
summary.md
Draft
Publish this version
```

Both languages, one work ID through queued, running and done. One dispatch each. `voiceDispatch.workItemId` equals `voiceWorkSettled.workItemId`. The other three holders kept running. The call was closed with the `end` command afterwards.

### Approvals

None. No approval card appeared in either run. `summary.md` was allowed by the existing rule for writes inside the project folder, `permission_decisions` reason 写入项目目录内, raw `~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-zh4/approvals.json` and `~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-en/approvals.json`. The POST lines above are question answers.

### Produced files

Chinese summary.md.

```text
# 云桥项目本周摘要（提炼自 项目周报.md，周期 2026-12-07 至 2026-12-11）

## 1. 本周进展

- 导入流程共 24 条，测试组已验证 18 条，全部通过。
- 文档组完成新手指南初稿。
- 客服组补充了工单升级说明，待导入测试结束后一起校对。

## 2. 待测数量

- 剩余待补测：6 条（24 条总数 - 已通过 18 条）。
- 其中 4 条涉及空字段，2 条涉及旧版本导出的附件。

## 3. 灰度前提

- 前提一：完成剩余 6 条导入测试。
- 前提二：客服负责人确认新版回退指引。
- 相关时间点：周然 12 月 15 日前补齐旧版样例；林青 12 月 16 日前复核回退指引。
- 灰度日期暂定 12 月 17 日，两个前提都满足后再发通知。
```

English summary.md.

```text
# Weekly Report Summary (Cloud Bridge project, 2026-12-07 – 2026-12-11)

Source: 项目周报.md

## 1. This week's progress
- Testing team validated 18 of the 24 import workflows; all 18 passed.
- Documentation team finished the first draft of the beginner's guide.
- Support team added the ticket-escalation notes; they will be proofread together with the docs once import testing wraps up.

## 2. Remaining test count
- 6 import tests still pending:
  - 4 involve empty fields
  - 2 involve attachments exported from the old version

## 3. Rollout prerequisites (before gray/canary release)
- Complete the remaining 6 import tests.
- Get the support lead to confirm the new rollback guide.
- Supporting actions: Zhou Ran to supply legacy sample files by Dec 15; Lin Qing to review the rollback guide by Dec 16.
- Canary release is tentatively set for Dec 17 and will only be announced after both prerequisites are met.
```

Both state 18 of 24 passed, six left, and the two conditions before rollout, finish testing and confirm the rollback guidance.

### Deviations in the runs

- English holder 4. The model answered the first prompt with “Ready — what would you like me to work on?” and created no job. The miss is kept in `~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-en/realrun/run-4.sse`. I sent the same holder prompt again in the same session, `~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-en/holder-4-retry.txt`. This was setup. The voice request ran once in each language.
- In both languages a holder first sent delegate_task without a required field, see `05-holder-answer.png` (Chinese) and `02-holder4.png` (English). The card said the start did not succeed, and the model corrected it within the same turn.
- The open page did not show the report by itself. My voice client is separate from the page, so the page's own call refresh never ran. I reopened the session with the socket live, as the brief allows.
- The first live try of “Not now” used a nine-character short_name and the tool rejected it. `~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-en/09-not-now-card.png` shows no card and is not used as proof.
- Repeated “做完了” lines to the peer come from my client, which never confirms playback.
- First mutation attempt was never admitted by the shared machine queue and is kept as `~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-mutation/attempt1-not-admitted.txt`.

### Checks on the tested commit

```text
focused 38 delegated to Swarm CI 0
 Test Files  38 passed (38)
      Tests  424 passed (424)
exit=0
eslint, five changed files exit=0
[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
exit=0
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
exit=0
```

- Targeted four files 48 passed, 0 failed, 0 skipped. Directory focus 38 files, 424 passed, 0 failed, 0 skipped.
- `npm run typecheck` ran once locally, exit 0, on the working tree of `7d4922bab2`. `218797ab5d` removes the type and renderer edits of that commit and changes one host file and one test, which CI typechecks on the final commit, 待核.
- No full Vitest, gates:fast or repo-wide lint here, per the build environment.

证据档位：static-contract + hermetic-protocol + real-runtime（voice upstream simulated）

### Cleanup

All servers and browsers I started were stopped with the driver and the harness. `ps` showed no process under these run directories. No other process was touched.

## Siblings

`grep -rn toSpokenSummary src` and the readers of `backgroundTaskResult`.

- Text background jobs. Already write the full report to the same row through `buildSessionTaskResultMessage`. No change needed.
- Voice jobs that end as unverified. Covered, same line in `projectVoiceTaskTerminalResult`.
- Voice jobs that end as failed or cancelled. Not covered on purpose. They show their own short reason.
- Speech text in `voiceNarration.ts`. Not changed. It has to stay short.
- Voice jobs without a file. The chat gets only the outcome mark, and the answer reaches the user through speech. Not covered. Existing behaviour, tested by “纯问答结果不投影空产物卡”.
- “待补” words elsewhere. Covered by the shared pattern in `placeholderMarkers.ts`.
- Capacity release for other ledgers. `sessionCommandCenter.ts` already had the callback. Voice was the only ledger without it.

### UI naming defects

- `…剩下的在屏幕上。`, `（代码已经放到屏幕上了）` and `（表格已经放到屏幕上了）` are Chinese only, so an English caller's speech text contains them. No longer visible in chat after `218797ab5d`. Separate from this ticket.
- Speech instructions contain doubled marks such as “。；” and “。。”. Seen in the peer frames, not on screen.
- No leaked command, path or tool name on the pages. `delegate_task` and `AskUserQuestion` are part of the prompt the brief prescribes.

## Screenshot self-check

Opened every file below. None shows a foreign-language label, internal name, absolute path or raw markdown mark, apart from the prescribed prompt text and the Chinese name of the source file.

- `~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-zh4/01-plugin.png` 实时通话 installed
- `~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-zh4/02-holder4.png` fourth holder waiting for an answer, five sessions listed
- `~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-zh4/03-overflow-card.png` 任务已满 with 排队 and 暂不创建
- `~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-zh4/04-queued.png` fifth session after choosing 排队, all four holders still waiting
- `~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-zh4/05-holder-answer.png` 上午 chosen in the first holder's own session
- `~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-zh4/06-final-live.png` page left open, summary.md opened, report not yet refreshed
- `~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-zh4/07-holder-done.png` released holder finished with its one-sentence draft
- `~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-zh4/08-final-reopened.png` full three-point report and summary.md card
- `~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-en/01-plugin.png` Live voice installed
- `~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-en/02-holder4.png` fourth holder, with the kept miss above the second prompt
- `~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-en/03-overflow-card.png` Background tasks full with Queue and Not now
- `~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-en/04-queued.png` fifth session after Queue, four holders waiting
- `~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-en/05-holder-answer.png` Morning chosen in the first holder's session
- `~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-en/06-final-live.png` page left open, summary.md opened
- `~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-en/07-holder-done.png` released holder finished
- `~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-en/08-final-reopened.png` full three-point report and summary.md card
- `~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-en/10-not-now-card.png` card for the declined job, full report still visible above
- `~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-en/11-own-session-done.png` Lunch reported, Door dispatched, door.md opened
- `~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-zh-control2/06-still-queued.png` control, 90 s after the release and no job in the chat

The queued state has no text of its own in the chat. The session list shows a dot. The proof of queued is the work frame in the transcript.

### Judgment calls

- Two fixes sit outside the listed write paths, `placeholderMarkers.ts` and `voiceTaskResultProjector.ts`. The r4 note allows the smallest fix when a real run shows the result not reaching the chat.
- The placeholder rule is copied unchanged from the branch already in flight, so the two will merge without a conflict in meaning.
- Main was fetched at the start, 14 commits ahead with no change in the voice or command center folders. No merge was needed.
- The model reads the result row in later turns, so it now sees the full report as well. Explained in `docs/prompt-changes/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS.md`.

AC-RAW 03a598315264d9e5 218797ab5da1cb1526155694aabf260c1f1449cc r4-zh4/transcript.txt
AC-RAW fccd50b296a3044e 218797ab5da1cb1526155694aabf260c1f1449cc r4-checks/final-targeted.vitest.json
AC-RAW c2ea6d5e28bc5449 218797ab5da1cb1526155694aabf260c1f1449cc r4-en/neighbors.txt
AC-RAW e24937bae1e1c8c9 218797ab5da1cb1526155694aabf260c1f1449cc r4-checks/final-targeted.vitest.json
AC-RAW 070d7d187c75ecd1 218797ab5da1cb1526155694aabf260c1f1449cc r4-checks/measure.json

## Acceptance self-check

- [x] 验收① At VoiceTaskSlotLedger creation connect onCapacityAvailable: r4 验收①, `~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-zh4/transcript.txt`
- [x] 验收② Add a regression named “external session release starts queued voice work once”: r4 验收② and 反向变异, `~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-checks/final-targeted.vitest.json`
- [x] 验收③ Independently verify 暂不创建 / Not now creates nothing: r4 验收③, `~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-en/neighbors.txt`
- [x] 验收④ With the call active after item 2, result reported and hangup tested: r4 验收④ and 真实运行, `~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-en/08-final-reopened.png`
- [x] 验收⑤ Expected gain, the caller who chose Queue gets the report: r4 验收⑤ and 真实运行, `~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-checks/measure.json`
- [x] 验收⑥ Back up the edited coordinator, remove the registration: r4 反向变异, `~/work/out/N-FIX-VOICE-QUEUED-TASK-NEVER-STARTS/r4-mutation/red.txt`

## 任务书缺什么、我假设了什么

- 没写后台答复在库里是隐藏行。我按真实数据写回归夹具。
- 没说语音客户端与页面不是同一个时页面不会自动刷新。我在通话未断时重开会话取证。
- 验收⑤要改动前后可比读数，没指定“改动前”怎么取。我只去掉那一行登记，用相同步骤加跑一次对照。
- 没说占位会话漏派活怎么办。我保留漏跑记录，原话重发一次。
