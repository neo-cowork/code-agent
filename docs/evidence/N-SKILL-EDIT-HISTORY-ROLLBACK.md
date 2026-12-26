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
