# N-ENV-ASSIST-HELPER-PERM-AUTO-RESUME-REALRUN

Evidence class **hermetic-protocol**. Baseline `5ef4ee8676c938ef61f69d39fedad94edbfe62d7` from the initial fetch. Linux, Node v24.22.3, SQLite, production executor, waiter, probe factory and continuation. The MCP response, clock and next model turn are simulated.

**Finding affecting ②** — The default route loses the goal at handoff. Automatic completion in the fixture does not establish goal preservation on this route.

## 验收条件对照

> ① On a Dev build on a real device: a command starting with "/" or a goal task triggers the accessibility permission card, and after the real TCC switch is ticked the task finishes by itself within 120 seconds. Proof method set by the release decision: the slash case. Assert `isSessionCommandCenterTurn` returns false for the exact stored prompt; exactly one `env_assist_notice` with class `perm_accessibility`, target `helperComputer`, phase `needs_user`; the durable envelope is `waiting` with `interruptCause` `env_blocked`; after the fake helper's `check_permissions` flips `accessibility` from false to true the same run id becomes `completed`. Record the fake-clock time from the flip to `completed` and assert it is at most `ENV_RESUME_TIMEOUT_MS`. Path proof: quote the armed and continuing log calls and the envelope printed by the test. State plainly that the real TCC tick was not verified on a device.

Passed at protocol level. The stored prompt was `/test Open Notes and tell me the title of the front window`. The routing predicate returned false. Both entry types emitted one matching needs_user card, stayed parked for a denied probe, then completed env-run within the 120000 ms bound. The real TCC tick was not verified on a device.

```text
① slash ENVELOPE {"schemaVersion":1,"runId":"env-run","sessionId":"env-session","engine":{"kind":"native"},"status":"waiting","attempt":1,"cursor":{"nextEventSeq":5,"checkpointSeq":4,"engineCursor":{"schemaVersion":1,"runtime":"native","operationId":"tool:env-call","phase":"tool_dispatched"}},"owner":{"ownerId":"env-host","processInstanceId":"env-process-2134","epoch":1,"leaseExpiresAt":1798372840958},"pendingOperations":[{"runId":"env-run","operationId":"tool:env-call","attempt":1,"kind":"tool_call","status":"dispatched","idempotencyKey":"dee52e4f51235bc3608cc47286f063037663c7eefa68f6d66d4c71e13400c8ff","sideEffect":false,"requiresHumanConfirmation":false,"providerOperationId":"8f45a56a-f21d-4349-8f81-ba76e99418c9","preparedAt":1798372720958,"updatedAt":1798372720958}],"childRuns":[],"autoResumeCount":0,"createdAt":1798372720958,"updatedAt":1798372720958,"interruptCause":"env_blocked","interrupt_cause":"env_blocked","envBlocked":{"class":"perm_accessibility","target":"helperComputer","toolCallId":"env-call"}}
① slash LOG ["Environment auto-continue armed",{"runId":"env-run","sessionId":"env-session","class":"perm_accessibility","target":"helperComputer"}]
① slash LOG ["Environment auto-continue continuing",{"runId":"env-run","sessionId":"env-session","class":"perm_accessibility","target":"helperComputer"}]
① slash COMPLETED {"runId":"env-run","elapsedMs":1100,"newUsers":0,"manualContinues":0}
```

> ② Accessibility works the same way. Proof: the goal case, with every assertion of ① (`isSessionCommandCenterTurn` called with `hasGoal: true`), plus: the parked checkpoint state carries the goal, and `resumeExistingDurableRun` receives a `goalRecoverySnapshot` whose contract equals the original. State plainly that the real TCC tick was not verified on a device.

Partial. Both goal cases used `Open Notes and tell me the title of the front window` and hasGoal=true. The checkpoint carried the pending goal and original contract. Only the explicit native ports case proved the contract reached resumeExistingDurableRun. The real TCC tick was not verified on a device.

```text
② goal (default route) ENVELOPE {"schemaVersion":1,"runId":"env-run","sessionId":"env-session","engine":{"kind":"native"},"status":"waiting","attempt":1,"cursor":{"nextEventSeq":5,"checkpointSeq":4,"engineCursor":{"schemaVersion":1,"runtime":"native","operationId":"tool:env-call","phase":"tool_dispatched"}},"owner":{"ownerId":"env-host","processInstanceId":"env-process-2134","epoch":1,"leaseExpiresAt":1798372841183},"pendingOperations":[{"runId":"env-run","operationId":"tool:env-call","attempt":1,"kind":"tool_call","status":"dispatched","idempotencyKey":"dee52e4f51235bc3608cc47286f063037663c7eefa68f6d66d4c71e13400c8ff","sideEffect":false,"requiresHumanConfirmation":false,"providerOperationId":"45ec6e87-052f-43f4-b9d5-d6e53faabeab","preparedAt":1798372721183,"updatedAt":1798372721183}],"childRuns":[],"autoResumeCount":0,"createdAt":1798372721183,"updatedAt":1798372721183,"interruptCause":"env_blocked","interrupt_cause":"env_blocked","envBlocked":{"class":"perm_accessibility","target":"helperComputer","toolCallId":"env-call"}}
② goal (default route) LOG ["Environment auto-continue armed",{"runId":"env-run","sessionId":"env-session","class":"perm_accessibility","target":"helperComputer"}]
② goal (default route) LOG ["Environment auto-continue continuing",{"runId":"env-run","sessionId":"env-session","class":"perm_accessibility","target":"helperComputer"}]
② goal (default route) COMPLETED {"runId":"env-run","elapsedMs":1100,"newUsers":0,"manualContinues":0}
② goal (native ports) ENVELOPE {"schemaVersion":1,"runId":"env-run","sessionId":"env-session","engine":{"kind":"native"},"status":"waiting","attempt":1,"cursor":{"nextEventSeq":5,"checkpointSeq":4,"engineCursor":{"schemaVersion":1,"runtime":"native","operationId":"tool:env-call","phase":"tool_dispatched"}},"owner":{"ownerId":"env-host","processInstanceId":"env-process-2134","epoch":1,"leaseExpiresAt":1798372841321},"pendingOperations":[{"runId":"env-run","operationId":"tool:env-call","attempt":1,"kind":"tool_call","status":"dispatched","idempotencyKey":"dee52e4f51235bc3608cc47286f063037663c7eefa68f6d66d4c71e13400c8ff","sideEffect":false,"requiresHumanConfirmation":false,"providerOperationId":"7b8a0ff5-044f-4c0d-b9ef-06a4dada5adf","preparedAt":1798372721321,"updatedAt":1798372721321}],"childRuns":[],"autoResumeCount":0,"createdAt":1798372721321,"updatedAt":1798372721321,"interruptCause":"env_blocked","interrupt_cause":"env_blocked","envBlocked":{"class":"perm_accessibility","target":"helperComputer","toolCallId":"env-call"}}
② goal (native ports) LOG ["Environment auto-continue armed",{"runId":"env-run","sessionId":"env-session","class":"perm_accessibility","target":"helperComputer"}]
② goal (native ports) LOG ["Environment auto-continue continuing",{"runId":"env-run","sessionId":"env-session","class":"perm_accessibility","target":"helperComputer"}]
② goal (native ports) COMPLETED {"runId":"env-run","elapsedMs":1100,"newUsers":0,"manualContinues":0}
```

### Default route finding

`registerAgentContinueRoute` invokes `continueParkedDurableRun` without envRecoveryPorts. In `src/host/app/envBlockedContinuation.ts:162-196`, the default continueLoop builds options without goalRecoverySnapshot. The fixture's next turn can still finish because it reissues the tool independently of the options. Per brief, the failing options assertion was omitted from the default-route case. Here is its original result before any mutation.

```text
 FAIL  tests/unit/host/runtime/envResumeCuaHelperEntry.test.ts > helper accessibility auto-continue from stored entry messages > ② goal finishes the same run without another user turn or manual Continue
AssertionError: expected undefined to deeply equal { …(7) }

- Expected:
{
  "allowSwarm": true,
  "goal": "Open Notes and tell me the title of the front window",
  "maxTurns": 100,
  "reviewCondition": "The front window title is reported.",
  "tokenBudget": 2000000,
  "verifyCommand": undefined,
  "wallClockBudgetMs": undefined,
}

+ Received:
undefined
```

> ③ When screen recording needs the helper to be restarted, it falls back to a manual prompt. Proof: run group ③ of `envResumeCuaHelper.test.ts` (denied probe stops with reason `timeout`, the run stays `waiting`, manual Continue completes it) and the `helperScreen card shows the helper-restart hint` cases in `tests/renderer/components/envAssistCard.test.tsx` for both languages. Paste the case names, the `A3_TIMEOUT_LOG` line and the pass summary. Say that no real helper was restarted.

Passed. The denied probe left the run waiting until manual Continue completed it. Both languages showed the restart hint. No real helper was restarted.

```text
stops at timeout with reason=timeout when probe stays denied, keeps run parked, and manual Continue finishes it
stops with reason=probe_unavailable when helper disconnects, keeping run parked for manual Continue
A3_TIMEOUT_LOG ["Environment auto-continue stopped",{"runId":"env-run","sessionId":"env-session","reason":"timeout"}]
 Test Files  2 passed (2)
      Tests  12 passed (12)
 ✓ tests/renderer/components/envAssistCard.test.tsx > EnvAssistCard > helperScreen card shows the helper-restart hint whether parked or not, hides when resolved, and never appears on helperComputer (zh) 99ms
 ✓ tests/renderer/components/envAssistCard.test.tsx > EnvAssistCard > helperScreen card shows the helper-restart hint whether parked or not, hides when resolved, and never appears on helperComputer (en) 18ms
 Test Files  2 passed (2)
      Tests  142 passed | 13 skipped (155)
```

> ④ Expected gain: after granting the permission the user no longer has to say "continue". Proof: in the ① and ② cases, count user messages and calls to `f.continueRun` between the card and `completed`; assert zero new user messages and zero manual continues. State plainly that this is integration-test proof and the real TCC tick was not verified on a device.

Passed as integration-test proof. The COMPLETED lines above show zero additional stored user messages and zero f.continueRun calls in each case. The real TCC tick was not verified on a device.

> ⑤ (brief-only) Reverse mutation. Back up `src/host/runtime/envRunParking.ts`, remove the `armEnvResumeOnPark` call, and show ① and ② go red. Restore, then back up `src/host/app/nativeRecoveryHost.ts`, drop the `goalRecoverySnapshot` spread on the path the goal case takes, and show ② goes red. Restore from the backups (not `git checkout -- <file>`), show green and a clean `git diff -- src`. Paste raw red lines under `## 反向变异`.

Both mutations detected. See the raw excerpts below.

> ⑥ (brief-only) Feedback FB-4569 was attached to this ticket: Neo's reply reportedly called the in-app screen-recording card a system dialog and named a button that does not exist. Read-only check: quote the model guidance from `grep -rF -e 'The card has an allow button' -- 'src/host/permissions/envAssist/toolNotice.ts'` and the `helperScreen` button labels in both languages from `src/renderer/i18n/envAssist.ts`, and say whether the guidance gives the model the exact label. Record it as a finding. Do not claim the live reply was rechecked.

**FB-4569 finding.** The generic permission guidance for a run that cannot park refers to the card but gives neither exact localized label. The live reply was not rechecked.

```text
The card has an allow button. In one short sentence in the user's language, tell them to allow it with that button on the card and then ask again. Do not claim you will check or continue on your own. Do not suggest a different authorization route.
src/renderer/i18n/envAssist.ts
zh  helperScreen: '允许查看屏幕'
en  helperScreen: 'Allow screen recording'
```

## 反向变异

Each run used `npx vitest run --maxWorkers=2 tests/unit/host/runtime/envResumeCuaHelperEntry.test.ts`. For each file, cp to a fresh temporary backup, remove one line, then restore with cp in an EXIT trap before proceeding.

1. Removed the armEnvResumeOnPark call in src/host/runtime/envRunParking.ts. The armed log was absent.

```text
 FAIL  tests/unit/host/runtime/envResumeCuaHelperEntry.test.ts > helper accessibility auto-continue from stored entry messages > ① slash finishes the same run without another user turn or manual Continue
 FAIL  tests/unit/host/runtime/envResumeCuaHelperEntry.test.ts > helper accessibility auto-continue from stored entry messages > ② goal (default route) finishes the same run without another user turn or manual Continue
 FAIL  tests/unit/host/runtime/envResumeCuaHelperEntry.test.ts > helper accessibility auto-continue from stored entry messages > ② goal (native ports) finishes the same run without another user turn or manual Continue
AssertionError: expected undefined to deeply equal [ …(2) ]
 Test Files  1 failed (1)
      Tests  3 failed (3)
```

2. Removed the goalRecoverySnapshot spread in src/host/app/nativeRecoveryHost.ts:344 (continueLoop). The default route bypasses that spread.

```text
 FAIL  tests/unit/host/runtime/envResumeCuaHelperEntry.test.ts > helper accessibility auto-continue from stored entry messages > ② goal (native ports) finishes the same run without another user turn or manual Continue
AssertionError: expected undefined to deeply equal { …(7) }
 Test Files  1 failed (1)
      Tests  1 failed | 2 passed (3)
```

Restored both files. `git diff -- src` produced no output and `git diff --exit-code -- src` exited 0. Restored host suite follows.

```text
 Test Files  2 passed (2)
      Tests  12 passed (12)
```

## Local checks


```text
npx vitest run --maxWorkers=2 tests/unit/host/runtime/envResumeCuaHelperEntry.test.ts tests/unit/host/runtime/envResumeCuaHelper.test.ts
 Test Files  2 passed (2)
      Tests  12 passed (12)

npx vitest run --maxWorkers=2 tests/renderer/components/envAssistCard.test.tsx tests/unit/app/sessionCommandCenterBrain.test.ts
 Test Files  2 passed (2)
      Tests  142 passed | 13 skipped (155)

npx eslint tests/unit/host/runtime/envResumeCuaHelperEntry.test.ts
lint=0
npm run typecheck
> node node_modules/typescript7/bin/tsc --noEmit
type=0

npx vitest run --maxWorkers=2 tests/unit/host/runtime
 Test Files  2 failed | 45 passed (47)
      Tests  27 failed | 350 passed | 2 skipped (379)
```

The initial directory run above had two failing files. The container's PID 1 retained zombies, and the cloud install with --ignore-scripts lacked the Linux node-pty binary. Raw excerpts follow.

```text
durableRunKernel.test.ts > DurableRunKernel > recovers a Native run after the owning process is killed
AssertionError: expected [Function] to throw an error
envResumeKill.test.ts
Error: Failed to load native module: pty.node, checked: build/Release, build/Debug, prebuilds/linux-x64: Error: Cannot find module './prebuilds/linux-x64//pty.node'
```

Reran the failing files under a temporary Linux child subreaper (prctl PR_SET_CHILD_SUBREAPER and wait). Ran npm rebuild node-pty before the second file. No test or product changes for these retries.

```text
npx vitest run --maxWorkers=2 tests/unit/host/runtime/durableRunKernel.test.ts
 Test Files  1 passed (1)
      Tests  31 passed (31)
npx vitest run --maxWorkers=2 tests/unit/host/runtime/envResumeKill.test.ts
 Test Files  1 passed (1)
      Tests  26 passed (26)
```

The card/brain pair includes 13 skips on Linux. The two named card cases also passed under --reporter=verbose -t 'helperScreen card shows'. Directory Vitest is a cloud substitute. The mini mq-focus.py script is absent.

Private-input probe from the repo root returned `MISSING`. NOT_RUN gates:fast / private-inputs / mini

## Acceptance self-check

- [x] Automatic continuation, timeout fallback, both restart hints, no new user action, reverse controls and FB-4569 source review.
- [ ] Goal contract handoff on default route remains a product finding.
- [ ] Mini directory check and private fast gate pending downstream on delivered HEAD.
- [ ] CI pending, including final HEAD typecheck and full suites. No CI result claimed for private checks.
- [ ] Real macOS grant and helper restart outside this protocol run.

## 任务书缺什么、我假设了什么

The brief assumes the default callback reaches the native spread. To isolate the difference, the third case registers a waiter callback calling production continueParkedDurableRun with the unchanged harness's explicit recovery ports. The default cases keep wireFactory. Source text is injected at session write, and the goal provider enters through forRun. The tests check the routing predicate directly and begin at the tool dispatch boundary. They do not test model tool selection or launch Notes.

Only tests and evidence changed. No UI change requiring Playwright or model-visible change requiring a prompt note. `npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` resolved `docs/eval/prompt-receipts/b9a70fa92d2858648f8543fb1a12f689a5fc3e99a642c04ab8ec8c2a19fb7787.json`. Receipt management remains with the queue.
