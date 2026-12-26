# N-IM-SEND-TIMEOUT-DUP-FIX

Round 2, run on the mini worker. Code under test is `08538cca51`. Baseline `origin/main` fetched at the start of this round is `397d6468ec`; the branch still forks from `b981235e38` and `git merge-tree` reports no conflict with the baseline. The round 1 record is kept at the end.

This round re-ran the acceptance checks and found three defects in the round 1 code, all fixed here:

1. The timeline did not tell the user the outcome was uncertain. The Chinese UI printed the English model guidance, and the outer timeout said 「稍后重试，或检查网络 / 代理。」 (retry later).
2. Removing the `uuid` from the card `im.message.create` call left all 520 channel tests green, so nothing guarded it.
3. Only timeouts counted as uncertain. A dropped connection or a gateway 502 could still put two messages in the group (found by the pre-review, see Rework r3).

## 验收条件对照

| 条款 | 结果 | 证据 |
|---|---|---|
| 验收① stable `uuid` on `im.message.reply` / `im.message.create` | 通过 | `feishuChannel.ts:240`, `:289`, `:547` via `feishuSend.ts`; tests in 验收①; mutations M1 and M2 |
| 验收② uncertain outcome to model and user | 通过 | `timeouts.ts:586`, `replyToEvent.ts:45-63`, renderer copy; tests and screenshots in 验收②; mutations M3 and M4 |
| 验收③ stub: response lost but delivered | 通过 | `feishuThreadReply.test.ts`, five ways to lose the response, one delivered message and `CHANNEL_SEND_OUTCOME_UNKNOWN` each time |
| 验收④ reverse mutation | 通过 | Five mutations red, restored files byte-identical, 61 of 61 green |
| 验收⑤ expected gain | 通过（测试桩范围） | Timeouts and dropped connections both covered, mutation M5. Checked against a stubbed Feishu endpoint, not a live group |

## 验收①

> `im.message.reply` and `im.message.create` in `feishuChannel.ts` pass a stable `uuid` idempotency key per logical send so timeout retries reuse the same key and prevent duplicate group messages.

> 台账原文：feishuChannel.ts:239/291 调用 im.message.reply/create 时传入稳定的 uuid 幂等键，避免同一次发送在超时重试时重复投递两条消息

`sendFeishuMessageWithRetry` creates one 36-character UUID per logical send (Feishu allows 50) and retries once with the same UUID when the response is lost. All three send calls in the file go through it: thread reply (line 240), text create (line 289), card create (line 547). A second send with identical text gets a new UUID.

```text
 ✓ deduplicates a timed-out group reply and gives the next send a fresh uuid
 ✓ deduplicates a timed-out group create and gives the next send a fresh uuid
 ✓ deduplicates a timed-out card and reports it as uncertain when the retry times out too
```

The card test is new in this round.

## 验收②

> Outer timeout on `reply_to_event` (via `src/shared/constants/timeouts.ts` and `replyToEvent.ts`) reports uncertain-outcome semantics to the model and user instead of a flat failure message that induces duplicate sends.

> 台账原文：reply_to_event 触发外层超时（timeouts.ts:513/554）时按「结果不确定」语义回报模型与用户，不写「发送失败」误导重复发送

Model side. The outer watchdog returns `outcomeUnknown: true` with "outcome unknown — the tool may have completed its side effect, verify before retrying". The handler returns `CHANNEL_SEND_OUTCOME_UNKNOWN` with "The reply may already have been sent. Check the conversation before retrying. Do not blindly resend." A definite platform rejection still returns `CHANNEL_SEND_FAILED`.

User side, before this round (output of the real presentation functions on the round 1 code):

```text
zh handler folded= Delivery outcome uncertain for Test group. The reply may already have been sent. Check the conversation before retrying. Do not blindly resend. | detail= null
zh watchdog folded= 稍后重试，或检查网络 / 代理。 | detail= {"summary":"请求超时","detail":"稍后重试，或检查网络 / 代理。","kind":"timeout","action":"retry"}
```

User side now. The renderer reads `metadata.outcomeUnknown` and shows localized copy for both paths: 「回复结果待确认」 with 「没等到结果，这一步可能已经完成。请先核实，再决定要不要重试。」, and "Reply not confirmed" with "No result came back, and this step may already have gone through. Check before trying again." `toolOutcomeUnknownCopy.test.tsx` feeds results from the real handler and the real watchdog into the real tool header and detail card in both languages.

Web build, isolated instances with seeded tool results, assertions printed before each screenshot was saved:

```text
zh folded: row "回复结果待确认" x2, reason x2, definite failure "处理回复未成功" x1, leaked=[]
zh group-open: row "回复结果待确认" x4, reason x5, definite failure "处理回复未成功" x1, leaked=[]
zh details: row "回复结果待确认" x4, reason x6, definite failure "处理回复未成功" x1, leaked=[]
en folded: row "Reply not confirmed" x2, reason x2, definite failure "Could not process the reply" x1, leaked=[]
en group-open: row "Reply not confirmed" x4, reason x5, definite failure "Could not process the reply" x1, leaked=[]
en details: row "Reply not confirmed" x4, reason x6, definite failure "Could not process the reply" x1, leaked=[]
```

`leaked` lists any of the model guidance, the raw timeout text or the "retry later" copy found on the page. The one definite failure is the seeded platform rejection, which must keep its failure wording.

## 验收③

> Unit test stub simulates a timed-out Feishu send that succeeded remotely: retry results in exactly one message delivered and an uncertain-outcome response.

> 台账原文：用测试桩模拟飞书发送超时但远端已送达，重试后群里只有一条且回复写明结果不确定；补单测与反向变异红行

The SDK stub records the delivery by `uuid` and then throws a timeout, `ECONNRESET`, `socket hang up`, `EPIPE` or a gateway 502. The test enters through `replyToEventModule` and the real `ChannelManager`. With both responses lost, `im.message.create` is called twice, one message is delivered, and the tool result is `CHANNEL_SEND_OUTCOME_UNKNOWN` with "Delivery outcome uncertain for Test group … Do not blindly resend". A thread reply in the same state does not fall back to the group timeline.

```text
 ✓ reports uncertain delivery to reply_to_event when both responses are lost to a timeout after one remote delivery
 ✓ reports uncertain delivery to reply_to_event when both responses are lost to a connection reset after one remote delivery
 ✓ does not fall back to the group timeline after a thread reply loses both responses to a timeout
 ✓ does not fall back to the group timeline after a thread reply loses both responses to a connection reset
```

## 验收④

> Reverse mutation: strip the `uuid` parameter or uncertain-timeout classification on a backed-up copy, run vitest to paste raw red lines, restore from backup, and rerun to green.

Both named mutations were run (M1 and M2 for `uuid`, M3 for the classification), plus M4 for the user-facing copy and M5 for dropped connections. Raw lines are in the next section.

```text
AssertionError: expected 2 to be 1 // Object.is equality
AssertionError: expected { timedOut: true, …(3) } to match object { Object (timedOut, outcomeUnknown) }
vitest exit=1
```

## 验收⑤

> Expected gain: Network jitter or send timeouts on Feishu no longer duplicate group messages or mislead the model into resending.

> 台账原文：Expected gain: 飞书发送遇网络抖动或超时不再重复刷屏，也不误导模型二次重发

The retry inside one send cannot add a second message, because Feishu deduplicates on `uuid`. This covers timeouts and dropped connections. When the outcome stays unknown, the model is told to check first and the user sees the same advice instead of "retry later". The result rests on the stubbed endpoint in 验收③.

## 反向变异

Four files under test: `feishuThreadReply`, `replyToEvent`, `toolExecutionTimeouts`, `toolOutcomeUnknownCopy`. Each source file was backed up, mutated on its own, tested, and copied back.

M1, `uuid` removed from the thread reply and the text create:

```text
 FAIL  tests/unit/channels/feishuThreadReply.test.ts > Feishu thread-aware outbound routing > deduplicates a timed-out group reply and gives the next send a fresh uuid
 FAIL  tests/unit/channels/feishuThreadReply.test.ts > Feishu thread-aware outbound routing > deduplicates a timed-out group create and gives the next send a fresh uuid
AssertionError: expected { success: true, …(1) } to deeply equal { success: true, …(1) }
-   "messageId": "om_delivered_1",
+   "messageId": "om_delivered_2",
 FAIL  tests/unit/channels/feishuThreadReply.test.ts > Feishu thread-aware outbound routing > reports uncertain delivery to reply_to_event when both responses are lost to a timeout after one remote delivery
AssertionError: expected 2 to be 1 // Object.is equality
 Test Files  1 failed | 3 passed (4)
      Tests  26 failed | 35 passed (61)
vitest exit=1
```

M2, `uuid` removed from the card create only:

```text
 FAIL  tests/unit/channels/feishuThreadReply.test.ts > Feishu thread-aware outbound routing > deduplicates a timed-out card and reports it as uncertain when the retry times out too
AssertionError: expected { success: true, …(1) } to deeply equal { success: true, …(1) }
-   "messageId": "om_delivered_1",
+   "messageId": "om_delivered_2",
 Test Files  1 failed | 3 passed (4)
      Tests  1 failed | 60 passed (61)
vitest exit=1
```

M3, `reply_to_event` removed from the uncertain-timeout list:

```text
 FAIL  tests/unit/agent/toolExecutionTimeouts.test.ts > unified tool execution timeout policy > reports an inactive reply_to_event as uncertain and advises verification
AssertionError: expected { timedOut: true, …(3) } to match object { Object (timedOut, outcomeUnknown) }
-   "outcomeUnknown": true,
+   "outcomeUnknown": false,
 FAIL  tests/renderer/components/toolOutcomeUnknownCopy.test.tsx > uncertain reply_to_event copy > watchdog timeout in the zh UI asks to check first instead of reporting a failure
AssertionError: expected '已中断 · 稍后重试，或检查网络 / 代理。处理回复未成功' to contain '回复结果待确认'
 Test Files  2 failed | 2 passed (4)
      Tests  3 failed | 58 passed (61)
vitest exit=1
```

M4, the localized uncertain copy removed from `toolExecutionPresentation.ts`:

```text
 FAIL  tests/renderer/components/toolOutcomeUnknownCopy.test.tsx > uncertain reply_to_event copy > watchdog timeout in the zh UI asks to check first instead of reporting a failure
AssertionError: expected '参数{  "text": "周报已收到"}复制错误请求超时稍后重试，或检查…' to contain '没等到结果，这一步可能已经完成。请先核实，再决定要不要重试。'
 Test Files  1 failed | 3 passed (4)
      Tests  4 failed | 57 passed (61)
vitest exit=1
```

M5, dropped connections and 502 removed from `channelDeliveryUncertain.ts`:

```text
 FAIL  tests/unit/channels/feishuThreadReply.test.ts > Feishu thread-aware outbound routing > reports uncertain delivery to reply_to_event when both responses are lost to a gateway 502 after one remote delivery
AssertionError: expected "vi.fn()" to be called 2 times, but got 1 times
 FAIL  tests/unit/channels/feishuThreadReply.test.ts > Feishu thread-aware outbound routing > does not fall back to the group timeline after a thread reply loses both responses to a gateway 502
AssertionError: expected { success: true, …(1) } to match object { Object (success, outcomeUnknown) }
 Test Files  1 failed | 3 passed (4)
      Tests  8 failed | 53 passed (61)
vitest exit=1
```

Restored from backup, `cmp` reports all four source files identical, then rerun:

```text
 Test Files  4 passed (4)
      Tests  61 passed (61)
vitest exit=0
```

Full logs: `~/work/out/N-IM-SEND-TIMEOUT-DUP-FIX/m1-uuid-text.txt`, `m2-uuid-card.txt`, `m3-timeout-class.txt`, `m4-ui-copy.txt`, `m5-dropped-connection.txt` and `restored.txt` in the same directory.

## Local checks

```text
npm run typecheck (on 011362eeee)                             exit 0
targeted Vitest, 5 files                                      Tests  74 passed (74)
mq-focus.py tests/unit/channels plus the changed tests        Tests  558 passed (558)
renderer tests that touch the changed modules, 138 files      Tests  2177 passed (2177)
npx eslint <15 changed TypeScript files>                      0 errors, 2 warnings
[host-chinese-error-ratchet] ✓ 等于基线，通过（未新增）
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
[check-copy] ✓ 文案门通过
git diff --check                                              exit 0
```

Both lint warnings are non-null assertions in `feishuChannel.ts` that are already on `origin/main`. `feishuChannel.ts` is 1135 lines (was 1137) and `timeouts.ts` is 960. The local typecheck ran once, before the r3 change; CI typechecks the final commit. The 138 renderer files ran before r3, which changed no renderer code. The full Vitest suite and `gates:fast` were not run on this machine; GitHub CI covers them.

## Rework r3 (2026-12-26)

The pre-review on `0aab20b5de` reported one gap: `ECONNRESET`, `EPIPE`, `socket hang up` and HTTP 502 were treated as definite failures. Feishu may already have accepted the message at that point, and a thread reply then fell back to the group with a new `uuid`.

Tests were written first and run on the old code:

```text
 FAIL  tests/unit/channels/feishuThreadReply.test.ts > Feishu thread-aware outbound routing > reports uncertain delivery to reply_to_event when both responses are lost to a gateway 502 after one remote delivery
AssertionError: expected "vi.fn()" to be called 2 times, but got 1 times
 FAIL  tests/unit/channels/feishuThreadReply.test.ts > Feishu thread-aware outbound routing > does not fall back to the group timeline after a thread reply loses both responses to a gateway 502
AssertionError: expected { success: true, …(1) } to match object { Object (success, outcomeUnknown) }
 Test Files  1 failed (1)
      Tests  8 failed | 27 passed (35)
```

`channelSendTimeout.ts` became `channelDeliveryUncertain.ts` and now covers those errors, so they follow the timeout path: one retry with the same `uuid`, no thread-to-group fallback, `outcomeUnknown` to model and UI. After the change all 35 tests in that file pass.

Adjacent cases that stay definite failures, each tested through `reply_to_event` and through the thread fallback: `ECONNREFUSED`, `ENOTFOUND` and a platform business code.

Lane note: this ticket sits in the connector lane but also touches the shared timeout list, the shared send-result type and the renderer. 验收② names `timeouts.ts` and asks for the uncertain outcome to reach the user, which happens only in the renderer. The 138 renderer test files above are the regression cover for that part.

## Screenshot self-check

No screenshot shows English in the zh UI or Chinese in the en UI. The model name `NeoHorse 1.5 Flash` and the folder name `workspace` are proper names. No tool names, absolute paths or raw markdown are visible.

- `~/work/out/N-IM-SEND-TIMEOUT-DUP-FIX/shots/zh-01-folded.png`: 两种超时显示「回复结果待确认」，平台拒绝显示「处理回复未成功」。
- `~/work/out/N-IM-SEND-TIMEOUT-DUP-FIX/shots/zh-02-group-open.png`: 展开步骤组后，两条仍是同一句提示。
- `~/work/out/N-IM-SEND-TIMEOUT-DUP-FIX/shots/zh-03-details.png`: 展开详情，没有原始英文报错。
- `~/work/out/N-IM-SEND-TIMEOUT-DUP-FIX/shots/en-01-folded.png`: both timeouts show "Reply not confirmed"; the rejection shows "Could not process the reply".
- `~/work/out/N-IM-SEND-TIMEOUT-DUP-FIX/shots/en-02-group-open.png`: same copy with the step group open.
- `~/work/out/N-IM-SEND-TIMEOUT-DUP-FIX/shots/en-03-details.png`: expanded details, no raw error text.

The success state is unaffected: the new copy applies only to failed results with `outcomeUnknown`.

UI naming defects: the expanded card repeats the same sentence in the row and in the detail box. The card already did this for other failures, so it was left alone.

## Siblings

Searches: `git grep` for `message.(create|reply|patch)(`, `sendMessage(`, `outcomeUnknown`, `CHANNEL_SEND_FAILED` and `userMessage` under `src`.

- Other tools on the uncertain-timeout list (`mail_send`, `github_pr`, calendar and reminders writes, file writes): the reason line is covered, because `humanizeToolError` and `resolveModelFacingErrorCopy` key on `metadata.outcomeUnknown`. Their step titles still use each tool's own "failed" wording. Not covered: this ticket names only `reply_to_event`.
- `feishuReportCallback.ts:81` calls `im.message.create` without `uuid`. Not covered: the brief excludes the file. It does not retry and returns `ambiguous` on timeout.
- `cronResultDelivery.ts:562` sends through `ChannelManager`, so its Feishu sends get the `uuid`. Its note still starts with "channel rejected the message:" when the outcome is unknown. Not covered: the brief excludes `src/host/cron/`.
- `approvalFeishuRelay.ts` sends cards through `sendCard`, so it gets the `uuid` without edits to that file.
- `telegramChannel.ts:355-380` falls back from Markdown to plain text on any error, so a Telegram send whose response is lost after delivery is sent again. The library also reports timeouts as "Network request for 'sendMessage' failed!", which `reply_to_event` still reads as a definite failure. Found by reading the code, not reproduced. Not covered: this ticket is limited to Feishu, and it deserves its own ticket.
- `SessionInspector/turnRow.tsx` renders dispatch rows without result metadata, so the diagnostics panel can still show the generic timeout text. Not covered: the trace row does not carry the flag.
- `message.patch` calls in `feishuChannel.ts` edit an existing message and cannot create a duplicate.

## Acceptance self-check

- [x] 验收① `im.message.reply` and `im.message.create` pass a stable `uuid`: section 验收①, mutations M1 and M2
- [x] 验收② Outer timeout on `reply_to_event` reports uncertain outcome to model and user: section 验收②, mutations M3 and M4, six screenshots
- [x] 验收③ Unit test stub simulates a timed-out send that succeeded remotely: section 验收③ and Rework r3
- [x] 验收④ Reverse mutation: section 反向变异
- [x] 验收⑤ Expected gain: section 验收⑤ and mutation M5, within the stubbed endpoint

## 任务书缺什么、我假设了什么

- 任务书没说「回报用户」指哪个界面：我按聊天里的步骤行和展开卡处理，并补了中英文文案。
- 任务书没说 `im.message.create` 是否含卡片发送：我按包含处理，补了测试。
- 任务书没说同一次发送重试几次：沿用上一轮的一次重试。
- 任务书只写了超时，没列断连类错误：按验收⑤的「网络抖动」一并处理。
- 任务书没要求真实飞书群验证：只用测试桩，没有往真实群里发消息。

证据档位：static-contract + hermetic-protocol + fault-injection

## Round 1 record (Codex Cloud, code `651cbaf8f4`)

The UI statements in this record are superseded by round 2.

Baseline `origin/main` fetched at start was `b981235e38af72d19d49979ce1bca08815a0c57d`.

> ① `im.message.reply` and `im.message.create` in `feishuChannel.ts` pass a stable `uuid` idempotency key per logical send so timeout retries reuse the same key and prevent duplicate group messages.

Each Feishu request gets a fresh 36-character UUID. One timeout retry stays on the same endpoint and reuses that UUID. Identical text in a separate send gets a fresh UUID. A thread reply with uncertain delivery does not fall back to sending on the group timeline. The existing fallback for definite reply failures still applies.

> ② Outer timeout on `reply_to_event` (via `src/shared/constants/timeouts.ts` and `replyToEvent.ts`) reports uncertain-outcome semantics to the model and user instead of a flat failure message that induces duplicate sends.

The watchdog sets `outcomeUnknown: true` and tells the model to verify before retrying. The handler returns `CHANNEL_SEND_OUTCOME_UNKNOWN` with the same uncertainty in its model-facing and user-facing messages. It asks the recipient to check the conversation before retrying.

> ③ Unit test stub simulates a timed-out Feishu send that succeeded remotely: retry results in exactly one message delivered and an uncertain-outcome response.

The Feishu SDK stub records delivery before throwing `ETIMEDOUT`. For both endpoints, a retry with the same UUID returns the original message ID. When both responses time out, the stub still records one delivery and the real `reply_to_event` handler reports uncertainty. The watchdog test uses a fake clock.

> ④ Reverse mutation: strip the `uuid` parameter or uncertain-timeout classification on a backed-up copy, run vitest to paste raw red lines, restore from backup, and rerun to green.

Backed up both source files, removed all three UUID payload fields and the timeout classification entry, then ran the five focused tests. Vitest exited 1. Restored both files byte-for-byte and reran the targeted suite.

```text
 FAIL  tests/unit/channels/feishuThreadReply.test.ts > Feishu thread-aware outbound routing > deduplicates a timed-out group reply and gives the next send a fresh uuid
 FAIL  tests/unit/channels/feishuThreadReply.test.ts > Feishu thread-aware outbound routing > deduplicates a timed-out group create and gives the next send a fresh uuid
AssertionError: expected { success: true, …(1) } to deeply equal { success: true, …(1) }
-   "messageId": "om_delivered_1",
+   "messageId": "om_delivered_2",
 FAIL  tests/unit/channels/feishuThreadReply.test.ts > Feishu thread-aware outbound routing > reports uncertain delivery to reply_to_event when both responses time out after one remote delivery
AssertionError: expected 2 to be 1 // Object.is equality
 FAIL  tests/unit/channels/feishuThreadReply.test.ts > Feishu thread-aware outbound routing > does not fall back to the group timeline after a thread reply times out twice
AssertionError: expected 2 to be 1 // Object.is equality
 FAIL  tests/unit/agent/toolExecutionTimeouts.test.ts > unified tool execution timeout policy > reports an inactive reply_to_event as uncertain and advises verification
AssertionError: expected { timedOut: true, …(3) } to match object { Object (timedOut, outcomeUnknown) }
-   "outcomeUnknown": true,
+   "outcomeUnknown": false,
 Test Files  2 failed (2)
      Tests  5 failed | 30 skipped (35)
```

> ⑤ Expected gain: Network jitter or send timeouts on Feishu no longer duplicate group messages or mislead the model into resending.

The guarantee applies to the retry within a logical send. A new tool invocation starts a new send. The uncertainty message directs the model to check delivery before starting one. The tests use a stubbed Feishu endpoint.

**Cloud checks**

- `npm run typecheck` exited 0 (no diagnostics).
- `npx vitest run --maxWorkers=2 tests/unit/channels/feishuThreadReply.test.ts tests/unit/tools/replyToEvent.test.ts tests/unit/agent/toolExecutionTimeouts.test.ts tests/unit/channels/outboundAllowlist.test.ts` exited 0 before and after the reverse mutation.
- `npx eslint <all nine changed TypeScript files>` exited 0 (no diagnostics).
- `node scripts/host-chinese-error-ratchet.mjs && node scripts/attention-budget-ratchet.mjs` exited 0. The copy check also exited 0.
- `git diff --check` passed. `feishuChannel.ts` went from 1137 to 1135 lines. `timeouts.ts` is 960 lines.
- Playwright is inapplicable to these host and shared timeout changes.

```text
 Test Files  4 passed (4)
      Tests  58 passed (58)
   Duration  17.05s (import 51%, transform 45%, tests 3%, setup 1%)
[host-chinese-error-ratchet] ✓ 等于基线，通过（未新增）
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
[check-copy] ✓ 文案门通过
```

`npm run gates:fast` exited 1 at the input gate on the code commit.

```text
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=e9c6e744-d57d-4176-b55e-5e4509fe3e25
```

The Cloud checkout lacks the `code-agent-private-archive/eval` answer directory that `resolveAnswerSideRoot` looks for, with no resolved `NEO_EVAL_ANSWERS_DIR` override. The receipt reports the downstream provider symmetry, private answers, source typecheck, shell lint, direct app execution, commit checks, selected Vitest, package typechecks, tests typecheck, shared-host boundary, and user-visible leak steps as `not-run`. The targeted checks above ran separately.

The first `npm ci` hit `EAI_AGAIN api.nuget.org` in the ONNX dependency installer. The repository's Cloud bootstrap completed using `npm ci --ignore-scripts --replace-registry-host=always` for the root and `vercel-api`, then `npm run rebuild-native:system`.

证据档位：static-contract + hermetic-protocol + fault-injection
