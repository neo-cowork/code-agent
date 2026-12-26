# N-IM-SEND-TIMEOUT-DUP-FIX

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

## Cloud checks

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
