# N-SKILL-EDIT-HISTORY-ROLLBACK

Acceptance baseline is the `origin/main` fetched at the start of the run, `c28f9579136dc4ca913b4befc68a37386861d0bf`. Tested in Codex Cloud Linux with Node v24.22.3.

## 验收条件对照

> ① Overwriting an existing role skill memory (`skill_*.md`) via `memoryWrite` preserves a previous-version snapshot instead of silently discarding the prior version.

The `memoryWrite` host test writes `skill_weekly.md` twice through the tool, checks that only the second write creates history, and compares both raw versions through the history IPC handlers. The write uses the existing scoped memory guard and its per-entry lock. The previous file is saved atomically before publishing the overwrite.

> ② `MemoryRow` exposes localized "View diff" (line-by-line diff) and "Restore previous version" controls; after overwriting the same skill twice, the user can view the line diff and accurately restore the previous version.

`RoleMemoryRow.test.tsx` verifies an unchanged line, a removal, and an addition, then clicks restore and checks the refresh and resulting row content. English and Chinese copy are defined in the expert locale table. The host test connects the tool overwrite and restore to the real filesystem.

> ③ Reverse checks: memories with no previous snapshot do not render a misleading restore button; restoring verifies readback and does not modify or corrupt any other role memory file.

The component checks that neither action appears without a snapshot and that a failed restore leaves the action available. The host checks exact readback, another skill in the same role, the same filename in a second role, invalid parameters, and a symlinked history directory. Restore uses atomic replacement and validates the temporary and published file contents.

> ④ Automated tests cover ①–③ (host snapshot/restore + `MemoryRow` UI tests; Playwright check with pre-installed Chromium if web build runs). Reverse mutation: skip saving the pre-overwrite snapshot on a backed-up copy, run vitest to paste raw red lines, restore from backup, and rerun to green.

Host and component results and the negative control are below. Chromium passed the case in `tests/e2e/roles-tab.spec.ts` against the built web app and real history IPC, including exact file readback and an unchanged adjacent memory.

> ⑤ Expected gain: When a role edits its own skill memory poorly, the user can inspect the exact line diff and roll back in one click, proven by unit and component tests.

The host test verifies the file the role will read after rollback. The component test clicks restore once and verifies the row refreshes with the original text and hides the completed rollback.

## 反向变异

Backed up `roleSkillHistory.ts`, removed only the pre-overwrite snapshot write, and ran `npx vitest run --maxWorkers=2 tests/unit/tools/modules/lightMemory/memoryWrite.test.ts -t 'snapshots an overwrite'`. Raw failure follows.

```text
 FAIL  tests/unit/tools/modules/lightMemory/memoryWrite.test.ts > memoryWriteModule (native) > role skill history > snapshots an overwrite and restores the exact previous file in the same role
AssertionError: expected { success: true, data: false } to match object { data: true }
(1 matching property omitted from actual)

- Expected
+ Received

  {
-   "data": true,
+   "data": false,
  }

 ❯ tests/unit/tools/modules/lightMemory/memoryWrite.test.ts:124:81
 Test Files  1 failed (1)
      Tests  1 failed | 22 skipped (23)
```

Restored from backup, confirmed no diff in the source file, and ran the full targeted command below. Raw green summary follows.

```text
 Test Files  4 passed (4)
      Tests  174 passed (174)
```

## Acceptance self-check

- `npm run typecheck` reported `typecheck exit=0`. `npx eslint $(git diff --name-only origin/main -- '*.ts' '*.tsx')` reported `eslint exit=0`. ESLint also passed on the final Playwright locator correction. `git diff --check` passed.
- `npm run verify:browser-runtime -- --config tests/e2e/playwright.e2e.config.ts` identified the installed `/usr/bin/chromium` with `E2E_BROWSER_CHANNEL=chrome`. Both web and renderer builds succeeded. `npx playwright test --config tests/e2e/.role-skill-cloud.config.ts tests/e2e/roles-tab.spec.ts --grep 'role skill history'` reported `1 passed (42.7s)`. The temporary config selected the installed binary and reused the already built app for the test-only locator correction. The axe report listed three existing page rule categories (contrast, document title, unnamed binding selects) and no nodes in the new history controls.
- Standalone shell fail-loud, direct-app execution, shared-host boundary, user-visible leak, prompt-version, hardcoded-model, and copy checks passed.
- `node scripts/tsc-tests-ratchet.mjs` reported `[tsc-tests-ratchet] tests+scripts TypeScript errors current=0 baseline=0 delta=0`.
- `npx vitest run --maxWorkers=2 tests/unit/tools/modules/lightMemory/memoryWrite.test.ts tests/renderer/components/RoleMemoryRow.test.tsx tests/unit/memory/scopedManualGuard.test.ts tests/scripts/domainRouteParity.test.ts` reported `Test Files  4 passed (4)` and `Tests  174 passed (174)`.
- `node scripts/host-chinese-error-ratchet.mjs && node scripts/check-design-system.mjs && node scripts/renderer-cjk-literal-ratchet.mjs && node scripts/attention-budget-ratchet.mjs` passed. Summaries follow.

  ```text
  [host-chinese-error-ratchet] ✓ 等于基线，通过（未新增）
  ✓ 设计系统门通过
  [renderer-cjk-literal-ratchet] ✓ 等于基线，通过（未新增）
  [attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
  [check-copy] ✓ 文案门通过
  ```

- `RoleDetailPage.tsx` is 797 lines. The extracted row and history controls are 190 and 94 lines respectively.
- `PROMPT_RECEIPTS=1 npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` resolved `docs/eval/prompt-receipts/b1af60352df5ed5f63be897b995755d16e6429e8a22562b3720a9bc82ec8bc0b.json`. Receipt evaluation and generation are owned by the queue gate.
- `PROMPT_RECEIPTS=1 CI=true npm run gates:fast` ended at `▶ gates:fast inputs` with `✗ gates:fast FAILED: FAIL: private inputs missing. receipt=38a9f1a1-6a99-4d71-a4bd-5a2ee6029559`. The private archive's `eval` directory was unavailable at the default locations and through `NEO_EVAL_ANSWERS_DIR`. The receipt marked provider, private, source typecheck, shell, direct-app execution, commit checks, Vitest, package/tests typechecks, shared-host boundary, and user-visible leak as not run within the gate. Standalone local results are listed here. The aggregate gate still needs the private archive.

## 任务书缺什么、我假设了什么

- History keeps one prior full Markdown revision per role skill at `memories/.history/<filename>`. Restoring writes that exact Markdown. When both files match, history is no longer actionable. A new tool-created file starts a fresh history.
- Rollback affects the selected Markdown file only. A description previously published to the role's recall index can remain there until the next normal write. The role detail row reads its description from the restored Markdown.
- The browser fixture seeds both versions directly so the UI check needs no external model or credentials. The host test exercises the actual tool write path.

## Rework r2 (2026-12-26)

Started at `5ce5daec4826f97bda2595cef6d627d1081084fe` on PR #5426. Fetched main was still `c28f9579136dc4ca913b4befc68a37386861d0bf`. Tested code through `cebcb3682987b0a56777538d50051cb37a6f75c4`. This round supersedes the two limitations above concerning the stale index and seeded snapshots.

### Acceptance self-check

- ① and ④. The Playwright fixture initializes the database and calls the native MemoryWrite handler as 溯真, first for a separate invoice skill, then twice for a weekly team review. It uses the web test's data directory. No direct snapshot seeding or external model. [Write receipt](skill-history-r2/write.json) includes tool outputs, Markdown and matching lines from buildRoleContextBlock after each write.
- ② and ⑤. Before opening Records, the bad edit replaces Friday retrospective triggers `retro, blockers` with Monday cost triggers `forecast, spend`. Playwright asserts the entire visible comparison, then clicks restore once. [Restore receipt](skill-history-r2/restore.json) contains the reread files and fresh role context for the same generated filenames. Both context lines equal the original lines. The overwritten triggers disappear and the restored weekly Markdown matches byte for byte.
- ③. The invoice skill has neither control, keeps its original Markdown and retains `Keywords: invoices`. The host test also compares a second role. Restore rejects nonregular index files, replaces just the selected entry in place and rolls the Markdown back if index publication fails. File replacements are individually atomic. A process crash between the two replacements is outside this check.

### Regression failures and 反向变异

Before the fix, `npx vitest run --maxWorkers=2 tests/unit/tools/modules/lightMemory/memoryWrite.test.ts tests/renderer/components/RoleMemoryRow.test.tsx` exposed the following output. The renderer failure dump included the storage header. The final assertion selects the comparison pre specifically because the row has another pre for the current body.

```text
 FAIL  tests/renderer/components/RoleMemoryRow.test.tsx > MemoryRow skill history > shows changed titles and descriptions without storage fields
  scope: role
  created: 2026-12-01
 FAIL  tests/unit/tools/modules/lightMemory/memoryWrite.test.ts > memoryWriteModule (native) > role skill history > restores weekly review triggers in the next role index without changing another skill
- - [skill_weekly.md](memories/skill_weekly.md) — Friday retrospective
+ - [skill_weekly.md](memories/skill_weekly.md) — Monday forecast
      Tests  2 failed | 26 passed (28)
```

First rerun after fixing both paths gave `Tests  28 passed (28)`. Added explicit Keywords suffixes. Backed up roleSkillHistory.ts and removed only `await atomicWriteMemoryText(paths.previous, current);`. Ran `npx vitest run --maxWorkers=2 tests/unit/tools/modules/lightMemory/memoryWrite.test.ts -t 'snapshots an overwrite'`.

```text
AssertionError: expected { success: true, data: false } to match object { data: true }
- Expected
+ Received

  {
-   "data": true,
+   "data": false,
  }

 ❯ tests/unit/tools/modules/lightMemory/memoryWrite.test.ts:125:81
 Test Files  1 failed (1)
      Tests  1 failed | 23 skipped (24)
```

Restored the source with cp, verified it with cmp, and ran `npx vitest run --maxWorkers=2 tests/unit/tools/modules/lightMemory/memoryWrite.test.ts tests/renderer/components/RoleMemoryRow.test.tsx tests/unit/memory/scopedManualGuard.test.ts tests/scripts/domainRouteParity.test.ts`.

```text
 Test Files  4 passed (4)
      Tests  176 passed (176)
```

### Local checks and assumptions

Used Cloud commands in place of mini-only tools. NuGet DNS failed during npm ci, so the repository's ignore-scripts bootstrap and native rebuild were used. Rebuilt node-pty with cached Node headers after web startup reported `Failed to load native module: pty.node`. The browser check used the preinstalled /usr/bin/chromium and a temporary executablePath override on the repository E2E config with the build steps run separately.

```text
npm run typecheck                                      exit=0
npx eslint <all branch TS and TSX files>               exit=0
[tsc-tests-ratchet] tests+scripts TypeScript errors current=0 baseline=0 delta=0
[host-chinese-error-ratchet] ✓ 等于基线，通过（未新增）
✓ 设计系统门通过
[renderer-cjk-literal-ratchet] ✓ 等于基线，通过（未新增）
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
[check-copy] ✓ 文案门通过
wc -l src/renderer/components/features/expert/RoleDetailPage.tsx    797
```

Ran the same four ratchet/design commands recorded above. `PROMPT_RECEIPTS=1 npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` returned `docs/eval/prompt-receipts/b1af60352df5ed5f63be897b995755d16e6429e8a22562b3720a9bc82ec8bc0b.json`. Queue evaluation pending. The next role context is the recall boundary. No live session refresh is assumed.

### CI and fast gate

[Prior run](https://github.com/neo-cowork/code-agent/actions/runs/51960635486) reported exit 1 in the smoke static step and unit/renderer shard 6. The job logs returned HTTP 403. The workflow invokes `node scripts/ci/vitest-with-flake-ledger.mjs --job "Unit + renderer vitest shard 6" -- npx vitest run tests/unit tests/renderer ... --shard=6/6 --retry=1` with the remaining paths and exclusions in swarm-ci.yml. Full shard cause unconfirmed. Local replay of the static step isolated `node scripts/check-token-integrity.mjs`.

```text
  src/renderer/components/features/expert/RoleSkillHistoryControls.tsx:91  surface-base
[token-integrity] ✓ 全部 var(--*) 引用在每套主题下都有定义
```

The second line is the rerun after switching to bg-surface. Console, accessibility, stale build, settings jargon and rendered jargon checks passed locally (46 rendered jargon tests). New CI remains pending.

```text
PROMPT_RECEIPTS=1 CI=true npm run gates:fast
▶ gates:fast inputs
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=39d79ac3-0dc6-470a-ad41-efa52bc8f6af
```

Private archive eval inputs unavailable. The later stages listed in the original evidence were again skipped within the aggregate gate. PR remains draft.

### Screenshot self-check

`npm run verify:browser-runtime -- --config tests/e2e/playwright.e2e.config.ts` selected system Chrome. `npm run build:web` and `npm run build:renderer` passed. After the surface fix, rebuilt the renderer and reran `npx playwright test --config tests/e2e/.role-skill-cloud.config.ts tests/e2e/roles-tab.spec.ts --grep 'role skill history' --retries=0` with the unchanged built server. Result was `1 passed (38.4s)`. The page-level axe report still lists three contrast nodes, one document title and two select names. The final row and token tests passed (`Tests  6 passed (6)`).

- [Compare](skill-history-r2/compare.png). Inspected the final row screenshot. The panel shows the changed title and description, the unchanged goal check, red removal of the blockers and owners line and green addition of the cost estimate. No delimiters, scope, creation date or keyword suffix. Both actions and all seven lines fit.
- [Restored](skill-history-r2/restored.png). The same run shows 团队周复盘, Friday's description and the original blockers and owners instruction. The panel and both history actions have disappeared.
