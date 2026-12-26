# N-ROLE-BACKGROUND-MATERIALS

Baseline `origin/main` at `c28f9579136dc4ca913b4befc68a37386861d0bf`.

## 验收条件对照

> ① `RoleDetailPage.tsx` (via `RoleMaterialsSection.tsx`) provides an "Add material" entry supporting links, text notes (stored as role-scoped `reference` memory), and local files (copied to `roles/<id>/materials/` and indexed for on-demand reading), plus per-item delete.

The Basic tab mounts the localized section. Links and notes persist as role reference records with separate bodies. Selected files are copied into the same role’s materials directory, with a metadata-only entry for each file.

> ② Positive path: adding a link, a file (e.g. PDF/text fixture), and a text note to role A makes all three discoverable and readable on demand by role A.

The host test adds all three through IPC and reads the material index and each item through the actual MemoryRead handler. It checks that the content stays out of the index.

> ③ Reverse checks: deleting a material removes it from index/storage so role A no longer reads it; role B cannot see or read role A's materials; unsafe `roleId` or path-traversal attempts are rejected.

The host tests check deletion from the index and disk, a foreign role’s empty index and failed direct read by ID, refusal of a raw Read path, and rejection of unsafe IDs, uploaded filenames, and role directory symlinks. Generic filesystem tools exclude material storage, and Bash uses its OS sandbox to mask existing material directories. This evidence covers application access paths. A user-authorized external process running as the host user is outside the role storage boundary. Automatic review rejected a proposed blanket terminal-write restriction because it would disable unrelated sessions.

> ④ Automated tests cover ①–③ (host service + IPC + renderer tests; Playwright check with pre-installed Chromium if web build runs). Reverse mutation: weaken cross-role isolation or deletion cleanup on a backed-up copy, run vitest to paste raw red lines, restore from backup, and rerun to green.

The host test exercises the IPC handler map and real MemoryRead. The renderer test exercises the normal detail-page entry, all three add forms, deletion, and a role switch. Runner results appear below.

> ⑤ Expected gain: Users can attach and remove persistent background materials for a specific role without re-pasting them in every chat, proven by service isolation and RoleDetailPage UI tests.

The UI and host exercise the separate halves of the workflow. The role’s context contains only an instruction for how to look up background materials.

## 反向变异

With a backup of `roleMaterials.ts` in the local reports directory, removed the filesystem cleanup call after deletion moved an item out of the visible index. Ran `npx vitest run --maxWorkers=2 tests/unit/services/roleAssets/roleMaterials.test.ts`.

```text
FAIL  tests/unit/services/roleAssets/roleMaterials.test.ts > role materials IPC and on-demand tools > adds all three kinds through IPC and reads them only for the active role
AssertionError: expected [ …(3) ] to deeply equal [ …(2) ]
+   ".delete-3a2f2821-c4eb-4645-a9ce-9f1190ca690d",
 ❯ tests/unit/services/roleAssets/roleMaterials.test.ts:70:53
 Test Files  1 failed (1)
      Tests  1 failed | 1 passed (2)
```

Restored the backup and reran the same command.

```text
 Test Files  1 passed (1)
      Tests  2 passed (2)
```

## Acceptance self-check

- `npm run typecheck` exited 0. The compiler command printed `node node_modules/typescript7/bin/tsc --noEmit` with no diagnostics.
- `npx vitest run --maxWorkers=2 tests/renderer/components/roleDetailMemorySource.test.tsx tests/unit/services/roleAssets/roleMaterials.test.ts tests/renderer/components/roleMaterialsSection.test.tsx` reported `Test Files  3 passed (3)` and `Tests  7 passed (7)`.
- `npx vitest run --maxWorkers=2 tests/unit/tools/modules/lightMemory/memoryRead.test.ts tests/unit/tools/modules/file/listDirectory.test.ts tests/unit/host/sandbox/osSandboxPolicy.test.ts` reported `Test Files  3 passed (3)` and `Tests  47 passed (47)`.
- ESLint on changed TypeScript files exited 0 with no diagnostics.
- `npm run verify:browser-runtime` identified installed Chromium at `/usr/bin/chromium`. The affected Playwright suite ran with `npx playwright test --config tests/e2e/.role-materials-cloud.config.ts tests/e2e/roles-tab.spec.ts`. The temporary Cloud config extended the repo config with that executable, video disabled, and a 480-second server startup allowance for a cold build.
  ```text
  ✓  4 tests/e2e/roles-tab.spec.ts:126:1 › 角色详情可以添加和删除背景资料 (20.9s)
  4 passed (5.6m)
  ```
  The axe reporter listed 4 scans and 21 affected nodes across 3 rules (`color-contrast`, `document-title`, and `select-name`). The Playwright command exited 0.
- `RoleDetailPage.tsx` has 976 lines. `roles.ipc.ts` has 997 lines.
- Host Chinese error ratchet reported `✓ 等于基线，通过（未新增）`. Design system reported `✓ 设计系统门通过`. Renderer CJK ratchet reported `files=19/19 targets=110/110`. Attention budget reported `✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线`. Copy gate reported `✓ 文案门通过`.
- `PROMPT_RECEIPTS=1 npm run gates:fast` stopped at `▶ gates:fast inputs` with `✗ gates:fast FAILED: FAIL: private inputs missing.` The Cloud workspace lacks `code-agent-private-archive/eval` and has no configured answer root via `NEO_EVAL_ANSWERS_DIR`. Subsequent fast-gate checks did not run.
- `npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` printed `docs/eval/prompt-receipts/1ab9afce91e4ca65578633ad12126a34107a3900a054c8e2dcd932f2df0b4b58.json`. The queue owns receipt generation.

## 任务书缺什么、我假设了什么

- Materials appear in the Basic tab. The browser supplies file bytes from its picker. The host accepts up to 5 MiB and reads selectable PDF text through the existing local extractor. The fixture is Markdown. Link reading returns the saved URL for citation or an explicit later web lookup.
- Each material has an opaque ID and a small index record. A role discovers those IDs through MemoryRead using the trusted active role identity. Renderer CRUD is the user-facing management surface.
- Dependency bootstrap initially failed resolving `api.nuget.org` during the ONNX optional binary install. Retried with `ONNXRUNTIME_NODE_INSTALL=skip npm ci --replace-registry-host=always`. The system SQLite native smoke check passed.
