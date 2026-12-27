# N-FIX-MEETING-CALENDAR-REMINDER-FU1-REALDEVICE-WORK

Hermetic tests on Linux, fake calendar bridge and timers, real notification service in dry run. Baseline `origin/main` at fetch was `5ef4ee8676c938ef61f69d39fedad94edbfe62d7`. No device run.

## 验收条件对照

> ① (code part) A successful read that returns no events and a notification blocked by policy each write one host log line with a distinguishable reason; the same reason is throttled and does not flood; no event title or calendar content is written; handing a reminder to the notification service also writes a record; with a fake bridge and fake events each case is triggered through `createMeetingIpc`; the six existing reasons and the normal reminder path are unchanged; nothing is logged while the switch is off; reverse mutation: delete the empty-events log and the new test goes red; no calendar permission is requested and reminder timing and copy do not change; expected gain: when it fails again on a real device, the log tells apart bridge, permission, calendar read and notification.

Passed in the targeted Vitest run below. Both negative controls are under 反向变异.

**①a empty read** — Five polls produced exactly five passive checks and five reads, one info `events_empty`. Poll six logged `not_granted` immediately. Empty reads stayed at one line until 30 minutes from the first log, then reached two.

**①b policy block** — In `desktopMeeting.notificationOutcome.test.ts`, only the bridge, session, config, logger and policy decision are mocked. The first event produced one warning `notify_blocked_by_policy`. Two different events produced two policy evaluations, still one warning, zero handoffs and zero recorded notifications. The current allowlist in `notificationPolicy.ts` always allows `needs_input`. This injected denial protects against a future policy change and cannot explain the original device symptom under current settings.

**①c handoff** — Real policy with `CODE_AGENT_NOTIFICATION_DRY_RUN=1` produced one info `notify_handed_off` with outcome `delivered`, one dry-run record with the unchanged title `"Ultraviolet Finch Review" is starting soon`, and no duplicate on the next poll. Disabling system notifications separately produced `not-delivered` and no record.

**①d privacy** — After each case the test serializes every argument captured at debug, info, warn and error across loggers, checks for the distinctive synthetic title and ID (including the second ID's shared prefix), and rejects event timestamps. The new log calls only pass reason and, for handoff, disposition. No calendar name is supplied.

**①e unchanged paths** — Both original suites passed all 15 tests with files unchanged. They cover the six prior reasons, once-per-event behavior, manual start, and passive/read-only posts. The new suite also checks the exact sequence of `/v1/passive/calendar` and `/v1/read/calendar-events`. No permission requests. Polling remains 60 seconds with a two-minute lead. Copy and policy files are unchanged.

**①f switch off** — With the fake bridge available and reminder disabled, a poll produced zero logger calls at all four levels, zero posts and zero notifications. The separate Darwin startup check for a missing bridge remains unchanged.

> ② Reverse mutation: back up `meetingCalendar.ts`, delete the `events_empty` log, and show ①a red. Paste the raw red lines under `## 反向变异` and reference them here. Restore from the backup, confirm with `cmp`, and rerun green. Do the same for the policy-block line against ①b.

Passed both independent deletions. See the raw failures, byte comparisons and restored runs under 反向变异.

> ③ Expected gain: whoever checks the next device run can tell from the log alone whether the bridge, permission, calendar read or notification failed. Include a short table in the evidence mapping each reason to its step, and note that a repeated reason stays quiet for 30 minutes, so an absent line after `events_empty` means the state did not change.

| [meeting-reminder] reason | Step |
| --- | --- |
| no_bridge | Darwin startup found no bridge |
| enabled_failed | Reading the setting failed |
| granted_failed | Passive access check failed |
| not_granted | Access was insufficient |
| upcoming_failed | Calendar read failed |
| events_empty | Successful read returned no events |
| notify_failed | Notification call threw or rejected |
| notify_blocked_by_policy | Notification intent denied |
| notify_handed_off | Service returned an outcome. Check disabled, unsupported or budget logs for details |

Repeated poll reasons stay quiet for 30 minutes per reason. With continuous enabled, idle polling and unchanged empty results, expect silence after `events_empty`. Silence alone cannot prove the state stayed unchanged, since disabled or active-meeting polls also stay silent and prior reasons may still be throttled. Startup `no_bridge` is separate. Each new handoff is logged once per event. Even `delivered` describes the service disposition only. Banner visibility requires the native follow-up.

## 反向变异

Backed up `src/host/services/desktop/meetingCalendar.ts` with cp. For each reason separately, deleted just its log line, ran `npx vitest run tests/unit/host/ipc/desktopMeeting.notificationOutcome.test.ts -t ①a` or `-t ①b`, restored with cp, compared using cmp, and repeated the filtered run. The filter excluded four other tests each time.

```text
 FAIL  tests/unit/host/ipc/desktopMeeting.notificationOutcome.test.ts > ①a throttles events_empty independently for one window
AssertionError: expected [] to have a length of 1 but got +0
      Tests  1 failed | 4 skipped (5)
cmp events_empty exit 0
 Test Files  1 passed (1)
      Tests  1 passed | 4 skipped (5)
 FAIL  tests/unit/host/ipc/desktopMeeting.notificationOutcome.test.ts > ①b throttles notify_blocked_by_policy across distinct events
AssertionError: expected "vi.fn()" to be called 1 times, but got 0 times
      Tests  1 failed | 4 skipped (5)
cmp notify_blocked_by_policy exit 0
 Test Files  1 passed (1)
      Tests  1 passed | 4 skipped (5)
```

## Acceptance self-check

- [x] Local typecheck, scoped ESLint, two ratchets, targeted tests, two reverse mutations and public directory regression tests.
- [ ] NOT_RUN gates:fast / private-inputs / mini
- [ ] Mini mq-focus wrapper pending downstream. Cloud used direct Vitest on the same public directories.
- [ ] Final HEAD CI typecheck and other PR checks pending separately. Full private gate still required downstream.
- [ ] N-FIX-MEETING-CALENDAR-REMINDER-FU1-REALDEVICE-NATIVE-REALRUN owns Mac permission, banner and recording bar.

```text
node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"
MISSING
NOT_RUN gates:fast / private-inputs / mini

npm run typecheck
> node node_modules/typescript7/bin/tsc --noEmit
typecheck=0

npx eslint src/host/services/desktop/meetingCalendar.ts src/host/services/infra/notificationService.ts src/host/ipc/desktopMeeting.ts tests/unit/host/ipc/desktopMeeting.test.ts tests/unit/host/ipc/desktopMeeting.notificationOutcome.test.ts tests/unit/services/desktop/meetingCalendar.test.ts
  215:77  warning  Forbidden non-null assertion  @typescript-eslint/no-non-null-assertion
✖ 1 problem (0 errors, 1 warning)
eslint=0

node scripts/host-chinese-error-ratchet.mjs
[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
node scripts/attention-budget-ratchet.mjs
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线

npx vitest run tests/unit/host/ipc/desktopMeeting.test.ts tests/unit/host/ipc/desktopMeeting.notificationOutcome.test.ts tests/unit/services/desktop/meetingCalendar.test.ts
 Test Files  3 passed (3)
      Tests  20 passed (20)
npx vitest run tests/unit/host/ipc tests/unit/services/desktop tests/unit/platform
 Test Files  39 passed (39)
      Tests  237 passed (237)
```

## 任务书缺什么、我假设了什么

- `src/host/services` owns the poll and service return value. `src/host/ipc` already forwards that result through the dynamic import, so it required inspection only. `tests/unit` exercises that boundary via createMeetingIpc without any test-only export. Regression scope includes IPC, desktop services and platform. No renderer or interaction changes, so Playwright is inapplicable. Web lacks the native bridge.
- `wc -l src/host/services/infra/notificationService.ts` was 990 before and 990 after. Only notifyMeetingStarting changed there. The existing lint warning at line 215 is outside that method. All scoped files remain below 1000 lines.
- The initial install hit NuGet DNS failure. Used the documented cloud ignore-scripts install and native rebuild. The first targeted run counted unrelated info calls, so the test counts the specific reminder message while retaining all calls for privacy. The broader run initially encountered `spawnSync sqlite3 ENOENT` in 54 tests. Reran with Debian sqlite3 3.46.1 on the temporary PATH.
- `npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` resolved `docs/eval/prompt-receipts/b9a70fa92d2858648f8543fb1a12f689a5fc3e99a642c04ab8ec8c2a19fb7787.json`. Queue owns receipt generation. No prompt version or receipt edits.

## Rework r1 (2026-12-27)

Hermetic Linux tests for G1 on PR #5451. Started at `f23bed2352fd7b1b41ef2f6e80790c90d68ec040`, which contains fetched origin/main `5ef4ee8676c938ef61f69d39fedad94edbfe62d7`. No merge was needed.

### Acceptance self-check

- [x] ①d. The initial dry run skipped the shared delivery logger. Three additional cases use createMeetingIpc, fake Darwin and bridge events, real policy and service, and CODE_AGENT_NOTIFICATION_DRY_RUN=0. They isolate the renderer, notification support, window state, quit intent and native sender. Each requires one NOTIFICATION_SHOW with unchanged synthetic title, English body and urgency, zero native calls and a dispatch log matching the recorded notification ID. Every logger argument is checked for title, event ID, calendar name and start time. The calendar reader drops the extra synthetic calendar name. Only the generated notification ID is used for correlation.
- [x] ①a–c, ①e–f and ②. Retained dry-run and original tests. Both log deletions repeated independently below. The current policy permits needs_input, so only an injected denial triggers ①b.
- [x] ③. The reason table above still applies. A handoff or renderer dispatch cannot establish banner visibility. Silence within 30 minutes is consistent with an unchanged empty state and cannot prove polling continued.

### Siblings

| Delivery path | Coverage |
| --- | --- |
| Interactive | Dispatch fires without warning. |
| No window, quit intent none | no-window-not-background warning and renderer dispatch share the safe fields. |
| No window, background | Meeting has no session target. notify-only-incomplete-payload warning and renderer dispatch share the safe fields. |
| Native success, task completions, plugin and digest | Native success also uses these fields but requires a session target. Other notifications retain existing title logging by default. Task-completion trace tests require it. Meeting needs_input bypasses budget holding and digest folding. |

The service carries omitTitleFromLogs separately from the renderer payload. Scope is shared host delivery and its IPC regression tests. No IPC implementation, timing, copy, gate, policy, UI or model input changes in r1. Service line count via wc -l was 990 before and 993 after. The existing ESLint warning shifted one line. No Playwright or device run applies.

### 反向变异 — fresh controls

Raw assertions before the production fix and the same selection afterward. The initial fixture needed an explicit platform stub because the global electron mock lacks Notification.

```text
npx vitest run tests/unit/host/ipc/desktopMeeting.notificationOutcome.test.ts -t ①d
 FAIL  tests/unit/host/ipc/desktopMeeting.notificationOutcome.test.ts > ①d protects dispatch logs with interactive=true and intent=none
AssertionError: expected '[["Sensitive detection complete",{"te…' not to contain 'Ultraviolet Finch Review'
 FAIL  tests/unit/host/ipc/desktopMeeting.notificationOutcome.test.ts > ①d protects dispatch logs with interactive=false and intent=none
AssertionError: expected '[["Sensitive detection complete",{"te…' not to contain 'Ultraviolet Finch Review'
 FAIL  tests/unit/host/ipc/desktopMeeting.notificationOutcome.test.ts > ①d protects dispatch logs with interactive=false and intent=background
AssertionError: expected '[["Sensitive detection complete",{"te…' not to contain 'Ultraviolet Finch Review'
      Tests  3 failed | 5 skipped (8)
After fix
 Test Files  1 passed (1)
      Tests  3 passed | 5 skipped (8)
Delete only the events_empty log
npx vitest run tests/unit/host/ipc/desktopMeeting.notificationOutcome.test.ts -t events_empty
 FAIL  tests/unit/host/ipc/desktopMeeting.notificationOutcome.test.ts > ①a throttles events_empty independently for one window
AssertionError: expected [] to have a length of 1 but got +0
      Tests  1 failed | 7 skipped (8)
Restore meetingCalendar.ts from backup and compare with cmp
cmp events_empty=0
 Test Files  1 passed (1)
      Tests  1 passed | 7 skipped (8)
Delete only the notify_blocked_by_policy log
npx vitest run tests/unit/host/ipc/desktopMeeting.notificationOutcome.test.ts -t notify_blocked_by_policy
 FAIL  tests/unit/host/ipc/desktopMeeting.notificationOutcome.test.ts > ①b throttles notify_blocked_by_policy across distinct events
AssertionError: expected "vi.fn()" to be called 1 times, but got 0 times
      Tests  1 failed | 7 skipped (8)
Restore meetingCalendar.ts from backup and compare with cmp
cmp notify_blocked_by_policy=0
 Test Files  1 passed (1)
      Tests  1 passed | 7 skipped (8)
```

### Local checks and pending verification

Bootstrap recovered from api.nuget.org EAI_AGAIN using the repository cloud install with --ignore-scripts and rebuild-native:system. Debian sqlite3 3.46.1 was on the temporary PATH. The targeted and public directory runs overlap. Neither had failures or skips.

```text
npm run typecheck
> node node_modules/typescript7/bin/tsc --noEmit
typecheck=0
npx eslint src/host/services/desktop/meetingCalendar.ts src/host/services/infra/notificationService.ts src/host/ipc/desktopMeeting.ts tests/unit/host/ipc/desktopMeeting.test.ts tests/unit/host/ipc/desktopMeeting.notificationOutcome.test.ts tests/unit/services/desktop/meetingCalendar.test.ts

/workspace/code-agent/src/host/services/infra/notificationService.ts
  216:77  warning  Forbidden non-null assertion  @typescript-eslint/no-non-null-assertion

✖ 1 problem (0 errors, 1 warning)

lint=0
node scripts/host-chinese-error-ratchet.mjs
[host-chinese-error-ratchet] 扫描 602 个 host 源文件
[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
[host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
chinese=0
node scripts/attention-budget-ratchet.mjs
[attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
budget=0
npx vitest run tests/unit/host/ipc/desktopMeeting.test.ts tests/unit/host/ipc/desktopMeeting.notificationOutcome.test.ts tests/unit/services/desktop/meetingCalendar.test.ts tests/unit/services/infra/notificationDeliveryTrace.test.ts tests/unit/services/infra/notificationBackgroundDelivery.test.ts tests/unit/services/infra/notificationFocusedFailure.test.ts
 Test Files  6 passed (6)
      Tests  65 passed (65)
target=0
npx vitest run tests/unit/host/ipc tests/unit/services/desktop tests/unit/platform
 Test Files  39 passed (39)
      Tests  240 passed (240)
broad=0
npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
docs/eval/prompt-receipts/b9a70fa92d2858648f8543fb1a12f689a5fc3e99a642c04ab8ec8c2a19fb7787.json
resolveAnswerSideRoot probe (same command above)
MISSING
NOT_RUN gates:fast / private-inputs / mini
```

- [ ] Downstream private gate on delivered HEAD and mini-only mq-focus. Public directories ran directly in Vitest.
- [ ] Final HEAD CI including typecheck and queue prompt gate remain separate.
- [ ] Mac permission, banner and recording bar remain with N-FIX-MEETING-CALENDAR-REMINDER-FU1-REALDEVICE-NATIVE-REALRUN.
