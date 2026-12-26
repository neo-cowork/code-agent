# N-ROLE-SUGGEST-NEW-ROLE

Baseline `origin/main` fetched at run start: `c28f9579136dc4ca913b4befc68a37386861d0bf`.

## 验收条件对照

1. ① A role can emit a "Create new role" proposal card via `wake_proposals` carrying role name, responsibilities, and initial routine draft.

   The cadence prompt describes the typed draft. The host validates the fields, stores them and returns them through the existing list endpoint. The card renders all three fields with English and Chinese labels. See `roleWakeFindWork.test.ts` and `RoleWakeProposalsCard.test.tsx`.

2. ② Accepting the card enters `/create-role` with the draft prefilled and still requires `propose_role` user confirmation before creating any role (no direct bypass).

   Acceptance consumes the pending proposal and opens the editable role-authoring composer. Submission retains a host-recognized confirmation marker even when the user edits the draft. Skill resolution exposes `propose_role`. The tool tests exercise direct-create wording both in the seed and in a later turn and check that no role definition is installed.

3. ③ Reverse check: dismissing the proposal suppresses equivalent new-role suggestions for at least 7 days.

   The host tests re-emit drafts just before seven full days with title, name and draft variations, then verify that an equivalent draft can be stored after the window. The renderer exercises dismissal with no authoring handoff.

4. ④ Automated tests cover ①–③ across `roleWakeFindWork` and `RoleWakeProposalsCard` (Playwright check with pre-installed Chromium if web build runs). Reverse mutation: drop the 7-day cooldown check or `/create-role` prefill on a backed-up copy, run vitest to paste raw red lines, restore from backup, and rerun to green.

   See the command results and reverse mutation below.

5. ⑤ Expected gain: Recurring cross-specialty requests can naturally evolve into dedicated roles while staying strictly gated by user confirmation, proven by unit and proposal-card tests.

   The tests cover the path from a cadence proposal to an editable draft and the use of the existing human confirmation gate. The proposed first routine becomes part of the role definition for review.

## 反向变异

Backed up `RoleWakeProposalsCard.tsx` and temporarily changed `startCreateRoleChat(accepted.prompt)` to `startCreateRoleChat()`. Ran `npx vitest run --maxWorkers=2 tests/renderer/components/RoleWakeProposalsCard.test.tsx`. The command exited 1 with the following output.

```text
FAIL  tests/renderer/components/RoleWakeProposalsCard.test.tsx > RoleWakeProposalsCard > shows the role draft and hands the accepted slash prefill to role authoring
AssertionError: expected "vi.fn()" to be called with arguments: [ Array(1) ]

Received:

  1st vi.fn() call:

  [
-   "/create-role [wake-proposal] {\"name\":\"Supplier Follow-up Specialist\",\"responsibilities\":\"Track quotes and delivery promises\",\"initialRoutine\":\"Review outstanding quotes weekly\"}",
+   undefined,
  ]


Number of calls: 1

 Test Files  1 failed (1)
      Tests  1 failed | 8 passed (9)
```

The shell restored the backup on exit. `cmp` confirmed the original was restored before the green rerun.

```text
 Test Files  6 passed (6)
      Tests  141 passed (141)
```

## Acceptance self-check

- `npm run typecheck` passed with no diagnostics.
- `npx vitest run --maxWorkers=2 tests/unit/services/roleAssets/roleWakeFindWork.test.ts tests/renderer/components/RoleWakeProposalsCard.test.tsx tests/renderer/components/chatInput.seedComposer.test.tsx tests/unit/tools/roleAuthoring/proposeRole.test.ts tests/unit/services/skills/skillInvocationResolver.test.ts tests/renderer/components/newSessionWelcomeExpertRole.test.tsx` reported 6 files and 141 tests passed with 0 failures and 0 skips.
- `npm run verify:browser-runtime -- --channel chrome --require-system-chrome` resolved the pre-installed `/usr/bin/chromium`. The Playwright config extended the repository E2E config with that executable, video disabled and a 300-second web-build startup allowance. `npx playwright test --config tests/e2e/.wake-cloud.config.ts tests/e2e/role-wake-proposal.spec.ts --retries=0` reported `1 passed (2.8m)` against the built web server and renderer. The spec used the live session API and fixtures for the pending proposal and its acceptance response. The axe scan reported two rule types already listed in the repository baseline, `color-contrast` (10 nodes) and `document-title` (1 node). No model call was required for this browser check.
- `PROMPT_RECEIPTS=1 npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` resolved `docs/eval/prompt-receipts/b1af60352df5ed5f63be897b995755d16e6429e8a22562b3720a9bc82ec8bc0b.json`. The queue owns receipt generation.
- `npm run gates:fast` stopped at `inputs` with `FAIL: private inputs missing`. Cloud lacks the `code-agent-private-archive/eval` answer-side inputs and has no configured `NEO_EVAL_ANSWERS_DIR` override. The gate never reached its downstream checks. The draft PR exception applies once the other required checks pass.
- `git diff --check` passed. All edited files are under 1,000 lines. Existing role IPC endpoints carry the new payload.

The changed-file lint and static checks ran as `npx eslint <changed TypeScript files>`, then `node scripts/host-chinese-error-ratchet.mjs && node scripts/check-design-system.mjs && node scripts/renderer-cjk-literal-ratchet.mjs && node scripts/attention-budget-ratchet.mjs && node scripts/check-copy.mjs`.

```text
ESLint passed with no diagnostics.
[host-chinese-error-ratchet] 中文 error 字面量 current=146 baseline=146
[host-chinese-error-ratchet] ✓ 等于基线，通过（未新增）
✓ 设计系统门通过
[renderer-cjk-literal-ratchet] 汇总：files=19/19 targets=110/110
[renderer-cjk-literal-ratchet] ✓ 等于基线，通过（未新增）
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
[check-copy] ✓ 文案门通过
```

证据档位：static-contract + hermetic-protocol + fault-injection + real-runtime（Chromium and live session creation with proposal fixtures）

## 任务书缺什么、我假设了什么

- Equivalence uses per-role proposal history and deterministic comparison of the normalized title, proposed specialty name, or combined duties and routine. Normalization folds case and width, removes punctuation and spacing, and strips common generic role suffixes from the specialty name.
- The initial routine describes the role's work in its draft definition. The workflow does not infer or create a scheduled wake from that draft.
- The empty expert thread uses the same role proposal card because its welcome screen owns proposal rendering until the conversation starts.
- A product-history wake can receive proposal instructions without a linked source. The existing cadence preflight still skips empty wakes.
- The initial locked install stopped at the ONNX package hook with `getaddrinfo EAI_AGAIN api.nuget.org`. The repository's Cloud bootstrap `npm ci --ignore-scripts --replace-registry-host=always` passed with 1,346 packages, followed by `npm run rebuild-native:system` and a passing better-sqlite3 Node-API smoke check.
- The first browser attempt reached web startup and failed to load the Linux `pty.node` binary after the dependency bootstrap skipped install hooks. `npm rebuild node-pty` and a module-load smoke check succeeded before the passing browser rerun.
