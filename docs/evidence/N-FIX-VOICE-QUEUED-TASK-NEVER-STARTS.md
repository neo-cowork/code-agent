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
