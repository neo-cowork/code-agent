# N-ROLE-FIRST-WEEK-CHECKIN

Acceptance baseline `origin/main` at `c28f9579136dc4ca913b4befc68a37386861d0bf`, fetched at task start.

## 验收条件对照

> ① During a newly created role's first 7 days within working hours, a scheduled wake hitting empty history (`no_products`) runs a find-work round and emits proposal cards instead of staying silent, subject to the daily wake cap (`<= 4`) and quiet-hours bounds.

The real `wakeRole(roleId, 'cadence')` entry point runs the role session on each of Days 1–7 under controlled timestamps. The tests assert the proposal-format prompt, a completed suggest decision, and the actionable title and prompt read back through the existing proposal-card reader.

> ② Reverse check — Day 8+: on Day 8 and beyond, empty history reverts to existing `silenceReason: 'no_products'` behavior.

Day 8 at the seven-day cutoff and Day 15 both write `no_products` to the wake ledger, with zero model calls and no cards. Cadence-record and find-work regression tests cover Day 8 silence with missing history and disconnected sources.

> ③ Reverse check — guardrails: wakes during quiet hours do not fire, and total wakes in a day never exceed the daily cap (`<= 4`).

The first-week test at the opening minute of quiet hours observes zero sessions and zero counted wakes. The cap case admits three wakes, then sends two overlapping requests. It asserts that the fourth completes and the fifth is skipped, with four total model calls and four recorded wakes. The host reserves in-flight slots per role and UTC day while retaining the existing stored history count.

> ④ Automated tests cover ①–③ through the real `roleProactivity` wake entry point with controlled timestamps. Reverse mutation: disable the first-week check-in branch on a backed-up copy, run vitest to paste raw red lines, restore from backup, and rerun to green.

The three targeted suites passed 121 tests after a byte-for-byte restore. The mutation command and raw results are below.

> ⑤ Expected gain: Newly created roles proactively surface useful work proposals during their first week instead of staying silently idle, proven by deterministic `roleProactivity` wake tests.

The deterministic assistant response proposes a weekly research digest template. The test reads the saved card back and verifies the actual request a user would open from it. The orchestration and proposal storage run with a stubbed assistant response.

## 反向变异

Copied `roleProactivity.ts` to a backup, added `false &&` to the first-week branch condition, then ran:

```sh
CI=true CODE_AGENT_KEYCHAIN_DISABLED=1 npx vitest run --maxWorkers=2 tests/unit/services/roleAssets/roleProactivity.test.ts -t 'first-week check-in'
```

The mutated command exited 1. Raw assertion and summary lines follow.

```text
 FAIL  tests/unit/services/roleAssets/roleProactivity.test.ts > roleProactivity > wakeRole 醒来循环 > first-week check-in > Day 1 routes empty history to a find-work proposal card
 FAIL  tests/unit/services/roleAssets/roleProactivity.test.ts > roleProactivity > wakeRole 醒来循环 > first-week check-in > Day 2 routes empty history to a find-work proposal card
 FAIL  tests/unit/services/roleAssets/roleProactivity.test.ts > roleProactivity > wakeRole 醒来循环 > first-week check-in > Day 3 routes empty history to a find-work proposal card
 FAIL  tests/unit/services/roleAssets/roleProactivity.test.ts > roleProactivity > wakeRole 醒来循环 > first-week check-in > Day 4 routes empty history to a find-work proposal card
 FAIL  tests/unit/services/roleAssets/roleProactivity.test.ts > roleProactivity > wakeRole 醒来循环 > first-week check-in > Day 5 routes empty history to a find-work proposal card
 FAIL  tests/unit/services/roleAssets/roleProactivity.test.ts > roleProactivity > wakeRole 醒来循环 > first-week check-in > Day 6 routes empty history to a find-work proposal card
 FAIL  tests/unit/services/roleAssets/roleProactivity.test.ts > roleProactivity > wakeRole 醒来循环 > first-week check-in > Day 7 routes empty history to a find-work proposal card
AssertionError: expected { roleId: '研究员', …(4) } to match object { status: 'completed', …(2) }
-   "decision": "suggest",
+   "decision": "silence",
 FAIL  tests/unit/services/roleAssets/roleProactivity.test.ts > roleProactivity > wakeRole 醒来循环 > first-week check-in > admits the fourth wake and skips the fifth even when calls overlap
AssertionError: expected "vi.fn()" to be called 4 times, but got 0 times
 Test Files  1 failed (1)
      Tests  8 failed | 3 passed | 52 skipped (63)
```

Restored the backup and confirmed equality with `cmp`. Ran:

```sh
CI=true CODE_AGENT_KEYCHAIN_DISABLED=1 npx vitest run --maxWorkers=2 tests/unit/services/roleAssets/roleProactivity.test.ts tests/unit/services/roleAssets/roleProactivity.cadenceRecord.test.ts tests/unit/services/roleAssets/roleWakeFindWork.test.ts
```

```text
 Test Files  3 passed (3)
      Tests  121 passed (121)
```

## Acceptance self-check

| Cloud check | Result |
| --- | --- |
| `npm run typecheck` | Exit 0. `node node_modules/typescript7/bin/tsc --noEmit` emitted no diagnostics. |
| Targeted Vitest command above | `Test Files  3 passed (3)`, `Tests  121 passed (121)`. |
| `npx eslint` on all eight changed TypeScript files | Exit 0, no diagnostics. |
| `node scripts/host-chinese-error-ratchet.mjs` | Chinese error literals `current=146 baseline=146`. Inline sync bridge literals `current=0 baseline=0`. |
| `node scripts/attention-budget-ratchet.mjs` | Unguarded injection `current=86 baseline=86`. Realtime voice `current=103 baseline=103 tolerance=±10%`. |
| `git diff --check origin/main` | Exit 0. |
| File line counts | `roleProactivity.ts` 999. `roleFirstWake.ts` 920. |
| `PROMPT_RECEIPTS=1 npm run gates:fast` | Stopped at `inputs` because the Cloud checkout lacks the private evaluation archive. Exact failure below. |
| Playwright E2E | Inapplicable to this host-only change. |
| Prompt gate receipt | `docs/eval/prompt-receipts/6b1d426496aa866fd0e4937227b1b2fa94072e61935b4ceffeb6b040799a5ad5.json`, resolved with `npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path`. Receipt generation is delegated to the queue. |

```text
▶ gates:fast inputs
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=761dc23b-9ce5-4ea6-bc04-e9d5b0e7eaa0
```

The `code-agent-private-archive/eval` directory was absent in both default locations. Gates following `inputs` were not reached. Dependency bootstrap initially failed with `getaddrinfo EAI_AGAIN api.nuget.org` in the ONNX installer. `ONNXRUNTIME_NODE_INSTALL=skip npm ci --replace-registry-host=always` completed, including the native SQLite smoke check. The commit hook reported `gitleaks` unavailable and the repository-specific sensitive hash scan unconfigured.

证据档位：static-contract + hermetic-protocol + fault-injection

## 任务书缺什么、我假设了什么

- The role asset directory and the user agent file provide filesystem creation times. The helper uses the earlier available birth time so role edits and later asset initialization do not restart the window. If no usable timestamp is available, the empty-history silence path applies. A copy that recreates both filesystem entries can appear newly created.
- The first week is seven elapsed 24-hour periods from creation. The existing quiet-hours settings use local time and the existing daily cap uses UTC dates and wake history. An attempt that fails before history is written still follows the existing retry accounting.
- A first-week model round can return silence if it produces no valid new cards. First-week suggestions do not write product history or launch an advance goal. Existing external-source and product-history paths use their current prompts.
- The prompt is in the repository's hashed prompt directory. The model-visible change note is `docs/prompt-changes/N-ROLE-FIRST-WEEK-CHECKIN.md`.
