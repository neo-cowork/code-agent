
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
