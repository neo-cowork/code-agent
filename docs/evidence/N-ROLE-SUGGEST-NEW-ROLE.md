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

## Rework r2 (2026-12-26)

PR #5429 started at `f374cb19abdd6f23526a605624b05b37cceed062`. The acceptance baseline for this repair is `1b6fc105e9a7d2023061312a6d8ed1cd946d7ef6`. Merge `aea9ea3b8` kept the opt-in wake fixture and main's empty-final response handling. The original acceptance quotations, mutation and screenshots above remain historical evidence.

### Regression reproduction

For jobs 160705467882 and 160704973453, local checks on the merge reproduced these failures before correction.

```text
npm run check:snapshot-replay-sync
[snapshot-replay-sync-gate] ✗ 改了模型可见行为面但没同 PR 重录 request-replay 快照。敏感变更：src/host/testing/e2e/e2eLocalAgentModel.ts。
npx vitest run --maxWorkers=2 tests/scripts/a11yAxeRatchet.test.ts tests/renderer/components/handWrittenPillNowrapRatchet.test.ts
AssertionError: expected [ 'app.spec.ts', …(47) ] to have a length of 47 but got 48
+   "src/renderer/components/features/chat/RoleWakeProposalsCard.tsx: baseline 1 but only 0 left — lower handWrittenPillNowrapBaseline.json",
      Tests  2 failed | 35 passed (37)
```

Removed the zero-count pill entry. The current handoff case lives in `tests/e2e/roles-tab.spec.ts`, superseding the original standalone spec reference above. This suite uses axeTest and a 60-second timeout with no shared setup hooks. Both wake cases carry the `@role-wake` tag. The dedicated config matches the roles suite and `role-wake-confirmation.flow.ts`, filtering by tag. The exact 47-file assertion, reporter and browser assertions are unchanged.

```text
npm run test:e2e:role-wake -- --list
  role-wake-confirmation.flow.ts:4:1 › cadence to confirmed persistent role via the actual proposal and draft routes
  roles-tab.spec.ts:127:1 › accepting a wake proposal opens a new role session with an editable draft
Total: 2 tests in 2 files
npx playwright test --config tests/e2e/playwright.e2e.config.ts roles-tab.spec.ts --list --reporter=list
Total: 4 tests in 1 file
```

### Reverse mutation for ④

In an isolated archive of the merged source, backed up the card, removed the accepted prompt argument and ran the following command. Restored from the backup, verified byte equality against the working tree with cmp and repeated the same command.

```text
npx vitest run --maxWorkers=2 tests/renderer/components/RoleWakeProposalsCard.test.tsx
 FAIL  tests/renderer/components/RoleWakeProposalsCard.test.tsx > RoleWakeProposalsCard > shows the role draft and hands the accepted slash prefill to role authoring
AssertionError: expected "vi.fn()" to be called with arguments: [ Array(1) ]
-   "/create-role [wake-proposal] {\"name\":\"Supplier Follow-up Specialist\",\"responsibilities\":\"Track quotes and delivery promises\",\"initialRoutine\":\"Review outstanding quotes weekly\"}",
+   undefined,
      Tests  1 failed | 8 passed (9)
 Test Files  1 passed (1)
      Tests  9 passed (9)
```

### Checks on merged source

The initial Cloud bootstrap used `npm ci --ignore-scripts --replace-registry-host=always` and `npm run rebuild-native:system`. The web server and main's bash-echo recording could not load pty.node. Rebuilt the missing Linux binding with `npm rebuild node-pty` and verified it loaded. No dependency or lockfile changes.

```text
npm run typecheck
> node node_modules/typescript7/bin/tsc --noEmit
exit 0
npx eslint $(git diff --name-only origin/main -- '*.ts' '*.tsx')
exit 0
npx vitest run --maxWorkers=2 tests/unit/services/roleAssets/roleWakeFindWork.test.ts tests/renderer/components/RoleWakeProposalsCard.test.tsx tests/scripts/a11yAxeRatchet.test.ts tests/renderer/components/handWrittenPillNowrapRatchet.test.ts tests/scripts/snapshotReplaySyncGate.test.ts tests/unit/model/e2eLocalAgentModel.test.ts tests/unit/services/skills/skillInvocationResolver.test.ts tests/unit/tools/roleAuthoring/proposeRole.test.ts tests/renderer/components/chatInput.seedComposer.test.tsx tests/renderer/components/roleWakeCardsTheme.test.ts
 Test Files  10 passed (10)
      Tests  203 passed (203)
node scripts/host-chinese-error-ratchet.mjs && node scripts/check-design-system.mjs && node scripts/renderer-cjk-literal-ratchet.mjs && node scripts/attention-budget-ratchet.mjs && node scripts/check-copy.mjs
[host-chinese-error-ratchet] ✓ 等于基线，通过（未新增）
✓ 设计系统门通过
[renderer-cjk-literal-ratchet] ✓ 等于基线，通过（未新增）
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
[check-copy] ✓ 文案门通过
PROMPT_RECEIPTS=1 npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
docs/eval/prompt-receipts/ec893aa81c83098af9860f97eaa99663edb56015c09716cc61fea3e77c7dd279.json
```

The prompt note remains applicable. The queue owns prompt evaluation and receipt creation.

### Replay comparison

Ran `npm run acceptance:snapshot-replay:record` in separate git archives of main `1b6fc105e` and merge `aea9ea3b8` with the same installed dependencies. Each self-verified all turns. Recursive comparison of the two fresh request-replay directories (78 files each) returned exit 0 with no output. Zero drift refers to that pair. The checked-in dated corpus also passed independent replay. Subsequent edits affect tests, the lowered baseline and documentation only.

```text
snapshot replay corpus recorded: 8 条会话 17 轮 → packages/internal/evaluation-center/snapshots/request-replay
snapshot replay corpus recorded: 8 条会话 17 轮 → packages/internal/evaluation-center/snapshots/request-replay
npm run acceptance:snapshot-replay
snapshot replay passed: 8 条会话 17 轮逐字节一致，无 degraded 轮
npm run check:snapshot-replay-sync
[snapshot-replay-sync-gate] ✓ 快照基线与模型可见行为面同步（base=1b6fc105e9，敏感变更 1 个，快照变更 1 个（渲染 0，持久 0），用例 8 条，三层旁路 write-file 齐全）
```

### Acceptance self-check against ①–⑤ above

① and ② passed in the built host and Chromium renderer with a deterministic local model. The routed handoff case verifies the exact draft and session change. The cadence case exercises the real proposal and authoring endpoints. See the [proposal](role-wake-r2/proposal.png), [edited draft](role-wake-r2/editable.png), [pending revision](role-wake-r2/pending.png) and [installed role](role-wake-r2/installed.png). ③ passed in the host cooldown tests and card dismissal tests. ④ passed in the ten-file suite, mutation and both browser cases. For ⑤ the registry remained empty through two requests to bypass approval. Only the explicit confirmation installed the revised role. Live model judgment remains untested.

```text
npm run verify:browser-runtime -- --channel chrome --require-system-chrome
  - Chrome executable: /usr/bin/chromium
CHROMIUM_PATH=/usr/bin/chromium npm run test:e2e:role-wake -- --retries=0
edited []
submitted []
follow-up []
confirmed [{"roleId":"供应商联络员","description":"每周五下午核对待回复的报价","source":"user","memoryCount":0,"lastWork":null}]
  ✓  1 tests/e2e/role-wake-confirmation.flow.ts:4:1 › cadence to confirmed persistent role via the actual proposal and draft routes @role-wake (1.1m)
  ✓  2 tests/e2e/roles-tab.spec.ts:127:1 › accepting a wake proposal opens a new role session with an editable draft @role-wake (36.2s)
  2 passed (3.7m)
Scans: 2; rules with violations: 3; violating nodes: 17.
node scripts/a11y-axe-ratchet.mjs --compare-baseline origin/main
Pass: 2 scans; 3 violated rules; 17 violating nodes; 0 new rule types; 4 existing-rule count drifts reported.
```

The two scans found 14 color-contrast, two document-title and one target-size violations. The rule inventory passed. These counts cover the selected cases only.

### Cloud limitation

```text
npm run gates:fast
▶ gates:fast inputs
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=abddd91c-8d2a-4da3-ae25-f576a0e0777a
```

Neither relative location for `code-agent-private-archive/eval` exists and `NEO_EVAL_ANSWERS_DIR` is unset. The gate stopped at inputs before any downstream stage. Mini or CI must supply the private answer archive and run the gate. The Cloud exception applies to this missing input only. PR #5429 remains draft. Full CI pending.

## Rework r3 (2026-12-26)

Started at PR #5429 tip `a5933b45c2ac805f0ef2683b818854e3a2911d7e`. Fetched main `1b6fc105e9a7d2023061312a6d8ed1cd946d7ef6` was already an ancestor. Kept the merge, screenshots, prompt note, 47-spec inventory, axe reporter, pill baseline and existing regression tests.

### Host copy regression from job 160819778665

Ran `node scripts/ci/host-user-copy-cjk-ratchet.mjs` in a git archive of fetched main, on the starting branch and after localization. The main archive lacked git metadata for the baseline direction check. The branch ran the full check. The nine previous findings remained. Only the proposal title was new.

```text
main
[host-user-copy-cjk-ratchet] 汇总：files=258/258 targets=1279/1279
[host-user-copy-cjk-ratchet] ✓ 等于基线，通过（未新增）
a5933b45c
[host-user-copy-cjk-ratchet] 汇总：files=258/258 targets=1280/1279
[host-user-copy-cjk-ratchet] ✗ 检测到 1 个文件超出 CJK 字面量棘轮基线：
  src/host/testing/e2e/e2eLocalAgentModel.ts: current=10 > baseline=9 (+1)
  src/host/testing/e2e/e2eLocalAgentModel.ts:848:76 [property:title] '安排专人跟进供应商'
ead93dac7
[host-user-copy-cjk-ratchet]   src/host/testing/e2e/e2eLocalAgentModel.ts: current=9 baseline=9
[host-user-copy-cjk-ratchet] 汇总：files=258/258 targets=1279/1279
[host-user-copy-cjk-ratchet] ✓ 等于基线，通过（未新增）
```

### Acceptance self-check

For ① and ② the guarded local model now selects `src/shared/i18n/roleWakeFixtureCopy.ts` via `getHostUiLocale()`. The Chinese inputs, wording and revision are preserved. The new zh/en cases check the serialized proposal and both `propose_role` calls. For ③ the seven-day host tests and dismissal path passed again. For ④ and ⑤ the browser exercised the Chinese confirmation path and editable English draft. English model output was checked in Vitest. No live model evaluation.

```text
npm run typecheck
> node node_modules/typescript7/bin/tsc --noEmit

npx vitest run --maxWorkers=2 tests/unit/services/roleAssets/roleWakeFindWork.test.ts tests/renderer/components/RoleWakeProposalsCard.test.tsx tests/scripts/a11yAxeRatchet.test.ts tests/renderer/components/handWrittenPillNowrapRatchet.test.ts tests/scripts/snapshotReplaySyncGate.test.ts tests/unit/model/e2eLocalAgentModel.test.ts tests/unit/services/skills/skillInvocationResolver.test.ts tests/unit/tools/roleAuthoring/proposeRole.test.ts tests/renderer/components/chatInput.seedComposer.test.tsx tests/renderer/components/roleWakeCardsTheme.test.ts tests/scripts/hostUserCopyCjkRatchet.test.ts
 Test Files  11 passed (11)
      Tests  213 passed (213)
npx eslint $(git diff --name-only origin/main | grep -E "\.tsx?$")
ESLint passed
node scripts/host-chinese-error-ratchet.mjs && node scripts/check-design-system.mjs && node scripts/renderer-cjk-literal-ratchet.mjs && node scripts/attention-budget-ratchet.mjs && node scripts/check-copy.mjs
[host-chinese-error-ratchet] ✓ 等于基线，通过（未新增）
✓ 设计系统门通过
[renderer-cjk-literal-ratchet] ✓ 等于基线，通过（未新增）
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
[check-copy] ✓ 文案门通过
PROMPT_RECEIPTS=1 npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
docs/eval/prompt-receipts/ec893aa81c83098af9860f97eaa99663edb56015c09716cc61fea3e77c7dd279.json
```

### 反向变异

Backed up `RoleWakeProposalsCard.tsx`, removed the argument to `startCreateRoleChat`, ran the test, restored the backup and checked the file against git before rerunning.

```text
npx vitest run --maxWorkers=2 tests/renderer/components/RoleWakeProposalsCard.test.tsx
 FAIL  tests/renderer/components/RoleWakeProposalsCard.test.tsx > RoleWakeProposalsCard > shows the role draft and hands the accepted slash prefill to role authoring
AssertionError: expected "vi.fn()" to be called with arguments: [ Array(1) ]

Received:

  1st vi.fn() call:

  [
-   "/create-role [wake-proposal] {\"name\":\"Supplier Follow-up Specialist\",\"responsibilities\":\"Track quotes and delivery promises\",\"initialRoutine\":\"Review outstanding quotes weekly\"}",
+   undefined,
  ]


Number of calls: 1
      Tests  1 failed | 8 passed (9)
Restored
      Tests  9 passed (9)
```

### Replay

Ran `npm run acceptance:snapshot-replay:record` in separate archives of fetched main and the staged source committed as `ead93dac7`. Each self-verified 8 sessions and 17 turns. Of 78 files per directory, recursive diff found only the previous r2 note in README.md. All 77 other files matched byte for byte. Retained the checked-in corpus and existing model-visible change note. Receipt creation remains with the queue.

```text
snapshot replay corpus recorded: 8 条会话 17 轮 → packages/internal/evaluation-center/snapshots/request-replay
snapshot replay corpus recorded: 8 条会话 17 轮 → packages/internal/evaluation-center/snapshots/request-replay
npm run acceptance:snapshot-replay
snapshot replay passed: 8 条会话 17 轮逐字节一致，无 degraded 轮

> code-agent@0.35.0 check:snapshot-replay-sync
> node scripts/ci/snapshot-replay-sync-gate.mjs

[snapshot-replay-sync-gate] ✓ 快照基线与模型可见行为面同步（base=1b6fc105e9，敏感变更 1 个，快照变更 1 个（渲染 0，持久 0），用例 8 条，三层旁路 write-file 齐全）
```

### Chromium

The first run passed both cases. The separate axe comparison captured the transient alert's icon-only close button (`.ml-auto`, `Toast.tsx:111`, unchanged from main). Repeated the same command with no source, fixture, reporter or threshold changes.

```text
npm run verify:browser-runtime -- --channel chrome --require-system-chrome
  - Chrome executable: /usr/bin/chromium
CHROMIUM_PATH=/usr/bin/chromium npm run test:e2e:role-wake -- --retries=0
edited []
submitted []
follow-up []
confirmed [{"roleId":"供应商联络员","description":"每周五下午核对待回复的报价","source":"user","memoryCount":0,"lastWork":null}]
  ✓  1 tests/e2e/role-wake-confirmation.flow.ts:4:1 › cadence to confirmed persistent role via the actual proposal and draft routes @role-wake (54.5s)
  ✓  2 tests/e2e/roles-tab.spec.ts:127:1 › accepting a wake proposal opens a new role session with an editable draft @role-wake (22.3s)
  2 passed (2.3m)
Scans: 2; rules with violations: 4; violating nodes: 18.
node scripts/a11y-axe-ratchet.mjs --compare-baseline origin/main
[a11y-axe-ratchet] ✗ 新增违规规则类型：button-name（1 个节点）
Repeat
  2 passed (1.1m)
Scans: 2; rules with violations: 4; violating nodes: 19.
[a11y-axe-ratchet] ✗ 新增违规规则类型：button-name（2 个节点）
```

### 任务书缺什么、我假设了什么

The confirmation scan reproduced the missing name on both success and info alerts. I treated this as a demonstrated gap in the required browser flow. Added only the existing localized `common.close` accessible name to the shared toast dismiss button and an assertion for it in the renderer test. This applies to all toasts. No visual, timing, dismissal or role behavior changed. The scan still covers the whole document.

The initial `npm ci` hit `getaddrinfo EAI_AGAIN api.nuget.org` during ONNX installation. Used the Cloud bootstrap in `.agents/environment.json` with `--ignore-scripts --replace-registry-host=always`, then `npm run rebuild-native:system` and `npm rebuild node-pty`. No browser download, lockfile edit or ONNX inference.

### Final checks

Repeated the checks on the final source including the toast label. ESLint covered all 24 changed TS/TSX files relative to main.

```text
npx vitest run --maxWorkers=2 tests/unit/services/roleAssets/roleWakeFindWork.test.ts tests/renderer/components/RoleWakeProposalsCard.test.tsx tests/scripts/a11yAxeRatchet.test.ts tests/renderer/components/handWrittenPillNowrapRatchet.test.ts tests/scripts/snapshotReplaySyncGate.test.ts tests/unit/model/e2eLocalAgentModel.test.ts tests/unit/services/skills/skillInvocationResolver.test.ts tests/unit/tools/roleAuthoring/proposeRole.test.ts tests/renderer/components/chatInput.seedComposer.test.tsx tests/renderer/components/roleWakeCardsTheme.test.ts tests/scripts/hostUserCopyCjkRatchet.test.ts tests/renderer/components/toastDeadChannel.test.tsx tests/renderer/components/toastPlacement.test.tsx tests/renderer/hooks/useToast.test.ts
 Test Files  14 passed (14)
      Tests  229 passed (229)
typecheck passed
ESLint passed
[host-chinese-error-ratchet] ✓ 等于基线，通过（未新增）
✓ 设计系统门通过
[renderer-cjk-literal-ratchet] ✓ 等于基线，通过（未新增）
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
[check-copy] ✓ 文案门通过
[snapshot-replay-sync-gate] ✓ 快照基线与模型可见行为面同步（base=1b6fc105e9，敏感变更 1 个，快照变更 1 个（渲染 0，持久 0），用例 8 条，三层旁路 write-file 齐全）
[host-user-copy-cjk-ratchet]   src/host/testing/e2e/e2eLocalAgentModel.ts: current=9 baseline=9
[host-user-copy-cjk-ratchet] 汇总：files=258/258 targets=1279/1279
[host-user-copy-cjk-ratchet] ✓ 等于基线，通过（未新增）
CHROMIUM_PATH=/usr/bin/chromium npm run test:e2e:role-wake -- --retries=0
edited []
submitted []
follow-up []
confirmed [{"roleId":"供应商联络员","description":"每周五下午核对待回复的报价","source":"user","memoryCount":0,"lastWork":null}]
  ✓  1 tests/e2e/role-wake-confirmation.flow.ts:4:1 › cadence to confirmed persistent role via the actual proposal and draft routes @role-wake (42.5s)
  ✓  2 tests/e2e/roles-tab.spec.ts:127:1 › accepting a wake proposal opens a new role session with an editable draft @role-wake (17.7s)
  2 passed (1.8m)
Scans: 2; rules with violations: 3; violating nodes: 17.
node scripts/a11y-axe-ratchet.mjs --compare-baseline origin/main
Pass: 2 scans; 3 violated rules; 17 violating nodes; 0 new rule types; 4 existing-rule count drifts reported.
```

The remaining violations comprise 14 color-contrast, two document-title and one target-size nodes. The two selected cases ran without retries. The 47-spec inventory was checked statically. The full browser suite did not run.

### Cloud exception

```text
npm run gates:fast
▶ gates:fast inputs
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=6fa67ac9-2596-43cc-9236-dafabc5fdba8
```

Both relative code-agent-private-archive/eval paths are absent and NEO_EVAL_ANSWERS_DIR is unset. The input check stopped the run before downstream stages. The private gate and full CI remain for mini/CI. PR #5429 stays draft.
