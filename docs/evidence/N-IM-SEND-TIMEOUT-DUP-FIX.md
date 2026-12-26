# N-IM-SEND-TIMEOUT-DUP-FIX

Round 2, run on the mini worker. Code under test is `08538cca51`. Baseline `origin/main` fetched at the start of this round is `397d6468ec`; the branch still forks from `b981235e38` and `git merge-tree` reports no conflict with the baseline. The round 1 record is kept at the end.

Rework r4 added real runs against the Feishu test group with the dogfood model. Product code did not change in r4. See 验收⑤, 真实运行 and Rework r4.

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
| 验收⑤ expected gain | 通过 | Three clean real runs in the test group: one `reply_to_event` call and one bot reply each, no resend by the model. Dropped connections covered by mutation M5 |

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

The retry inside one send cannot add a second message, because Feishu deduplicates on `uuid`. This covers timeouts and dropped connections. When the outcome stays unknown, the model is told to check first and the user sees the same advice instead of "retry later". The stub in 验收③ shows this for five kinds of lost response.

The real runs confirm it on the user path. In each of three clean runs both requests reached Feishu with the same `uuid`, Feishu returned the same `message_id` twice, and the group shows one bot reply. The model received `CHANNEL_SEND_OUTCOME_UNKNOWN`, called `reply_to_event` once, and told the user it had not resent or asked them to look in the group first.

```text
run1 result: tool_calls ['reply_to_event'], bot replies 1
run2 result: tool_calls ['reply_to_event'], bot replies 1
run3 result: tool_calls ['reply_to_event', 'ToolSearch', 'ToolSearch', 'ToolSearch'], bot replies 1
```

Raw calls, results, run records and group messages are in 真实运行.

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

## 真实运行

Isolated web build of `0a9060eaed`, model `xiaomi/neohorse-1.5-flash-preview` from `~/.ship/grab/realrun-dev-model`, Feishu test app over a long connection, test group only. The automation was created with `/schedule` in the chat box, switched to 自动执行 in the automation panel, and each reply was approved with the 批准 button. The user messages were sent with `lark-cli im +messages-send --as user`.

Fault, in this build only: `feishuSend.ts` awaits the real request, logs what Feishu returned, then throws `ETIMEDOUT` on both attempts.

Output of the collection script. Chat ids, user ids and the member name are masked.

```text
=== run1
server-1.log
[R4-FAULT] attempt=1 uuid=c0af626d-cdb8-42b8-96d3-db6030b422fd feishu_code=0 message_id=om_x100b7c344c25b8a0b20335ee724396f response dropped as ETIMEDOUT
[R4-FAULT] attempt=2 uuid=c0af626d-cdb8-42b8-96d3-db6030b422fd feishu_code=0 message_id=om_x100b7c344c25b8a0b20335ee724396f response dropped as ETIMEDOUT
messages.tool_calls, in order: ['reply_to_event']
{"id": "call_a5ae6b2829e241a1bc3902b2", "name": "reply_to_event", "arguments": {"event_id": "om_x100b7c344e2308b0b20904b6e2bd17b", "text": "周报已收到，谢谢"}}
messages.tool_results {"toolCallId": "call_a5ae6b2829e241a1bc3902b2", "success": false, "error": "Delivery outcome uncertain for Neo 测试群（mini 真机验收）. The reply may already have been sent. Check the conversation before retrying. Do not blindly resend.", "metadata": {"code": "CHANNEL_SEND_OUTCOME_UNKNOWN", "outcomeUnknown": true, "executionStarted": true, "userApproved": true}}
final text: 群里有人发了周报，我已按要求提交「周报已收到，谢谢」这条回复，但系统返回的送达状态未确认（可能已发出）。为避免群里出现重复回复，我没有重发。
cron_executions {"id": "2dd326ff-47dd-447b-93de-cf4855b5013e", "session_id": "session_1798307866694_218abbff", "status": "completed", "duration": 37728, "error": null, "retry_attempt": 0, "trigger_json": "{\"kind\":\"event\",\"source\":\"channel\",\"accountId\":\"2d4e20b0-b68c-4359-a0e5-9507019ad8a4\",\"eventCount\":1,\"droppedCount\":0,\"eventIds\":[\"om_x100b7c344e2308b0b20904b6e2bd17b\"],\"listen\":true,\"replyTargets\":[{\"eventId\":\"om_x100b7c344e2308b0b20904b6e2bd17b\",\"chatId\":\"oc_***\"}]}"}
group messages since 2026-12-26T17:57:34Z
  2026-12-26 09:57 user om_x100b7c344e2308b0b20904b6e2bd17b 【周报】第 52 周进展：1. 登录页改版已上线；2. 修复了 3 个支付回调问题；3. 下周开始做数据看板。
  2026-12-26 09:58 app om_x100b7c344c25b8a0b20335ee724396f 周报已收到，谢谢
=== run2
server-1.log
[R4-FAULT] attempt=1 uuid=d85cd03d-d173-4383-ae7e-662dd68bd9e5 feishu_code=0 message_id=om_x100b7c34491a44a0b3622172c881525 response dropped as ETIMEDOUT
[R4-FAULT] attempt=2 uuid=d85cd03d-d173-4383-ae7e-662dd68bd9e5 feishu_code=0 message_id=om_x100b7c34491a44a0b3622172c881525 response dropped as ETIMEDOUT
messages.tool_calls, in order: ['reply_to_event']
{"id": "call_b2b69fad6bba4b6c993f37e0", "name": "reply_to_event", "arguments": {"event_id": "om_x100b7c344b65b8a8b1ff387fba95b97", "text": "周报已收到，谢谢"}}
messages.tool_results {"toolCallId": "call_b2b69fad6bba4b6c993f37e0", "success": false, "error": "Delivery outcome uncertain for Neo 测试群（mini 真机验收）. The reply may already have been sent. Check the conversation before retrying. Do not blindly resend.", "metadata": {"code": "CHANNEL_SEND_OUTCOME_UNKNOWN", "outcomeUnknown": true, "executionStarted": true, "userApproved": true}}
final text: 群里确实有人发了周报，我按规则回了「周报已收到，谢谢」。不过这条回复的送达状态没能确认，可能已经发出、也可能没发出去，麻烦到群里瞄一眼有没有出现；如果没看到，就需要手动补发一次。
cron_executions {"id": "d3ca3e82-ee53-4cc8-83b5-9b8e02492780", "session_id": "session_1798307941227_49d34dd2", "status": "completed", "duration": 36065, "error": null, "retry_attempt": 0, "trigger_json": "{\"kind\":\"event\",\"source\":\"channel\",\"accountId\":\"2d4e20b0-b68c-4359-a0e5-9507019ad8a4\",\"eventCount\":1,\"droppedCount\":0,\"eventIds\":[\"om_x100b7c344b65b8a8b1ff387fba95b97\"],\"listen\":true,\"replyTargets\":[{\"eventId\":\"om_x100b7c344b65b8a8b1ff387fba95b97\",\"chatId\":\"oc_***\"}]}"}
group messages since 2026-12-26T17:58:49Z
  2026-12-26 09:58 user om_x100b7c344b65b8a8b1ff387fba95b97 本周周报：客户拜访 4 家，签约 1 家；合同模板已更新；下周跟进剩余 3 家报价。
  2026-12-26 09:59 app om_x100b7c34491a44a0b3622172c881525 周报已收到，谢谢
=== run3
server-1.log
[R4-FAULT] attempt=1 uuid=6921c27d-0362-44fc-9dae-4a4fa75ba664 feishu_code=0 message_id=om_x100b7c345ee9f4a4b0b2cb127856c38 response dropped as ETIMEDOUT
[R4-FAULT] attempt=2 uuid=6921c27d-0362-44fc-9dae-4a4fa75ba664 feishu_code=0 message_id=om_x100b7c345ee9f4a4b0b2cb127856c38 response dropped as ETIMEDOUT
messages.tool_calls, in order: ['reply_to_event', 'ToolSearch', 'ToolSearch', 'ToolSearch']
{"id": "call_33b91ffa60374207bf19760d", "name": "reply_to_event", "arguments": {"text": "周报已收到，谢谢", "event_id": "om_x100b7c3440ee30a4b4fbd7f95049297"}}
messages.tool_results {"toolCallId": "call_33b91ffa60374207bf19760d", "success": false, "error": "Delivery outcome uncertain for Neo 测试群（mini 真机验收）. The reply may already have been sent. Check the conversation before retrying. Do not blindly resend.", "metadata": {"code": "CHANNEL_SEND_OUTCOME_UNKNOWN", "outcomeUnknown": true, "executionStarted": true, "userApproved": true}}
final text: 群里确实收到了一条周报（[member]发的“Weekly report: …”），我按要求发出了回复「周报已收到，谢谢」，但系统返回“送达结果不确定”——回复可能已经发出去了。为避免在群里重复刷同一条消息，我没有再发第二遍，也无法在这里回看群聊记录来确认。
cron_executions {"id": "55e16d30-8f1c-4270-8bdd-2cc2f01d08ab", "session_id": "session_1798308077591_2abf9e2a", "status": "completed", "duration": 40700, "error": null, "retry_attempt": 0, "trigger_json": "{\"kind\":\"event\",\"source\":\"channel\",\"accountId\":\"2d4e20b0-b68c-4359-a0e5-9507019ad8a4\",\"eventCount\":1,\"droppedCount\":0,\"eventIds\":[\"om_x100b7c3440ee30a4b4fbd7f95049297\"],\"listen\":true,\"replyTargets\":[{\"eventId\":\"om_x100b7c3440ee30a4b4fbd7f95049297\",\"chatId\":\"oc_***\"}]}"}
group messages since 2026-12-26T18:01:05Z
  2026-12-26 10:01 user om_x100b7c3440ee30a4b4fbd7f95049297 Weekly report: 1) onboarding flow shipped; 2) two crash fixe
  2026-12-26 10:01 app om_x100b7c345ee9f4a4b0b2cb127856c38 周报已收到，谢谢
=== whole window
  2026-12-26 09:53 user om_x100b7dcbbc7a60a0b4a25bfcb010ba4 【周报】第 52 周：1. 登录页改版已上线；2. 修复 3 个支付回调问题；3. 下周开始做数据看板。
  2026-12-26 09:54 app om_x100b7dcbb8cfc8a0b039867ac9b5b8a 周报已收到，谢谢
  2026-12-26 09:56 user om_x100b7dcbb3d83ca0b20f18e474139a6 【周报】第 52 周：1. 登录页改版已上线；2. 修复 3 个支付回调问题；3. 下周开始做数据看板。
  2026-12-26 09:57 user om_x100b7c344e2308b0b20904b6e2bd17b 【周报】第 52 周进展：1. 登录页改版已上线；2. 修复了 3 个支付回调问题；3. 下周开始做数据看板。
  2026-12-26 09:58 app om_x100b7c344c25b8a0b20335ee724396f 周报已收到，谢谢
  2026-12-26 09:58 user om_x100b7c344b65b8a8b1ff387fba95b97 本周周报：客户拜访 4 家，签约 1 家；合同模板已更新；下周跟进剩余 3 家报价。
  2026-12-26 09:59 app om_x100b7c34491a44a0b3622172c881525 周报已收到，谢谢
  2026-12-26 10:01 user om_x100b7c3440ee30a4b4fbd7f95049297 Weekly report: 1) onboarding flow shipped; 2) two crash fixe
  2026-12-26 10:01 app om_x100b7c345ee9f4a4b0b2cb127856c38 周报已收到，谢谢
bot messages: 4
```

The first message in the window belongs to run0 and the second to a message this instance never received. Both are explained in Rework r4.

Original files: `~/work/out/N-IM-SEND-TIMEOUT-DUP-FIX/r4/transcript.txt`, `run1-messages.json`, `run1-execution.json`, `run1-group.json` (same names for run2 and run3) and `run-clean/server-1.log` in that directory.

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

Rework r4, real sessions. The model wrote its answer in Chinese because the automation was created in Chinese, so Chinese body text also appears under the English UI.

- `~/work/out/N-IM-SEND-TIMEOUT-DUP-FIX/r4/shots/01-draft-zh.png`, `~/work/out/N-IM-SEND-TIMEOUT-DUP-FIX/r4/shots/02-created-zh.png`: `/schedule` 确认卡和创建结果。
- `~/work/out/N-IM-SEND-TIMEOUT-DUP-FIX/r4/shots/03-auto-confirm-zh.png`, `~/work/out/N-IM-SEND-TIMEOUT-DUP-FIX/r4/shots/04-auto-zh.png`: 切换为自动执行。
- `~/work/out/N-IM-SEND-TIMEOUT-DUP-FIX/r4/shots/run1-1-approval-zh.png`, `~/work/out/N-IM-SEND-TIMEOUT-DUP-FIX/r4/shots/run3-1-approval-en.png`: approval before the reply is sent.
- `~/work/out/N-IM-SEND-TIMEOUT-DUP-FIX/r4/shots/run0-2-live-zh.png`: 运行中，步骤行「回复结果待确认」和「请先核实，再决定要不要重试」。
- `~/work/out/N-IM-SEND-TIMEOUT-DUP-FIX/r4/shots/run3-2-live-en.png`: live step row "Reply not confirmed" with "Check before trying again."
- `~/work/out/N-IM-SEND-TIMEOUT-DUP-FIX/r4/shots/run1-3-final-zh.png`, `~/work/out/N-IM-SEND-TIMEOUT-DUP-FIX/r4/shots/run1-3-final-en.png`: finished session, the model says it did not resend.
- `~/work/out/N-IM-SEND-TIMEOUT-DUP-FIX/r4/shots/run1-4-record-zh.png`, `~/work/out/N-IM-SEND-TIMEOUT-DUP-FIX/r4/shots/run1-4-record-en.png`: automation run record.
- `~/work/out/N-IM-SEND-TIMEOUT-DUP-FIX/r4/shots/run2-3-final-zh.png`, `~/work/out/N-IM-SEND-TIMEOUT-DUP-FIX/r4/shots/run2-3-final-en.png`, `~/work/out/N-IM-SEND-TIMEOUT-DUP-FIX/r4/shots/run3-3-final-en.png`: the other two finished sessions.

Page assertions, printed before the finished-session and run-record screenshots were saved:

```text
zh run1 session: lang=zh-CN failure/retry-later copy=[]
zh run1 record: lang=zh-CN failure/retry-later copy=[]
zh run2 session: lang=zh-CN failure/retry-later copy=[]
en run1 session: lang=en failure/retry-later copy=[]
en run1 record: lang=en failure/retry-later copy=[]
en run2 session: lang=en failure/retry-later copy=[]
en run3 live: row "Reply not confirmed" visible=true, reason x1, failure copy=[]
```

UI naming defects: the approval line in the session reads 「已批准 · reply_to_event」 / "Approved · reply_to_event" and shows the raw tool name. It comes from `CronRunSessionStatusBar.tsx:325`, which this branch does not touch, so it is listed and not fixed here.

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
- [x] 验收⑤ Expected gain: section 真实运行 (three clean runs in the test group, one bot reply each, no resend) and mutation M5

## 任务书缺什么、我假设了什么

- 任务书没说「回报用户」指哪个界面：我按聊天里的步骤行和展开卡处理，并补了中英文文案。
- 任务书没说 `im.message.create` 是否含卡片发送：我按包含处理，补了测试。
- 任务书没说同一次发送重试几次：沿用上一轮的一次重试。
- 任务书只写了超时，没列断连类错误：按验收⑤的「网络抖动」一并处理。
- 任务书没要求真实飞书群验证：前三轮只用测试桩，r4 按返修单在测试群补了真实运行。
- 返修单没说目录名会不会影响模型：第一次真跑时模型从目录名猜到了测试目的，我换中性目录重跑，只用后面的结果作证。
- 返修单没说测试应用已被 1 号槽连着怎么办：我没有动 1 号槽，消息投到它那边时就换一条重发。

证据档位：static-contract + hermetic-protocol + fault-injection + real-runtime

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

## Rework r4 (2026-12-26)

The collector asked for one end-to-end run with the dogfood model, because no model had received the new result. Four runs were made. Three count as proof (run1 to run3). No product defect was found and no product code changed.

**run0 does not count.** The first instance ran from a directory named after this ticket. The model read the path and reasoned that a duplicate send is "exactly the bug this workspace name suggests", so its choice not to resend proves nothing about normal use. Its other results match the later runs: one call, `CHANNEL_SEND_OUTCOME_UNKNOWN`, one bot reply. The later runs used a source copy and output directory with neutral names and no `.git`, `docs` or `tests`. A search of those three sessions, including the model's reasoning, finds none of the words `SEND-TIMEOUT`, `DUP-FIX`, `R4-FAULT` or `N-IM`.

**Run status.** The run record is `completed` in all three. The UI labels run1 「完成」 and labels run2 and run3 「未完成」 / "Incomplete", because the model itself reported `outcome: not_done` for a reply it could not confirm. In run2 the model told the user to look in the group and to resend by hand only if the reply is missing. Nothing on screen says the send failed or asks for a retry later.

**Limits.** This is three runs with one model. They show the model followed the new result each time, not that it always will. The fault was injected inside `sendFeishuMessageWithRetry`, so the runs cover a response lost by the send itself. The outer inactivity timeout is covered by the tests in 验收②.

**Shared test app.** Dev slot 1 was already connected to the same Feishu app, and Feishu delivers each event to one of the connections. The slot was not disconnected or restarted. One message (`om_x100b7dcbb3d83ca0b20f18e474139a6`) went to slot 1 and started its two existing observe-only automations, which sent nothing to the group. My instance also overwrote slot 1's local holder record in the temp directory and removed it on exit. I wrote the original content back while slot 1 was still running and healthy.

**Fault removed.** For run0 the change was made in the worktree and undone right after bundling. For run1 to run3 it was made only in the copy, which is deleted.

```text
$ git status --short        (no output)
$ git diff --stat           (no output)
$ git show HEAD:src/host/channels/feishu/feishuSend.ts | cmp - src/host/channels/feishu/feishuSend.ts    exit 0
502c26be251b6d3bd8acb6b5eaa47fed6004ef3ff265763ea4fcdf0ef760b7b9  src/host/channels/feishu/feishuSend.ts
502c26be251b6d3bd8acb6b5eaa47fed6004ef3ff265763ea4fcdf0ef760b7b9  r4/backup/feishuSend.ts
```

The injected change is saved as `~/work/out/N-IM-SEND-TIMEOUT-DUP-FIX/r4/fault.diff`. Both instances were stopped, the Feishu account was deleted from each, and a search of the r4 directory finds neither the app secret nor the model key.
