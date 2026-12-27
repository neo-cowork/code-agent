# N-LIVE-PAGE-USER-STATE

Baseline `b981235e38af72d19d49979ce1bca08815a0c57d` was fetched from `origin/main` at the start of the run. Feature branch `mq/live-page-user-state`.

## Acceptance evidence

> ① `PreviewPanel` iframe communicates checkbox/note edits over a nonce-validated `postMessage` channel to host without exposing `__CODE_AGENT_TOKEN__` or other host credentials; host validates path boundaries and persists state to a sibling sidecar file.

The renderer test checks nonce-bound hydration and scoped IPC. Host tests exercise the real workspace handler and inspect the compact sibling JSON. The iframe has an opaque origin. The renderer checks that origin, the active frame window and a random per-document nonce before invoking IPC. It takes the path from the preview, and returns saved data over a port owned by the requesting document. Host transport authentication stays in the existing IPC layer.

> ② Reopening the HTML artifact restores saved checkboxes and notes, and running a standing refresh via `artifactStandingRefresh.ts` preserves existing user edits instead of wiping them.

Renderer tests cover pending edits followed by a reopen with a fresh nonce. Standing-refresh tests use real files and confirm that a removed sidecar is restored, newer edits made during the run take precedence, and the regenerated artifact can be published without embedding notes in its HTML.

> ③ Security & reverse checks: forged nonce, wrong message source, or path-traversal target is rejected by host with zero disk writes; ordinary static HTML previews render without regression.

The renderer test observes zero additional IPC calls for a forged nonce, wrong source, wrong origin or caller-supplied path. The host tests check directory contents after rejecting traversal, outside paths, oversized state and escaping links. The static HTML regression test checks the rendered source and sandbox permissions.

> ④ Automated tests cover ①–③ (unit + renderer + standing-refresh tests; Playwright check with pre-installed Chromium if web preview runs). Reverse mutation: disable path/nonce validation or sidecar preservation on a backed-up copy, run vitest to paste raw red lines, restore from backup, and rerun to green.

Three safeguards were temporarily disabled together on backed-up files. Vitest exited 1 and reported the following lines.

```text
 FAIL  tests/unit/cron/artifactStandingRefresh.test.ts > artifactStandingRefresh host 执行段 > restores the pre-refresh sidecar if regeneration removed it
AssertionError: expected {} to deeply equal { first: true, second: true, …(1) }
 FAIL  tests/renderer/components/previewPanel.htmlLocality.test.tsx > StaticHtmlPreview user state > hydrates on reopen and forwards only validated edits for the renderer-bound artifact
AssertionError: expected "vi.fn()" to be called 1 times, but got 2 times
 FAIL  tests/unit/services/artifactUserState.test.ts > artifact user-state workspace handler > rejects traversal even when it resolves within the workspace, and cannot write outside
AssertionError: promise resolved "undefined" instead of rejecting
 Test Files  3 failed (3)
      Tests  3 failed | 30 passed (33)
```

After restoring the three files from backup, the full targeted command passed.

```text
 Test Files  5 passed (5)
      Tests  188 passed (188)
```

> ⑤ Expected gain: Checkboxes and notes edited inside HTML dashboards/checklists persist across reopen and survive automatic standing refreshes, proven by end-to-end bridge and standing-refresh tests.

Chromium exercised two checkbox edits and a note through the real preview, web IPC and disk sidecar, then reopened both the original and updated HTML. Standing-refresh tests cover preserving newer edits made mid-refresh. Notes use textareas or text inputs marked with `data-user-state`. Field identity uses `data-user-state`, `id`, or `name`, with an occurrence fallback for anonymous or duplicate controls. Refreshes that reorder anonymous controls need stable identifiers to keep edits attached to the intended fields. Historical versions selected in the preview omit the editing bridge.

## Local check summaries

- `npm run typecheck` passed. The independent tests and scripts ratchet reported `tests+scripts TypeScript errors current=0 baseline=0 delta=0`.
- `npx vitest run --maxWorkers=2` passed 188 tests in 5 files. The run included `previewPanel.htmlLocality.test.tsx`, `artifactStandingRefresh.test.ts`, `artifactStandingRefreshSettlement.test.ts`, `artifactUserState.test.ts`, and `domainRouteParity.test.ts`.
- `npx eslint <changed TypeScript files>` exited 0 with no diagnostics.
- `npm run verify:browser-runtime && npm run test:e2e:workbench-overview` passed with preinstalled `/usr/bin/chromium`. The browser used task-local Playwright cache links and video capture was disabled. Playwright summary `3 passed (2.9m)`. The accessibility reporter recorded 3 scans, 5 rules with violations and 31 violating nodes.
- `node scripts/host-chinese-error-ratchet.mjs && node scripts/check-design-system.mjs && node scripts/attention-budget-ratchet.mjs` passed.
  - `[host-chinese-error-ratchet] ✓ 等于基线，通过（未新增）`
  - `✓ 设计系统门通过`
  - `[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线`
- `PreviewPanel.tsx` went from 1,041 to 1,039 lines.
- `npm run gates:fast` stopped at `inputs` with `FAIL: private inputs missing`. No `NEO_EVAL_ANSWERS_DIR` was provided, and neither sibling location for `code-agent-private-archive/eval` existed. The gate stopped before provider, private answer validation, source and test typechecks, shell, direct app exec, commit lint, selected Vitest, package typechecks, shared-host boundary and user-visible leak stages. Provider symmetry, shell fail-loud, direct app exec, shared-host boundary, user-visible leak, source and test typechecks, changed-file lint, prompt-version, hardcoded-model and targeted Vitest passed independently. Private answer validation and the complete receipt-bound fast gate remain pending.

证据档位：static-contract + hermetic-protocol + fault-injection + real-runtime
