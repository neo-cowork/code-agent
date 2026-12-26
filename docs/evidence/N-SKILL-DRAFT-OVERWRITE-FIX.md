# N-SKILL-DRAFT-OVERWRITE-FIX

Baseline `origin/main` fetched at run start: `b981235e38af72d19d49979ce1bca08815a0c57d`.

> ① Reproduce in a unit test against `confirmSkillDraft` that confirming a distilled draft matching an existing user-authored `SKILL.md` currently overwrites it via `flag: 'w'`, and inspect demote/promote handling.

The new file-preservation assertion failed against the fetched baseline. The diff showed that the distilled frontmatter and body replaced the handwritten file. Promotion records usage evidence in the lifecycle store and records the accepted pattern in `accepted.json`. Soft retirement disables the skill through the repository and refreshes runtime discovery. The installed file remains available to identify its origin.

> ② After the fix, confirming a distilled draft whose name collides with an existing user-authored skill preserves the original file intact, reports a structured name conflict (or requires explicit rename/backup confirmation), and shows a clear collision warning on the skill draft card.

The queue checks the install target before registration or writing. It returns `{ success: false, error: 'SKILL_DRAFT_NAME_CONFLICT' }`, and the existing IPC handler forwards the result through the shared contract. The card warns in Chinese and English when draft listing detects a collision or when confirmation reports one. The draft remains pending. The regression checks the original file contents, the pending queue entry, and the absence of a lifecycle registration.

> ③ Reverse check: legitimate same-origin distilled skill updates and demote-then-promote flows still succeed without false conflict errors.

An installed file is eligible for update when its name and distilled provenance match, using the existing `source`, `distilled-at`, and `session` metadata. Eligibility is independent of the enabled state. The test promotes a first draft, optionally runs the soft-retirement action, then confirms a refined draft of the same origin and checks the replacement file. The retirement test exercises the lifecycle service with mocked lifecycle storage and repository calls.

> ④ Automated tests cover ①–③ (unit + renderer component test; Playwright check with pre-installed Chromium if card UI flow is exercised). Reverse mutation: revert the overwrite guard using a backup copy, run vitest to capture raw red lines, restore from backup, and rerun to green.

The reverse mutation restored the original write path from a backed-up working file. Vitest produced these raw lines before the fixed file was restored and compared with the backup.

```text
 FAIL  tests/unit/services/skills/skillDraftQueue.test.ts > skillDraftQueue > confirmSkillDraft > preserves a handwritten skill and leaves a colliding distilled draft pending
AssertionError: expected '---\nname: source-change-workflow\nde…' to be '---\nname: source-change-workflow\nde…' // Object.is equality

- description: Handwritten workflow
- My own instructions.
+ description: "自动蒸馏的源码变更工作流：定位 → 阅读 → 修改（成功 3 次）"

 Test Files  1 failed (1)
      Tests  1 failed | 31 skipped (32)
```

> ⑤ Expected gain: Hand-written user skills are never silently clobbered when confirming a distilled skill draft.

New installs use exclusive creation. An update is staged separately and replaces the installed file only after another provenance check. The scope is the queue's user install target.

## Cloud checks

- `npm run typecheck` exited 0.
- `npx vitest run --maxWorkers=2 tests/unit/services/skills/skillDraftQueue.test.ts tests/renderer/components/skillDraftCard.test.tsx` after restoring the mutation

  ```text
   Test Files  2 passed (2)
        Tests  48 passed (48)
  ```

  An earlier concurrent run timed out in the existing lazy Markdown preview assertion. The restored run completed without changes to that assertion.
- `node scripts/host-chinese-error-ratchet.mjs && node scripts/attention-budget-ratchet.mjs && node scripts/check-design-system.mjs`

  ```text
  [host-chinese-error-ratchet] ✓ 等于基线，通过（未新增）
  [attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
  ✓ 设计系统门通过
  ```

- `node scripts/check-copy.mjs` reported `[check-copy] ✓ 文案门通过`.
- `npm run gates:fast` stopped in the inputs gate. The Cloud checkout lacks `code-agent-private-archive/eval`, and no alternate private answers directory is configured. The private casebank check and all subsequent fast gates were therefore skipped by the runner.

  ```text
  ▶ gates:fast inputs
  ✗ gates:fast FAILED: FAIL: private inputs missing. receipt=703ed891-5f31-45ee-85c6-4d6b1db7b3d6
  ```

- `npx eslint $(git diff --name-only origin/main -- '*.ts' '*.tsx')` reported `ESLint exit code 0` with no diagnostics.
- Existing IPC, retirement, and skill lifecycle tests reported `Test Files  3 passed (3)` and `Tests  58 passed (58)`.
- `npm run verify:browser-runtime` detected the preinstalled `/usr/bin/chromium`. The focused Playwright spec ran against the built web and renderer with that executable after `npm rebuild node-pty` resolved the initial startup failure. It reported `1 passed (23.4s)`. The full Swarm suite was outside this focused browser run.
- Playwright also reported `Scans: 1; rules with violations: 3; violating nodes: 12.` The page-wide rules were `button-name` (1), `color-contrast` (10), and `document-title` (1). The browser assertion suite passed. The scan was not compared against the baseline.

证据档位：static-contract + hermetic-protocol + fault-injection + real-runtime
