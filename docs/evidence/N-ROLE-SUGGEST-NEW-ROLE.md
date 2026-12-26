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

## Rework r1 (2026-12-26)

Started from PR #5429 at `926724190f578f6b8b23c2161f33b32df8078cb7`, with fetched main `c28f9579136dc4ca913b4befc68a37386861d0bf`. No merge or rebase. The final browser run used `a8d841943b786b7ce122a3c6dc99cc8a4d49100d`. Only evidence follows that code commit.

### Acceptance self-check

- ① and G3. Seeded three weekly research history entries about supplier quotes and delivery commitments in an isolated data directory. The built host registered the researcher's cadence job. Playwright triggered it via `cron/triggerJob`. The agent loop used the repository's deterministic E2E model with a new response conditional on the research history and wake instructions. The host parsed and stored the proposal. The new flow uses no browser route interception. The existing fixture test remains separate.
- ② and G1. Compared the entire editable value to the host draft. Edited the routine to Friday and requested direct creation, then requested Friday afternoon and direct creation again. Two real `propose_role` calls produced two pending drafts. Queried `roles/list` before submission, after both turns and after clicking 确认创建. Only the final query found the user role. The UI then showed it under 我的. The first browser run looked under 发现, which lists built-ins. Selecting 我的 fixed the failed locator.
- ③ and G2. The same source dismisses 供应商跟进专员. The different title, name 采购联络员, duties 追踪供应商报价及交货承诺 and routine 每周核对还未回复的报价 share none of the old exact keys. At seven days minus one millisecond the repeat is blocked and recruiting is allowed. At exactly seven days the repeat is eligible.
- ④ and ⑤. The local browser and host demonstrate the confirmation boundary. Live dogfood model judgment remains unverified. The configured dogfood selection file, provider data directory and provider credentials were absent. A dummy local model setting lets the built composer submit. The quick-model side calls failed and did not supply the proposal. No private inputs or live credentials were used.

### 反向变异

Copied `roleWakeFindWork.ts` to a backup, removed only the `matchesDismissedWork` guard and ran `npx vitest run --maxWorkers=2 tests/unit/services/roleAssets/roleWakeFindWork.test.ts -t 'cools down rewritten'`.

```text
 FAIL  tests/unit/services/roleAssets/roleWakeFindWork.test.ts > roleWakeFindWork — ① wakeRole 行为 > cools down rewritten supplier work for exactly seven days without blocking another specialty
AssertionError: expected 1 to be +0 // Object.is equality

- Expected
+ Received

- 0
+ 1

 ❯ tests/unit/services/roleAssets/roleWakeFindWork.test.ts:528:30
    526|       const expiry = start + 7 * 24 * 60 * 60 * 1000;
    527|       vi.setSystemTime(expiry - 1);
    528|       expect(await repeat()).toBe(0);
       |                              ^
 Test Files  1 failed (1)
      Tests  1 failed | 31 skipped (32)

```

Restored with `cp`, checked with `cmp` and reran the same file without the title filter.

```text
 Test Files  1 passed (1)
      Tests  32 passed (32)
```

### Screenshot self-check

Reviewed the original zh-CN Chromium captures at the four stages.

- [Proposal](role-wake-r1/proposal.png) shows 溯真, 供应商联络员, the quote and delivery duties, weekly routine and both buttons.
- [Editable draft](role-wake-r1/editable.png) shows the edited Chinese request, including Friday and the direct-create instruction. The initial value is formatted JSON with English field names. The browser checks that full value before editing it to prose.
- [Pending](role-wake-r1/pending.png) shows both requests, the Friday afternoon revision, file-reading capability, 确认创建 and 放弃. The activity rows expose the test model label `e2e-local-agent-model` and generic tool activity. The production chat bubble now hides the wake marker while the host retains it.
- [Installed](role-wake-r1/installed.png) shows the custom role in 我的 and the creation toast. No tool identifiers, private paths, protocol fences, wake marker or raw markup are visible in these four captures. The model selector displays the default configured label, which does not identify the fixture that answered.

### Local results

`npm ci --replace-registry-host=always` encountered `getaddrinfo EAI_AGAIN api.nuget.org`. The same Cloud recovery as above installed 1,346 packages with scripts disabled, rebuilt system native dependencies and rebuilt node-pty.

```text
> code-agent@0.35.0 typecheck
> node node_modules/typescript7/bin/tsc --noEmit
exit 0
npx vitest run --maxWorkers=2 tests/unit/services/roleAssets/roleWakeFindWork.test.ts tests/renderer/components/RoleWakeProposalsCard.test.tsx tests/renderer/components/chatInput.seedComposer.test.tsx tests/unit/tools/roleAuthoring tests/unit/services/skills/skillInvocationResolver.test.ts tests/renderer/components/newSessionWelcomeExpertRole.test.tsx tests/renderer/components/messageContent.cronPromptStrip.test.tsx tests/unit/services/roleAssets
 Test Files  48 passed (48)
      Tests  825 passed (825)
npx vitest run --maxWorkers=2 tests/unit/services/roleAssets/roleWakeFindWork.test.ts tests/renderer/components/RoleWakeProposalsCard.test.tsx tests/unit/model/e2eLocalAgentModel.test.ts
 Test Files  3 passed (3)
      Tests  54 passed (54)
npm run verify:browser-runtime -- --channel chrome --require-system-chrome
  - Chrome executable: /usr/bin/chromium
CHROMIUM_PATH=/usr/bin/chromium npm run test:e2e:role-wake -- --retries=0
[WebServer] 2026-12-26T16:41:07.725Z INFO [RoleWakeFindWork] Wake proposals stored { roleId: '溯真', stored: 1 }
[WebServer] [CronService] Role wake completed (role=溯真, decision=suggest, session=session_1798303265013_d2c7fa11) startedAt=2026-12-26T16:41:04.320Z completedAt=2026-12-26T16:41:07.814Z
wake efe19260-339d-4822-a19d-7306782d4625 [{"kind":"create_role","title":"安排专人跟进供应商","draft":{"name":"供应商联络员","responsibilities":"追踪供应商报价和交付承诺","initialRoutine":"每周核对待回复的报价"},"createdAt":"2026-12-26T16:41:07.727Z"}]
edited []
[WebServer] 2026-12-26T16:41:11.347Z INFO [ToolProtocol] propose_role drafted { roleId: '供应商联络员', draftId: 'role-1798303271341' }
submitted []
[WebServer] 2026-12-26T16:41:13.024Z INFO [ToolProtocol] propose_role drafted { roleId: '供应商联络员', draftId: 'role-1798303273012' }
follow-up []
confirmed [{"roleId":"供应商联络员","description":"每周五下午核对待回复的报价","source":"user","memoryCount":0,"lastWork":null}]
  2 passed (1.0m)
Scans: 2; rules with violations: 4; violating nodes: 19.
| `button-name` | 2 |
| `color-contrast` | 14 |
| `document-title` | 2 |
| `target-size` | 1 |
```

The 54-test run overlaps the directory run. Both had zero failures and zero skipped tests. Scope includes the shared draft contract on both sides, role assets and authoring directories, skill resolution, the local model, proposal card, seed composer, welcome screen and message rendering. No shared contract or production prompt changed in r1. The existing prompt note remains accurate. `PROMPT_RECEIPTS=1 npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` resolved the same tracked path as above. Queue owns evaluation.

`npx eslint` on all branch TypeScript files and the final flow edit returned 0. Ran `node scripts/host-chinese-error-ratchet.mjs && node scripts/check-design-system.mjs && node scripts/renderer-cjk-literal-ratchet.mjs && node scripts/attention-budget-ratchet.mjs && node scripts/check-copy.mjs`.

```text
[host-chinese-error-ratchet] 中文 error 字面量 current=146 baseline=146
[host-chinese-error-ratchet] ✓ 等于基线，通过（未新增）
✓ 设计系统门通过
[renderer-cjk-literal-ratchet] 汇总：files=19/19 targets=110/110
[renderer-cjk-literal-ratchet] ✓ 等于基线，通过（未新增）
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
[check-copy] ✓ 文案门通过
npm run gates:fast
▶ gates:fast inputs
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=a9c873b5-e368-443c-abec-a777f9e711e7
```

The private answer archive and override are unavailable. No downstream fast-gate stages ran. Neither mini-only directory runner nor queue gate was available here. Used focused Cloud commands. Draft PR exception applies.

### CI status

Rework CI pending. Prior run [51960963928](https://github.com/neo-cowork/code-agent/actions/runs/51960963928) reported failed steps Script gates and Unit + renderer shard 6/6. GitHub job metadata was readable. Log downloads returned Forbidden, so test-level causes remain unknown. Failing step commands from the workflow follow. Full CI was not run locally.

```sh
node scripts/ci/vitest-with-flake-ledger.mjs --job "Script gates (vitest tests/scripts)" -- npx vitest run tests/scripts --retry=1
node scripts/ci/vitest-with-flake-ledger.mjs --job "Unit + renderer vitest shard 6" -- npx vitest run tests/unit tests/renderer \
  tests/shared tests/agent tests/main tests/wrappers tests/services tests/channels \
  tests/tools tests/web tests/artifacts tests/utils tests/integration \
  --shard=6/6 --retry=1 \
  --exclude 'tests/unit/tools/modules/network/webSearch.test.ts' \
  --exclude 'tests/unit/agent/goalVerifyGate.test.ts' \
  --exclude 'tests/unit/permissions/writebackEdit.test.ts' \
  --exclude 'tests/unit/runtime/runtimeAssetStatus.test.ts' \
  --exclude 'tests/unit/security/commandSafety.approvalDecisionGaps.test.ts' \
  --exclude 'tests/integration/delegate-reminders/delegateRemindersCreateFaultInjection.test.ts' \
  --exclude 'tests/integration/sandbox/bubblewrapWrap.test.ts'
```

### 任务书缺什么、我假设了什么

The similarity rule uses word segmentation, a shared duty term and at least three shared terms covering half the smaller work description after removing common scheduling and action words. This is a lexical heuristic. Paraphrases with entirely disjoint vocabulary can escape it, and closely related specialties can overlap. Exact title/name/work checks still apply. The seven-day boundary uses elapsed time from dismissal. No new schedule is inferred.

证据档位：static-contract + hermetic-protocol + fault-injection + real-runtime (built host, Chromium and registry with deterministic model responses).
