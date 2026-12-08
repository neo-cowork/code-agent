
# N-FIX-ENV-ASSIST-S3-RESUME-REST1-REST2-FU1-TIMEOUT — Dev slot 1 investigation, 2026-12-05

Worktree baseline `16534b4ae6`. Installed Dev slot 1 and its serving app were `ddd2720ea4661520c2a69e3e8bff4cfee6f01225`. The installed source at that commit still calls `runAppleScript` without a permission target for both Mail writes. Slot 1 was healthy on port 8181, and Mail was already enabled through the connector inventory.

The packaged slot was driven through its own localhost UI using neo-drive because the isolated web build used by neo-realrun cannot reproduce the installed app’s TCC identity. The prescribed preflight first hit neo-drive profile cleanup error `ENOTEMPTY`. A persistent browser start recovered slot 1. The model-specific preflight reached a quota card and the offered Zhipu fallback failed authorization.

## ① WARM run: slot commit, `pgrep -x Mail` output, approval `resolved_at`, tool outcome and elapsed ms, log line.

Dev slot 1 `ddd2720ea4661520c2a69e3e8bff4cfee6f01225`. Mail was opened in the background and had been running for over 30 seconds. Same PID before the two account probes, at the draft approval, and at the later Quit Mail check. Neo session `session_1796494873594_3a150533`. I approved only the save-draft card, once. Mail subject `NEO-TIMEOUT-REPRO warm 20261205T182113Z`.

The packaged build has no `tool_outcomes` table. The raw SQLite rows below come from `pending_approvals` and `telemetry_tool_calls`. The logged `mail_draft` tool maps to `mailDraft.ts executeMailDraft` → `mail.ts draftMessage` via `execute('draft_message', args)` → `osascript.ts runAppleScript` in this installed commit. The raw failure confirms execution reached osascript. The approval-to-WARN elapsed time was 29,571 ms. The ToolExecutor recorded 29,412 ms for execution. Telemetry records 106,460 ms for the full call including the approval wait.

This was the first Mail write after the Automation grant. Mail was already running on PID 18733. `draftMessage` makes a single `runAppleScript(lines)` call (`src/host/connectors/native/mail.ts:655`). With no permission target it uses `DEFAULT_TIMEOUT = 15_000` (`src/host/connectors/native/osascript.ts:16`, selected at lines 42–44). The 29,412 ms execution exceeded that subprocess budget by 14,412 ms, leaving about 14 seconds outside the budgeted osascript call to account for. The logs do not say whether that time was spent before the call, after it, or elsewhere in the tool or connector layer. The budget is not a measurement of the subprocess's actual elapsed time. Both COLD writes ran later with a fresh Mail and saved successfully in 7–9 seconds.

```text
18733
[{"id":"perm-ec79d938-5f06-4429-8dba-496112d8571c","status":"approved","resolved_at":1796495122900,"resolved_utc":"2026-12-05T18:25:22.900Z"}]
[{"tool_call_id":"call_6770a0cbcfbd4c7692409f84","name":"mail_draft","success":0,"duration_ms":106460,"timestamp":1796495046080,"error":"Mail 响应超时：结果无法确认，请先在 Mail 中检查是否已完成，不要直接重试。 Do not work around this by running osascript or AppleScript through Bash or any script; tell the user what failed."}]
{"timestamp":"2026-12-05T18:25:52.471Z","level":"WARN","context":"ToolProtocol","message":"mail_draft osascript failed","data":[{"connector":"mail","code":"timeout","detail":"Best regards\"} -e tell newMessage -e repeat with addr in toAddresses -e make new to recipient at end of to recipients with properties {address:addr} -e end repeat -e repeat with addr in ccAddresses -e make new cc recipient at end of cc recipients with properties {address:addr} -e end repeat -e repea"}],"traceId":"ae3480168f17939cfddd5eb14cf6f5f8","spanId":"cceaed9efaf1aeae","runId":"run-30674edc-2dd9-4c7a-8dee-c810cb4afc57","sessionId":"session_1796494873594_3a150533","turnId":"835d639c-f173-4ba1-88df-a274db0757df","toolCallId":"call_6770a0cbcfbd4c7692409f84"}
```

Supplementary account-only probe before granting. This is the slot 1 connector's real `probe_access → listAccounts → runAppleScript` path. It does not count as the draft run.

```text
2026-12-05T18:16:22Z
18733
{"elapsedMs":15071,"result":{"success":false,"error":{"code":"INTERNAL_ERROR","message":"邮件 响应超时，请稍后重试。"}}}
18733
2026-12-05T18:16:38Z
{"timestamp":"2026-12-05T18:16:38.592Z","level":"WARN","context":"ConnectorIPC","message":"Connector action failed","data":[{"connector":"mail","action":"probe_access","code":"timeout","detail":""}]}
2026-12-05 10:16:40.541 Df tccd[458:1362e197] [com.apple.TCC:access] Prompting for access to indirect object Mail by Agent Neo Dev
```

The native Automation prompt explicitly identified Agent Neo Dev and Mail. The prescribed neo-drive click hit System Events error `-1743`. A scoped Accessibility `AXPress` succeeded on the single Allow button of that confirmed prompt. The window closed and the account probe succeeded under the same installed identity, with Mail still on PID 18733. No TCC reset was used.

```text
2026-12-05T18:19:25Z
Agent Neo Dev Mail prompt: Allow AXPress status=0
AX trusted: true
com.apple.UserNotificationCenter AX windows: 0
com.linchen.code-agent.dev AX windows: 1
18733
{"elapsedMs":3591,"result":{"success":true,"mail":{"id":"mail","label":"Mail","connected":true,"readiness":"ready","checkedAt":1796494802055,"noAccessibleItems":false,"detailCode":"ready","actions":["disconnect","remove"],"capabilities":["get_status","list_accounts","list_mailboxes","list_messages","read_message","draft_message","send_message"]}}}
18733
2026-12-05T18:20:04Z
```

## ② COLD run (x2): `pgrep -x Mail` empty before the run, `resolved_at`, outcome, elapsed ms, raw `code=timeout` (or success) line.

The two subjects were submitted in distinct sessions, with no `pgrep -x Mail` output immediately before each request and its approval. The slot's background probes could launch Mail during model preparation, so I quit it again before approval using the native Quit Mail menu via Accessibility. This avoids AppleEvents to quit the app and avoids signalling processes that this worker did not start. Each draft was approved once. The first send command timed out at the UI and the same request subsequently appeared in the session. I used its original approval rather than resubmitting.

Both results say the draft was saved. The matching tool call IDs join the approval and terminal tool records to the installed source path `mailDraft.ts executeMailDraft` → `mail.ts draftMessage` → `osascript.ts runAppleScript`. At the installed build’s log level, the success DEBUG `mail_draft` line is suppressed. For each save, the raw INFO `Tool execution completed` line and the raw `telemetry_tool_calls` outcome row join on `toolCallId` / `tool_call_id`. Together they establish successful execution and a saved draft. These records satisfy item ②.

First subject `NEO-TIMEOUT-REPRO cold 20261205T182635Z`, session `session_1796495196280_bd6b9f2f`. Approval to terminal log 9,072 ms. Tool execution 8,956 ms.

```text
Raw pgrep -x Mail output before approval
Approved save-draft card once
[{"id":"perm-1e0cac09-f017-4cb1-b4a8-3aae9b35c864","status":"approved","resolved_at":1796495462261,"resolved_utc":"2026-12-05T18:31:02.261Z"}]
[{"tool_call_id":"call_0c02c9ec1bea4b5e86494806","name":"mail_draft","success":1,"duration_ms":160915,"timestamp":1796495310746,"result_summary":"已创建邮件草稿：NEO-TIMEOUT-REPRO cold 20261205T182635Z\nTo: [email hidden]\n状态：已保存到草稿","error":null}]
{"timestamp":"2026-12-05T18:31:11.333Z","level":"INFO","context":"ToolExecutor","message":"Tool execution completed","data":[{"toolName":"mail_draft","success":true,"durationMs":8956}],"traceId":"c79e3a348b1fbd311c16584b552dd451","spanId":"fb29bdb29feb63fc","runId":"run-cad04aaf-4c77-4cd6-928c-4c28bcd78448","sessionId":"session_1796495196280_bd6b9f2f","turnId":"3005d6c9-607c-49e0-9aa0-36d491b70059","toolCallId":"call_0c02c9ec1bea4b5e86494806"}
```

Second subject `NEO-TIMEOUT-REPRO cold 20261205T182750Z`, session `session_1796495267907_e4df73c4`. Approval to terminal log 7,482 ms. Tool execution 7,456 ms.

```text
Raw pgrep -x Mail output before approval
Approved save-draft card once
[{"id":"perm-7b502916-f25a-4f5f-9b0c-ff159b244023","status":"approved","resolved_at":1796495336362,"resolved_utc":"2026-12-05T18:28:56.362Z"}]
[{"tool_call_id":"call_37f6d893aa584d91a405c4b4","name":"mail_draft","success":1,"duration_ms":15778,"timestamp":1796495328244,"result_summary":"已创建邮件草稿：NEO-TIMEOUT-REPRO cold 20261205T182750Z\nTo: [email hidden]\n状态：已保存到草稿"}]
{"timestamp":"2026-12-05T18:29:03.844Z","level":"INFO","context":"ToolExecutor","message":"Tool execution completed","data":[{"toolName":"mail_draft","success":true,"durationMs":7456}],"traceId":"1a88ca96a7374abf612beeb2956c2148","spanId":"324f4e1997993ef1","runId":"run-eb8c7809-b544-49a9-a05d-afc1aafede98","sessionId":"session_1796495267907_e4df73c4","turnId":"ad046c2a-03f3-40ca-ac28-fd1645ccace1","toolCallId":"call_37f6d893aa584d91a405c4b4"}
```

## ③ Cold-start measurement: raw `/usr/bin/time` output from step 4, plus the session id.

The packaged Neo session `session_1796495267907_e4df73c4` submitted the exact requested command. I confirmed its command text in the pending approval and approved its shell card once. `pgrep -x Mail` returned no PID immediately before the submitted request and again immediately before approval. Bash was sandboxed (`OS_SANDBOX_APPLIED` in the recorded tool result). macOS's TCC log attributed requests in this execution window to `com.linchen.code-agent.dev`. The command launched Mail and returned no account count. The 4.22 s value is elapsed to the privilege error, so it does not measure successful account readiness.

Raw stderr from the approved command:

```text
27:44: execution error: Mail got an error: A privilege violation occurred. (-10004)
real 4.22
user 0.06
sys 0.07
```

```text
Raw pgrep -x Mail output before timing approval
[{"id":"perm-57cecf63-1646-4e21-8c63-61abbfb9b811","status":"approved","resolved_at":1796495926528,"resolved_utc":"2026-12-05T18:38:46.528Z"}]
[{"session_id":"session_1796495267907_e4df73c4","tool_call_id":"call_782b421f39af49809bb82f07","name":"Bash","success":0,"duration_ms":44473,"result_summary":"Command failed with exit code 1\n[stderr]: 27:44: execution error: Mail got an error: A privilege violation occurred. (-10004)\nreal 4.22\nuser 0.06\nsys 0.07\n"}]
{"timestamp":"2026-12-05T18:38:50.907Z","level":"INFO","context":"ToolExecutor","message":"Tool execution completed","data":[{"toolName":"Bash","success":false,"durationMs":4366}],"traceId":"1c21a103a89185adbc2f494e075859ba","spanId":"e20a26bd88ea12cd","runId":"run-0bf7cec5-6785-4611-abf4-d695ebf5ee0a","sessionId":"session_1796495267907_e4df73c4","turnId":"70b59ba0-1733-4a08-a21d-802595198d14","toolCallId":"call_782b421f39af49809bb82f07"}
```

Mail was quit and opened again at the end using `open -g -a Mail`. Its reopened PID was 90529.

## ④ Root-cause finding in one paragraph: which hypothesis holds (cold start vs grant not effective) and the evidence from ①–③.

The slot demonstrated a pending Automation grant on the account-only probe while Mail was already running. The same PID then passed the account probe in 3,591 ms after the grant, yet the approved warm draft on that PID failed with `code=timeout` 29,571 ms after approval. Both post-grant cold draft attempts saved successfully, with terminal tool execution in 8,956 ms and 7,456 ms respectively. The observed draft failure therefore cannot be explained by cold launch alone or by a continuously ineffective grant. The approved sandboxed shell command exited with a privilege violation after 4.22 s, which gives no successful account-read timing. The realrun153 failure itself remains unattributed because the historical Mail process and grant state were not recorded. The warm failure triggers the ticket's attention outcome.

## ⑤ Fix (only if ④ is cold start): diff summary of the `mail.ts` call sites. The new unit test passes. Paste the counts.

The conditional fix was not applicable because the warm draft timed out. No production or test files changed. The baseline `mail.ts` is 808 lines. The existing helper test covers the budget table. It does not establish a Mail write budget through the production connector and was not counted as a new test.

## ⑥ Reverse mutation: remove `permissionTarget` from `draftMessage` (back up the file first) → the new test goes red (paste the raw red lines) → restore from the backup → green.

The requested mutation depends on a patch adding `permissionTarget`. That patch was not authorized by the measured result, so there is no mutation or red/green proof.

## ⑦ While driving the runs, list every user-visible string on the approval card, the run row and the failure card that shows raw commands, osascript text, internal paths, tool names or English internal states, under `UI naming defects:` (or `none`).

UI naming defects:

- Mail draft approval cards and the draft run row and expanded failure row: none of the requested leak classes observed. Examples of raw visible labels were `保存邮件草稿「NEO-TIMEOUT-REPRO warm 20261205T182113Z」？`, `待确认 · 邮件 · 请求保存邮件草稿`, `邮件 · 保存了邮件草稿`, and `邮件 · 保存邮件草稿未成功`. The warm failure row said `暂无失败原因摘要，可展开详情查看记录`.
- In the same chat, the separate visible reasoning pane displayed `The user wants a draft email. Use mail_draft tool. English request → reply in English.` and `Draft only, do not send. mail_draft creates a draft in local macOS Mail.`. The adjacent hook status displayed `Hooks` and `2 个时机 · cc-status`. These are outside the Mail approval and failure rows.
- The raw command in ③ was visible in the user-authored request and matched the shell approval's recorded command preview. This was the command explicitly submitted for review. The raw Mail script fragment in the warm host log and the shell privilege error were taken from runtime records.

## ⑧ Expected gain: a user who has just granted Mail access gets the draft actually saved in Drafts on the first try instead of "approved but not saved". Proven by ①–③ (cold-start time measured under Neo's own identity is within the 90 s budget the fix now applies) with raw output pasted. The packaged-app re-run of the user path is the dispatcher's post-merge real-device check.

The two cold drafts were saved by the existing build. The warm approved draft timed out, so the first-try guarantee and a gain from changing its timeout remain unproven. Confirmed saved subjects from these runs: `NEO-TIMEOUT-REPRO cold 20261205T182635Z` and `NEO-TIMEOUT-REPRO cold 20261205T182750Z`. They were left in place. The warm timeout leaves that draft's persistence uncertain. No message was sent.


## Siblings

`grep -rn 'runAppleScript(' src/host/connectors/native` surfaced Mail's send path, whose permission-target omission matches the draft path, and the Mail read paths for mailbox listing, message listing, message reads, and source fallback. The prescriptive write change was conditional. The read paths and the additional Photos and Reminders callers are outside this ticket. `listAccounts` already passes `AUTOMATION_BUNDLE_IDS.mail` and served as the account probe. No caller changed.

## Required local checks

- With no code or test diff, changed-file ESLint, typecheck as a code-change gate, and reverse mutation were not applicable. No exports or tests were added. `git diff --check` exited 0.
- The one `npm run -s typecheck` attempt timed out waiting for the shared full-check slot before typechecking started. The full test suite was not run because this ticket has no code diff and the shared full-check slot was busy.

```text
[fullcheck] 另一个全量检查在跑（pid 77296），排队中
[fullcheck] 等了 15 分钟还没轮到，不再等
```

- The connector suite and its retry with `--maxWorkers=2` each recorded 225 passes and one timeout in `tests/unit/connectors/calendarEventKit.test.ts`. The Calendar EventKit timeout is pre-existing and unrelated. No code or test files were changed by this ticket.

```text
 FAIL  tests/unit/connectors/calendarEventKit.test.ts > calendar connector over EventKit > connector page「修复权限」is the same single exit: one EventKit dialog, then ready — never the Apple-events dialog
Error: Test timed out in 30000ms.
 Test Files  1 failed | 26 passed (27)
      Tests  1 failed | 225 passed (226)
 Test Files  1 failed | 26 passed (27)
      Tests  1 failed | 225 passed (226)
```

```text
[host-chinese-error-ratchet] 中文 error 字面量 current=148 baseline=148
[host-chinese-error-ratchet] ✓ 等于基线，通过（未新增）
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
```

The queue gate and prereview operate on a code commit. This is the ticket's attention branch with no code diff to commit. Evidence classes: real-device and hermetic-protocol. No screenshot was needed for a UI change because there was no UI change. Visible card text was read directly from the packaged renderer.


## 任务书缺什么、我假设了什么

- The packaged slot commit had moved since the brief. I used the installed slot 1 commit after comparing both Mail write call sites with the baseline.
- The installed database uses `telemetry_tool_calls` for tool outcomes. I joined that table to approval and host log records by call ID and session.
- I used the native Quit Mail menu because the queue bans kill-by-name. I checked that Mail was absent again at approval because background connector probes can relaunch it.
- The requested timing command ran with Neo's normal sandbox and failed. I kept the recorded timing as time to the error and used the cold draft execution durations as separate write-path evidence.
- The raw success DEBUG line is absent at the installed build's log level. I preserved the matching INFO terminal line and the database receipt for both cold drafts.
- The warm run generated a separate read approval after the draft timeout. The only Mail approvals granted in these runs were the two cold draft cards, the warm draft card and the separately authorized system grant. The sandboxed timing card was approved for its exact read-only command.

## Prior-round acceptance self-check (corrected)

- [x] ① WARM run: slot commit, running PID, approval, timeout and elapsed time in ①.
- [x] ② COLD run (x2): both saved receipts and matching raw INFO terminal logs joined by toolCallId in ②. The installed log level suppresses the success DEBUG line.
- [x] ③ Cold-start measurement: raw timing output, privilege error and session ID in ③.
- [x] ④ Root-cause finding: ④ preserves the distinction between the reproduced warm failure and the unattributed realrun153.
- [x] ⑤ Fix: not applicable: WARM timed out, so per brief step 5 no fix and no mutation were made; see follow-up below.
- [x] ⑥ Reverse mutation: not applicable: WARM timed out, so per brief step 5 no fix and no mutation were made; see follow-up below.
- [x] ⑦ While driving the runs: visible strings and UI naming observations in ⑦.
- [x] ⑧ Expected gain: not applicable: WARM timed out, so per brief step 5 no fix and no mutation were made; see follow-up below.
DONE N-FIX-ENV-ASSIST-S3-RESUME-REST1-REST2-FU1-TIMEOUT ATTENTION type=范围与优先级 q=Mail 已启动且授权探测成功后，草稿保存仍超时，两次冷启动保存均成功。是否另立调查单，记录热启动草稿保存各步骤的耗时和授权状态？


## Follow-up (proposed investigation ticket)

- **Title** — 缺陷·Mail 已在运行、刚放行自动化后的第一次保存草稿超时（实测执行 29.4 秒，osascript 预算只有 15 秒），分步记录耗时和授权状态
- **Scope** — Evidence only, Dev slot 1. Do not change `mail.ts`/`osascript.ts` budgets.
- **Acceptance**
  - (a) On a warm Mail with freshly granted Automation permission, record at least two runs. Capture approval `resolved_at`, the time `executeMailDraft` was entered, the result of `readPassiveAutomationStatus` for `com.apple.mail` immediately before the osascript call, and the osascript start, end, and exit code. Obtain timestamps from host or tccd logs without changing code.
  - (b) Run at least two more warm attempts with an existing Automation grant to distinguish warm Mail from the first write after a grant.
  - (c) Screenshot Mail while a WARM draft hangs. Record whether a modal sheet or dialog is visible, such as an account or compose prompt.
  - (d) Write a one-paragraph root cause accounting for the roughly 14 seconds outside the budgeted osascript call, and propose a fix with a reverse-mutation unit test through `mailConnector.execute('draft_message', …)`.

## Closeout

Mail was running on PID 90529 at the last recorded device check, after the restart. The two saved drafts were left in place:

- `NEO-TIMEOUT-REPRO cold 20261205T182635Z`
- `NEO-TIMEOUT-REPRO cold 20261205T182750Z`

Persistence of `NEO-TIMEOUT-REPRO warm 20261205T182113Z` is unconfirmed. Nothing was sent.

## 任务书缺什么、我假设了什么

- The queue evidence directory is outside the Git worktree. I used the repository's existing `docs/evidence/` directory for the evidence-only commit and kept the queue copy at the required path.
- PID 90529 is from the recorded restart check. No new device check was performed in this closeout.

## Acceptance self-check

- [x] ① WARM run: slot commit, running PID, approval, timeout and elapsed time in ①.
- [x] ② COLD run (x2): both saved receipts and matching raw INFO terminal logs joined by toolCallId in ②. The installed log level suppresses the success DEBUG line.
- [x] ③ Cold-start measurement: raw timing output, privilege error and session ID in ③.
- [x] ④ Root-cause finding: ④ preserves the distinction between the reproduced warm failure and the unattributed realrun153.
- [x] ⑤ Fix: not applicable: WARM timed out, so per brief step 5 no fix and no mutation were made; see follow-up below.
- [x] ⑥ Reverse mutation: not applicable: WARM timed out, so per brief step 5 no fix and no mutation were made; see follow-up below.
- [x] ⑦ While driving the runs: visible strings and UI naming observations in ⑦.
- [x] ⑧ Expected gain: not applicable: WARM timed out, so per brief step 5 no fix and no mutation were made; see follow-up below.


# Rework investigation (items ⑨–⑮, 2026-12-05, same branch `mq/fix-env-assist-s3-resume-rest1-rest2-fu1-timeout`)

Both timeout constants remained untouched throughout this investigation: `DEFAULT_TIMEOUT = 15_000` (`src/host/connectors/native/osascript.ts:16`) and `APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS = 90_000` (`src/shared/constants/envAssist.ts`). Home directory prefixes and the 163 test recipient address are sanitized to `~` and `[email hidden]` in this tracked document per `AGENTS.md` §5.8 / `REVIEW.md:24`; byte-raw logs are preserved under `~/work/out/N-FIX-ENV-ASSIST-S3-RESUME-REST1-REST2-FU1-TIMEOUT/`.

## ⑨ Slot 1 commit re-check (step 1)

Installed `/Applications/Agent Neo Dev.app/Contents/Resources/build-info.json` reports commit `ddd2720ea4661520c2a69e3e8bff4cfee6f01225`, built `2026-12-05T14:53:23.858Z`, serving `127.0.0.1:8181` on bundled `node` PID `96750` (parent Tauri PID `96726`). Comparing `ddd2720ea4661520c2a69e3e8bff4cfee6f01225` against the branch base `16534b4ae6` across `src/host/connectors/`, `src/host/tools/modules/connectors/`, and `src/host/permissions/envAssist/` exits `0` with an empty diff:

```text
/Applications/Agent Neo Dev.app/Contents/Resources/build-info.json -> "commit": "ddd2720ea4661520c2a69e3e8bff4cfee6f01225"
COMMAND   PID USER   FD   TYPE             DEVICE SIZE/OFF NODE NAME
node    96750  ~     33u  IPv4 0xb08d412f04971813      0t0  TCP 127.0.0.1:8181 (LISTEN)
git diff ddd2720ea4661520c2a69e3e8bff4cfee6f01225 16534b4ae6 -- src/host/connectors/ src/host/tools/modules/connectors/ src/host/permissions/envAssist/ -> diff_exit=0 (empty)
```

## ⑩ Warm runs right after a fresh grant (follow-up (a) / step 2) and full timeline of ①

### Re-arm feasibility without `tccutil reset`

With Mail warm on PID `90529`, invoking `domain:connector` `disconnect` (which disables Mail in native inventory and calls `resetMailConnectorReadiness()`) followed by `repairPermission` (`resetMailConnectorReadiness()` + `probeMailAccess()`) and `listStatuses` against slot 1 immediately returned `connected: true`, `readiness: "ready"`, `detailCode: "ready"` in ~1.3 s with zero macOS Automation prompt (`com.apple.UserNotificationCenter` AX windows = `0`). In macOS TCC (`com.apple.TCC`), once `kTCCServiceAppleEvents` (`com.linchen.code-agent.dev` → `com.apple.mail`) is granted (`auth_value = 2`), even toggling Automation off in System Settings writes `auth_value = 0` (`errAEEventNotPermitted = -1743`, immediate denial without prompting); the only way in macOS to return to a pending prompt (`-1744` `undecided`) is `tccutil reset`. Per step 2, new fresh-grant warm runs were skipped and recorded here:

```json
{
  "t0": "2026-12-05T19:29:22.433Z",
  "t1": "2026-12-05T19:29:27.259Z",
  "res": {
    "invBefore": {
      "id": "mail",
      "label": "Mail",
      "enabled": false
    },
    "statBefore": {
      "success": true,
      "data": [
        {
          "id": "reminders",
          "label": "Reminders",
          "connected": false,
          "readiness": "unchecked",
          "detailCode": "unchecked",
          "actions": [
            "repair_permissions",
            "disconnect",
            "remove"
          ],
          "capabilities": [
            "get_status",
            "list_lists",
            "list_reminders",
            "create_reminder",
            "update_reminder",
            "delete_reminder"
          ]
        },
        {
          "id": "calendar",
          "label": "Calendar",
          "connected": true,
          "readiness": "ready",
          "checkedAt": 1796498964858,
          "noAccessibleItems": false,
          "detailCode": "ready",
          "actions": [
            "disconnect",
            "remove"
          ],
          "capabilities": [
            "get_status",
            "list_calendars",
            "list_events",
            "create_event",
            "update_event",
            "delete_event"
          ]
        }
      ]
    },
    "en": {
      "success": false,
      "error": {
        "code": "INTERNAL_ERROR",
        "message": "Unknown native connector id: undefined"
      }
    },
    "rep": {
      "id": "mail",
      "label": "Mail",
      "connected": true,
      "readiness": "ready",
      "checkedAt": 1796498966198,
      "noAccessibleItems": false,
      "detailCode": "ready",
      "actions": [
        "disconnect",
        "remove"
      ],
      "capabilities": [
        "get_status",
        "list_accounts",
        "list_mailboxes",
        "list_messages",
        "read_message",
        "draft_message",
        "send_message"
      ]
    },
    "statAfter": {
      "id": "mail",
      "label": "Mail",
      "connected": true,
      "readiness": "ready",
      "checkedAt": 1796498966198,
      "noAccessibleItems": false,
      "detailCode": "ready",
      "actions": [
        "disconnect",
        "remove"
      ],
      "capabilities": [
        "get_status",
        "list_accounts",
        "list_mailboxes",
        "list_messages",
        "read_message",
        "draft_message",
        "send_message"
      ]
    }
  }
}
```

### Existing-log timeline of the prior fresh-grant warm timeout in ① (`call_6770a0cbcfbd4c7692409f84`)

Using existing SQLite tables (`tool_execution_events`, `pending_approvals`, `telemetry_tool_calls`), host logs (`~/.code-agent-dev/logs/code-agent-2026-12-05.log`), and macOS unified logs (`tccd`, `osascript`, `Mail`) with zero code changes:

- **Observability from host logs alone**: **not determinable from existing logs** when `execFile('osascript', ...)` started or exited relative to `ToolExecutor` entry. `src/host/tools/toolExecutor.ts:2895` (`logger.debug('Dispatching to protocol resolver', ...)`) is suppressed at the packaged `INFO` log level, and `src/host/connectors/native/osascript.ts:45` (`runAppleScript` around `execFileAsync('osascript', args, { timeout, maxBuffer })`) logs nothing on entry or failure. An `INFO`/`WARN` log line in `src/host/connectors/native/osascript.ts` `runAppleScript` (or additional fields on `mail_draft osascript failed` in `src/host/tools/modules/connectors/appleScriptWriteFailure.ts:24`) recording `{ permissionTarget, timeoutMs, spawnStartedAt, subprocessElapsedMs, killed, signal }` would be needed to determine the subprocess start/end split from host logs alone.
- **Cross-referenced runtime records (`code-agent.db` + host log + `tccd`/`osascript`/`Mail` unified logs)**:
  - `pgrep -x Mail` before and after: `18733`.
  - `pending_approvals.resolved_at`: `1796495122900` (`2026-12-05T18:25:22.900Z`).
  - `tool_execution_events` (`phase='begin'`): `1796495123084` (`2026-12-05T18:25:23.084Z`, **+184 ms** after `resolved_at`).
  - `osascript[23620]` spawned at `10:25:23.351` PST (`18:25:23.351Z`, **+451 ms** after `resolved_at`) and sent `AESendMessage(core,crel ... target='psn '[Mail] returnID=29402)` at `10:25:23.726` PST (`18:25:23.726Z`). There was **no** ~14.5 s delay before `execFile`.
  - `Mail[18733]` queried `TCCAccessRequestIndirect` at `10:25:23.903` PST and received `access request result was 1, timeout was 0` at `10:25:24.197` PST (**already granted**).
  - `Mail[18733]` received `core,crel` (`make new outgoing message`) at `10:25:24.264` PST and spent **>26.5 s** (`10:25:24.264` → `10:25:50.806+` PST) lazily constructing `ComposeBackEnd`, `MailToolbar`, `ComposeViewControllerWK2`, `HeadersEditor`, WebKit `WebPageProxy`, and `CampoLightweightUI` on its main thread.
  - Meanwhile, Node's `execFile` 15,000 ms JS timer (due at `18:25:38.351Z`) could not fire because Node's main event loop stalled for **15,100.5 ms** (`18:25:37.338Z` → `18:25:52.439Z`, logged verbatim by `EventLoopWatchdog`: `max_ms: 15100.5`). Once the loop unblocked at `18:25:52.439Z`, the overdue timer killed `osascript[23620]` and logged `mail_draft osascript failed` (`code=timeout`) 32 ms later at `18:25:52.471Z` (`Tool execution completed` `durationMs: 29412` at `18:25:52.497Z`). No `ConnectorIPC`, `probe_access`, or `getStatus` lines occurred during this tool call.

```text
--- tool_execution_events (session_1796494873594_3a150533) ---
[{"id":14746,"tool_name":"mail_draft","phase":"begin","status":null,"recorded_at":1796495123084,"recorded_utc":"2026-12-05T18:25:23.084Z"},
{"id":14747,"tool_name":"mail_draft","phase":"complete","status":"error","recorded_at":1796495152503,"recorded_utc":"2026-12-05T18:25:52.503Z"}]
--- Ordered host log lines (call_6770a0cbcfbd4c7692409f84 + perm + EventLoopWatchdog) ---
{"timestamp":"2026-12-05T18:24:07.028Z","level":"INFO","context":"AgentOrchestrator","message":"Approval request raised","data":[{"requestId":"perm-ec79d938-5f06-4429-8dba-496112d8571c","sessionId":"session_1796494873594_3a150533","tool":"mail_draft","type":"file_write","forceConfirm":true,"forceConfirmBoundaryOnly":true,"reasonCode":null,"commandSummary":null,"decisionRuleIds":["permission_classifier:C1: connector_external_write"],"skillBoundary":null,"ledgerOrigin":"cli","unattended":false,"voice":false,"approvalTerminal":false}],"traceId":"ae3480168f17939cfddd5eb14cf6f5f8","spanId":"cceaed9efaf1aeae","runId":"run-30674edc-2dd9-4c7a-8dee-c810cb4afc57","sessionId":"session_1796494873594_3a150533","turnId":"835d639c-f173-4ba1-88df-a274db0757df","toolCallId":"call_6770a0cbcfbd4c7692409f84"}
{"timestamp":"2026-12-05T18:24:07.671Z","level":"INFO","context":"AgentOrchestrator","message":"Attended approval mirrored to ledger","data":[{"requestId":"perm-ec79d938-5f06-4429-8dba-496112d8571c","sessionId":"session_1796494873594_3a150533","tool":"mail_draft"}],"traceId":"ae3480168f17939cfddd5eb14cf6f5f8","spanId":"cceaed9efaf1aeae","runId":"run-30674edc-2dd9-4c7a-8dee-c810cb4afc57","sessionId":"session_1796494873594_3a150533","turnId":"835d639c-f173-4ba1-88df-a274db0757df","toolCallId":"call_6770a0cbcfbd4c7692409f84"}
{"timestamp":"2026-12-05T18:24:07.749Z","level":"INFO","context":"NotificationService","message":"Notification dispatched to renderer","data":[{"notificationId":"notification_1796495047729_siez4a","sessionId":"session_1796494873594_3a150533","title":"需要授权：Draft weekly report email","intent":"needs_input","type":"needs_input","via":"immediate"}],"traceId":"ae3480168f17939cfddd5eb14cf6f5f8","spanId":"cceaed9efaf1aeae","runId":"run-30674edc-2dd9-4c7a-8dee-c810cb4afc57","sessionId":"session_1796494873594_3a150533","turnId":"835d639c-f173-4ba1-88df-a274db0757df","toolCallId":"call_6770a0cbcfbd4c7692409f84"}
{"timestamp":"2026-12-05T18:24:07.751Z","level":"INFO","context":"NotificationService","message":"Needs-input notification sent","data":[{"title":"需要授权：Draft weekly report email"}],"traceId":"ae3480168f17939cfddd5eb14cf6f5f8","spanId":"cceaed9efaf1aeae","runId":"run-30674edc-2dd9-4c7a-8dee-c810cb4afc57","sessionId":"session_1796494873594_3a150533","turnId":"835d639c-f173-4ba1-88df-a274db0757df","toolCallId":"call_6770a0cbcfbd4c7692409f84"}
{"timestamp":"2026-12-05T18:24:07.751Z","level":"INFO","context":"WebServer","message":"Needs-input notification sent","data":[{"title":"需要授权：Draft weekly report email","body":"等你确认：邮件：保存邮件草稿"}],"traceId":"ae3480168f17939cfddd5eb14cf6f5f8","spanId":"cceaed9efaf1aeae","runId":"run-30674edc-2dd9-4c7a-8dee-c810cb4afc57","sessionId":"session_1796494873594_3a150533","turnId":"835d639c-f173-4ba1-88df-a274db0757df","toolCallId":"call_6770a0cbcfbd4c7692409f84"}
{"timestamp":"2026-12-05T18:25:05.049Z","level":"WARN","context":"EventLoopWatchdog","message":"[loop-watchdog] event loop stalled","data":[{"max_ms":13011,"mean_ms":13011,"window_s":5,"skill_watcher_last_op":{"op":"sync-static-watchers","started_ago_ms":143442,"took_ms":0},"skill_watcher_slowest_op":null,"lsp_initializing_workspace":null,"lsp_initializing_count":0,"lsp_initializing_oldest_age_ms":null,"lsp_pending_requests":0,"loop_slowest_sync_op":null}]}
{"timestamp":"2026-12-05T18:25:07.813Z","level":"WARN","context":"EventLoopWatchdog","message":"[loop-watchdog] event loop stalled","data":[{"max_ms":22359.9,"mean_ms":22359.9,"window_s":5,"skill_watcher_last_op":{"op":"sync-static-watchers","started_ago_ms":146225,"took_ms":0},"skill_watcher_slowest_op":null,"lsp_initializing_workspace":null,"lsp_initializing_count":0,"lsp_initializing_oldest_age_ms":null,"lsp_pending_requests":0,"loop_slowest_sync_op":{"source":"logger","op":"write-stderr","took_ms":430,"overlap_ms":430}}]}
{"timestamp":"2026-12-05T18:25:21.525Z","level":"WARN","context":"EventLoopWatchdog","message":"[loop-watchdog] event loop stalled","data":[{"max_ms":11023.3,"mean_ms":4579.7,"window_s":5,"skill_watcher_last_op":{"op":"sync-static-watchers","started_ago_ms":159669,"took_ms":0},"skill_watcher_slowest_op":null,"lsp_initializing_workspace":"~/Neo-dev/任务_1205_Write a draft to [email hidden]","lsp_initializing_count":1,"lsp_initializing_oldest_age_ms":12699,"lsp_pending_requests":0,"loop_slowest_sync_op":{"source":"logger","op":"write-stderr","took_ms":643,"overlap_ms":643}}]}
{"timestamp":"2026-12-05T18:25:22.778Z","level":"INFO","context":"AgentOrchestrator","message":"Permission response delivered","data":[{"requestId":"perm-ec79d938-5f06-4429-8dba-496112d8571c","response":"allow","tool":"mail_draft","edited":false}]}
{"timestamp":"2026-12-05T18:25:22.862Z","level":"INFO","context":"NotificationService","message":"Needs-input notification retracted","data":[{"dedupeKey":"perm-ec79d938-5f06-4429-8dba-496112d8571c"}]}
{"timestamp":"2026-12-05T18:25:22.962Z","level":"INFO","context":"WebServer","message":"Permission response delivered (web foreground)","data":[{"requestId":"perm-ec79d938-5f06-4429-8dba-496112d8571c","response":"allow","sessionId":"session_1796494873594_3a150533","edited":false}]}
{"timestamp":"2026-12-05T18:25:23.397Z","level":"INFO","context":"NotificationIPC","message":"Client OS notification delivery","data":[{"report":{"mode":"renderer-early-return","reason":"retract","dispatched":false,"dedupeKey":"perm-ec79d938-5f06-4429-8dba-496112d8571c","retractedIds":["notification_1796495047729_siez4a"]}}]}
{"timestamp":"2026-12-05T18:25:23.581Z","level":"INFO","context":"NotificationIPC","message":"Client OS notification delivery","data":[{"report":{"mode":"renderer-early-return","reason":"retract","dispatched":false,"dedupeKey":"perm-ec79d938-5f06-4429-8dba-496112d8571c","retractedIds":["notification_1796495047729_siez4a"]}}]}
{"timestamp":"2026-12-05T18:25:40.543Z","level":"WARN","context":"EventLoopWatchdog","message":"[loop-watchdog] event loop stalled","data":[{"max_ms":2539.1,"mean_ms":294.2,"window_s":5,"skill_watcher_last_op":{"op":"sync-static-watchers","started_ago_ms":173109,"took_ms":0},"skill_watcher_slowest_op":null,"lsp_initializing_workspace":null,"lsp_initializing_count":0,"lsp_initializing_oldest_age_ms":null,"lsp_pending_requests":0,"loop_slowest_sync_op":{"source":"logger","op":"write-stderr","took_ms":269,"overlap_ms":269}}]}
{"timestamp":"2026-12-05T18:25:52.439Z","level":"WARN","context":"EventLoopWatchdog","message":"[loop-watchdog] event loop stalled","data":[{"max_ms":15100.5,"mean_ms":15100.5,"window_s":5,"skill_watcher_last_op":{"op":"sync-static-watchers","started_ago_ms":190856,"took_ms":0},"skill_watcher_slowest_op":null,"lsp_initializing_workspace":null,"lsp_initializing_count":0,"lsp_initializing_oldest_age_ms":null,"lsp_pending_requests":0,"loop_slowest_sync_op":{"source":"logger","op":"write-stderr","took_ms":5652,"overlap_ms":5652}}]}
{"timestamp":"2026-12-05T18:25:52.471Z","level":"WARN","context":"ToolProtocol","message":"mail_draft osascript failed","data":[{"connector":"mail","code":"timeout","detail":"Best regards\"} -e tell newMessage -e repeat with addr in toAddresses -e make new to recipient at end of to recipients with properties {address:addr} -e end repeat -e repeat with addr in ccAddresses -e make new cc recipient at end of cc recipients with properties {address:addr} -e end repeat -e repea"}],"traceId":"ae3480168f17939cfddd5eb14cf6f5f8","spanId":"cceaed9efaf1aeae","runId":"run-30674edc-2dd9-4c7a-8dee-c810cb4afc57","sessionId":"session_1796494873594_3a150533","turnId":"835d639c-f173-4ba1-88df-a274db0757df","toolCallId":"call_6770a0cbcfbd4c7692409f84"}
{"timestamp":"2026-12-05T18:25:52.497Z","level":"INFO","context":"ToolExecutor","message":"Tool execution completed","data":[{"toolName":"mail_draft","success":false,"durationMs":29412}],"traceId":"ae3480168f17939cfddd5eb14cf6f5f8","spanId":"cceaed9efaf1aeae","runId":"run-30674edc-2dd9-4c7a-8dee-c810cb4afc57","sessionId":"session_1796494873594_3a150533","turnId":"835d639c-f173-4ba1-88df-a274db0757df","toolCallId":"call_6770a0cbcfbd4c7692409f84"}
--- tccd lines in window 2026-12-05 10:25:22..10:25:53 PST (osascript[23620] / Mail[18733] / com.apple.mail) ---
Timestamp               Ty Process[PID:TID]
2026-12-05 10:25:22.012 Df tccd[458:13650883] [com.apple.xpc:connection] [0x7cc4c6fac0] invalidated because the client process (pid 18733) either cancelled the connection or exited
2026-12-05 10:25:23.541 Df tccd[75564:13650a01] [com.apple.xpc:connection] [0x78b0c812c0] activating connection: mach=false listener=false peer=true name=com.apple.tccd.system.peer[23620].0x78b0c812c0
2026-12-05 10:25:23.542 Df tccd[75564:1364ee5e] [com.apple.TCC:access] REQUEST: tccd_uid=0, sender_pid=23620, sender_uid=501, sender_auid=501, function=TCCAccessRequest, msgID=23620.1
2026-12-05 10:25:23.542 Df tccd[75564:1364ee5e] [com.apple.TCC:access] AUTHREQ_CTX: msgID=23620.1, function=<private>, service=kTCCServiceListenEvent, preflight=yes, query=1, client_dict=(null), daemon_dict=<private>
2026-12-05 10:25:23.542 Df tccd[75564:1364ee5e] [com.apple.TCC:access] AUTHREQ_ATTRIBUTION: msgID=23620.1, attribution={responsible={TCCDProcess: identifier=com.linchen.code-agent.dev, pid=96726, auid=501, euid=501, responsible_path=/Applications/Agent Neo Dev.app/Contents/MacOS/code-agent-tauri, binary_path=/Applications/Agent Neo Dev.app/Contents/MacOS/code-agent-tauri}, requesting={TCCDProcess: identifier=com.apple.osascript, pid=23620, auid=501, euid=501, binary_path=/usr/bin/osascript}, },
2026-12-05 10:25:23.591 Df tccd[75564:1364ee5e] [com.apple.TCC:access] AUTHREQ_SUBJECT: msgID=23620.1, subject=com.linchen.code-agent.dev,
2026-12-05 10:25:23.596 Df tccd[75564:1364ee5e] [com.apple.TCC:access] AUTHREQ_RESULT: msgID=23620.1, authValue=2, authReason=4, authVersion=1, desired_auth=0, error=(null),
2026-12-05 10:25:23.596 Df tccd[75564:1364ee5e] [com.apple.TCC:access] REPLY: (0) function=TCCAccessRequest, msgID=23620.1
2026-12-05 10:25:23.596 Df tccd[75564:1364ee5e] [com.apple.xpc:connection] [0x78b0c812c0] invalidated because the client process (pid 23620) either cancelled the connection or exited
2026-12-05 10:25:23.603 Df tccd[75564:1364ee5e] [com.apple.TCC:access] AUTHREQ_ATTRIBUTION: msgID=171.300320, attribution={responsible={TCCDProcess: identifier=com.linchen.code-agent.dev, pid=96726, auid=501, euid=501, responsible_path=/Applications/Agent Neo Dev.app/Contents/MacOS/code-agent-tauri, binary_path=/Applications/Agent Neo Dev.app/Contents/MacOS/code-agent-tauri}, accessing={TCCDProcess: identifier=com.apple.osascript, pid=23620, auid=501, euid=501, binary_path=/usr/bin/osascript}, requesting={TCCDProcess: identifier=com.apple.WindowServer, pid=171, auid=88, euid=88, binary_path=/System/Library/PrivateFrameworks/SkyLight.framework/Versions/A/Resources/WindowServer}, },
2026-12-05 10:25:23.603 Df tccd[75564:1364ee5e] [com.apple.TCC:access] requestor: TCCDProcess: identifier=com.apple.WindowServer, pid=171, auid=88, euid=88, binary_path=/System/Library/PrivateFrameworks/SkyLight.framework/Versions/A/Resources/WindowServer is checking access for accessor TCCDProcess: identifier=com.apple.osascript, pid=23620, auid=501, euid=501, binary_path=/usr/bin/osascript
2026-12-05 10:25:23.609 Df tccd[75564:1364ee5e] [com.apple.TCC:access] AUTHREQ_ATTRIBUTION: msgID=171.300321, attribution={responsible={TCCDProcess: identifier=com.linchen.code-agent.dev, pid=96726, auid=501, euid=501, responsible_path=/Applications/Agent Neo Dev.app/Contents/MacOS/code-agent-tauri, binary_path=/Applications/Agent Neo Dev.app/Contents/MacOS/code-agent-tauri}, accessing={TCCDProcess: identifier=com.apple.osascript, pid=23620, auid=501, euid=501, binary_path=/usr/bin/osascript}, requesting={TCCDProcess: identifier=com.apple.WindowServer, pid=171, auid=88, euid=88, binary_path=/System/Library/PrivateFrameworks/SkyLight.framework/Versions/A/Resources/WindowServer}, },
2026-12-05 10:25:23.609 Df tccd[75564:1364ee5e] [com.apple.TCC:access] requestor: TCCDProcess: identifier=com.apple.WindowServer, pid=171, auid=88, euid=88, binary_path=/System/Library/PrivateFrameworks/SkyLight.framework/Versions/A/Resources/WindowServer is checking access for accessor TCCDProcess: identifier=com.apple.osascript, pid=23620, auid=501, euid=501, binary_path=/usr/bin/osascript
2026-12-05 10:25:23.931 Df tccd[458:13650887] [com.apple.xpc:connection] [0x7cc4c6f700] activating connection: mach=false listener=false peer=true name=com.apple.tccd.peer[18733].0x7cc4c6f700
2026-12-05 10:25:23.934 Df tccd[458:13650887] [com.apple.TCC:access] REQUEST: tccd_uid=501, sender_pid=18733, sender_uid=501, sender_auid=501, function=TCCAccessRequestIndirect, msgID=18733.118
2026-12-05 10:25:24.128 Df tccd[458:13650887] [com.apple.TCC:access] -[TCCDAccessIdentity staticCode]: static code for: identifier com.apple.mail, type: 0: 0x7cc44ab300 at /System/Applications/Mail.app
2026-12-05 10:25:24.197 Df tccd[458:13650887] [com.apple.TCC:access] REPLY: (501) function=TCCAccessRequestIndirect, msgID=18733.118
2026-12-05 10:25:24.198 Df tccd[458:13650887] [com.apple.xpc:connection] [0x7cc4c6f700] invalidated because the client process (pid 18733) either cancelled the connection or exited
2026-12-05 10:25:46.997 Df tccd[458:1365088f] [com.apple.xpc:connection] [0x7cc4c6f700] activating connection: mach=false listener=false peer=true name=com.apple.tccd.peer[18733].0x7cc4c6f700
2026-12-05 10:25:46.997 Df tccd[458:1365088f] [com.apple.TCC:access] REQUEST: tccd_uid=501, sender_pid=18733, sender_uid=501, sender_auid=501, function=TCCAccessRequestIndirect, msgID=18733.119
2026-12-05 10:25:47.026 Df tccd[458:1365088f] [com.apple.TCC:access] -[TCCDAccessIdentity staticCode]: static code for: identifier com.apple.mail, type: 0: 0x7cc44ab300 at /System/Applications/Mail.app
2026-12-05 10:25:47.058 Df tccd[458:1365088f] [com.apple.TCC:access] REPLY: (501) function=TCCAccessRequestIndirect, msgID=18733.119
2026-12-05 10:25:47.059 Df tccd[458:1365088f] [com.apple.xpc:connection] [0x7cc4c6f700] invalidated because the client process (pid 18733) either cancelled the connection or exited
2026-12-05 10:25:52.557 Df tccd[458:1365088f] [com.apple.xpc:connection] [0x7cc4c6f700] activating connection: mach=false listener=false peer=true name=com.apple.tccd.peer[18733].0x7cc4c6f700
2026-12-05 10:25:52.557 Df tccd[458:1365088f] [com.apple.TCC:access] REQUEST: tccd_uid=501, sender_pid=18733, sender_uid=501, sender_auid=501, function=TCCAccessRequestIndirect, msgID=18733.120
2026-12-05 10:25:52.570 Df tccd[458:1365088f] [com.apple.TCC:access] -[TCCDAccessIdentity staticCode]: static code for: identifier com.apple.mail, type: 0: 0x7cc44ab300 at /System/Applications/Mail.app
2026-12-05 10:25:52.655 Df tccd[458:1365088f] [com.apple.TCC:access] REPLY: (501) function=TCCAccessRequestIndirect, msgID=18733.120
2026-12-05 10:25:52.664 Df tccd[458:1365088f] [com.apple.xpc:connection] [0x7cc4c6f700] invalidated because the client process (pid 18733) either cancelled the connection or exited
--- osascript[23620] & Mail[18733] AppleEvents/TCC/Compose trace in 10:25:23..10:25:53 PST ---
Timestamp               Ty Process[PID:TID]
2026-12-05 10:25:23.541 A  osascript[23620:13650c89] (TCC) TCCAccessRequest() IPC
2026-12-05 10:25:23.726 I  osascript[23620:13650c89] [com.apple.appleevents:send] AESendMessage(core,crel {core,crel target='psn '[Mail]  returnID=29402}...
2026-12-05 10:25:23.903 Df Mail[18733:13650b38] [com.apple.TCC:access] TCCAccessRequestIndirect: TCCAccessRequestIndirect with pid 18733: target_identity: {
2026-12-05 10:25:24.197 Df Mail[18733:13650b44] [com.apple.TCC:access] TCCAccessRequestIndirect_block_invoke: access request result was 1, timeout was 0
2026-12-05 10:25:24.264 I  Mail[18733:136009d5] [com.apple.appleevents:receive] RECEIVED:(core,crel) {core,crel target=osascript  returnID=29402}...
2026-12-05 10:25:25.634 Df Mail[18733:136009d5] [com.apple.email:ComposeBackEnd] [SmartReply] initial, isSmartReplyRestricted=NO
2026-12-05 10:25:30.975 Df Mail[18733:136009d5] [com.apple.email:MailToolbar] <toolbar:0x765f75d040> Created toolbar
2026-12-05 10:25:31.012 Df Mail[18733:136009d5] [com.apple.email:ComposeManager] Configuring compose toolbar first time with default items <private>
2026-12-05 10:25:34.452 Df Mail[18733:136009d5] [com.apple.email:ComposeViewController] 0x7660a7abc0: Show with context: <private>
2026-12-05 10:25:34.493 Df Mail[18733:136009d5] [com.apple.mail:TerminationHandling] <addTerminationHandler:> Added handler: <ComposeViewControllerWK2: 0x7660a7abc0>
    "<ComposeViewControllerWK2: 0x7660a7abc0>"
2026-12-05 10:25:37.982 Df Mail[18733:136009d5] [com.apple.email:HeadersEditor] HeadersEditor (0x7663066c00) add observeron defaults
2026-12-05 10:25:46.925 Df Mail[18733:13650fe0] [com.apple.TCC:access] TCCAccessRequestIndirect: TCCAccessRequestIndirect with pid 18733: target_identity: {
2026-12-05 10:25:47.058 Df Mail[18733:136511ec] [com.apple.TCC:access] TCCAccessRequestIndirect_block_invoke: access request result was 1, timeout was 0
2026-12-05 10:25:49.587 Df Mail[18733:136009d5] [com.apple.email:ComposeViewController] ComposeViewController (0x7660a7abc0) to add observer on defaults
2026-12-05 10:25:49.631 Df Mail[18733:136009d5] [com.apple.email:ComposeViewController] 0x7660a7abc0: [ScrollPocket] fill capture, drawsBackground: NO, darkChrome: NO
2026-12-05 10:25:49.761 Df Mail[18733:136009d5] [com.apple.email:ComposeViewController] 0x7660a7abc0: [ScrollPocket] fill capture, drawsBackground: NO, darkChrome: NO
2026-12-05 10:25:52.548 Df Mail[18733:136511f0] [com.apple.TCC:access] TCCAccessRequestIndirect: TCCAccessRequestIndirect with pid 18733: target_identity: {
2026-12-05 10:25:52.662 Df Mail[18733:136512e3] [com.apple.TCC:access] TCCAccessRequestIndirect_block_invoke: access request result was 1, timeout was 0
```

## ⑪ Warm runs with an existing grant (x2, follow-up (b) / step 3)

Mail was already warm on PID `90529` throughout both runs (`open -g -a Mail` from prior closeout, running >55 minutes). In both runs, no `ConnectorIPC`, `probe_access`, or `getStatus` host log lines appeared during `mail_draft`; as noted in ⑩, exact `osascript` subprocess start/end timestamps are **not determinable from existing host logs alone** (would require logging `{ permissionTarget, timeoutMs, spawnStartedAt, subprocessElapsedMs, killed, signal }` in `src/host/connectors/native/osascript.ts` `runAppleScript`), and are cross-checked below via `tool_execution_events` and `tccd`/`osascript` unified logs. Full unfiltered `process == "tccd"` captures are saved at `~/work/out/N-FIX-ENV-ASSIST-S3-RESUME-REST1-REST2-FU1-TIMEOUT/warm-fu-1-tccd-tight.log` (222 lines) and `warm-fu-2-tccd-tight.log` (453 lines).

### Warm existing-grant run 1 (`warm-fu-1`) — saved in 2,163 ms

- Session: `session_1796499437416_0a10b70b`, run `run-92b55958-0cf6-4e7e-8aa3-e30c5e5ddff9`, tool call `call_3965bfe1ab4a46a5ac473cb4`, subject `NEO-TIMEOUT-REPRO warm 20261205T193717Z`.
- `pgrep -x Mail` before request / before approval: `90529`; after completion: `90529`.
- Approval `resolved_at`: `1796499470563` (`2026-12-05T19:37:50.563Z`); `tool_execution_events` `begin` at `19:37:50.594Z` (+31 ms); `osascript[50909]` in `tccd` at `11:37:50.747` PST (`19:37:50.747Z`, +184 ms); `ToolExecutor` `Tool execution completed` at `19:37:52.758Z` (`success: true`, `durationMs: 2163`).

```text
--- pgrep -x Mail (before / after) ---
90529
90529
--- pending_approvals ---
[{"id":"perm-415b9391-80d7-439b-a146-e6cd623f843c","status":"approved","submitted_at":1796499467750,"resolved_at":1796499470563,"resolved_utc":"2026-12-05T19:37:50.563Z"}]
--- tool_execution_events ---
[{"id":14758,"tool_name":"mail_draft","phase":"begin","status":null,"recorded_at":1796499470594,"recorded_utc":"2026-12-05T19:37:50.594Z"},
{"id":14759,"tool_name":"mail_draft","phase":"complete","status":"success","recorded_at":1796499472761,"recorded_utc":"2026-12-05T19:37:52.761Z"}]
--- telemetry_tool_calls ---
[{"session_id":"session_1796499437416_0a10b70b","tool_call_id":"call_3965bfe1ab4a46a5ac473cb4","name":"mail_draft","success":1,"duration_ms":5082,"timestamp":1796499467697,"result_summary":"已创建邮件草稿：NEO-TIMEOUT-REPRO warm 20261205T193717Z\nTo: [email hidden]\n状态：已保存到草稿","error":null}]
--- Ordered host log lines for call_3965bfe1ab4a46a5ac473cb4 / run-92b55958-0cf6-4e7e-8aa3-e30c5e5ddff9 ---
{"timestamp":"2026-12-05T19:37:26.567Z","level":"INFO","context":"HookManager","message":"HookManager initialized","data":[{"hookCount":10,"events":["PreToolUse","PostToolUse","UserPromptSubmit","Stop","SubagentStop","PermissionRequest","SessionStart","SessionEnd","Notification","StopFailure"]}],"traceId":"39e07a712d94448987b1fcd531313c40","spanId":"cd5308aa1d0352c1","runId":"run-92b55958-0cf6-4e7e-8aa3-e30c5e5ddff9","sessionId":"session_1796499437416_0a10b70b"}
{"timestamp":"2026-12-05T19:37:47.635Z","level":"WARN","context":"ScriptExecutor","message":"Hook working directory not on disk yet; falling back to tmpdir","data":[{"workingDirectory":"~/Neo-dev/任务_1205_Write a draft to [email hidden]-3","event":"PreToolUse"}],"traceId":"39e07a712d94448987b1fcd531313c40","spanId":"acb2197e40613585","runId":"run-92b55958-0cf6-4e7e-8aa3-e30c5e5ddff9","sessionId":"session_1796499437416_0a10b70b","turnId":"ed1277b2-d0db-4183-a974-3e57b043df29"}
{"timestamp":"2026-12-05T19:37:47.706Z","level":"WARN","context":"FolderTrustService","message":"Folder trust evaluation failed; blocking project config","data":[{"workingDirectory":"~/Neo-dev/任务_1205_Write a draft to [email hidden]-3","kind":"project-policy","error":"ENOENT: no such file or directory, realpath '~/Neo-dev/任务_1205_Write a draft to [email hidden]-3'","code":"ENOENT"}],"traceId":"39e07a712d94448987b1fcd531313c40","spanId":"eb44e8f47ae7d25e","runId":"run-92b55958-0cf6-4e7e-8aa3-e30c5e5ddff9","sessionId":"session_1796499437416_0a10b70b","turnId":"ed1277b2-d0db-4183-a974-3e57b043df29","toolCallId":"call_3965bfe1ab4a46a5ac473cb4"}
{"timestamp":"2026-12-05T19:37:47.707Z","level":"WARN","context":"FolderTrustService","message":"Folder trust evaluation failed; blocking project config","data":[{"workingDirectory":"~/Neo-dev/任务_1205_Write a draft to [email hidden]-3","kind":"project-policy","error":"ENOENT: no such file or directory, realpath '~/Neo-dev/任务_1205_Write a draft to [email hidden]-3'","code":"ENOENT"}],"traceId":"39e07a712d94448987b1fcd531313c40","spanId":"eb44e8f47ae7d25e","runId":"run-92b55958-0cf6-4e7e-8aa3-e30c5e5ddff9","sessionId":"session_1796499437416_0a10b70b","turnId":"ed1277b2-d0db-4183-a974-3e57b043df29","toolCallId":"call_3965bfe1ab4a46a5ac473cb4"}
{"timestamp":"2026-12-05T19:37:47.719Z","level":"WARN","context":"ScriptExecutor","message":"Hook working directory not on disk yet; falling back to tmpdir","data":[{"workingDirectory":"~/Neo-dev/任务_1205_Write a draft to [email hidden]-3","event":"PermissionRequest"}],"traceId":"39e07a712d94448987b1fcd531313c40","spanId":"eb44e8f47ae7d25e","runId":"run-92b55958-0cf6-4e7e-8aa3-e30c5e5ddff9","sessionId":"session_1796499437416_0a10b70b","turnId":"ed1277b2-d0db-4183-a974-3e57b043df29","toolCallId":"call_3965bfe1ab4a46a5ac473cb4"}
{"timestamp":"2026-12-05T19:37:47.753Z","level":"INFO","context":"AgentOrchestrator","message":"Approval request raised","data":[{"requestId":"perm-415b9391-80d7-439b-a146-e6cd623f843c","sessionId":"session_1796499437416_0a10b70b","tool":"mail_draft","type":"file_write","forceConfirm":true,"forceConfirmBoundaryOnly":true,"reasonCode":null,"commandSummary":null,"decisionRuleIds":["permission_classifier:C1: connector_external_write"],"skillBoundary":null,"ledgerOrigin":"cli","unattended":false,"voice":false,"approvalTerminal":false}],"traceId":"39e07a712d94448987b1fcd531313c40","spanId":"eb44e8f47ae7d25e","runId":"run-92b55958-0cf6-4e7e-8aa3-e30c5e5ddff9","sessionId":"session_1796499437416_0a10b70b","turnId":"ed1277b2-d0db-4183-a974-3e57b043df29","toolCallId":"call_3965bfe1ab4a46a5ac473cb4"}
{"timestamp":"2026-12-05T19:37:47.757Z","level":"INFO","context":"AgentOrchestrator","message":"Attended approval mirrored to ledger","data":[{"requestId":"perm-415b9391-80d7-439b-a146-e6cd623f843c","sessionId":"session_1796499437416_0a10b70b","tool":"mail_draft"}],"traceId":"39e07a712d94448987b1fcd531313c40","spanId":"eb44e8f47ae7d25e","runId":"run-92b55958-0cf6-4e7e-8aa3-e30c5e5ddff9","sessionId":"session_1796499437416_0a10b70b","turnId":"ed1277b2-d0db-4183-a974-3e57b043df29","toolCallId":"call_3965bfe1ab4a46a5ac473cb4"}
{"timestamp":"2026-12-05T19:37:47.766Z","level":"INFO","context":"NotificationService","message":"Notification dispatched to renderer","data":[{"notificationId":"notification_1796499467763_ru891i","sessionId":"session_1796499437416_0a10b70b","title":"需要授权：Weekly report draft email","intent":"needs_input","type":"needs_input","via":"immediate"}],"traceId":"39e07a712d94448987b1fcd531313c40","spanId":"eb44e8f47ae7d25e","runId":"run-92b55958-0cf6-4e7e-8aa3-e30c5e5ddff9","sessionId":"session_1796499437416_0a10b70b","turnId":"ed1277b2-d0db-4183-a974-3e57b043df29","toolCallId":"call_3965bfe1ab4a46a5ac473cb4"}
{"timestamp":"2026-12-05T19:37:47.766Z","level":"INFO","context":"NotificationService","message":"Needs-input notification sent","data":[{"title":"需要授权：Weekly report draft email"}],"traceId":"39e07a712d94448987b1fcd531313c40","spanId":"eb44e8f47ae7d25e","runId":"run-92b55958-0cf6-4e7e-8aa3-e30c5e5ddff9","sessionId":"session_1796499437416_0a10b70b","turnId":"ed1277b2-d0db-4183-a974-3e57b043df29","toolCallId":"call_3965bfe1ab4a46a5ac473cb4"}
{"timestamp":"2026-12-05T19:37:47.766Z","level":"INFO","context":"WebServer","message":"Needs-input notification sent","data":[{"title":"需要授权：Weekly report draft email","body":"等你确认：邮件：保存邮件草稿"}],"traceId":"39e07a712d94448987b1fcd531313c40","spanId":"eb44e8f47ae7d25e","runId":"run-92b55958-0cf6-4e7e-8aa3-e30c5e5ddff9","sessionId":"session_1796499437416_0a10b70b","turnId":"ed1277b2-d0db-4183-a974-3e57b043df29","toolCallId":"call_3965bfe1ab4a46a5ac473cb4"}
{"timestamp":"2026-12-05T19:37:50.558Z","level":"INFO","context":"AgentOrchestrator","message":"Permission response delivered","data":[{"requestId":"perm-415b9391-80d7-439b-a146-e6cd623f843c","response":"allow","tool":"mail_draft","edited":false}]}
{"timestamp":"2026-12-05T19:37:50.562Z","level":"INFO","context":"NotificationService","message":"Needs-input notification retracted","data":[{"dedupeKey":"perm-415b9391-80d7-439b-a146-e6cd623f843c"}]}
{"timestamp":"2026-12-05T19:37:50.587Z","level":"INFO","context":"WebServer","message":"Permission response delivered (web foreground)","data":[{"requestId":"perm-415b9391-80d7-439b-a146-e6cd623f843c","response":"allow","sessionId":"session_1796499437416_0a10b70b","edited":false}]}
{"timestamp":"2026-12-05T19:37:50.617Z","level":"INFO","context":"NotificationIPC","message":"Client OS notification delivery","data":[{"report":{"mode":"renderer-early-return","reason":"retract","dispatched":false,"dedupeKey":"perm-415b9391-80d7-439b-a146-e6cd623f843c","retractedIds":["notification_1796499467763_ru891i"]}}]}
{"timestamp":"2026-12-05T19:37:50.666Z","level":"INFO","context":"NotificationIPC","message":"Client OS notification delivery","data":[{"report":{"mode":"renderer-early-return","reason":"retract","dispatched":false,"dedupeKey":"perm-415b9391-80d7-439b-a146-e6cd623f843c","retractedIds":["notification_1796499467763_ru891i"]}}]}
{"timestamp":"2026-12-05T19:37:51.443Z","level":"INFO","context":"NotificationIPC","message":"Client OS notification delivery","data":[{"report":{"mode":"renderer-early-return","reason":"retract","dispatched":false,"dedupeKey":"perm-415b9391-80d7-439b-a146-e6cd623f843c","retractedIds":["notification_1796499467763_ru891i"]}}]}
{"timestamp":"2026-12-05T19:37:52.758Z","level":"INFO","context":"ToolExecutor","message":"Tool execution completed","data":[{"toolName":"mail_draft","success":true,"durationMs":2163}],"traceId":"39e07a712d94448987b1fcd531313c40","spanId":"eb44e8f47ae7d25e","runId":"run-92b55958-0cf6-4e7e-8aa3-e30c5e5ddff9","sessionId":"session_1796499437416_0a10b70b","turnId":"ed1277b2-d0db-4183-a974-3e57b043df29","toolCallId":"call_3965bfe1ab4a46a5ac473cb4"}
{"timestamp":"2026-12-05T19:37:52.783Z","level":"WARN","context":"ScriptExecutor","message":"Hook working directory not on disk yet; falling back to tmpdir","data":[{"workingDirectory":"~/Neo-dev/任务_1205_Write a draft to [email hidden]-3","event":"PostToolUse"}],"traceId":"39e07a712d94448987b1fcd531313c40","spanId":"acb2197e40613585","runId":"run-92b55958-0cf6-4e7e-8aa3-e30c5e5ddff9","sessionId":"session_1796499437416_0a10b70b","turnId":"ed1277b2-d0db-4183-a974-3e57b043df29"}
--- tccd lines in window 2026-12-05 11:37:50..11:37:53 PST (Neo / osascript[50909] / Mail[90529]) ---
Timestamp               Ty Process[PID:TID]
2026-12-05 11:37:50.747 Df tccd[75564:137674c5] [com.apple.xpc:connection] [0x78b0c821c0] activating connection: mach=false listener=false peer=true name=com.apple.tccd.system.peer[50909].0x78b0c821c0
2026-12-05 11:37:50.747 Df tccd[75564:13768744] [com.apple.TCC:access] REQUEST: tccd_uid=0, sender_pid=50909, sender_uid=501, sender_auid=501, function=TCCAccessRequest, msgID=50909.1
2026-12-05 11:37:50.747 Df tccd[75564:13768744] [com.apple.TCC:access] AUTHREQ_CTX: msgID=50909.1, function=<private>, service=kTCCServiceListenEvent, preflight=yes, query=1, client_dict=(null), daemon_dict=<private>
2026-12-05 11:37:50.747 Df tccd[75564:13768744] [com.apple.TCC:access] AUTHREQ_ATTRIBUTION: msgID=50909.1, attribution={responsible={TCCDProcess: identifier=com.linchen.code-agent.dev, pid=96726, auid=501, euid=501, responsible_path=/Applications/Agent Neo Dev.app/Contents/MacOS/code-agent-tauri, binary_path=/Applications/Agent Neo Dev.app/Contents/MacOS/code-agent-tauri}, requesting={TCCDProcess: identifier=com.apple.osascript, pid=50909, auid=501, euid=501, binary_path=/usr/bin/osascript}, },
2026-12-05 11:37:50.752 Df tccd[75564:13768744] [com.apple.TCC:access] AUTHREQ_SUBJECT: msgID=50909.1, subject=com.linchen.code-agent.dev,
2026-12-05 11:37:50.753 Df tccd[75564:13768744] [com.apple.TCC:access] -[TCCDAccessIdentity staticCode]: static code for: identifier com.linchen.code-agent.dev, type: 0: 0x78b0d9bc00 at /Applications/Agent Neo Dev.app
2026-12-05 11:37:50.754 Df tccd[75564:13768744] [com.apple.TCC:access] AUTHREQ_RESULT: msgID=50909.1, authValue=2, authReason=4, authVersion=1, desired_auth=0, error=(null),
2026-12-05 11:37:50.754 Df tccd[75564:13768744] [com.apple.TCC:access] REPLY: (0) function=TCCAccessRequest, msgID=50909.1
2026-12-05 11:37:50.754 Df tccd[75564:13768744] [com.apple.xpc:connection] [0x78b0c821c0] invalidated because the client process (pid 50909) either cancelled the connection or exited
2026-12-05 11:37:50.756 Df tccd[75564:137674c5] [com.apple.TCC:access] AUTHREQ_ATTRIBUTION: msgID=171.301737, attribution={responsible={TCCDProcess: identifier=com.linchen.code-agent.dev, pid=96726, auid=501, euid=501, responsible_path=/Applications/Agent Neo Dev.app/Contents/MacOS/code-agent-tauri, binary_path=/Applications/Agent Neo Dev.app/Contents/MacOS/code-agent-tauri}, accessing={TCCDProcess: identifier=com.apple.osascript, pid=50909, auid=501, euid=501, binary_path=/usr/bin/osascript}, requesting={TCCDProcess: identifier=com.apple.WindowServer, pid=171, auid=88, euid=88, binary_path=/System/Library/PrivateFrameworks/SkyLight.framework/Versions/A/Resources/WindowServer}, },
2026-12-05 11:37:50.756 Df tccd[75564:137674c5] [com.apple.TCC:access] requestor: TCCDProcess: identifier=com.apple.WindowServer, pid=171, auid=88, euid=88, binary_path=/System/Library/PrivateFrameworks/SkyLight.framework/Versions/A/Resources/WindowServer is checking access for accessor TCCDProcess: identifier=com.apple.osascript, pid=50909, auid=501, euid=501, binary_path=/usr/bin/osascript
2026-12-05 11:37:50.759 Df tccd[75564:137674c5] [com.apple.TCC:access] AUTHREQ_SUBJECT: msgID=171.301737, subject=com.linchen.code-agent.dev,
2026-12-05 11:37:50.759 Df tccd[75564:137674c5] [com.apple.TCC:access] -[TCCDAccessIdentity staticCode]: static code for: identifier com.linchen.code-agent.dev, type: 0: 0x78b0d9b600 at /Applications/Agent Neo Dev.app
2026-12-05 11:37:50.760 Df tccd[75564:137674c5] [com.apple.TCC:access] AUTHREQ_ATTRIBUTION: msgID=171.301738, attribution={responsible={TCCDProcess: identifier=com.linchen.code-agent.dev, pid=96726, auid=501, euid=501, responsible_path=/Applications/Agent Neo Dev.app/Contents/MacOS/code-agent-tauri, binary_path=/Applications/Agent Neo Dev.app/Contents/MacOS/code-agent-tauri}, accessing={TCCDProcess: identifier=com.apple.osascript, pid=50909, auid=501, euid=501, binary_path=/usr/bin/osascript}, requesting={TCCDProcess: identifier=com.apple.WindowServer, pid=171, auid=88, euid=88, binary_path=/System/Library/PrivateFrameworks/SkyLight.framework/Versions/A/Resources/WindowServer}, },
2026-12-05 11:37:50.760 Df tccd[75564:137674c5] [com.apple.TCC:access] requestor: TCCDProcess: identifier=com.apple.WindowServer, pid=171, auid=88, euid=88, binary_path=/System/Library/PrivateFrameworks/SkyLight.framework/Versions/A/Resources/WindowServer is checking access for accessor TCCDProcess: identifier=com.apple.osascript, pid=50909, auid=501, euid=501, binary_path=/usr/bin/osascript
2026-12-05 11:37:50.762 Df tccd[75564:137674c5] [com.apple.TCC:access] AUTHREQ_SUBJECT: msgID=171.301738, subject=com.linchen.code-agent.dev,
2026-12-05 11:37:50.763 Df tccd[75564:137674c5] [com.apple.TCC:access] -[TCCDAccessIdentity staticCode]: static code for: identifier com.linchen.code-agent.dev, type: 0: 0x78b0d9b600 at /Applications/Agent Neo Dev.app
2026-12-05 11:37:50.792 Df tccd[75564:13768744] [com.apple.TCC:access] -[TCCDAccessIdentity staticCode]: static code for: identifier com.linchen.code-agent.dev, type: 0: 0x78b0d98c00 at /Applications/Agent Neo Dev.app
2026-12-05 11:37:50.798 Df tccd[458:1376750d] [com.apple.xpc:connection] [0x7cc4c6f0c0] activating connection: mach=false listener=false peer=true name=com.apple.tccd.peer[90529].0x7cc4c6f0c0
2026-12-05 11:37:50.798 Df tccd[458:137679ce] [com.apple.TCC:access] REQUEST: tccd_uid=501, sender_pid=90529, sender_uid=501, sender_auid=501, function=TCCAccessRequestIndirect, msgID=90529.402
2026-12-05 11:37:50.804 Df tccd[458:137679ce] [com.apple.TCC:access] -[TCCDAccessIdentity staticCode]: static code for: identifier com.apple.mail, type: 0: 0x7cc4dab000 at /System/Applications/Mail.app
2026-12-05 11:37:50.818 Df tccd[458:137679ce] [com.apple.TCC:access] REPLY: (501) function=TCCAccessRequestIndirect, msgID=90529.402
2026-12-05 11:37:50.823 Df tccd[458:137679ce] [com.apple.xpc:connection] [0x7cc4c6f0c0] invalidated because the client process (pid 90529) either cancelled the connection or exited
2026-12-05 11:37:51.541 Df tccd[458:137679ce] [com.apple.xpc:connection] [0x7cc4c6f0c0] activating connection: mach=false listener=false peer=true name=com.apple.tccd.peer[90529].0x7cc4c6f0c0
2026-12-05 11:37:51.541 Df tccd[458:1376750d] [com.apple.TCC:access] REQUEST: tccd_uid=501, sender_pid=90529, sender_uid=501, sender_auid=501, function=TCCAccessRequestIndirect, msgID=90529.403
2026-12-05 11:37:51.545 Df tccd[458:1376750d] [com.apple.TCC:access] -[TCCDAccessIdentity staticCode]: static code for: identifier com.apple.mail, type: 0: 0x7cc4dab000 at /System/Applications/Mail.app
2026-12-05 11:37:51.558 Df tccd[458:1376750d] [com.apple.TCC:access] REPLY: (501) function=TCCAccessRequestIndirect, msgID=90529.403
2026-12-05 11:37:51.559 Df tccd[458:1376750d] [com.apple.xpc:connection] [0x7cc4c6f0c0] invalidated because the client process (pid 90529) either cancelled the connection or exited
2026-12-05 11:37:52.716 Df tccd[458:1376750d] [com.apple.TCC:access] AUTHREQ_ATTRIBUTION: msgID=50210.23, attribution={accessing={TCCDProcess: identifier=com.apple.mail, pid=90529, auid=501, euid=501, binary_path=/System/Applications/Mail.app/Contents/MacOS/Mail}, requesting={TCCDProcess: identifier=com.apple.contactsd, pid=50210, auid=501, euid=501, binary_path=/System/Library/Frameworks/Contacts.framework/Support/contactsd}, },
2026-12-05 11:37:52.717 Df tccd[458:1376750d] [com.apple.TCC:access] requestor: TCCDProcess: identifier=com.apple.contactsd, pid=50210, auid=501, euid=501, binary_path=/System/Library/Frameworks/Contacts.framework/Support/contactsd is checking access for accessor TCCDProcess: identifier=com.apple.mail, pid=90529, auid=501, euid=501, binary_path=/System/Applications/Mail.app/Contents/MacOS/Mail
2026-12-05 11:37:52.717 Df tccd[458:1376750d] [com.apple.TCC:access] Granting TCCDProcess: identifier=com.apple.mail, pid=90529, auid=501, euid=501, binary_path=/System/Applications/Mail.app/Contents/MacOS/Mail access to kTCCServiceAddressBook via entitlement 'com.apple.private.tcc.allow'
2026-12-05 11:37:52.722 Df tccd[458:137679ce] [com.apple.TCC:access] AUTHREQ_ATTRIBUTION: msgID=50210.24, attribution={accessing={TCCDProcess: identifier=com.apple.mail, pid=90529, auid=501, euid=501, binary_path=/System/Applications/Mail.app/Contents/MacOS/Mail}, requesting={TCCDProcess: identifier=com.apple.contactsd, pid=50210, auid=501, euid=501, binary_path=/System/Library/Frameworks/Contacts.framework/Support/contactsd}, },
2026-12-05 11:37:52.722 Df tccd[458:137679ce] [com.apple.TCC:access] requestor: TCCDProcess: identifier=com.apple.contactsd, pid=50210, auid=501, euid=501, binary_path=/System/Library/Frameworks/Contacts.framework/Support/contactsd is checking access for accessor TCCDProcess: identifier=com.apple.mail, pid=90529, auid=501, euid=501, binary_path=/System/Applications/Mail.app/Contents/MacOS/Mail
2026-12-05 11:37:52.722 Df tccd[458:137679ce] [com.apple.TCC:access] Granting TCCDProcess: identifier=com.apple.mail, pid=90529, auid=501, euid=501, binary_path=/System/Applications/Mail.app/Contents/MacOS/Mail access to kTCCServiceAddressBook via entitlement 'com.apple.private.tcc.allow'
2026-12-05 11:37:52.726 Df tccd[458:137679ce] [com.apple.TCC:access] AUTHREQ_ATTRIBUTION: msgID=50210.25, attribution={accessing={TCCDProcess: identifier=com.apple.mail, pid=90529, auid=501, euid=501, binary_path=/System/Applications/Mail.app/Contents/MacOS/Mail}, requesting={TCCDProcess: identifier=com.apple.contactsd, pid=50210, auid=501, euid=501, binary_path=/System/Library/Frameworks/Contacts.framework/Support/contactsd}, },
2026-12-05 11:37:52.726 Df tccd[458:137679ce] [com.apple.TCC:access] requestor: TCCDProcess: identifier=com.apple.contactsd, pid=50210, auid=501, euid=501, binary_path=/System/Library/Frameworks/Contacts.framework/Support/contactsd is checking access for accessor TCCDProcess: identifier=com.apple.mail, pid=90529, auid=501, euid=501, binary_path=/System/Applications/Mail.app/Contents/MacOS/Mail
2026-12-05 11:37:52.726 Df tccd[458:137679ce] [com.apple.TCC:access] Granting TCCDProcess: identifier=com.apple.mail, pid=90529, auid=501, euid=501, binary_path=/System/Applications/Mail.app/Contents/MacOS/Mail access to kTCCServiceAddressBook via entitlement 'com.apple.private.tcc.allow'
```

### Warm existing-grant run 2 (`warm-fu-2`) — reproduced `code=timeout` at 15,039 ms

- Session: `session_1796499643044_89c04fed`, run `run-94117a0d-0d58-4548-bf8b-4735c96f20d3`, tool call `call_fab9d3b994c445129cab2cca`, subject `NEO-TIMEOUT-REPRO warm 20261205T194045Z`.
- `pgrep -x Mail` before request / before approval: `90529`; after completion: `90529`.
- Approval `resolved_at`: `1796499677133` (`2026-12-05T19:41:17.133Z`); `tool_execution_events` `begin` at `19:41:17.147Z` (+14 ms); `osascript[1561]` in `tccd` at `11:41:17.284` PST (`19:41:17.284Z`, +151 ms), sending `AESendMessage(core,crel ... returnID=22588)` at `11:41:17.338` PST.
- `Mail[90529]` verified TCC at `11:41:17.461` PST (`TCCAccessRequestIndirect` `result = true`, `ACCESS GRANTED`), received `core,crel` on main thread `13677118` at `11:41:17.463` PST, progressed through `ComposeViewControllerWK2` / `CampoLightweightUI` at `11:41:19.855` PST, and then **stalled on main thread `13677118` for 13.73 s** until `11:41:33.589` PST (`ComposeViewController: Load content`, followed at `11:41:35.284` PST by `EMDaemonInterface: Daemon re-launched, recovering remote connections`), while Neo's background `cronMailPoller` (`src/host/cron/cronMailPoller.ts:122`, active watermarks on `163|INBOX`, `163|Sent Messages`, `163|广告邮件`) concurrently dispatched `osascript` `list_messages` (`core,getd`) calls (`osascript[99706]` at `11:41:14`, `osascript[2747]` at `11:41:24.487`).
- Because Node's event loop did not stall during `warm-fu-2`, `execFile`'s 15,000 ms timeout fired right on schedule: `ToolProtocol` logged `mail_draft osascript failed` (`code=timeout`) at `19:41:32.181Z` and `ToolExecutor` logged `Tool execution completed` (`success: false`, `durationMs: 15039`) at `19:41:32.186Z` — 1.4 s before `Mail[90529]` finished `make new outgoing message`, so `save` was never sent.

```text
--- pgrep -x Mail (before / after) ---
90529
90529
--- pending_approvals ---
[{"id":"perm-5d18fe6c-9717-490d-a7c7-c2245e56784e","status":"approved","submitted_at":1796499673972,"resolved_at":1796499677133,"resolved_utc":"2026-12-05T19:41:17.133Z"}]
--- tool_execution_events ---
[{"id":14760,"tool_name":"mail_draft","phase":"begin","status":null,"recorded_at":1796499677147,"recorded_utc":"2026-12-05T19:41:17.147Z"},
{"id":14761,"tool_name":"mail_draft","phase":"complete","status":"error","recorded_at":1796499692188,"recorded_utc":"2026-12-05T19:41:32.188Z"}]
--- telemetry_tool_calls ---
[{"session_id":"session_1796499643044_89c04fed","tool_call_id":"call_fab9d3b994c445129cab2cca","name":"mail_draft","success":0,"duration_ms":18267,"timestamp":1796499673932,"result_summary":"Mail 响应超时：结果无法确认，请先在 Mail 中检查是否已完成，不要直接重试。 Do not work around this by running osascript or AppleScript through Bash or any script; tell the user what failed.","error":"Mail 响应超时：结果无法确认，请先在 Mail 中检查是否已完成，不要直接重试。 Do not work around this by running osascript or AppleScript through Bash or any script; tell the user what failed."}]
--- Ordered host log lines for call_fab9d3b994c445129cab2cca / run-94117a0d-0d58-4548-bf8b-4735c96f20d3 ---
{"timestamp":"2026-12-05T19:40:55.620Z","level":"INFO","context":"HookManager","message":"HookManager initialized","data":[{"hookCount":10,"events":["PreToolUse","PostToolUse","UserPromptSubmit","Stop","SubagentStop","PermissionRequest","SessionStart","SessionEnd","Notification","StopFailure"]}],"traceId":"ede76cd9f170336a098227cc8bbfd8be","spanId":"43819a105682d3b2","runId":"run-94117a0d-0d58-4548-bf8b-4735c96f20d3","sessionId":"session_1796499643044_89c04fed"}
{"timestamp":"2026-12-05T19:41:13.877Z","level":"WARN","context":"ScriptExecutor","message":"Hook working directory not on disk yet; falling back to tmpdir","data":[{"workingDirectory":"~/Neo-dev/任务_1205_Write a draft to [email hidden]-4","event":"PreToolUse"}],"traceId":"ede76cd9f170336a098227cc8bbfd8be","spanId":"48ac7297d1df7f87","runId":"run-94117a0d-0d58-4548-bf8b-4735c96f20d3","sessionId":"session_1796499643044_89c04fed","turnId":"ce6ebd86-fd77-4afb-9517-e17e469360a6"}
{"timestamp":"2026-12-05T19:41:13.937Z","level":"WARN","context":"FolderTrustService","message":"Folder trust evaluation failed; blocking project config","data":[{"workingDirectory":"~/Neo-dev/任务_1205_Write a draft to [email hidden]-4","kind":"project-policy","error":"ENOENT: no such file or directory, realpath '~/Neo-dev/任务_1205_Write a draft to [email hidden]-4'","code":"ENOENT"}],"traceId":"ede76cd9f170336a098227cc8bbfd8be","spanId":"bba6298b0f7d84af","runId":"run-94117a0d-0d58-4548-bf8b-4735c96f20d3","sessionId":"session_1796499643044_89c04fed","turnId":"ce6ebd86-fd77-4afb-9517-e17e469360a6","toolCallId":"call_fab9d3b994c445129cab2cca"}
{"timestamp":"2026-12-05T19:41:13.938Z","level":"WARN","context":"FolderTrustService","message":"Folder trust evaluation failed; blocking project config","data":[{"workingDirectory":"~/Neo-dev/任务_1205_Write a draft to [email hidden]-4","kind":"project-policy","error":"ENOENT: no such file or directory, realpath '~/Neo-dev/任务_1205_Write a draft to [email hidden]-4'","code":"ENOENT"}],"traceId":"ede76cd9f170336a098227cc8bbfd8be","spanId":"bba6298b0f7d84af","runId":"run-94117a0d-0d58-4548-bf8b-4735c96f20d3","sessionId":"session_1796499643044_89c04fed","turnId":"ce6ebd86-fd77-4afb-9517-e17e469360a6","toolCallId":"call_fab9d3b994c445129cab2cca"}
{"timestamp":"2026-12-05T19:41:13.941Z","level":"WARN","context":"ScriptExecutor","message":"Hook working directory not on disk yet; falling back to tmpdir","data":[{"workingDirectory":"~/Neo-dev/任务_1205_Write a draft to [email hidden]-4","event":"PermissionRequest"}],"traceId":"ede76cd9f170336a098227cc8bbfd8be","spanId":"bba6298b0f7d84af","runId":"run-94117a0d-0d58-4548-bf8b-4735c96f20d3","sessionId":"session_1796499643044_89c04fed","turnId":"ce6ebd86-fd77-4afb-9517-e17e469360a6","toolCallId":"call_fab9d3b994c445129cab2cca"}
{"timestamp":"2026-12-05T19:41:13.973Z","level":"INFO","context":"AgentOrchestrator","message":"Approval request raised","data":[{"requestId":"perm-5d18fe6c-9717-490d-a7c7-c2245e56784e","sessionId":"session_1796499643044_89c04fed","tool":"mail_draft","type":"file_write","forceConfirm":true,"forceConfirmBoundaryOnly":true,"reasonCode":null,"commandSummary":null,"decisionRuleIds":["permission_classifier:C1: connector_external_write"],"skillBoundary":null,"ledgerOrigin":"cli","unattended":false,"voice":false,"approvalTerminal":false}],"traceId":"ede76cd9f170336a098227cc8bbfd8be","spanId":"bba6298b0f7d84af","runId":"run-94117a0d-0d58-4548-bf8b-4735c96f20d3","sessionId":"session_1796499643044_89c04fed","turnId":"ce6ebd86-fd77-4afb-9517-e17e469360a6","toolCallId":"call_fab9d3b994c445129cab2cca"}
{"timestamp":"2026-12-05T19:41:13.974Z","level":"INFO","context":"AgentOrchestrator","message":"Attended approval mirrored to ledger","data":[{"requestId":"perm-5d18fe6c-9717-490d-a7c7-c2245e56784e","sessionId":"session_1796499643044_89c04fed","tool":"mail_draft"}],"traceId":"ede76cd9f170336a098227cc8bbfd8be","spanId":"bba6298b0f7d84af","runId":"run-94117a0d-0d58-4548-bf8b-4735c96f20d3","sessionId":"session_1796499643044_89c04fed","turnId":"ce6ebd86-fd77-4afb-9517-e17e469360a6","toolCallId":"call_fab9d3b994c445129cab2cca"}
{"timestamp":"2026-12-05T19:41:13.978Z","level":"INFO","context":"NotificationService","message":"Notification dispatched to renderer","data":[{"notificationId":"notification_1796499673976_8ej2ry","sessionId":"session_1796499643044_89c04fed","title":"需要授权：Weekly report draft email","intent":"needs_input","type":"needs_input","via":"immediate"}],"traceId":"ede76cd9f170336a098227cc8bbfd8be","spanId":"bba6298b0f7d84af","runId":"run-94117a0d-0d58-4548-bf8b-4735c96f20d3","sessionId":"session_1796499643044_89c04fed","turnId":"ce6ebd86-fd77-4afb-9517-e17e469360a6","toolCallId":"call_fab9d3b994c445129cab2cca"}
{"timestamp":"2026-12-05T19:41:13.978Z","level":"INFO","context":"NotificationService","message":"Needs-input notification sent","data":[{"title":"需要授权：Weekly report draft email"}],"traceId":"ede76cd9f170336a098227cc8bbfd8be","spanId":"bba6298b0f7d84af","runId":"run-94117a0d-0d58-4548-bf8b-4735c96f20d3","sessionId":"session_1796499643044_89c04fed","turnId":"ce6ebd86-fd77-4afb-9517-e17e469360a6","toolCallId":"call_fab9d3b994c445129cab2cca"}
{"timestamp":"2026-12-05T19:41:13.978Z","level":"INFO","context":"WebServer","message":"Needs-input notification sent","data":[{"title":"需要授权：Weekly report draft email","body":"等你确认：邮件：保存邮件草稿"}],"traceId":"ede76cd9f170336a098227cc8bbfd8be","spanId":"bba6298b0f7d84af","runId":"run-94117a0d-0d58-4548-bf8b-4735c96f20d3","sessionId":"session_1796499643044_89c04fed","turnId":"ce6ebd86-fd77-4afb-9517-e17e469360a6","toolCallId":"call_fab9d3b994c445129cab2cca"}
{"timestamp":"2026-12-05T19:41:17.143Z","level":"INFO","context":"WebServer","message":"Permission response delivered (web foreground)","data":[{"requestId":"perm-5d18fe6c-9717-490d-a7c7-c2245e56784e","response":"allow","sessionId":"session_1796499643044_89c04fed","edited":false}]}
{"timestamp":"2026-12-05T19:41:32.181Z","level":"WARN","context":"ToolProtocol","message":"mail_draft osascript failed","data":[{"connector":"mail","code":"timeout","detail":"Thanks\"} -e tell newMessage -e repeat with addr in toAddresses -e make new to recipient at end of to recipients with properties {address:addr} -e end repeat -e repeat with addr in ccAddresses -e make new cc recipient at end of cc recipients with properties {address:addr} -e end repeat -e repeat with"}],"traceId":"ede76cd9f170336a098227cc8bbfd8be","spanId":"bba6298b0f7d84af","runId":"run-94117a0d-0d58-4548-bf8b-4735c96f20d3","sessionId":"session_1796499643044_89c04fed","turnId":"ce6ebd86-fd77-4afb-9517-e17e469360a6","toolCallId":"call_fab9d3b994c445129cab2cca"}
{"timestamp":"2026-12-05T19:41:32.186Z","level":"INFO","context":"ToolExecutor","message":"Tool execution completed","data":[{"toolName":"mail_draft","success":false,"durationMs":15039}],"traceId":"ede76cd9f170336a098227cc8bbfd8be","spanId":"bba6298b0f7d84af","runId":"run-94117a0d-0d58-4548-bf8b-4735c96f20d3","sessionId":"session_1796499643044_89c04fed","turnId":"ce6ebd86-fd77-4afb-9517-e17e469360a6","toolCallId":"call_fab9d3b994c445129cab2cca"}
{"timestamp":"2026-12-05T19:41:32.346Z","level":"WARN","context":"ScriptExecutor","message":"Hook working directory not on disk yet; falling back to tmpdir","data":[{"workingDirectory":"~/Neo-dev/任务_1205_Write a draft to [email hidden]-4","event":"PostToolUse"}],"traceId":"ede76cd9f170336a098227cc8bbfd8be","spanId":"48ac7297d1df7f87","runId":"run-94117a0d-0d58-4548-bf8b-4735c96f20d3","sessionId":"session_1796499643044_89c04fed","turnId":"ce6ebd86-fd77-4afb-9517-e17e469360a6"}
{"timestamp":"2026-12-05T19:41:37.269Z","level":"WARN","context":"ScriptExecutor","message":"Hook working directory not on disk yet; falling back to tmpdir","data":[{"workingDirectory":"~/Neo-dev/任务_1205_Write a draft to [email hidden]-4","event":"PreToolUse"}],"traceId":"ede76cd9f170336a098227cc8bbfd8be","spanId":"365a1f96b65e0011","runId":"run-94117a0d-0d58-4548-bf8b-4735c96f20d3","sessionId":"session_1796499643044_89c04fed","turnId":"1e73e268-edd1-4a21-a8c5-a6a9af823fe6"}
--- tccd lines in window 2026-12-05 11:41:17..11:41:33 PST (Neo / osascript[1561,2747] / Mail[90529]) ---
Timestamp               Ty Process[PID:TID]
2026-12-05 11:41:17.284 Df tccd[75564:1377f5a4] [com.apple.xpc:connection] [0x78b0c81cc0] activating connection: mach=false listener=false peer=true name=com.apple.tccd.system.peer[1561].0x78b0c81cc0
2026-12-05 11:41:17.284 Df tccd[75564:137825c8] [com.apple.TCC:access] REQUEST: tccd_uid=0, sender_pid=1561, sender_uid=501, sender_auid=501, function=TCCAccessRequest, msgID=1561.1
2026-12-05 11:41:17.285 Df tccd[75564:137825c8] [com.apple.TCC:access] AUTHREQ_CTX: msgID=1561.1, function=<private>, service=kTCCServiceListenEvent, preflight=yes, query=1, client_dict=(null), daemon_dict=<private>
2026-12-05 11:41:17.285 Df tccd[75564:137825c8] [com.apple.TCC:access] AUTHREQ_ATTRIBUTION: msgID=1561.1, attribution={responsible={TCCDProcess: identifier=com.linchen.code-agent.dev, pid=96726, auid=501, euid=501, responsible_path=/Applications/Agent Neo Dev.app/Contents/MacOS/code-agent-tauri, binary_path=/Applications/Agent Neo Dev.app/Contents/MacOS/code-agent-tauri}, requesting={TCCDProcess: identifier=com.apple.osascript, pid=1561, auid=501, euid=501, binary_path=/usr/bin/osascript}, },
2026-12-05 11:41:17.289 Df tccd[75564:137825c8] [com.apple.TCC:access] AUTHREQ_SUBJECT: msgID=1561.1, subject=com.linchen.code-agent.dev,
2026-12-05 11:41:17.290 Df tccd[75564:137825c8] [com.apple.TCC:access] -[TCCDAccessIdentity staticCode]: static code for: identifier com.linchen.code-agent.dev, type: 0: 0x78b0d98300 at /Applications/Agent Neo Dev.app
2026-12-05 11:41:17.291 Df tccd[75564:137825c8] [com.apple.TCC:access] AUTHREQ_RESULT: msgID=1561.1, authValue=2, authReason=4, authVersion=1, desired_auth=0, error=(null),
2026-12-05 11:41:17.291 Df tccd[75564:137825c8] [com.apple.TCC:access] REPLY: (0) function=TCCAccessRequest, msgID=1561.1
2026-12-05 11:41:17.291 Df tccd[75564:137825c8] [com.apple.xpc:connection] [0x78b0c81cc0] invalidated because the client process (pid 1561) either cancelled the connection or exited
2026-12-05 11:41:17.293 Df tccd[75564:137825c8] [com.apple.TCC:access] AUTHREQ_ATTRIBUTION: msgID=171.301847, attribution={responsible={TCCDProcess: identifier=com.linchen.code-agent.dev, pid=96726, auid=501, euid=501, responsible_path=/Applications/Agent Neo Dev.app/Contents/MacOS/code-agent-tauri, binary_path=/Applications/Agent Neo Dev.app/Contents/MacOS/code-agent-tauri}, accessing={TCCDProcess: identifier=com.apple.osascript, pid=1561, auid=501, euid=501, binary_path=/usr/bin/osascript}, requesting={TCCDProcess: identifier=com.apple.WindowServer, pid=171, auid=88, euid=88, binary_path=/System/Library/PrivateFrameworks/SkyLight.framework/Versions/A/Resources/WindowServer}, },
2026-12-05 11:41:17.293 Df tccd[75564:137825c8] [com.apple.TCC:access] requestor: TCCDProcess: identifier=com.apple.WindowServer, pid=171, auid=88, euid=88, binary_path=/System/Library/PrivateFrameworks/SkyLight.framework/Versions/A/Resources/WindowServer is checking access for accessor TCCDProcess: identifier=com.apple.osascript, pid=1561, auid=501, euid=501, binary_path=/usr/bin/osascript
2026-12-05 11:41:17.296 Df tccd[75564:137825c8] [com.apple.TCC:access] AUTHREQ_SUBJECT: msgID=171.301847, subject=com.linchen.code-agent.dev,
2026-12-05 11:41:17.297 Df tccd[75564:137825c8] [com.apple.TCC:access] -[TCCDAccessIdentity staticCode]: static code for: identifier com.linchen.code-agent.dev, type: 0: 0x78b0d9b900 at /Applications/Agent Neo Dev.app
2026-12-05 11:41:17.298 Df tccd[75564:137825ca] [com.apple.TCC:access] AUTHREQ_ATTRIBUTION: msgID=171.301848, attribution={responsible={TCCDProcess: identifier=com.linchen.code-agent.dev, pid=96726, auid=501, euid=501, responsible_path=/Applications/Agent Neo Dev.app/Contents/MacOS/code-agent-tauri, binary_path=/Applications/Agent Neo Dev.app/Contents/MacOS/code-agent-tauri}, accessing={TCCDProcess: identifier=com.apple.osascript, pid=1561, auid=501, euid=501, binary_path=/usr/bin/osascript}, requesting={TCCDProcess: identifier=com.apple.WindowServer, pid=171, auid=88, euid=88, binary_path=/System/Library/PrivateFrameworks/SkyLight.framework/Versions/A/Resources/WindowServer}, },
2026-12-05 11:41:17.298 Df tccd[75564:137825ca] [com.apple.TCC:access] requestor: TCCDProcess: identifier=com.apple.WindowServer, pid=171, auid=88, euid=88, binary_path=/System/Library/PrivateFrameworks/SkyLight.framework/Versions/A/Resources/WindowServer is checking access for accessor TCCDProcess: identifier=com.apple.osascript, pid=1561, auid=501, euid=501, binary_path=/usr/bin/osascript
2026-12-05 11:41:17.300 Df tccd[75564:137825ca] [com.apple.TCC:access] AUTHREQ_SUBJECT: msgID=171.301848, subject=com.linchen.code-agent.dev,
2026-12-05 11:41:17.300 Df tccd[75564:137825ca] [com.apple.TCC:access] -[TCCDAccessIdentity staticCode]: static code for: identifier com.linchen.code-agent.dev, type: 0: 0x78b0d9b900 at /Applications/Agent Neo Dev.app
2026-12-05 11:41:17.330 Df tccd[75564:1377f5a4] [com.apple.TCC:access] -[TCCDAccessIdentity staticCode]: static code for: identifier com.linchen.code-agent.dev, type: 0: 0x78b0d9a400 at /Applications/Agent Neo Dev.app
2026-12-05 11:41:17.339 Df tccd[458:13781a19] [com.apple.xpc:connection] [0x7cc4c6fac0] activating connection: mach=false listener=false peer=true name=com.apple.tccd.peer[90529].0x7cc4c6fac0
2026-12-05 11:41:17.340 Df tccd[458:13781a19] [com.apple.TCC:access] REQUEST: tccd_uid=501, sender_pid=90529, sender_uid=501, sender_auid=501, function=TCCAccessRequestIndirect, msgID=90529.428
2026-12-05 11:41:17.402 Df tccd[458:13781a19] [com.apple.TCC:access] -[TCCDAccessIdentity staticCode]: static code for: identifier com.apple.mail, type: 0: 0x7cc44ab000 at /System/Applications/Mail.app
2026-12-05 11:41:17.460 Df tccd[458:13781a19] [com.apple.TCC:access] REPLY: (501) function=TCCAccessRequestIndirect, msgID=90529.428
2026-12-05 11:41:17.463 Df tccd[458:13781a19] [com.apple.xpc:connection] [0x7cc4c6fac0] invalidated because the client process (pid 90529) either cancelled the connection or exited
2026-12-05 11:41:23.403 Df tccd[458:13781a19] [com.apple.xpc:connection] [0x7cc4c6fac0] activating connection: mach=false listener=false peer=true name=com.apple.tccd.peer[90529].0x7cc4c6fac0
2026-12-05 11:41:23.404 Df tccd[458:13781a19] [com.apple.TCC:access] REQUEST: tccd_uid=501, sender_pid=90529, sender_uid=501, sender_auid=501, function=TCCAccessRequestIndirect, msgID=90529.429
2026-12-05 11:41:24.096 Df tccd[458:13781a19] [com.apple.TCC:access] -[TCCDAccessIdentity staticCode]: static code for: identifier com.apple.mail, type: 0: 0x7cc44ab000 at /System/Applications/Mail.app
2026-12-05 11:41:24.487 Df tccd[75564:1377f5a4] [com.apple.xpc:connection] [0x78b0c812c0] activating connection: mach=false listener=false peer=true name=com.apple.tccd.system.peer[2747].0x78b0c812c0
2026-12-05 11:41:24.487 Df tccd[75564:1377f5a4] [com.apple.TCC:access] REQUEST: tccd_uid=0, sender_pid=2747, sender_uid=501, sender_auid=501, function=TCCAccessRequest, msgID=2747.1
2026-12-05 11:41:24.488 Df tccd[75564:1377f5a4] [com.apple.TCC:access] AUTHREQ_CTX: msgID=2747.1, function=<private>, service=kTCCServiceListenEvent, preflight=yes, query=1, client_dict=(null), daemon_dict=<private>
2026-12-05 11:41:24.488 Df tccd[75564:1377f5a4] [com.apple.TCC:access] AUTHREQ_ATTRIBUTION: msgID=2747.1, attribution={responsible={TCCDProcess: identifier=com.linchen.code-agent.dev, pid=96726, auid=501, euid=501, responsible_path=/Applications/Agent Neo Dev.app/Contents/MacOS/code-agent-tauri, binary_path=/Applications/Agent Neo Dev.app/Contents/MacOS/code-agent-tauri}, requesting={TCCDProcess: identifier=com.apple.osascript, pid=2747, auid=501, euid=501, binary_path=/usr/bin/osascript}, },
2026-12-05 11:41:24.492 Df tccd[75564:1377f5a4] [com.apple.TCC:access] AUTHREQ_SUBJECT: msgID=2747.1, subject=com.linchen.code-agent.dev,
2026-12-05 11:41:24.493 Df tccd[75564:1377f5a4] [com.apple.TCC:access] -[TCCDAccessIdentity staticCode]: static code for: identifier com.linchen.code-agent.dev, type: 0: 0x78b0d99200 at /Applications/Agent Neo Dev.app
2026-12-05 11:41:24.494 Df tccd[75564:1377f5a4] [com.apple.TCC:access] AUTHREQ_RESULT: msgID=2747.1, authValue=2, authReason=4, authVersion=1, desired_auth=0, error=(null),
2026-12-05 11:41:24.494 Df tccd[75564:1377f5a4] [com.apple.TCC:access] REPLY: (0) function=TCCAccessRequest, msgID=2747.1
2026-12-05 11:41:24.494 Df tccd[75564:1377f5a4] [com.apple.xpc:connection] [0x78b0c812c0] invalidated because the client process (pid 2747) either cancelled the connection or exited
2026-12-05 11:41:24.496 Df tccd[75564:13782ece] [com.apple.TCC:access] AUTHREQ_ATTRIBUTION: msgID=171.301853, attribution={responsible={TCCDProcess: identifier=com.linchen.code-agent.dev, pid=96726, auid=501, euid=501, responsible_path=/Applications/Agent Neo Dev.app/Contents/MacOS/code-agent-tauri, binary_path=/Applications/Agent Neo Dev.app/Contents/MacOS/code-agent-tauri}, accessing={TCCDProcess: identifier=com.apple.osascript, pid=2747, auid=501, euid=501, binary_path=/usr/bin/osascript}, requesting={TCCDProcess: identifier=com.apple.WindowServer, pid=171, auid=88, euid=88, binary_path=/System/Library/PrivateFrameworks/SkyLight.framework/Versions/A/Resources/WindowServer}, },
2026-12-05 11:41:24.496 Df tccd[75564:13782ece] [com.apple.TCC:access] requestor: TCCDProcess: identifier=com.apple.WindowServer, pid=171, auid=88, euid=88, binary_path=/System/Library/PrivateFrameworks/SkyLight.framework/Versions/A/Resources/WindowServer is checking access for accessor TCCDProcess: identifier=com.apple.osascript, pid=2747, auid=501, euid=501, binary_path=/usr/bin/osascript
2026-12-05 11:41:24.500 Df tccd[75564:13782ece] [com.apple.TCC:access] AUTHREQ_SUBJECT: msgID=171.301853, subject=com.linchen.code-agent.dev,
2026-12-05 11:41:24.501 Df tccd[75564:13782ece] [com.apple.TCC:access] -[TCCDAccessIdentity staticCode]: static code for: identifier com.linchen.code-agent.dev, type: 0: 0x78b0d98f00 at /Applications/Agent Neo Dev.app
2026-12-05 11:41:24.503 Df tccd[75564:1377f5a4] [com.apple.TCC:access] AUTHREQ_ATTRIBUTION: msgID=171.301854, attribution={responsible={TCCDProcess: identifier=com.linchen.code-agent.dev, pid=96726, auid=501, euid=501, responsible_path=/Applications/Agent Neo Dev.app/Contents/MacOS/code-agent-tauri, binary_path=/Applications/Agent Neo Dev.app/Contents/MacOS/code-agent-tauri}, accessing={TCCDProcess: identifier=com.apple.osascript, pid=2747, auid=501, euid=501, binary_path=/usr/bin/osascript}, requesting={TCCDProcess: identifier=com.apple.WindowServer, pid=171, auid=88, euid=88, binary_path=/System/Library/PrivateFrameworks/SkyLight.framework/Versions/A/Resources/WindowServer}, },
2026-12-05 11:41:24.503 Df tccd[75564:1377f5a4] [com.apple.TCC:access] requestor: TCCDProcess: identifier=com.apple.WindowServer, pid=171, auid=88, euid=88, binary_path=/System/Library/PrivateFrameworks/SkyLight.framework/Versions/A/Resources/WindowServer is checking access for accessor TCCDProcess: identifier=com.apple.osascript, pid=2747, auid=501, euid=501, binary_path=/usr/bin/osascript
2026-12-05 11:41:24.506 Df tccd[75564:1377f5a4] [com.apple.TCC:access] AUTHREQ_SUBJECT: msgID=171.301854, subject=com.linchen.code-agent.dev,
2026-12-05 11:41:24.507 Df tccd[75564:1377f5a4] [com.apple.TCC:access] -[TCCDAccessIdentity staticCode]: static code for: identifier com.linchen.code-agent.dev, type: 0: 0x78b0d98f00 at /Applications/Agent Neo Dev.app
2026-12-05 11:41:24.537 Df tccd[75564:13782ece] [com.apple.TCC:access] -[TCCDAccessIdentity staticCode]: static code for: identifier com.linchen.code-agent.dev, type: 0: 0x78b0d98300 at /Applications/Agent Neo Dev.app
2026-12-05 11:41:25.871 Df tccd[458:13781a19] [com.apple.TCC:access] REPLY: (501) function=TCCAccessRequestIndirect, msgID=90529.429
2026-12-05 11:41:26.010 Df tccd[458:13781a19] [com.apple.xpc:connection] [0x7cc4c6fac0] invalidated because the client process (pid 90529) either cancelled the connection or exited
2026-12-05 11:41:26.157 Df tccd[458:13781a19] [com.apple.TCC:access] AUTHREQ_ATTRIBUTION: msgID=21307.68, attribution={accessing={TCCDProcess: identifier=com.linchen.code-agent.dev, pid=96726, auid=501, euid=501, binary_path=/Applications/Agent Neo Dev.app/Contents/MacOS/code-agent-tauri}, requesting={TCCDProcess: identifier=com.apple.calaccessd, pid=21307, auid=501, euid=501, binary_path=/System/Library/PrivateFrameworks/CalendarDaemon.framework/Support/calaccessd}, },
2026-12-05 11:41:26.157 Df tccd[458:13781a19] [com.apple.TCC:access] requestor: TCCDProcess: identifier=com.apple.calaccessd, pid=21307, auid=501, euid=501, binary_path=/System/Library/PrivateFrameworks/CalendarDaemon.framework/Support/calaccessd is checking access for accessor TCCDProcess: identifier=com.linchen.code-agent.dev, pid=96726, auid=501, euid=501, binary_path=/Applications/Agent Neo Dev.app/Contents/MacOS/code-agent-tauri
2026-12-05 11:41:26.158 Df tccd[458:13781a19] [com.apple.TCC:access] AUTHREQ_SUBJECT: msgID=21307.68, subject=com.linchen.code-agent.dev,
2026-12-05 11:41:26.160 Df tccd[458:13781a19] [com.apple.TCC:access] -[TCCDAccessIdentity staticCode]: static code for: identifier com.linchen.code-agent.dev, type: 0: 0x7cc44a9b00 at /Applications/Agent Neo Dev.app
2026-12-05 11:41:26.161 Df tccd[458:13781a19] [com.apple.TCC:access] AUTHREQ_ATTRIBUTION: msgID=21307.69, attribution={accessing={TCCDProcess: identifier=com.linchen.code-agent.dev, pid=96726, auid=501, euid=501, binary_path=/Applications/Agent Neo Dev.app/Contents/MacOS/code-agent-tauri}, requesting={TCCDProcess: identifier=com.apple.calaccessd, pid=21307, auid=501, euid=501, binary_path=/System/Library/PrivateFrameworks/CalendarDaemon.framework/Support/calaccessd}, },
2026-12-05 11:41:26.161 Df tccd[458:13781a19] [com.apple.TCC:access] requestor: TCCDProcess: identifier=com.apple.calaccessd, pid=21307, auid=501, euid=501, binary_path=/System/Library/PrivateFrameworks/CalendarDaemon.framework/Support/calaccessd is checking access for accessor TCCDProcess: identifier=com.linchen.code-agent.dev, pid=96726, auid=501, euid=501, binary_path=/Applications/Agent Neo Dev.app/Contents/MacOS/code-agent-tauri
2026-12-05 11:41:26.162 Df tccd[458:13781a19] [com.apple.TCC:access] AUTHREQ_SUBJECT: msgID=21307.69, subject=com.linchen.code-agent.dev,
2026-12-05 11:41:26.163 Df tccd[458:13781a19] [com.apple.TCC:access] -[TCCDAccessIdentity staticCode]: static code for: identifier com.linchen.code-agent.dev, type: 0: 0x7cc44a9b00 at /Applications/Agent Neo Dev.app
2026-12-05 11:41:26.165 Df tccd[458:1377f890] [com.apple.TCC:access] AUTHREQ_ATTRIBUTION: msgID=21307.70, attribution={accessing={TCCDProcess: identifier=com.linchen.code-agent.dev, pid=96726, auid=501, euid=501, binary_path=/Applications/Agent Neo Dev.app/Contents/MacOS/code-agent-tauri}, requesting={TCCDProcess: identifier=com.apple.calaccessd, pid=21307, auid=501, euid=501, binary_path=/System/Library/PrivateFrameworks/CalendarDaemon.framework/Support/calaccessd}, },
2026-12-05 11:41:26.165 Df tccd[458:1377f890] [com.apple.TCC:access] requestor: TCCDProcess: identifier=com.apple.calaccessd, pid=21307, auid=501, euid=501, binary_path=/System/Library/PrivateFrameworks/CalendarDaemon.framework/Support/calaccessd is checking access for accessor TCCDProcess: identifier=com.linchen.code-agent.dev, pid=96726, auid=501, euid=501, binary_path=/Applications/Agent Neo Dev.app/Contents/MacOS/code-agent-tauri
2026-12-05 11:41:26.167 Df tccd[458:1377f890] [com.apple.TCC:access] AUTHREQ_SUBJECT: msgID=21307.70, subject=com.linchen.code-agent.dev,
2026-12-05 11:41:26.167 Df tccd[458:1377f890] [com.apple.TCC:access] -[TCCDAccessIdentity staticCode]: static code for: identifier com.linchen.code-agent.dev, type: 0: 0x7cc44a9b00 at /Applications/Agent Neo Dev.app
2026-12-05 11:41:26.169 Df tccd[458:13781a19] [com.apple.TCC:access] AUTHREQ_ATTRIBUTION: msgID=21307.71, attribution={accessing={TCCDProcess: identifier=com.linchen.code-agent.dev, pid=96726, auid=501, euid=501, binary_path=/Applications/Agent Neo Dev.app/Contents/MacOS/code-agent-tauri}, requesting={TCCDProcess: identifier=com.apple.calaccessd, pid=21307, auid=501, euid=501, binary_path=/System/Library/PrivateFrameworks/CalendarDaemon.framework/Support/calaccessd}, },
2026-12-05 11:41:26.169 Df tccd[458:13781a19] [com.apple.TCC:access] requestor: TCCDProcess: identifier=com.apple.calaccessd, pid=21307, auid=501, euid=501, binary_path=/System/Library/PrivateFrameworks/CalendarDaemon.framework/Support/calaccessd is checking access for accessor TCCDProcess: identifier=com.linchen.code-agent.dev, pid=96726, auid=501, euid=501, binary_path=/Applications/Agent Neo Dev.app/Contents/MacOS/code-agent-tauri
2026-12-05 11:41:26.170 Df tccd[458:13781a19] [com.apple.TCC:access] AUTHREQ_SUBJECT: msgID=21307.71, subject=com.linchen.code-agent.dev,
2026-12-05 11:41:26.170 Df tccd[458:13781a19] [com.apple.TCC:access] -[TCCDAccessIdentity staticCode]: static code for: identifier com.linchen.code-agent.dev, type: 0: 0x7cc44a9b00 at /Applications/Agent Neo Dev.app
2026-12-05 11:41:27.666 Df tccd[458:13781a19] [com.apple.xpc:connection] [0x7cc4c6fac0] activating connection: mach=false listener=false peer=true name=com.apple.tccd.peer[90529].0x7cc4c6fac0
2026-12-05 11:41:27.666 Df tccd[458:1377f890] [com.apple.TCC:access] REQUEST: tccd_uid=501, sender_pid=90529, sender_uid=501, sender_auid=501, function=TCCAccessRequestIndirect, msgID=90529.430
2026-12-05 11:41:27.670 Df tccd[458:1377f890] [com.apple.TCC:access] -[TCCDAccessIdentity staticCode]: static code for: identifier com.apple.mail, type: 0: 0x7cc44a9200 at /System/Applications/Mail.app
2026-12-05 11:41:27.682 Df tccd[458:1377f890] [com.apple.TCC:access] REPLY: (501) function=TCCAccessRequestIndirect, msgID=90529.430
2026-12-05 11:41:27.737 Df tccd[458:1377f890] [com.apple.xpc:connection] [0x7cc4c6fac0] invalidated because the client process (pid 90529) either cancelled the connection or exited
--- osascript[1561,2747] & Mail[90529] AppleEvents/TCC/Compose trace in 11:41:17..11:41:36 PST ---
Timestamp               Ty Process[PID:TID]
2026-12-05 11:41:17.284 A  osascript[1561:137825be] (TCC) TCCAccessRequest() IPC
2026-12-05 11:41:17.338 I  osascript[1561:137825be] [com.apple.appleevents:send] AESendMessage(core,crel {core,crel target='psn '[Mail]  returnID=22588}...
2026-12-05 11:41:17.463 I  Mail[90529:13677118] [com.apple.appleevents:receive] RECEIVED:(core,crel) {core,crel target=osascript  returnID=22588}...
2026-12-05 11:41:17.661 Df Mail[90529:13677118] [com.apple.email:ComposeBackEnd] [SmartReply] initial, isSmartReplyRestricted=NO
2026-12-05 11:41:18.319 Df Mail[90529:13677118] [com.apple.email:MailToolbar] <toolbar:0x76ce73fca0> Created toolbar
2026-12-05 11:41:18.593 Df Mail[90529:13677118] [com.apple.email:ComposeViewController] 0x76ce5f9500: Show with context: <private>
2026-12-05 11:41:19.434 Df Mail[90529:13677118] [com.apple.email:HeadersEditor] HeadersEditor (0x76d3587600) add observeron defaults
2026-12-05 11:41:19.790 Df Mail[90529:13677118] [com.apple.email:ComposeViewController] ComposeViewController (0x76ce5f9500) to add observer on defaults
2026-12-05 11:41:19.791 Df Mail[90529:13677118] [com.apple.email:ComposeViewController] 0x76ce5f9500: [ScrollPocket] fill capture, drawsBackground: NO, darkChrome: NO
2026-12-05 11:41:19.807 Df Mail[90529:13677118] [com.apple.email:ComposeViewController] 0x76ce5f9500: [ScrollPocket] fill capture, drawsBackground: NO, darkChrome: NO
2026-12-05 11:41:24.487 A  osascript[2747:13782eae] (TCC) TCCAccessRequest() IPC
2026-12-05 11:41:24.542 I  osascript[2747:13782eae] [com.apple.appleevents:send] AESendMessage(core,getd {core,getd target='psn '[Mail]  returnID=-10698}...
2026-12-05 11:41:33.589 Df Mail[90529:13677118] [com.apple.email:BasicComposeContext] 0x76d31853b0: Generate quoted content with content view: (null)
2026-12-05 11:41:33.590 Df Mail[90529:13677118] [com.apple.email:ComposeViewController] 0x76ce5f9500: Load content
2026-12-05 11:41:34.417 Df Mail[90529:137819c1] [com.apple.email:ComposeViewController] 0x76ce5f9500: Prepare content
2026-12-05 11:41:35.028 I  Mail[90529:13677118] [com.apple.appleevents:receive] RECEIVED:(core,getd) {core,getd target=osascript  returnID=-10698}...
2026-12-05 11:41:35.239 Df Mail[90529:13677118] [com.apple.email:ComposeBackEnd] 0x76d300a580: Finish preparing content (documentID=(null), persistentID=(null), hasHeader=NO)
2026-12-05 11:41:35.273 Df Mail[90529:13677118] [com.apple.email:ComposeBackEnd] Generating sender address for message (null)
2026-12-05 11:41:35.284 Df Mail[90529:13781a39] [com.apple.email:EMDaemonInterface] <EMDaemonInterface: 0x76d1ea7720>: Daemon re-launched, recovering remote connections
2026-12-05 11:41:35.718 Df Mail[90529:13781a39] [com.apple.email:EMDaemonInterface] <EMDaemonInterface: 0x76d1ea7720>: Finished recovery
2026-12-05 11:41:35.759 Df Mail[90529:13677118] [com.apple.email:ComposeBackEnd] Account for selected mailbox <MFMailbox 0x76d015c300> ID=2 type=7 attributes=0 b57a
2026-12-05 11:41:35.773 Df Mail[90529:13677118] [com.apple.email:ComposeBackEnd] Setting new draft address to selected mailbox address 4970
2026-12-05 11:41:35.814 Df Mail[90529:13783b47] [com.apple.email:EMDaemonInterface] <EMDaemonInterface: 0x76d1ea7720>: Skipping recovery
```

## ⑫ Mail window state during >10 s warm hang (follow-up (c) / step 4)

During `warm-fu-2`'s 15.04 s hang (`19:41:17.147Z`–`19:41:32.188Z`), at **+10.5 s** (`2026-12-05T19:41:27Z`), our live Accessibility + CoreGraphics window-state probe (`inspect-mail-windows`, equivalent to `get_window_state` via `AXUIElementCreateApplication(90529)` and `CGWindowListCopyWindowInfo`) captured Mail's window state in real time. Direct `screencapture -x -l 38196` in this headless worker session returned `could not create image from window` (no Screen Recording TCC), and `~/bin/as-node.sh` referenced removed `/opt/homebrew/Cellar/node@24/24.21.0/bin/node`, so per step 4 the live window/screen state is recorded via AX/CG state and described in text:

- **Before (`19:31:59Z`) and after (`19:47:08Z`) the hang**: `com.apple.mail` (`pid=90529`, `hidden=false`, `active=false`) reported `axWindows=1`: `win[0] role=AXWindow subrole=AXStandardWindow modal=false sheets=0` (standard Inbox viewer window, `cgWin id=38196` `1280x720` at `(320, 90)`), with **zero modal dialogs, zero account/password prompts, and zero sheets**, and `com.apple.UserNotificationCenter` reported `axWindows=0`.
- **Mid-hang at +10.5 s (`19:41:27Z`)**: `com.apple.UserNotificationCenter` reported `axWindows=0` (no system TCC prompt), and `com.apple.mail` (`pid=90529`) had **no modal dialog, no account/password sheet, and no onscreen compose window**; instead, `kAXWindowsAttribute` returned `axWindows=0` because Mail's main AppKit thread (`13677118`) was blocked synchronously inside `RECEIVED:(core,crel)` (`make new outgoing message`) and could not answer Accessibility IPC until `11:41:33.589` PST, while CoreGraphics showed only the existing viewer `cgWin id=38196` (`onScreen=1`, `1280x720`) plus a `0x0` offscreen `cgWin id=38297` (`onScreen=0`, `Height=0, Width=0`) created for the `visible:false` outgoing message.
- **UI naming observations during `warm-fu-1` / `warm-fu-2`**: Match item ⑦ — approval card (`保存邮件草稿「NEO-TIMEOUT-REPRO warm 20261205T194045Z」？`) and failure row (`邮件 · 保存邮件草稿未成功` / `暂无失败原因摘要，可展开详情查看记录`) leaked no raw commands, osascript text, internal paths, tool names, or English internal states; the separate reasoning pane mentioned `mail_draft` / `mail` and the hook badge showed `Hooks` / `cc-status`.

```text
timestamp=2026-12-05T19:41:27Z axTrusted=true
com.apple.mail pid=90529 hidden=false active=false axWindows=0
  cgWin id=38197 layer=0 onScreen=0 name="" bounds={
    Height = 500;
    Width = 500;
    X = 0;
    Y = 580;
}
  cgWin id=38196 layer=0 onScreen=1 name="" bounds={
    Height = 720;
    Width = 1280;
    X = 320;
    Y = 90;
}
  cgWin id=38297 layer=0 onScreen=0 name="" bounds={
    Height = 0;
    Width = 0;
    X = 0;
    Y = 0;
}
com.apple.UserNotificationCenter pid=62954 hidden=false active=false axWindows=0
```

## ⑬ Root-cause finding (step 5)

There is no ~14.5 s delay before `execFile('osascript', ...)` in Neo: across all three warm runs (①, `warm-fu-1`, and `warm-fu-2`), `ToolExecutor` entered execution within 14–184 ms of `pending_approvals.resolved_at` (`tool_execution_events` `phase='begin'`) and `osascript` spawned within 151–451 ms of `resolved_at`, while the extra 14.41 s outside the nominal 15,000 ms budget in ① (`durationMs: 29412` vs `15039` in `warm-fu-2`) happened at the end of `execFile` because a 15,100.5 ms Node main-event-loop stall (`EventLoopWatchdog` `max_ms: 15100.5` from `18:25:37.338Z` to `18:25:52.439Z`) delayed Node's overdue JS `setTimeout` from delivering `SIGTERM` until `18:25:52.439Z` (host logs alone lack an `osascript` start/end log line because `toolExecutor.ts:2895` is `DEBUG`-only and `osascript.ts:45` logs nothing). Inside the `osascript` call itself, both warm timeouts (① on `Mail[18733]` and `warm-fu-2` on `Mail[90529]`) occurred while Mail.app was already running and macOS TCC Automation (`kTCCServiceAppleEvents`) was already granted (`TCCAccessRequestIndirect` returned `result = true` / `ACCESS GRANTED` within 122–294 ms, with zero TCC dialog and zero Mail modal or sheet): Mail's main AppKit thread hung for >16–26 s inside `AESendMessage(core,crel)` (`make new outgoing message with properties {visible:false, ...}`) while synchronously constructing `ComposeViewControllerWK2`, WebKit `WebPageProxy`, `UAUserActivity`/`SFCompanionAdvertiser`, and `EMDaemonInterface`/`accountsd` XPC state (`EMDaemonInterface: Daemon re-launched, recovering remote connections` in `warm-fu-2`), compounded by unserialized concurrent `osascript` `list_messages` (`core,getd`) polls from Neo's background `cronMailPoller` (`163|INBOX`, `163|Sent Messages`, `163|广告邮件`) hitting Mail's single-threaded AppleEvent queue; because passive status is `granted` (`0`) whenever Mail is warm and authorized, `automationAnswerPending('com.apple.mail')` returns `false`, so merely adding `permissionTarget: AUTOMATION_BUNDLE_IDS.mail` leaves warm Mail writes on the 15,000 ms `DEFAULT_TIMEOUT` and does not prevent this timeout.

## ⑭ Decision and explicit follow-up repair proposal (step 6)

Because the reproduced warm timeouts are caused by **Mail hanging while granted** (>16–26 s main-thread `make new outgoing message` stall under `DEFAULT_TIMEOUT = 15_000`, where passive status is `granted` rather than `undecided`/`not_running`), per step 6 we make no code or budget changes, commit this evidence only, and finish `ATTENTION` with the following repair proposal:

- **Title** — `缺陷·Mail 已授权热启动下保存草稿/发信仍因 15 秒 osascript 预算与后台轮询并发撞车超时，补齐写操作超时预算、串行锁与权限目标`
- **One-paragraph cause** — `mail.ts` `draftMessage` (`src/host/connectors/native/mail.ts:655`) and `sendMessage` (`src/host/connectors/native/mail.ts:682`) call `runAppleScript` with no options, getting a flat `DEFAULT_TIMEOUT = 15_000` (`src/host/connectors/native/osascript.ts:16`). That fails on two fronts: first, when Automation is still `undecided` (`-1744`) or Mail is `not_running` (`-600`), omitting `permissionTarget: AUTOMATION_BUNDLE_IDS.mail` forfeits the 90 s `APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS` budget; second, even when Mail is warm and TCC is already `granted` (`0`), Mail's AppleScript `make new outgoing message with properties {visible:false, ...}` synchronously initializes `ComposeViewControllerWK2`, WebKit, Handoff (`UAUserActivity`), and `emaild` (`EMDaemonInterface`) XPC on Mail's single-threaded AppKit main loop — taking 16–27 s under load or `emaild` recovery while `cronMailPoller` (`src/host/cron/cronMailPoller.ts:122`) fires unserialized `list_messages` `osascript` calls against the same Mail process — and `osascript.ts` emits no start/elapsed log fields to distinguish subprocess hang from Node event-loop timer delay.
- **Testable acceptance**
  - ① In `src/host/connectors/native/mail.ts`, pass `{ permissionTarget: AUTOMATION_BUNDLE_IDS.mail }` in `draftMessage` and `sendMessage`, apply a dedicated granted Mail write timeout budget (e.g., `MAIL_WRITE_APPLESCRIPT_TIMEOUT_MS` >= 45_000 in `src/shared/constants/`, still capped by `APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS` when `automationAnswerPending` is true), and serialize native `mailConnector` `runAppleScript` executions through a per-connector mutex so background `cronMailPoller` `list_messages` polls cannot queue concurrently with `draft_message` / `send_message` on Mail's main thread.
  - ② Log `{ connector, action, timeoutMs, spawnStartedAt, subprocessElapsedMs, killed, signal }` on `osascript` failure so host logs alone distinguish subprocess duration from pre-spawn or event-loop stalls.
  - ③ Unit test entered through `mailConnector.execute('draft_message', …)` and `mailConnector.execute('send_message', …)` (stubbing `child_process.execFile` and the passive bridge): verify `-1744`/`-600` uses `APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS`, granted (`0`) uses the Mail write timeout budget (> 15_000) rather than `DEFAULT_TIMEOUT`, and concurrent `mailConnector.execute('list_messages', …)` + `mailConnector.execute('draft_message', …)` calls run serially without overlapping `execFile('osascript', …)` invocations.
  - ④ Reverse mutation: revert the `draftMessage` options/mutex wiring in `mail.ts`, run the `mailConnector.execute('draft_message', …)` unit test, paste the raw red failure lines, then restore by hand and verify green.
  - ⑤ Expected gain: saving a Mail draft after granting Mail access succeeds reliably even when Mail's `ComposeViewControllerWK2`/`emaild` initialization or background Mail polling pushes `make new outgoing message` past 15 s, instead of aborting `osascript` mid-creation before `save`.

## ⑮ Closeout check (step 7)

Mail was verified running via `open -g -a Mail` on PID `90529` (no kill-by-name was used). All `NEO-TIMEOUT-REPRO` drafts were left untouched in Mail and nothing was sent:

- Confirmed saved in Drafts (`telemetry_tool_calls.success = 1`):
  - `NEO-TIMEOUT-REPRO cold 20261205T182635Z`
  - `NEO-TIMEOUT-REPRO cold 20261205T182750Z`
  - `NEO-TIMEOUT-REPRO warm 20261205T193717Z`
- Timed out during `make new outgoing message` before `save` (`telemetry_tool_calls.success = 0`, `code=timeout`):
  - `NEO-TIMEOUT-REPRO warm 20261205T182113Z`
  - `NEO-TIMEOUT-REPRO warm 20261205T194045Z`

The pre-existing `tests/unit/connectors/calendarEventKit.test.ts` 30 s test timeout noted in the prior round is unrelated to Mail and was not touched. Local ratchets re-verified clean (`host-chinese-error-ratchet`: `current=148 baseline=148`; `attention-budget-ratchet`: `current=86 baseline=86`, voice `103`).

## Siblings

`grep -rn 'runAppleScript(' src/host/connectors/native` lists all 16 native AppleScript call sites:

- `src/host/connectors/native/mail.ts:655` (`draftMessage`) and `:682` (`sendMessage`): Mail write paths omitting `permissionTarget` and sharing Mail's single-threaded AppleEvent queue with `cronMailPoller`; both are covered together in ⑭'s repair proposal (not edited here per step 6).
- `src/host/connectors/native/mail.ts:410` (`listAccounts`): already passes `{ permissionTarget: AUTOMATION_BUNDLE_IDS.mail }`; would share the per-connector Mail AppleScript mutex proposed in ⑭.
- `src/host/connectors/native/mail.ts:394` (`readMessageSource`), `:479` (`listMailboxes`), `:529` (`listMessages`, called by `src/host/cron/cronMailPoller.ts:122`), `:588` (`readMessage`): Mail read paths; out of scope for write budget changes in this ticket, and covered by the per-connector Mail mutex in ⑭ so background reads do not collide with writes.
- `src/host/connectors/native/reminders.ts:172` (`listReminderLists`, passes `AUTOMATION_BUNDLE_IDS.reminders`) and `:278,:307,:379,:449,:475`, plus `src/host/connectors/native/photos.ts:80,:111,:167,:242`: Reminders and Photos connectors, explicitly out of scope per brief line 26 ("Not in scope: … other connectors, raising DEFAULT_TIMEOUT globally").

## Screenshot self-check

No UI or production code was changed (`git diff origin/main -- src/` is empty), so zh/en UI state screenshots of a UI diff do not apply; for step 4's runtime Mail check during `warm-fu-2`'s >10 s hang (`⑫`), `screencapture` lacked Screen Recording TCC (`could not create image from window`), so Mail's live AX + CoreGraphics window state (`axWindows=0`, zero modal/sheet, zero TCC prompt) and text description were recorded per step 4 with all email addresses redacted.

## 任务书缺什么、我假设了什么

- Step 2 required skipping fresh-grant warm runs if `tccutil reset` is the only way back to a pending prompt; I verified empirically via `domain:connector` (`disconnect` + `repairPermission`) that macOS TCC retains `auth_value = 2` without `tccutil reset`, skipped new fresh-grant runs accordingly, and reconstructed all step-2 timeline records for the prior fresh-grant warm run ① from existing SQLite and unified logs.
- Dev slot 1's `mimo-v2.6-flash` session override returned HTTP 402 quota exhaustion, so `warm-fu-1` and `warm-fu-2` used slot 1's configured default model (`provider=xiaomi`, `model=neohorse-1.5-flash-preview`), matching the prior round's cold runs.
- Direct `screencapture` lacked Screen Recording TCC in this headless session and `~/bin/as-node.sh` pointed to a removed Node 24.21.0 path, so step 4 used the live AX + CoreGraphics `get_window_state`-equivalent probe (`inspect-mail-windows`) plus text description as explicitly permitted by step 4.

## Acceptance self-check

- [x] ① WARM run: preserved intact in ①, with complete pre/post-osascript timeline reconstructed in ⑩.
- [x] ② COLD run (x2): preserved intact in ②.
- [x] ③ Cold-start measurement: preserved intact in ③.
- [x] ④ Root-cause finding: preserved intact in ④ and expanded with full warm-hang root cause in ⑬.
- [x] ⑤ Fix: not applicable per step 6 because warm Mail timed out while TCC was already granted (`Mail hanging while granted`); explicit repair proposal recorded in ⑭.
- [x] ⑥ Reverse mutation: not applicable per step 6 because no code or budget changes were authorized when Mail hangs while granted; reverse-mutation test specification included in ⑭.
- [x] ⑦ While driving the runs: preserved intact in ⑦ and re-verified on `warm-fu-1` / `warm-fu-2` in ⑫.
- [x] ⑧ Expected gain: preserved intact in ⑧; end-to-end gain and test contract for the follow-up fix specified in ⑭.
- [x] ⑨ Slot 1 commit re-check: installed `ddd2720ea4661520c2a69e3e8bff4cfee6f01225` verified matching branch base `16534b4ae6` in ⑨.
- [x] ⑩ Fresh-grant warm re-arm check & ① timeline: empirical non-reset check and full SQLite/host/`tccd`/`osascript`/`Mail` timeline (plus missing host log line named) in ⑩.
- [x] ⑪ Existing-grant warm runs (x2): `warm-fu-1` (2,163 ms saved) and `warm-fu-2` (15,039 ms `code=timeout`) recorded with `resolved_at`, host logs, `tccd` logs, `telemetry_tool_calls`, and `pgrep -x Mail` in ⑪.
- [x] ⑫ Mail window state during >10 s warm hang: live +10.5 s AX/CoreGraphics capture and text description during `warm-fu-2` recorded in ⑫.
- [x] ⑬ Root-cause paragraph: single-paragraph explanation of both time outside `osascript` and Mail's main-thread hang while granted in ⑬.
- [x] ⑭ Decision & follow-up repair proposal: evidence-only `ATTENTION` decision plus title, one-paragraph cause, and testable acceptance with `mailConnector.execute` reverse-mutation test in ⑭.
- [x] ⑮ Closeout & drafts list: Mail running on PID `90529`, all `NEO-TIMEOUT-REPRO` subjects listed, nothing sent, pre-existing `calendarEventKit.test.ts` timeout noted in ⑮.


# Implementation & Verification (items ⑯–⑱, 2026-12-05, branch `mq/fix-env-assist-s3-resume-rest1-rest2-fu1-timeout`)

## ⑯ Diff summary (`envAssist.ts`, `osascript.ts`, `mail.ts` 7 call sites) and test counts

- **`src/shared/constants/envAssist.ts:11-12`** (`+3/-0` lines): Added `MAIL_WRITE_APPLESCRIPT_TIMEOUT_MS = 45_000` immediately below `APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS = 90_000`, with a single-line comment recording that authorized warm Mail.app can still stall 16–27 s on the main thread when creating a new outgoing message (per ⑪ and ⑬). `DEFAULT_TIMEOUT = 15_000` in `osascript.ts` is unchanged.
- **`src/host/connectors/native/osascript.ts:40-69`** (`+27/-8` lines): Extended `runAppleScript(lines, options?: { permissionTarget?: string; timeoutMs?: number })` with deterministic timeout selection:
  1. `options?.permissionTarget` set and `await automationAnswerPending(options.permissionTarget)` is `true` → `APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS` (`90_000`);
  2. else `options?.timeoutMs !== undefined` → `options.timeoutMs`;
  3. otherwise → `DEFAULT_TIMEOUT` (`15_000`).
  On `execFileAsync` failure, logs a single `logger.warn('AppleScript execution failed', { permissionTarget, timeoutMs, elapsedMs, killed, signal })` where `elapsedMs` is `Date.now() - startedAt` measured immediately around process spawn (not a DB timestamp), without logging script lines, recipients, or subject, and rethrows the original error. All assertions in `tests/unit/connectors/appleScriptPermissionTimeout.test.ts` remain untouched.
- **`src/host/connectors/native/mail.ts`** (`+26/-9` lines, total `825` lines < `1000` max-lines, zero test-only exports): Added unexported module-scoped `mailScriptChain: Promise<unknown> = Promise.resolve()` and `runMailScript(lines, options)` so each Mail AppleScript call waits for the previous call to settle (whether fulfilled or rejected) before entering `runAppleScript` and starting its subprocess timeout, and routed all 7 existing `runAppleScript` call sites through `runMailScript`:
  1. `readMessageSource` (`src/host/connectors/native/mail.ts:405`, baseline `:394`): `return await runMailScript(lines);`
  2. `listAccounts` (`src/host/connectors/native/mail.ts:421`, baseline `:410`): `const output = await runMailScript([...], { permissionTarget: AUTOMATION_BUNDLE_IDS.mail });`
  3. `listMailboxes` (`src/host/connectors/native/mail.ts:490`, baseline `:479`): `const output = await runMailScript(lines);`
  4. `listMessages` (`src/host/connectors/native/mail.ts:540`, baseline `:529`): `const output = await runMailScript(lines);`
  5. `readMessage` (`src/host/connectors/native/mail.ts:599`, baseline `:588`): `const output = await runMailScript(lines);`
  6. `draftMessage` (`src/host/connectors/native/mail.ts:666-669`, baseline `:655`): `const output = await runMailScript(lines, { permissionTarget: AUTOMATION_BUNDLE_IDS.mail, timeoutMs: MAIL_WRITE_APPLESCRIPT_TIMEOUT_MS });`
  7. `sendMessage` (`src/host/connectors/native/mail.ts:696-723`, baseline `:682`): `await runMailScript([...], { permissionTarget: AUTOMATION_BUNDLE_IDS.mail, timeoutMs: MAIL_WRITE_APPLESCRIPT_TIMEOUT_MS });`
- **`tests/unit/host/permissions/envAssist/noPromptProbes.static.test.ts:6,76-78`**: Added `runMailScript` to `forbidden` and froze every exact `runAppleScript`/`runMailScript` line in `osascript.ts` and `mail.ts` (including `function runMailScript(`, its `runAppleScript(lines, options)` delegation, and all 7 `runMailScript(...)` call sites) so any unapproved new Mail AppleScript call in `src/host` still trips the static gate.
- **`tests/unit/connectors/mailWriteTimeoutAndQueue.test.ts`** (`+203` lines, new file): 8 unit tests entered exclusively through `mailConnector.execute(...)` (`draft_message` and `send_message` timeout selection under passive status `-1744`, `-600`, and `0` > `15_000`; concurrent `list_messages` + `draft_message` non-overlapping execution; queue continuation after `list_messages` rejection plus sanitized `logger.warn` metadata verification).
- **Test counts**:
  - `npx vitest run tests/unit/connectors/mailWriteTimeoutAndQueue.test.ts`: `1 passed (1)` file, `8 passed (8)` tests.
  - `npx vitest run tests/unit/connectors`: `28 passed (28)` files, `234 passed (234)` tests.
  - `npx vitest run tests/unit/host/permissions/envAssist`: `24 passed (24)` files, `174 passed (174)` tests.
  - 证据档位：`real-device + hermetic-protocol + static-contract`

## ⑰ Three reverse mutations (backup → red → restore → green)

`src/host/connectors/native/mail.ts` was backed up to `~/work/out/N-FIX-ENV-ASSIST-S3-RESUME-REST1-REST2-FU1-TIMEOUT/mail.ts.bak` before each mutation, restored from backup after capturing the red output, and verified byte-identical (`cmp -s`).

### Mutation 1: remove `timeoutMs` from `draftMessage`

Raw red output (`npx vitest run tests/unit/connectors/mailWriteTimeoutAndQueue.test.ts`):

```text
 ❯ tests/unit/connectors/mailWriteTimeoutAndQueue.test.ts (8 tests | 2 failed) 34ms
       ✓ uses APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS when passive probe is -1744 (undecided) 5ms
       ✓ uses APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS when passive probe is -600 (not_running) 1ms
       × uses MAIL_WRITE_APPLESCRIPT_TIMEOUT_MS (> 15_000) when passive probe is granted (0) 19ms
       ✓ uses APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS when passive probe is -1744 (undecided) 1ms
       ✓ uses APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS when passive probe is -600 (not_running) 0ms
       ✓ uses MAIL_WRITE_APPLESCRIPT_TIMEOUT_MS (> 15_000) when passive probe is granted (0) 0ms
     × serializes concurrent list_messages and draft_message calls without overlapping osascript executions 4ms
     ✓ continues executing queued draft_message after an earlier list_messages call rejects, logging sanitized failure metadata 2ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/unit/connectors/mailWriteTimeoutAndQueue.test.ts > mailConnector write timeout budgets and AppleScript serialization > draft_message timeout selection > uses MAIL_WRITE_APPLESCRIPT_TIMEOUT_MS (> 15_000) when passive probe is granted (0)
AssertionError: expected [ 15000 ] to deeply equal [ 45000 ]

- Expected
+ Received

  [
-   45000,
+   15000,
  ]

 ❯ tests/unit/connectors/mailWriteTimeoutAndQueue.test.ts:122:30

 FAIL  tests/unit/connectors/mailWriteTimeoutAndQueue.test.ts > mailConnector write timeout budgets and AppleScript serialization > serializes concurrent list_messages and draft_message calls without overlapping osascript executions
AssertionError: expected 15000 to be 45000 // Object.is equality

- Expected
+ Received

- 45000
+ 15000

 ❯ tests/unit/connectors/mailWriteTimeoutAndQueue.test.ts:148:43

 Test Files  1 failed (1)
      Tests  2 failed | 6 passed (8)
```

Restored from backup and re-run:

```text
 ✓ tests/unit/connectors/mailWriteTimeoutAndQueue.test.ts (8 tests) 17ms

 Test Files  1 passed (1)
      Tests  8 passed (8)
```

### Mutation 2: remove `permissionTarget` from `draftMessage`

Raw red output (`npx vitest run tests/unit/connectors/mailWriteTimeoutAndQueue.test.ts`):

```text
 ❯ tests/unit/connectors/mailWriteTimeoutAndQueue.test.ts (8 tests | 3 failed) 51ms
       × uses APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS when passive probe is -1744 (undecided) 9ms
       × uses APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS when passive probe is -600 (not_running) 1ms
       × uses MAIL_WRITE_APPLESCRIPT_TIMEOUT_MS (> 15_000) when passive probe is granted (0) 1ms
       ✓ uses APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS when passive probe is -1744 (undecided) 1ms
       ✓ uses APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS when passive probe is -600 (not_running) 1ms
       ✓ uses MAIL_WRITE_APPLESCRIPT_TIMEOUT_MS (> 15_000) when passive probe is granted (0) 1ms
     ✓ serializes concurrent list_messages and draft_message calls without overlapping osascript executions 35ms
     ✓ continues executing queued draft_message after an earlier list_messages call rejects, logging sanitized failure metadata 1ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 3 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/unit/connectors/mailWriteTimeoutAndQueue.test.ts > mailConnector write timeout budgets and AppleScript serialization > draft_message timeout selection > uses APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS when passive probe is -1744 (undecided)
 FAIL  tests/unit/connectors/mailWriteTimeoutAndQueue.test.ts > mailConnector write timeout budgets and AppleScript serialization > draft_message timeout selection > uses APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS when passive probe is -600 (not_running)
AssertionError: expected [ 45000 ] to deeply equal [ 90000 ]

- Expected
+ Received

  [
-   90000,
+   45000,
  ]

 ❯ tests/unit/connectors/mailWriteTimeoutAndQueue.test.ts:114:30

 FAIL  tests/unit/connectors/mailWriteTimeoutAndQueue.test.ts > mailConnector write timeout budgets and AppleScript serialization > draft_message timeout selection > uses MAIL_WRITE_APPLESCRIPT_TIMEOUT_MS (> 15_000) when passive probe is granted (0)
AssertionError: expected [] to deeply equal [ 'com.apple.mail' ]

- Expected
+ Received

- [
-   "com.apple.mail",
- ]
+ []

 ❯ tests/unit/connectors/mailWriteTimeoutAndQueue.test.ts:123:35

 Test Files  1 failed (1)
      Tests  3 failed | 5 passed (8)
```

Restored from backup and re-run:

```text
 ✓ tests/unit/connectors/mailWriteTimeoutAndQueue.test.ts (8 tests) 28ms

 Test Files  1 passed (1)
      Tests  8 passed (8)
```

### Mutation 3: bypass `mailScriptChain` in `runMailScript` (call `runAppleScript` directly)

Raw red output (`npx vitest run tests/unit/connectors/mailWriteTimeoutAndQueue.test.ts`):

```text
 ❯ tests/unit/connectors/mailWriteTimeoutAndQueue.test.ts (8 tests | 2 failed) 25ms
       ✓ uses APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS when passive probe is -1744 (undecided) 5ms
       ✓ uses APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS when passive probe is -600 (not_running) 1ms
       ✓ uses MAIL_WRITE_APPLESCRIPT_TIMEOUT_MS (> 15_000) when passive probe is granted (0) 1ms
       ✓ uses APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS when passive probe is -1744 (undecided) 1ms
       ✓ uses APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS when passive probe is -600 (not_running) 1ms
       ✓ uses MAIL_WRITE_APPLESCRIPT_TIMEOUT_MS (> 15_000) when passive probe is granted (0) 1ms
     × serializes concurrent list_messages and draft_message calls without overlapping osascript executions 9ms
     × continues executing queued draft_message after an earlier list_messages call rejects, logging sanitized failure metadata 2ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/unit/connectors/mailWriteTimeoutAndQueue.test.ts > mailConnector write timeout budgets and AppleScript serialization > serializes concurrent list_messages and draft_message calls without overlapping osascript executions
AssertionError: expected [ …(2) ] to have a length of 1 but got 2

- Expected
+ Received

- 1
+ 2

 ❯ tests/unit/connectors/mailWriteTimeoutAndQueue.test.ts:136:32

 FAIL  tests/unit/connectors/mailWriteTimeoutAndQueue.test.ts > mailConnector write timeout budgets and AppleScript serialization > continues executing queued draft_message after an earlier list_messages call rejects, logging sanitized failure metadata
AssertionError: expected [ …(2) ] to have a length of 1 but got 2

- Expected
+ Received

- 1
+ 2

 ❯ tests/unit/connectors/mailWriteTimeoutAndQueue.test.ts:168:32

 Test Files  1 failed (1)
      Tests  2 failed | 6 passed (8)
```

Restored from backup and re-run:

```text
 ✓ tests/unit/connectors/mailWriteTimeoutAndQueue.test.ts (8 tests) 48ms

 Test Files  1 passed (1)
      Tests  8 passed (8)
```

## ⑱ Judgment record

- `MAIL_WRITE_APPLESCRIPT_TIMEOUT_MS = 45_000` (45 s) is chosen as ~1.7x headroom over the maximum ~27 s warm Mail `make new outgoing message` main-thread stall measured in ⑪ and ⑬, while staying well under `APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS = 90_000` and the 120 s generic tool watchdog.
- The AppleScript serialization chain (`mailScriptChain` / `runMailScript`) is scoped strictly to `mailConnector` (`src/host/connectors/native/mail.ts`) so background `cronMailPoller` `list_messages` polls and user-triggered Mail reads/writes do not contend on Mail.app's single-threaded AppleEvent queue; other native connectors remain unchanged.
- Queue wait time does not count against any individual `osascript` subprocess timeout because `runMailScript` only invokes `runAppleScript` (which starts `startedAt = Date.now()` and passes `timeout: timeoutMs` to `execFile`) after the preceding link in `mailScriptChain` settles.

## Local checks (step 7)

- **`npx eslint --no-config-lookup --config eslint.config.js src/shared/constants/envAssist.ts src/host/connectors/native/osascript.ts src/host/connectors/native/mail.ts tests/unit/connectors/mailWriteTimeoutAndQueue.test.ts tests/unit/host/permissions/envAssist/noPromptProbes.static.test.ts`**: exited `0` with zero errors and zero warnings.
- **`npm run -s typecheck`** (run once): exited `0` with zero errors.
- **`node scripts/host-chinese-error-ratchet.mjs` & `node scripts/attention-budget-ratchet.mjs`**:

```text
[host-chinese-error-ratchet] 扫描 548 个 host 源文件
[host-chinese-error-ratchet] 中文 error 字面量 current=148 baseline=148
[host-chinese-error-ratchet] ✓ 等于基线，通过（未新增）
[attention-budget-ratchet] 扫描 22 个命中文件、113 个 injectSystemMessage/injectAdvisoryTailMessage 调用
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
```

- **`npx vitest run tests/unit/connectors`** & **`npx vitest run tests/unit/host/permissions/envAssist`**:

```text
 Test Files  28 passed (28)
      Tests  234 passed (234)
   Duration  47.79s

 Test Files  24 passed (24)
      Tests  174 passed (174)
   Duration  196.33s
```

- **`.claude/rules/typescript.md` hardcoded grep checklist & `bash scripts/check-hardcoded-models.sh`**:
  - `grep -rn "|| 'deepseek'" src/host/ --include="*.ts"` → 0 matches
  - `grep -rn "|| 'gen3'" src/host/ --include="*.ts"` → 0 matches
  - `grep -rn "'300000\|300_000'" src/host/ --include="*.ts"` → 0 matches
  - `grep -rn "Date.now()" src/host/services/core/repositories/ --include="*.ts"` → untouched by this branch (`git diff origin/main..HEAD -- src/host/services/core/repositories/` empty); `Date.now()` in `osascript.ts` is process elapsed-time measurement, not a DB timestamp
  - `bash scripts/check-hardcoded-models.sh` (staged): `✓ 检查通过，无违规`
- **`git diff --check` & `git diff --stat origin/main..HEAD -- src/ tests/`**: `git diff --check` exited `0`; stat:

```text
 src/host/connectors/native/mail.ts                 |  35 +++-
 src/host/connectors/native/osascript.ts            |  35 +++-
 src/shared/constants/envAssist.ts                  |   3 +
 .../connectors/mailWriteTimeoutAndQueue.test.ts    | 203 +++++++++++++++++++++
 .../envAssist/noPromptProbes.static.test.ts        |   6 +-
 5 files changed, 262 insertions(+), 20 deletions(-)
```

## Siblings

`grep -rn 'runAppleScript(' src/host/connectors/native` after the fix:

- `src/host/connectors/native/mail.ts:30` (`runMailScript`): single serialized gateway covering all 7 Mail AppleScript operations — `readMessageSource` (`:405`), `listAccounts` (`:421`), `listMailboxes` (`:490`), `listMessages` (`:540`, including `cronMailPoller` polls), `readMessage` (`:599`), `draftMessage` (`:666`, covered with `permissionTarget` + `MAIL_WRITE_APPLESCRIPT_TIMEOUT_MS`), and `sendMessage` (`:696`, covered with `permissionTarget` + `MAIL_WRITE_APPLESCRIPT_TIMEOUT_MS`).
- `src/host/connectors/native/osascript.ts:40` (`runAppleScript`): shared subprocess executor; sanitized failure warning log (`{ permissionTarget, timeoutMs, elapsedMs, killed, signal }`) covers every AppleScript connector caller.
- `src/host/connectors/native/reminders.ts:172,:278,:307,:379,:449,:475` and `src/host/connectors/native/photos.ts:80,:111,:167,:242`: not covered for write timeout or Mail serialization — explicitly out of scope per brief ("other connectors, raising DEFAULT_TIMEOUT globally" / step 3c "其他 connector 都不改"), and their 15 s / 90 s budgets remain unchanged.

## Screenshot self-check

No renderer components, styles, or user-facing UI copy changed (`git diff origin/main..HEAD -- src/renderer/` is empty), so zh/en UI screenshots of a visual diff do not apply; existing packaged UI strings on the approval card, run row, and failure row were inspected in ⑦ and ⑫.

## 任务书缺什么、我假设了什么

无

## Acceptance self-check

- [x] ① WARM run: preserved intact in ①, with complete pre/post-osascript timeline reconstructed in ⑩.
- [x] ② COLD run (x2): preserved intact in ②.
- [x] ③ Cold-start measurement: preserved intact in ③.
- [x] ④ Root-cause finding: preserved intact in ④ and expanded with full warm-hang root cause in ⑬.
- [x] ⑤ Fix: diff summary of `envAssist.ts`, `osascript.ts`, and all 7 `mail.ts` call sites plus passing `mailConnector.execute` unit test counts recorded in ⑯.
- [x] ⑥ Reverse mutation: three reverse mutations (remove `draftMessage` `timeoutMs`, remove `draftMessage` `permissionTarget`, bypass `runMailScript` queue) with raw red lines and green restorations recorded in ⑰.
- [x] ⑦ While driving the runs: preserved intact in ⑦ and re-verified on `warm-fu-1` / `warm-fu-2` in ⑫.
- [x] ⑧ Expected gain: authorized warm Mail write measured 16–27 s (⑪⑬) and cold-start runs/measurement in ②③ are all within the 45 s (`MAIL_WRITE_APPLESCRIPT_TIMEOUT_MS`) and 90 s (`APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS`) budgets now applied in ⑯; packaged-app real-device re-run is performed post-merge by the dispatcher.
- [x] ⑨ Slot 1 commit re-check: preserved intact in ⑨.
- [x] ⑩ Fresh-grant warm re-arm check & ① timeline: preserved intact in ⑩.
- [x] ⑪ Existing-grant warm runs (x2): preserved intact in ⑪.
- [x] ⑫ Mail window state during >10 s warm hang: preserved intact in ⑫.
- [x] ⑬ Root-cause paragraph: preserved intact in ⑬.
- [x] ⑭ Repair proposal: preserved intact in ⑭ and implemented per orchestrator decision in ⑯–⑱.
- [x] ⑮ Closeout & drafts list: preserved intact in ⑮; no new Neo device runs, no mail sent, no `NEO-TIMEOUT-REPRO` drafts deleted.
- [x] ⑯ Diff summary & test counts: `envAssist.ts`, `osascript.ts`, `mail.ts` 7 call sites, and vitest counts recorded in ⑯.
- [x] ⑰ Three reverse mutations: raw red lines and restored green runs recorded in ⑰.
- [x] ⑱ Judgment record: 45 s (~1.7x of ~27 s max), mail-only queue scope, and spawn-only timeout accounting recorded in ⑱.


# CI red rework (item ⑲, 2026-12-05, branch `mq/fix-env-assist-s3-resume-rest1-rest2-fu1-timeout`)

Scope per mini 总控 decision (rework note `orch-wake-ci-r4`): fix only the CI red on PR#4455 shard 4/4. Already-accepted behaviour (45 s write budget, serial chain, `permissionTarget`, elapsed-ms warn log) is untouched. ①–⑱ above are kept verbatim.

## ⑲ CI 真红返修（PR#4455 shard 4/4）

### Red line (CI「Unit + renderer vitest (shard 4/4)」, as quoted in the rework note)

```text
tests/renderer/components/toolDetailsMailAutomationDenial.test.tsx > a Mail read refused by macOS Automation in the real card > folds to the authorization sentence and opens the sanitized original error from the real toggle

AssertionError: expected last "vi.fn()" call to have been called with [ ArrayContaining{…} ]
@@ -38,6 +38,7 @@
       "end tell",
     ],
+   undefined,
   ]
 ❯ tests/renderer/components/toolDetailsMailAutomationDenial.test.tsx:90:23
```

### Local reproduction on PR head `ebb85e9144` before the fix (raw)

`npx vitest run tests/renderer/components/toolDetailsMailAutomationDenial.test.tsx tests/unit/connectors/mailWriteTimeoutAndQueue.test.ts tests/unit/host/permissions/envAssist/noPromptProbes.static.test.ts`

```text
 ❯ tests/renderer/components/toolDetailsMailAutomationDenial.test.tsx (1 test | 1 failed) 455ms
     × folds to the authorization sentence and opens the sanitized original error from the real toggle 432ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/renderer/components/toolDetailsMailAutomationDenial.test.tsx > a Mail read refused by macOS Automation in the real card > folds to the authorization sentence and opens the sanitized original error from the real toggle
AssertionError: expected last "vi.fn()" call to have been called with [ ArrayContaining{…} ]

- Expected
+ Received

@@ -38,6 +38,7 @@
      "set end of outputLines to msgLine",
      "end repeat",
      "return my joinLines(outputLines)",
      "end tell",
    ],
+   undefined,
  ]

 ❯ tests/renderer/components/toolDetailsMailAutomationDenial.test.tsx:90:23
     88|     // The guard's probe, then the real Mail read: the native builder …
     89|     expect(runScript).toHaveBeenCalledTimes(2);
     90|     expect(runScript).toHaveBeenLastCalledWith(expect.arrayContaining(…
       |                       ^
     91|     const copy = zh.toolStepHumanize.connectorFailureCodes.not_authori…
     92|     expect(toolCall.result).toMatchObject({ success: false, metadata: …

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed | 2 passed (3)
      Tests  1 failed | 10 passed (11)
   Start at  17:02:25
   Duration  143.70s (transform 104.28s, setup 727ms, import 138.10s, tests 4.82s, environment 7.51s)
```

The test drives the production path `getToolResolver().execute('mail', { action: 'list_messages', … })` → `mailConnector` → `runMailScript` → (stubbed) `runAppleScript`, so this red is the read path of the real connector, not a stand-in.

### Cause (one sentence)

`runMailScript(lines, options)` in `src/host/connectors/native/mail.ts` always called `runAppleScript(lines, options)`, so read paths that pass no options (here `list_messages`) handed `runAppleScript` an explicit second argument `undefined`, and the test's `toHaveBeenLastCalledWith(expect.arrayContaining([...]))` compares argument count, so the extra `undefined` failed it.

### Change (one line, commit `a1636fe0e2`)

```diff
--- a/src/host/connectors/native/mail.ts
+++ b/src/host/connectors/native/mail.ts
@@ -27,7 +27,7 @@ function runMailScript(
   lines: string[],
   options?: { permissionTarget?: string; timeoutMs?: number },
 ): Promise<string> {
-  const next = mailScriptChain.then(() => runAppleScript(lines, options));
+  const next = mailScriptChain.then(() => (options ? runAppleScript(lines, options) : runAppleScript(lines)));
   mailScriptChain = next.then(() => undefined, () => undefined);
   return next;
 }
```

- No behaviour change. `runAppleScript` (`src/host/connectors/native/osascript.ts:40-69`) reads its second parameter only as `options?.permissionTarget` / `options?.timeoutMs`, so an absent argument and an explicit `undefined` pick the same budget: `DEFAULT_TIMEOUT` 15_000 for reads. Write paths still forward their object unchanged: `listAccounts` passes `{ permissionTarget }`; `draftMessage` and `sendMessage` pass `{ permissionTarget, timeoutMs: MAIL_WRITE_APPLESCRIPT_TIMEOUT_MS }`. The 8 `mailWriteTimeoutAndQueue.test.ts` cases below (90 s / 45 s selection, serial chain, continuation after a rejection) stay green.
- `tests/renderer/components/toolDetailsMailAutomationDenial.test.tsx` is not modified: no assertion changed or removed, no `as any`, no `@ts-ignore`.
- Companion 1:1 entry swap in the static gate (judgment call, recorded under 任务书缺什么). `tests/unit/host/permissions/envAssist/noPromptProbes.static.test.ts:78` freezes the delegation line by its exact text, so changing only `mail.ts` turned that gate red (raw output below). The gate's verification command is one of the three the rework note asks for. The frozen entry for the old line was replaced by the new line. It is the same single gateway line inside `runMailScript`, the allowlist keeps the same length, and nothing new is allowed:

```diff
-  "src/host/connectors/native/mail.ts": ["runAppleScript,", "} from './osascript';", "function runMailScript(", "const next = mailScriptChain.then(() => runAppleScript(lines, options));", "return await runMailScript(lines);", …
+  "src/host/connectors/native/mail.ts": ["runAppleScript,", "} from './osascript';", "function runMailScript(", "const next = mailScriptChain.then(() => (options ? runAppleScript(lines, options) : runAppleScript(lines)));", "return await runMailScript(lines);", …
```

Raw red output of `npx vitest run tests/unit/host/permissions/envAssist/noPromptProbes.static.test.ts` with only `mail.ts` changed (before the entry swap):

```text
 ❯ tests/unit/host/permissions/envAssist/noPromptProbes.static.test.ts (2 tests | 1 failed) 6501ms
   × static-contract: diagnosis contains no prompting calls or grant imports 6446ms
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/unit/host/permissions/envAssist/noPromptProbes.static.test.ts > static-contract: diagnosis contains no prompting calls or grant imports
AssertionError: prompting symbols outside the grant boundary: expected [ Array(1) ] to deeply equal []
- Expected
+ Received
- []
+ [
+   "src/host/connectors/native/mail.ts: const next = mailScriptChain.then(() => (options ? runAppleScript(lines, options) : runAppleScript(lines)));",
+ ]
 ❯ tests/unit/host/permissions/envAssist/noPromptProbes.static.test.ts:113:70
 Test Files  1 failed (1)
      Tests  1 failed | 1 passed (2)
```

`git show --stat a1636fe0e2`:

```text
 src/host/connectors/native/mail.ts                                  | 2 +-
 tests/unit/host/permissions/envAssist/noPromptProbes.static.test.ts | 2 +-
 2 files changed, 2 insertions(+), 2 deletions(-)
```

### Merge record (step 1)

- `git fetch origin && git merge origin/mq/fix-env-assist-s3-resume-rest1-rest2-fu1-timeout` printed `Already up to date.`, and `git merge origin/main` printed `Already up to date.`. Local HEAD = remote branch = `ebb85e9144`, which already contained `fbc3bda094`.
- During the session `origin/main` advanced to `c69a3f7d1c` (#4456). The refs are shared with other worktrees that fetch. #4456 touches `bouncedToolCallSeal.ts`, `foregroundWake.ts`, `failureRecovery.ts`, `useTurnProjection.ts` and three new tests, all disjoint from this ticket. After committing the fix I re-ran step 1's `git merge origin/main`: merge commit `73fb1c49e8`, no conflicts. Every result below is on `73fb1c49e8` unless stated otherwise.
- Branch-own diff vs `origin/main` after the merge (`git diff --name-status origin/main..HEAD`):

```text
A	docs/evidence/N-FIX-ENV-ASSIST-S3-RESUME-REST1-REST2-FU1-TIMEOUT.md
M	src/host/connectors/native/mail.ts
M	src/host/connectors/native/osascript.ts
M	src/shared/constants/envAssist.ts
A	tests/unit/connectors/mailWriteTimeoutAndQueue.test.ts
M	tests/unit/host/permissions/envAssist/noPromptProbes.static.test.ts
```

### Command 1 (raw, on `73fb1c49e8`)

`npx vitest run tests/renderer/components/toolDetailsMailAutomationDenial.test.tsx tests/unit/connectors/mailWriteTimeoutAndQueue.test.ts tests/unit/host/permissions/envAssist/noPromptProbes.static.test.ts --reporter=verbose`

```text
 ✓ tests/unit/host/permissions/envAssist/noPromptProbes.static.test.ts > static-contract: diagnosis contains no prompting calls or grant imports 822ms
 ✓ tests/unit/host/permissions/envAssist/noPromptProbes.static.test.ts > static-contract: probes never contain /grant strings and grants never contain /passive strings 209ms
 ✓ tests/unit/connectors/mailWriteTimeoutAndQueue.test.ts > mailConnector write timeout budgets and AppleScript serialization > draft_message timeout selection > uses APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS when passive probe is -1744 (undecided) 5ms
 ✓ tests/unit/connectors/mailWriteTimeoutAndQueue.test.ts > mailConnector write timeout budgets and AppleScript serialization > draft_message timeout selection > uses APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS when passive probe is -600 (not_running) 0ms
 ✓ tests/unit/connectors/mailWriteTimeoutAndQueue.test.ts > mailConnector write timeout budgets and AppleScript serialization > draft_message timeout selection > uses MAIL_WRITE_APPLESCRIPT_TIMEOUT_MS (> 15_000) when passive probe is granted (0) 0ms
 ✓ tests/unit/connectors/mailWriteTimeoutAndQueue.test.ts > mailConnector write timeout budgets and AppleScript serialization > send_message timeout selection > uses APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS when passive probe is -1744 (undecided) 0ms
 ✓ tests/unit/connectors/mailWriteTimeoutAndQueue.test.ts > mailConnector write timeout budgets and AppleScript serialization > send_message timeout selection > uses APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS when passive probe is -600 (not_running) 0ms
 ✓ tests/unit/connectors/mailWriteTimeoutAndQueue.test.ts > mailConnector write timeout budgets and AppleScript serialization > send_message timeout selection > uses MAIL_WRITE_APPLESCRIPT_TIMEOUT_MS (> 15_000) when passive probe is granted (0) 0ms
 ✓ tests/unit/connectors/mailWriteTimeoutAndQueue.test.ts > mailConnector write timeout budgets and AppleScript serialization > serializes concurrent list_messages and draft_message calls without overlapping osascript executions 4ms
 ✓ tests/unit/connectors/mailWriteTimeoutAndQueue.test.ts > mailConnector write timeout budgets and AppleScript serialization > continues executing queued draft_message after an earlier list_messages call rejects, logging sanitized failure metadata 2ms
 ✓ tests/renderer/components/toolDetailsMailAutomationDenial.test.tsx > a Mail read refused by macOS Automation in the real card > folds to the authorization sentence and opens the sanitized original error from the real toggle 480ms
 Test Files  3 passed (3)
      Tests  11 passed (11)
   Duration  26.61s (transform 19.64s, setup 233ms, import 24.97s, tests 1.53s, environment 1.77s)
```

The same command without `--reporter=verbose` on the pre-merge tree (content = `a1636fe0e2`) printed `Test Files  3 passed (3)` / `Tests  11 passed (11)`.

### Command 2 (raw, on `73fb1c49e8`)

`npx vitest run tests/renderer/components tests/unit/connectors`, split into `--shard=1/4` … `--shard=4/4`. Reasons for the split: `vitest.config.ts` sets `maxWorkers: 2`, the machine load average was 18–48 on 8 cores, and foreground commands are capped at 40 minutes. The shards cover the same file set: 1064 test files = 1037 matches under `tests/renderer/components`, minus one `__snapshots__/*.snap`, plus 28 under `tests/unit/connectors`.

```text
-- shard 1/4
 Test Files  266 passed (266)
      Tests  2245 passed (2245)
   Duration  704.40s (transform 117.10s, setup 10.00s, import 535.19s, tests 486.41s, environment 312.65s)
-- shard 2/4
 Test Files  266 passed (266)
      Tests  2293 passed (2293)
   Duration  456.72s (transform 65.91s, setup 7.48s, import 384.99s, tests 292.03s, environment 182.25s)
-- shard 3/4
 Test Files  266 passed (266)
      Tests  2723 passed (2723)
   Duration  610.73s (transform 88.69s, setup 12.71s, import 510.26s, tests 365.44s, environment 265.33s)
-- shard 4/4
 Test Files  266 passed (266)
      Tests  2604 passed (2604)
   Duration  529.33s (transform 115.36s, setup 9.17s, import 481.44s, tests 303.12s, environment 200.93s)
```

Total for command 2: 1064 test files passed, 0 failed; 9865 tests passed, 0 failed, 0 skipped.

Pre-merge note (tree content = `a1636fe0e2`, before `c69a3f7d1c` was merged). Shard 1/4 printed `Test Files  266 passed (266)` / `Tests  2245 passed (2245)`. Shard 2/4 had 2 failures, in files that import no Mail, osascript or `connectors/native` code (`grep` of their imports and `vi.mock` lines is empty):

```text
     × account switch on the channel card keeps the typed limits 1034ms
     × lists recent runs with dates and summaries, marks restored rows, shows the off-state preview 105ms
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/renderer/components/chatInput.scheduleEventConfirm.test.tsx > event draft prefilter + hourly cap (chat create path) > account switch on the channel card keeps the typed limits
AssertionError: expected '' to be 'account-feishu' // Object.is equality
 FAIL  tests/renderer/components/memoryConsolidationSection.test.tsx > MemoryConsolidationSection 最近整理 > lists recent runs with dates and summaries, marks restored rows, shows the off-state preview
TestingLibraryElementError: Unable to find an element by: [data-testid="memory-tidy-preview"]
 Test Files  2 failed | 264 passed (266)
      Tests  2 failed | 2291 passed (2293)
```

Running the two files alone on the same tree: `memoryConsolidationSection` passed, and `chatInput.scheduleEventConfirm` failed again with the same line:

```text
     × account switch on the channel card keeps the typed limits 1134ms
 FAIL  tests/renderer/components/chatInput.scheduleEventConfirm.test.tsx > event draft prefilter + hourly cap (chat create path) > account switch on the channel card keeps the typed limits
AssertionError: expected '' to be 'account-feishu' // Object.is equality
 Test Files  1 failed | 1 passed (2)
      Tests  1 failed | 39 passed (40)
```

So I checked the same file on a pristine temporary detached worktree of `origin/main` `c69a3f7d1c`, which has none of this branch's changes. Its `node_modules` was a symlink to the shared install; the symlink was unlinked with plain `rm` and the worktree removed afterwards. Run 1 and run 2:

```text
     × renders group/budget rows with no "when" row, budget pre-filled 0.5, confirm disabled until account and group are chosen 1478ms
     × account switch on the channel card keeps the typed limits 1071ms
 FAIL  tests/renderer/components/chatInput.scheduleEventConfirm.test.tsx > event draft prefilter + hourly cap (chat create path) > account switch on the channel card keeps the typed limits
AssertionError: expected '' to be 'account-feishu' // Object.is equality
 Test Files  1 failed (1)
      Tests  2 failed | 29 passed (31)
--- run 2
 Test Files  1 passed (1)
      Tests  31 passed (31)
```

Conclusion: this is a timing flake that already exists on `origin/main`. Pristine main run 1 failed with the same `AssertionError` and run 2 was green. This branch does not cause it, and I did not touch it. On the merged tree, shard 2/4 then passed in full (above). Both flaky tests ran green in that shard.

### Command 3 (raw)

```text
$ npx eslint src/host/connectors/native/mail.ts
npx eslint src/host/connectors/native/mail.ts exit=0
$ npx eslint --no-config-lookup --config eslint.config.js src/host/connectors/native/mail.ts tests/unit/host/permissions/envAssist/noPromptProbes.static.test.ts
eslint strict (2 changed files) exit=0
```

### Other local checks (on `73fb1c49e8`)

- `npx vitest run tests/unit/host/permissions/envAssist` (the whole directory of the changed static test): `Test Files  24 passed (24)` / `Tests  174 passed (174)`.
- The Mail-related `runAppleScript` mocks outside the two directories named in the note: `npx vitest run tests/unit/agent/nativeConnectorPreload.test.ts tests/unit/host/agent/envAssist.test.ts tests/unit/host/agent/envAssistSubagent.test.ts tests/unit/tools/modules/connectors/mailHeadlessProof.test.ts` printed `Test Files  4 passed (4)` / `Tests  54 passed (54)`.
- `npm run -s typecheck`, run once: exit 0, no output.
- Ratchets:

```text
[host-chinese-error-ratchet] 扫描 548 个 host 源文件
[host-chinese-error-ratchet] 中文 error 字面量 current=148 baseline=148
[host-chinese-error-ratchet] ✓ 等于基线，通过（未新增）
[attention-budget-ratchet] 扫描 22 个命中文件、113 个 injectSystemMessage/injectAdvisoryTailMessage 调用
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
```

- Hardcoded-value grep checklist: `|| 'deepseek'` 0, `|| 'gen3'` 0, `'300000\|300_000'` 0. `src/host/services/core/repositories/` is not touched by the branch (`git diff origin/main..HEAD` on it is empty). The pre-commit hook printed `✓ 检查通过，无违规` from the model-name check.
- `git diff --check` printed `diff --check OK`. `src/host/connectors/native/mail.ts` is 825 lines (< 1000). No new exports.
- Test count summary for this round: command 2 gave 9865 passed / 0 failed / 0 skipped (1064 files); envAssist directory 174 passed / 0 failed; other Mail mocks 54 passed / 0 failed; command 1 11 passed / 0 failed. Repo-wide vitest was not run on this machine: per the build-environment rules it runs in GitHub CI via `mq-gate.sh --check`.

证据档位：hermetic-protocol + static-contract（本轮）。No real-runtime evidence for this round, and here is why none is needed. The edit changes only the argument count of the read-path call into `runAppleScript`. Since `runAppleScript` reads that parameter only through optional chaining, the spawned `osascript` arguments, timeout and failure log are identical for reads and unchanged for writes. The hermetic tests above enter through the production resolver / `mailConnector.execute`. Real-device evidence for the timeout fix itself remains in ①–⑬; the post-merge packaged-app re-run is the dispatcher's check.

### Queue self-check gate and pre-review (raw)

`zsh ~/work/fleet-console/mini/bin/mq-gate.sh --check N-FIX-ENV-ASSIST-S3-RESUME-REST1-REST2-FU1-TIMEOUT` ran twice on `af68123e2c` (18:23 and 18:27). Both exited 0 with identical lines:

```text
ℹ CI 预检：名额满（同时最多 2 个），这次不跑；交付后 CI 照常跑
✓ tsc-tests
✓ knip-prod
✓ chinese-error
✓ attention
✓ eslint-changed
✓ sdk-hash
✓ event-schema
✓ request-replay
✓ snapshot-replay
✓ snapshot-sync
✓ tool-output-schemas
✓ ptc-determinism
✓ ptc-transport-name
✓ context-overhead
✓ esm-cjs
✓ visual-baselines
✓ repo-structure
✓ messages-ddl
✓ prompt-gate（无需新鲜证据）
✓ vitest
ahead=11 dirs=tests/unit/connectors tests/unit/host/permissions/envAssist
```

The GitHub Swarm CI pre-check did not run in either attempt (both concurrent slots were taken). The ℹ line is not a red. The PR CI, including the renderer shard that was red, runs after delivery. Locally, all of `tests/renderer/components` + `tests/unit/connectors` (the whole set that contains the CI-red test) is green on `73fb1c49e8` (command 2 above). `mq-prereview.sh` printed `ℹ 预审次数已用完（每张单 2 次），直接交付。` (both pre-reviews were used in earlier rounds).

## 同类位置

Pattern: a wrapper forwards an optional `options` parameter to `runAppleScript` even when the caller passed none, which creates an explicit trailing `undefined` argument. I also checked tests that pin `runAppleScript` arity.

- `grep -rn "runAppleScript(" src/host --include="*.ts"` finds 11 call sites, 1 declaration excluded:
  - `src/host/connectors/native/mail.ts:30` (`runMailScript`, the single gateway for all 7 Mail operations): **covered** by this fix (`a1636fe0e2`).
  - `src/host/connectors/native/photos.ts:80,111,167,242` and `src/host/connectors/native/reminders.ts:172,278,307,379,449,475`: **not the same pattern**. Each passes either one argument or a literal options object (`reminders.ts:172-181` `{ permissionTarget: AUTOMATION_BUNDLE_IDS.reminders }`), never a forwarded optional that can be `undefined`.
- `grep -rn "options?: {[^}]*\(permissionTarget\|timeoutMs\)" src/host --include="*.ts"` finds `osascript.ts:42`, the callee itself, and `mail.ts:28`, the one wrapper, which this fix covers. No other wrapper exists.
- `grep -rln "runAppleScript" tests/` finds 18 files. `grep -rn "CalledWith(\|LastCalledWith(\|NthCalledWith("` over them finds only one arity-sensitive assertion on a `runAppleScript` mock: `tests/renderer/components/toolDetailsMailAutomationDenial.test.tsx:90`, now green. The other Mail-related mocks (`nativeConnectorPreload`, `envAssist`, `envAssistSubagent`, `mailHeadlessProof`) read `mock.calls[i][0]` or count calls, and they are green (54/54). `tests/integration/connectors/nativeConnectorLocalizedTargets.test.ts` has no Mail references (0 matches for `mail`), so it is not affected.

## 截图自查

This round changes no renderer code, styles or user-visible copy (`git diff origin/main..HEAD -- src/renderer/` is empty). zh/en screenshots therefore do not apply: there is no visual state to capture. The user-visible Mail authorization card text is asserted by the unmodified `toolDetailsMailAutomationDenial.test.tsx` (zh copy, folded and expanded states), which is green above.

## 任务书缺什么、我假设了什么

- The rework note says to change only the one `mail.ts` line, but one of the three commands it asks for (`noPromptProbes.static.test.ts`) freezes that exact line's text. With only `mail.ts` changed, that gate went red (raw output in ⑲). I assumed the intent was "no behaviour change and no change to other assertions", so I replaced the frozen entry 1:1 with the new line text. The allowlist keeps the same length, and the gate still trips on any added Mail AppleScript line.
- The note ends with "commit、push 到原分支". The build-environment rules say commit only, no push, and that `mq-gate.sh --check` sends the commits to GitHub CI. I followed the build-environment rules and did not push manually.
- The note says every test that mocks `runAppleScript` is in `tests/renderer/components` or `tests/unit/connectors`. `grep` found 4 more Mail-related ones (`tests/unit/agent/nativeConnectorPreload.test.ts`, `tests/unit/host/agent/envAssist.test.ts`, `tests/unit/host/agent/envAssistSubagent.test.ts`, `tests/unit/tools/modules/connectors/mailHeadlessProof.test.ts`). I ran them in addition: 54/54 green.
- `origin/main` moved during the session (`c69a3f7d1c`, #4456). I read step 1's `git merge origin/main` as "be up to date with main", re-ran it after committing the fix (`73fb1c49e8`, no conflicts), and verified everything on the merged tree.
- Command 2 (`tests/renderer/components tests/unit/connectors`) ran as 4 `--shard` segments over the same file set, because of the 40-minute foreground cap with `maxWorkers: 2` on a loaded machine.
- `chatInput.scheduleEventConfirm.test.tsx` flakes on pristine `origin/main` itself (evidence in ⑲). I recorded it as pre-existing and did not touch it, because it is outside this ticket's scope.

## 验收自查

- [x] ① WARM run：① 原文保留，审批前后完整时间线见 ⑩
- [x] ② COLD run (x2)：② 原文保留
- [x] ③ Cold-start measurement：③ 原文保留
- [x] ④ Root-cause finding：④ 原文保留，已授权热启动卡顿根因见 ⑬
- [x] ⑤ Fix: diff summary：⑯（envAssist.ts / osascript.ts / mail.ts 7 处调用点 + 计数），本轮 runMailScript 单行修正与最新计数见 ⑲（命令 1：11/11；命令 2：9865 passed / 0 failed，1064 文件）
- [x] ⑥ Reverse mutation：⑰ 三次反向变异红行与恢复后绿；本轮单行修正的前红后绿（ebb85e9144 上 1 failed → 73fb1c49e8 上 11/11）见 ⑲
- [x] ⑦ UI naming defects：⑦ 原文保留，⑫ 复核
- [x] ⑧ Expected gain：⑪⑬ 已授权热启动 16–27 秒、②③ 冷启动均在 45 秒 / 90 秒预算内（⑯ 已落地，⑲ 未改变预算行为）；装包后真机复跑由派单方合并后做
- [x] ⑨ Slot 1 commit re-check：⑨ 原文保留
- [x] ⑩ Fresh-grant warm re-arm check：⑩ 原文保留
- [x] ⑪ Existing-grant warm runs (x2)：⑪ 原文保留
- [x] ⑫ Mail window state during hang：⑫ 原文保留
- [x] ⑬ Root-cause paragraph：⑬ 原文保留
- [x] ⑭ Repair proposal：⑭ 原文保留，按总控决定在 ⑯–⑱ 实施
- [x] ⑮ Closeout & drafts list：⑮ 原文保留；本轮未跑真机 Neo 会话、未发邮件、未删 NEO-TIMEOUT-REPRO 草稿
- [x] ⑯ Diff summary & test counts：⑯ 原文保留
- [x] ⑰ Three reverse mutations：⑰ 原文保留
- [x] ⑱ Judgment record：⑱ 原文保留
- [x] ⑲ CI 真红返修（PR#4455 shard 4/4）：⑲（红行原文、原因一句、改动一行 + 静态门 1:1 条目替换、三条命令通过输出、合 main 记录、既有 flaky 判定）
