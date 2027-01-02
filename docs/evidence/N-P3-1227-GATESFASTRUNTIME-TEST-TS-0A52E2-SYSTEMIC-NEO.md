# N-P3-1227-GATESFASTRUNTIME-TEST-TS-0A52E2-SYSTEMIC-NEO

## 验收条件对照

### ① 2554e0314533ed62 · test, mutation

> ① FB-5717 在 tests/scripts、tests/unit/host/services/daemon、tests/unit/web 双工并跑与原单文件单工条件对照，分段计时，按复现消除共因或记录未复现，保留 CI 1500ms 超预算失败回执与所有时限，FB-6358 只改同文件诊断用例名，保留原脚本与断言，反向变异检出原通过行，

> ① FB-5717: compare the two-worker parallel run of `tests/scripts`, `tests/unit/host/services/daemon` and `tests/unit/web` with the original single-file, single-worker condition, with per-phase timing. Remove the common cause if it reproduces, or record that it did not. Keep the failing receipt for the CI 1500ms over-budget case and keep every time limit. FB-6358: change only the diagnostic case names in the same file, keep the original scripts and assertions, and show by reverse mutation that the original passing line is detected.
>    - Paste a table with every run: command, exit code, passed/failed/skipped counts, duration, load, slowest five `runFixture` calls with their phases. Quote full failure lines.
>    - Show that `tests-typecheck over budget under CI=true` still asserts exit status 1, `gate budget 1500ms exceeded` and gate status `failed`.
>    - `git diff origin/main -- tests/scripts/gatesFastRuntime.test.ts` shows no changed limit, script or assertion.

**FB-5717 — not reproduced.** Three loaded runs × 23 calls and three controls × 23 calls. All 25 cases in this file passed each time. Two invalid-slot cases call spawnSync directly. The loaded suites failed elsewhere. See the separate failure record below. FB-6358 passed the title scan and reverse mutation A.

Baseline `origin/main` 9a66782bc78d87d11ac6b15b50b92586a074fc88. Tested code 3113acd8de3dcb78dbfa2b55d5c469e33889664a throughout, except for the stated temporary probes and mutations. Linux, Node v24.22.3, Vitest 5.1.2. Run IDs below name local raw files in `/tmp/neo1227`. Logs are ephemeral. Line numbers refer to the original files. Evidence excerpts normalize the home prefix to `~`.

L1–L3 and C1–C3 ran serially with the same probe (instrumented test SHA-256 `96024fb65b5198c7b4b0fd2010f7bbda861bcca23d559bac5e78deb90ef720f8`). Each call used performance.now() from before mkdtemp through cleanup. JSONL append in finally followed cleanup. Git setup includes slot preparation. Checks include receipt parsing, HEAD, tree and status. Each ID.meta records the command on line 1, uptime before and after on lines 2–3 and exit on line 4. Each ID.jsonl:1–23 preserves the five phases, total, process exit, receipt durationMs, gates as [id,durationMs] and commands in receipt order.

- L = `npx vitest run tests/scripts tests/unit/host/services/daemon tests/unit/web --maxWorkers=2`
- C = `npx vitest run tests/scripts/gatesFastRuntime.test.ts --maxWorkers=1 --reporter=verbose`
- R = L after removing the probe and preparing the environment. S = L in a clean worktree after resolving the remaining setup issues. R and S are uninstrumented verification runs outside the timing comparison.


ID | Command | Exit | Passed/failed/skipped | Duration | Load 1/5/15 before → after | Raw summary
---|---|---|---|---|---|---
L1 | L | 1 | 3191/27/31 | 449.50s | 0.75, 0.23, 0.08 → 3.29, 2.37, 1.14 | L1.log:571–573
L2 | L | 1 | 3191/27/31 | 423.85s | 3.29, 2.37, 1.14 → 2.57, 2.43, 1.62 | L2.log:571–573
L3 | L | 1 | 3191/27/31 | 422.76s | 2.57, 2.43, 1.62 → 2.78, 2.53, 1.97 | L3.log:571–573
C1 | C | 0 | 25/0/0 | 38.39s | 2.78, 2.53, 1.97 → 2.01, 2.35, 1.93 | C1.log:31–33
C2 | C | 0 | 25/0/0 | 37.22s | 2.01, 2.35, 1.93 → 1.43, 2.15, 1.88 | C2.log:31–33
C3 | C | 0 | 25/0/0 | 37.86s | 1.43, 2.15, 1.88 → 1.20, 2.01, 1.84 | C3.log:31–33
R | R | 1 | 3216/2/31 | 426.74s | 1.01, 1.94, 1.82 → 2.06, 2.01, 1.88 | R.log:219–221
S | S | 0 | 3218/0/31 | 448.05s | 1.36, 1.64, 1.75 → 2.80, 2.37, 2.05 | S.log:175–177

Slowest five per run in descending order, ms. Case names match the verbose results in ②.

Raw call | Case | Build | Git | Runner | Checks | Cleanup | Total | Receipt
---|---|---|---|---|---|---|---|---
L1.jsonl:20 | a real failing test in a 16-file selection still fails vitest and the process | 2.27 | 36.83 | 3633.6 | 17.68 | 5.89 | 3696.27 | 3545
L1.jsonl:18 | 16 files: executes the exact full selection through real Vitest | 2.72 | 50.02 | 3223.75 | 9.06 | 2.28 | 3287.82 | 3148
L1.jsonl:1 | ① waits outside the src budget | 4.85 | 47.99 | 2964.55 | 8.83 | 1.87 | 3028.1 | 2893
L1.jsonl:13 | tests-typecheck over local budget with no error count: deferred-to-ci, exit zero, receipt says so | 1.37 | 36.95 | 2892.56 | 8.83 | 1.68 | 2941.4 | 2806
L1.jsonl:15 | tests-typecheck over budget under CI=true: failed, deferral not allowed | 1.61 | 44.64 | 2871.1 | 11.24 | 3.79 | 2932.39 | 2793
L2.jsonl:18 | 16 files: executes the exact full selection through real Vitest | 1.29 | 44.47 | 3017.47 | 7.92 | 1.72 | 3072.86 | 2942
L2.jsonl:13 | tests-typecheck over local budget with no error count: deferred-to-ci, exit zero, receipt says so | 1.79 | 42.76 | 2997.1 | 9.17 | 2.05 | 3052.86 | 2862
L2.jsonl:1 | ① waits outside the src budget | 2.25 | 43.03 | 2909.9 | 8.62 | 2.06 | 2965.87 | 2837
L2.jsonl:15 | tests-typecheck over budget under CI=true: failed, deferral not allowed | 2.15 | 48.72 | 2863.69 | 10.06 | 1.59 | 2926.21 | 2769
L2.jsonl:20 | a real failing test in a 16-file selection still fails vitest and the process | 1.62 | 60.19 | 2849.24 | 9.4 | 2.01 | 2922.46 | 2749
L3.jsonl:1 | ① waits outside the src budget | 16.27 | 68.6 | 3567.85 | 8.78 | 2.48 | 3663.98 | 3498
L3.jsonl:13 | tests-typecheck over local budget with no error count: deferred-to-ci, exit zero, receipt says so | 8.41 | 53.51 | 3023.91 | 10.67 | 1.54 | 3098.05 | 2946
L3.jsonl:18 | 16 files: executes the exact full selection through real Vitest | 10.37 | 58.64 | 2907.49 | 7.2 | 1.66 | 2985.36 | 2841
L3.jsonl:15 | tests-typecheck over budget under CI=true: failed, deferral not allowed | 8.36 | 59.52 | 2900.01 | 11.67 | 2.07 | 2981.63 | 2743
L3.jsonl:20 | a real failing test in a 16-file selection still fails vitest and the process | 9.63 | 54.09 | 2799.09 | 9.27 | 1.98 | 2874.06 | 2732
C1.jsonl:1 | ① waits outside the src budget | 14.42 | 65.87 | 3279.04 | 8.91 | 2.03 | 3370.27 | 3189
C1.jsonl:13 | tests-typecheck over local budget with no error count: deferred-to-ci, exit zero, receipt says so | 8.1 | 61.47 | 3053.07 | 9.97 | 2.22 | 3134.83 | 2970
C1.jsonl:18 | 16 files: executes the exact full selection through real Vitest | 12.59 | 54.85 | 2959.68 | 7.27 | 1.51 | 3035.89 | 2897
C1.jsonl:20 | a real failing test in a 16-file selection still fails vitest and the process | 11.37 | 53.58 | 2809.28 | 7.88 | 1.42 | 2883.52 | 2743
C1.jsonl:15 | tests-typecheck over budget under CI=true: failed, deferral not allowed | 8.66 | 55.13 | 2779.37 | 10.41 | 1.8 | 2855.38 | 2648
C2.jsonl:18 | 16 files: executes the exact full selection through real Vitest | 10.99 | 57.39 | 2953.28 | 7.58 | 1.78 | 3031.02 | 2883
C2.jsonl:1 | ① waits outside the src budget | 11.77 | 56.66 | 2919.91 | 8.41 | 1.62 | 2998.37 | 2841
C2.jsonl:13 | tests-typecheck over local budget with no error count: deferred-to-ci, exit zero, receipt says so | 9.13 | 82.35 | 2867.82 | 7.19 | 1.36 | 2967.86 | 2793
C2.jsonl:20 | a real failing test in a 16-file selection still fails vitest and the process | 10.84 | 53.39 | 2722.77 | 10.95 | 1.77 | 2799.72 | 2653
C2.jsonl:15 | tests-typecheck over budget under CI=true: failed, deferral not allowed | 9.68 | 55.24 | 2701.31 | 8.93 | 1.65 | 2776.79 | 2629
C3.jsonl:1 | ① waits outside the src budget | 18.54 | 92.46 | 3018.99 | 8.38 | 1.75 | 3140.13 | 2928
C3.jsonl:18 | 16 files: executes the exact full selection through real Vitest | 31.44 | 84.98 | 2876.81 | 8.1 | 1.56 | 3002.9 | 2797
C3.jsonl:15 | tests-typecheck over budget under CI=true: failed, deferral not allowed | 8.83 | 60.77 | 2881.38 | 9.74 | 1.42 | 2962.14 | 2807
C3.jsonl:13 | tests-typecheck over local budget with no error count: deferred-to-ci, exit zero, receipt says so | 9.28 | 56.29 | 2819.82 | 8.92 | 1.61 | 2895.92 | 2754
C3.jsonl:20 | a real failing test in a 16-file selection still fails vitest and the process | 14.94 | 56.97 | 2796.24 | 8.89 | 1.71 | 2878.76 | 2733

CI=true with a hanging tests-typecheck. Expected exit 1 and failed gate at 1500 ms. All six receipts match. The budget is inside the runner. Test assertions are in tests/scripts/gatesFastRuntime.test.ts:345–350. The spawn cap remains 60000 ms at line 174 and Vitest defaults remain 2 workers and 30000 ms at vitest.config.ts:56–57.

Raw call | Build | Git | Runner | Checks | Cleanup | Total | Receipt | tests-typecheck | Exit | Gate | Receipt ID
---|---|---|---|---|---|---|---|---|---|---|---
L1.jsonl:15 | 1.61 | 44.64 | 2871.1 | 11.24 | 3.79 | 2932.39 | 2793 | 1505 | 1 | failed | 29720987-a0e5-440f-b31e-1e4bf9054bb6
L2.jsonl:15 | 2.15 | 48.72 | 2863.69 | 10.06 | 1.59 | 2926.21 | 2769 | 1506 | 1 | failed | c536c7fb-9c0a-452b-a636-36293c85a075
L3.jsonl:15 | 8.36 | 59.52 | 2900.01 | 11.67 | 2.07 | 2981.63 | 2743 | 1507 | 1 | failed | ff0a127f-239c-4f04-9571-d16840cee7eb
C1.jsonl:15 | 8.66 | 55.13 | 2779.37 | 10.41 | 1.8 | 2855.38 | 2648 | 1515 | 1 | failed | 19cc9b1c-83d5-44c2-836b-3ffdc21a540b
C2.jsonl:15 | 9.68 | 55.24 | 2701.31 | 8.93 | 1.65 | 2776.79 | 2629 | 1506 | 1 | failed | 5712d36e-563f-409c-98ce-eeaaac0e564c
C3.jsonl:15 | 8.83 | 60.77 | 2881.38 | 9.74 | 1.42 | 2962.14 | 2807 | 1510 | 1 | failed | 04854da8-22c2-4171-ae30-e3ce09a3ec7c

Each ID.jsonl.receipt:3,6,137–144,347–348 records the ID, failed status, gate, error and elapsed time. Sample retained below. The inner repository hashes identify the synthetic Git fixture.

~~~json
{
  "schemaVersion": 2,
  "receiptId": "29720987-a0e5-440f-b31e-1e4bf9054bb6",
  "repo": "https://example.invalid/fixture.git",
  "workorder": null,
  "status": "failed",
  "startedAt": "2026-12-31T12:29:23.155Z",
  "finishedAt": "2026-12-31T12:29:25.947Z",
  "headSha": "418a9e596a28756fa78a58324b0099c340ed00ab",
  "treeSha": "0375624723e011cedc5b5fe1c749f063c1d36044",
  "baseSha": "c8693f45fd763ed53ea7ed6e0473e05ec9f74c0d",
  "mergeBaseSha": "c8693f45fd763ed53ea7ed6e0473e05ec9f74c0d",
  "policyVersion": 1,
  "budgetScale": 1,
  "policyHash": "513dbe4457e45eb8f2a6be4673c67344fa8a4b32789e8a3b0ee1c399ea65b198",
  "lockHash": "8a7bd9526e281c29829ab37345cad6942946bbe52869f979ad5f886071ba2af9",
  "privateInputsHash": "b8a5592ca5880d6ea5a661c7209d946715d626efd95e620120b45d3aa01dfe8b",
  "nodeVersion": "v24.22.3",
  "packageManager": {
    "name": "npm",
    "version": "11.19.1"
  },
  "signer": {
    "kind": "unsigned-local",
    "identity": null
  },
  "prNumber": null,
  "ci": {
    "status": "pending",
    "runs": []
  },
  "queueDurationMs": 0,
  "slot": {
    "kind": "independent-process",
    "pid": 7632
  },
  "gates": [
    {
      "id": "inputs",
      "budgetMs": 10000,
      "status": "passed",
      "reason": "required by policy/PR paths",
      "durationMs": 173,
      "overBudget": false
    },
    {
      "id": "provider",
      "budgetMs": 10000,
      "status": "passed",
      "reason": "required by policy/PR paths",
      "durationMs": 4,
      "overBudget": false
    },
    {
      "id": "private",
      "budgetMs": 30000,
      "status": "passed",
      "reason": "required by policy/PR paths",
      "durationMs": 26,
      "overBudget": false
    },
    {
      "id": "src-typecheck",
      "budgetMs": 45000,
      "status": "passed",
      "reason": "required by policy/PR paths",
      "durationMs": 129,
      "overBudget": false,
      "slotWaitMs": 0
    },
    {
      "id": "shell",
      "budgetMs": 10000,
      "status": "passed",
      "reason": "required by policy/PR paths",
      "durationMs": 25,
      "overBudget": false
    },
    {
      "id": "no-direct-app-exec",
      "budgetMs": 10000,
      "status": "passed",
      "reason": "required by policy/PR paths",
      "durationMs": 25,
      "overBudget": false
    },
    {
      "id": "shared-host-boundary",
      "budgetMs": 20000,
      "status": "passed",
      "reason": "required by policy/PR paths",
      "durationMs": 50,
      "overBudget": false
    },
    {
      "id": "user-visible-leak",
      "budgetMs": 20000,
      "status": "passed",
      "reason": "required by policy/PR paths",
      "durationMs": 43,
      "overBudget": false
    },
    {
      "id": "e2e-spec-routing",
      "budgetMs": 10000,
      "status": "passed",
      "reason": "required by policy/PR paths",
      "durationMs": 24,
      "overBudget": false
    },
    {
      "id": "commit-checks",
      "budgetMs": 45000,
      "status": "passed",
      "reason": "required by policy/PR paths",
      "durationMs": 160,
      "overBudget": false
    },
    {
      "id": "vitest",
      "budgetMs": 90000,
      "status": "passed",
      "reason": "required by policy/PR paths",
      "durationMs": 513,
      "overBudget": false,
      "slotWaitMs": 0
    },
    {
      "id": "package-typechecks",
      "budgetMs": 45000,
      "status": "passed",
      "reason": "required by policy/PR paths",
      "durationMs": 113,
      "overBudget": false,
      "slotWaitMs": 0
    },
    {
      "id": "tests-typecheck",
      "budgetMs": 1500,
      "status": "failed",
      "reason": "required by policy/PR paths",
      "durationMs": 1505,
      "overBudget": true,
      "slotWaitMs": 0
    }
  ],
  "commands": [
    {
      "argv": [
        "bash",
        "scripts/check-provider-symmetry.sh",
        "--quiet"
      ],
      "startedAt": "2026-12-31T12:29:23.329Z",
      "exit": 0,
      "durationMs": 4,
      "signal": null
    },
    {
      "argv": [
        "/opt/codex/runtimes/codex-primary-runtime/dependencies/node/bin/node",
        "scripts/ci/check-casebank-answers.mjs",
        "--require-private"
      ],
      "startedAt": "2026-12-31T12:29:23.334Z",
      "exit": 0,
      "durationMs": 25,
      "signal": null
    },
    {
      "argv": [
        "npm",
        "run",
        "typecheck"
      ],
      "startedAt": "2026-12-31T12:29:23.359Z",
      "exit": 0,
      "durationMs": 129,
      "signal": null
    },
    {
      "argv": [
        "/opt/codex/runtimes/codex-primary-runtime/dependencies/node/bin/node",
        "scripts/shell-fail-loud-lint.mjs"
      ],
      "startedAt": "2026-12-31T12:29:23.489Z",
      "exit": 0,
      "durationMs": 25,
      "signal": null
    },
    {
      "argv": [
        "/opt/codex/runtimes/codex-primary-runtime/dependencies/node/bin/node",
        "scripts/ci/check-no-direct-app-exec.mjs"
      ],
      "startedAt": "2026-12-31T12:29:23.514Z",
      "exit": 0,
      "durationMs": 25,
      "signal": null
    },
    {
      "argv": [
        "/opt/codex/runtimes/codex-primary-runtime/dependencies/node/bin/node",
        "scripts/ci/shared-host-boundary.mjs"
      ],
      "startedAt": "2026-12-31T12:29:23.539Z",
      "exit": 0,
      "durationMs": 50,
      "signal": null
    },
    {
      "argv": [
        "/opt/codex/runtimes/codex-primary-runtime/dependencies/node/bin/node",
        "scripts/ci/user-visible-leak.mjs"
      ],
      "startedAt": "2026-12-31T12:29:23.590Z",
      "exit": 0,
      "durationMs": 42,
      "signal": null
    },
    {
      "argv": [
        "/opt/codex/runtimes/codex-primary-runtime/dependencies/node/bin/node",
        "scripts/ci/check-e2e-spec-routing.mjs"
      ],
      "startedAt": "2026-12-31T12:29:23.633Z",
      "exit": 0,
      "durationMs": 24,
      "signal": null
    },
    {
      "argv": [
        "bash",
        "scripts/check-prompt-version-bump.sh",
        "--base",
        "c8693f45fd763ed53ea7ed6e0473e05ec9f74c0d",
        "--head",
        "418a9e596a28756fa78a58324b0099c340ed00ab"
      ],
      "startedAt": "2026-12-31T12:29:23.657Z",
      "exit": 0,
      "durationMs": 3,
      "signal": null
    },
    {
      "argv": [
        "/opt/codex/runtimes/codex-primary-runtime/dependencies/node/bin/node",
        "scripts/ci/gitleaks-gate.mjs",
        "--base",
        "c8693f45fd763ed53ea7ed6e0473e05ec9f74c0d",
        "--head",
        "418a9e596a28756fa78a58324b0099c340ed00ab",
        "--trusted-ref",
        "c8693f45fd763ed53ea7ed6e0473e05ec9f74c0d"
      ],
      "startedAt": "2026-12-31T12:29:23.660Z",
      "exit": 0,
      "durationMs": 26,
      "signal": null
    },
    {
      "argv": [
        "bash",
        "scripts/check-hardcoded-models.sh",
        "--file",
        "tests/unit/selected000.test.ts"
      ],
      "startedAt": "2026-12-31T12:29:23.687Z",
      "exit": 0,
      "durationMs": 3,
      "signal": null
    },
    {
      "argv": [
        "/opt/codex/runtimes/codex-primary-runtime/dependencies/node/bin/node",
        "node_modules/eslint/bin/eslint.js",
        "tests/unit/selected000.test.ts"
      ],
      "startedAt": "2026-12-31T12:29:23.690Z",
      "exit": 0,
      "durationMs": 127,
      "signal": null
    },
    {
      "argv": [
        "/opt/codex/runtimes/codex-primary-runtime/dependencies/node/bin/node",
        "node_modules/vitest/vitest.mjs",
        "run",
        "--config",
        "vitest.fast.config.ts"
      ],
      "startedAt": "2026-12-31T12:29:23.817Z",
      "exit": 0,
      "durationMs": 511,
      "signal": null
    },
    {
      "argv": [
        "npm",
        "--prefix",
        "packages/fixture",
        "run",
        "typecheck"
      ],
      "startedAt": "2026-12-31T12:29:24.329Z",
      "exit": 0,
      "durationMs": 113,
      "signal": null
    },
    {
      "argv": [
        "/opt/codex/runtimes/codex-primary-runtime/dependencies/node/bin/node",
        "scripts/tsc-tests-ratchet.mjs"
      ],
      "startedAt": "2026-12-31T12:29:24.442Z",
      "exit": null,
      "durationMs": 1504,
      "signal": "SIGKILL"
    }
  ],
  "selectedFiles": [
    "tests/unit/selected000.test.ts"
  ],
  "report": {
    "files": 1,
    "tests": 1,
    "passed": 1,
    "hash": "ee67692c71b754911b8d2ae6e3cba982cce6d2f8b910e7eb14f831ebbf2705f6"
  },
  "heavySlotLimit": null,
  "changedFiles": [
    "tests/unit/selected000.test.ts"
  ],
  "deletedFiles": [],
  "matchedRules": [],
  "manualRegressions": [],
  "packageChecks": [
    "packages/fixture"
  ],
  "testsTypecheck": true,
  "installedHash": "4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945",
  "regressionsHash": "4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945",
  "privateCheck": {
    "mode": "ran",
    "inputHash": "ab1a31e3d356402d5d1263c37a963a21c1b12cbb095dfd42209eadfcba946d16"
  },
  "error": "FAIL: gate budget 1500ms exceeded (gate tests-typecheck) in /opt/codex/runtimes/codex-primary-runtime/dependencies/node/bin/node scripts/tsc-tests-ratchet.mjs",
  "durationMs": 2793
}
~~~

L median phases in ms (build, Git, runner, checks, cleanup) [3.62, 48.72, 1632.17, 9.01, 1.77] and maximum total 3696.27 ms. Case ① src gate durations (ID.jsonl:1) [480, 440, 538] ms.

C median phases in ms (build, Git, runner, checks, cleanup) [11.39, 58.16, 1488.11, 8.41, 1.63] and maximum total 3370.27 ms. Case ① src gate durations (ID.jsonl:1) [506, 452, 457] ms.

The runner takes most of the measured time, including deliberate waits. No timing assertion failed. These samples cannot attribute the historical 30000 ms timeout or 1524 ms reading to CPU contention, runner internals or Git. No fixture reuse or runner change. If it recurs, collect these phases and command durations on the affected host alongside scheduler metrics.

### Failed initial suites · L1, L2, L3 and first verification R

Each expected a green suite. All three returned the same 27 failures in six other files. Identical full failure and error lines are quoted once with common line numbers. The initial shell used umask 0077 (0600 = 384 instead of expected 0644 = 420), lacked gitleaks and sqlite3 on PATH and had no Playwright cache executable. PID 1 was tail with unreaped zombies, a possible explanation for the LSP check. R used umask 0022, repository-pinned Gitleaks 8.30.1, Debian sqlite3 3.46.1, system Chromium 156 linked under a temporary HOME and tini -s for child reaping. These were changed together. No tests or configuration were edited to fix those failures.


L1.log

~~~text
214: FAIL  tests/scripts/esbuildExecutableArtifacts.test.ts > esbuild artifact executable modes > keeps worker-sandbox non-executable because it has no shebang
215:AssertionError: expected 384 to be 420 // Object.is equality
233: FAIL  tests/scripts/esbuildExecutableArtifacts.test.ts > esbuild artifact executable modes > keeps webServer non-executable because it has no shebang
234:AssertionError: expected 384 to be 420 // Object.is equality
252: FAIL  tests/scripts/esbuildExecutableArtifacts.test.ts > esbuild artifact executable modes > keeps bridge non-executable because it has no shebang
253:AssertionError: expected 384 to be 420 // Object.is equality
271: FAIL  tests/scripts/esbuildExecutableArtifacts.test.ts > esbuild artifact executable modes > keeps test-runner non-executable because it has no shebang
272:AssertionError: expected 384 to be 420 // Object.is equality
290: FAIL  tests/scripts/gitleaksGate.test.ts > scripts/ci/gitleaks-gate.mjs > allows #5455/#5395/#5433 false-positive regressions in staged and PR diffs
291:AssertionError: sensitive-scan-error: gitleaks binary not found
292:: expected 2 to be +0 // Object.is equality
310: FAIL  tests/scripts/gitleaksGate.test.ts > scripts/ci/gitleaks-gate.mjs > blocks real credentials with RuleID + File + Line and zero plaintext
311:AssertionError: expected 2 to be 1 // Object.is equality
329: FAIL  tests/scripts/gitleaksGate.test.ts > scripts/ci/gitleaks-gate.mjs > blocks explicit sensitivity markers without printing line text
330:AssertionError: expected 2 to be 1 // Object.is equality
348: FAIL  tests/scripts/gitleaksGate.test.ts > scripts/ci/gitleaks-gate.mjs > refuses candidate PR self-allowlisting via .gitleaks.toml, .gitleaksignore, subdir/case variants, or gitleaks:allow
349:AssertionError: expected 2 to be 1 // Object.is equality
367: FAIL  tests/scripts/gitleaksGate.test.ts > scripts/ci/gitleaks-gate.mjs > honors trusted base .gitleaksignore and fails closed on symlinked allowlist or missing gitleaks
368:AssertionError: sensitive-scan-error: gitleaks binary not found
369:: expected 2 to be +0 // Object.is equality
387: FAIL  tests/scripts/gitleaksGate.test.ts > scripts/ci/gitleaks-gate.mjs > allows pure deletion, env-var replacement, and edits outside unchanged pre-existing secrets
388:AssertionError: sensitive-scan-error: gitleaks binary not found
389:: expected 2 to be +0 // Object.is equality
407: FAIL  tests/scripts/gitleaksGate.test.ts > scripts/ci/gitleaks-gate.mjs > does not swallow +++ hunk body lines or collide a/key.txt with key.txt
408:AssertionError: expected 2 to be 1 // Object.is equality
426: FAIL  tests/scripts/gitleaksGate.test.ts > prompt-gate receipt digests > allows matching evaluationKey in staged and PR diffs
427:AssertionError: sensitive-scan-error: gitleaks binary not found
428:: expected 2 to be +0 // Object.is equality
446: FAIL  tests/scripts/gitleaksGate.test.ts > prompt-gate receipt digests > blocks matching evaluationKey in nested receipt path in staged and PR diffs
447: FAIL  tests/scripts/gitleaksGate.test.ts > prompt-gate receipt digests > blocks non-digest evaluationKey in staged and PR diffs
448: FAIL  tests/scripts/gitleaksGate.test.ts > prompt-gate receipt digests > blocks hex apiKey in receipt in staged and PR diffs
449: FAIL  tests/scripts/gitleaksGate.test.ts > prompt-gate receipt digests > blocks evaluationKey in incorrectly named file in staged and PR diffs
450: FAIL  tests/scripts/gitleaksGate.test.ts > prompt-gate receipt digests > blocks hex apiKey in src in staged and PR diffs
451: FAIL  tests/scripts/gitleaksGate.test.ts > prompt-gate receipt digests > blocks GitHub PAT in receipt in staged and PR diffs
452:AssertionError: sensitive-scan-error: gitleaks binary not found
453:: expected 2 to be 1 // Object.is equality
471: FAIL  tests/scripts/nightlyReport.test.ts > nightly report case-table surface > renders the 13-column header with 标题/模块/验收面/影响程度/触发频率/优先级 verbatim per case
472:Error: browserType.launch: Executable doesn't exist at ~/.cache/ms-playwright/chromium_headless_shell-1223/chrome-headless-shell-linux64/chrome-headless-shell
492: FAIL  tests/scripts/popplerReleaseGate.test.ts > Poppler release hard gate > rejects changed, missing and unmanifested extracted files
493:PopplerReleaseGateError: Extracted Poppler sidecar mode mismatch for compliance/licenses/poppler/COPYING
506: FAIL  tests/scripts/popplerReleaseGate.test.ts > Poppler release hard gate > tolerates code-signed Mach-O byte drift only in signed mode
507:PopplerReleaseGateError: Extracted Poppler sidecar mode mismatch for compliance/licenses/poppler/COPYING
520: FAIL  tests/scripts/popplerReleaseGate.test.ts > Poppler release hard gate > allows only the lock-pinned embedded manifest outside the sidecar file list
521:PopplerReleaseGateError: Extracted Poppler sidecar mode mismatch for compliance/licenses/poppler/COPYING
534: FAIL  tests/unit/web/sigtermUnderInjection.test.ts > SIGTERM while a fault is being injected > LSP: initializeLSPManager pending on a never-answering stub → SIGTERM exits within the shell grace, stub not orphaned
535:AssertionError: stub LSP process stayed orphaned: expected false to be true // Object.is equality
553: FAIL  tests/unit/web/webStartupAudioRetention.test.ts > 启动期音频保留清扫（采集关闭） > kickoffStartupRetention 清掉过期 wav 与其 audio_segments 行，保留期内的不动
554: FAIL  tests/unit/web/webStartupAudioRetention.test.ts > 启动期音频保留清扫（采集关闭） > 清扫失败只留痕不炸启动：其余保留清理照常触发，文件不被误删
555: FAIL  tests/unit/web/webStartupAudioRetention.test.ts > 启动期音频保留清扫（采集关闭） > kickoffStartupRetention 立即清理已转写的新近 wav、清理超 24h 失败 wav、保留 24h 内失败 wav，并记录清扫完成计数与移除空日期目录
556: FAIL  tests/unit/web/webStartupAudioRetention.test.ts > 启动期音频保留清扫（采集关闭） > sweepCapturedAudio 直接清理已转写的新近 wav 并推进 getAudioCaptureStatus().retention 计数与时间戳
557:Error: spawnSync sqlite3 ENOENT
~~~


R.log

~~~text
182: FAIL  tests/scripts/esbuildExecutableArtifacts.test.ts > esbuild artifact executable modes > keeps webServer non-executable because it has no shebang
183:AssertionError: expected 384 to be 420 // Object.is equality
201: FAIL  tests/scripts/nightlyReport.test.ts > nightly report case-table surface > renders the 13-column header with 标题/模块/验收面/影响程度/触发频率/优先级 verbatim per case
202:Error: page.goto: net::ERR_BLOCKED_BY_ADMINISTRATOR at file:///tmp/code-agent-vitest-run-A6g7OT/nightly-report-home-6A2u4w/Downloads/ai/code-agent-private-archive/docs/features/context-health-compaction/acceptance/2026-09-07.html
~~~

R still failed two tests. esbuild.config.ts:204 copies src/web/webServerBootstrap.cjs, which had mode 0600 in the original checkout. Chromium rejected the local report. The Playwright CDN returned 403 Domain forbidden (browser.log:2). S ran L directly from a fresh detached worktree at the same code commit with umask 0022, the same dependencies and test utilities, and standalone Chromium 148.0.7778.0 (@sparticuz/chromium 148.0.0) for Playwright. No tracked mode, package or browser setting changed.

### ② 20464f02db857116 · test

> ② 同一工具回归一次覆盖，真错误照常检出且通过标题不再携带模拟报错。

> ② One regression of the same tool covers both items: real errors are still caught, and passing titles no longer carry simulated errors.
>    - Run `NO_COLOR=1 npx vitest run tests/scripts/gatesFastRuntime.test.ts --maxWorkers=1 --reporter=verbose > "$out/titles.log" 2>&1` (`$out` is your output directory outside the repo). The whole file passes and all three labels appear on passing lines.
>    - `grep -nE '✓.*(error TS[0-9]+|Found [0-9]+ errors?|console\.|process\.stdout)' "$out/titles.log"` prints nothing and exits 1.

Passed on the restored build. titles.cmd:2 = 0, scan.cmd:2 = 1, scan.log empty. Each row below gives the input and assertion in tests/scripts/gatesFastRuntime.test.ts, expected result and individual observed Vitest result from titles.log. A passing negative case means the runner rejected the input as asserted.


Source line | Expected | titles.log line and observed pass
---|---|---
200 | Slot wait ≥1000 ms, src <1500 ms, exit 0 | 4: ✓ heavy gate slots > ① waits outside the src budget 3062ms
212 | Dead PID replaced in <1000 ms, owner observed, slot removed | 5: ✓ heavy gate slots > ② replaces a SIGKILLed holder immediately with the runner pid 894ms
226 | Malformed slot reclaimed, replacement retained, exit 1 | 6: ✓ heavy gate slots > reclaims malformed slots and preserves a replacement owner on release 441ms
236 | Live holder causes slot wait timeout, duration 0, no deferral | 7: ✓ heavy gate slots > ③ reports slot wait timeout with live holder 1352ms
248 | CI leaves live slot intact, no wait, exit 0 | 8: ✓ heavy gate slots > ④ bypasses all slot files on CI with a live holder 1355ms
259 | Reject 0 as invalid, exit 1 | 9: ✓ heavy gate slots > ⑤ rejects invalid slot count 0 65ms
259 | Reject abc as invalid, exit 1 | 10: ✓ heavy gate slots > ⑤ rejects invalid slot count abc 64ms
273 | 17 selected, only Vitest deferred, full receipt, exit 0 | 11: ✓ fast gate runner deferral > 17 files: inputs passes, only vitest defers, full receipt persists and exit is zero 875ms
290 | Local hang deferred with scaled budget | 12: ✓ fast gate runner deferral > ⑥ src local timeout defers with the scaled gate budget 2343ms
300 | Failure count on stderr, src failed, no deferral | 13: ✓ fast gate runner deferral > ⑥ src error count fails locally 428ms
309 | stderr count survives hang, failed, exit 1, budget error, no deferral | 14: ✓ fast gate runner deferral > ⑥ src timeout after diagnostic on stderr error count fails locally 1865ms
310 | Split stdout count survives hang, failed, exit 1, budget error, no deferral | 15: ✓ fast gate runner deferral > ⑥ src timeout after diagnostic on split stdout error count fails locally 1867ms
311 | stdout TS2322 survives hang, failed, exit 1, budget error, no deferral | 16: ✓ fast gate runner deferral > ⑥ src timeout after diagnostic on stdout compiler diagnostic fails locally 1845ms
321 | CI src hang failed, exit 1, no deferral | 17: ✓ fast gate runner deferral > ⑥ src CI timeout fails 1857ms
329 | Local tests hang deferred, receipt passed, exit 0 | 18: ✓ fast gate runner deferral > tests-typecheck over local budget with no error count: deferred-to-ci, exit zero, receipt says so 2798ms
338 | Ratchet over baseline fails, exit 1, no deferral | 19: ✓ fast gate runner deferral > tests-typecheck with new errors over baseline: failed, not deferred 1308ms
345 | CI tests hang fails, exit 1, 1500 ms error | 20: ✓ fast gate runner deferral > tests-typecheck over budget under CI=true: failed, deferral not allowed 2797ms
352 | 3 wrappers run and 15 defer | 21: ✓ fast gate runner deferral > 18 mixed files: only the 3 tests/wrappers files run locally, the 15 CI-covered ones defer 1524ms
362 | Reject 17 wrappers at inputs with no commands | 22: ✓ fast gate runner deferral > 17 files that PR CI does not run (tests/wrappers): rejected, never deferred 182ms
371 | 16 local tests in report, no deferral | 23: ✓ fast gate runner deferral > 16 files: executes the exact full selection through real Vitest 2996ms
381 | Reject 201 inputs, no truncation or commands | 24: ✓ fast gate runner deferral > 201 files: inputs fails with the existing hard-limit message 222ms
390 | Real Vitest assertion 1 vs 2 fails, exit 1, failed receipt | 25: ✓ fast gate runner deferral > a real failing test in a 16-file selection still fails vitest and the process 2705ms
400 | Prior hidden lock rewrite reported once, exit 0 | 26: ✓ fast gate runner deferral > shared hidden lock rewritten before the run: fixture worktree stays green and prints the rewrite note 1485ms
409 | Concurrent rewrite tolerated without input drift | 27: ✓ fast gate runner deferral > shared hidden lock rewritten during the run: fixture worktree stays green without inputs drift 1489ms
417 | Reject installed version drift with versions and npm ci hint | 28: ✓ fast gate runner deferral > installed package version differs from the lock: fixture worktree fails with package, versions and npm ci hint 339ms

titles.log

~~~text
30: Test Files  1 passed (1)
31:      Tests  25 passed (25)
33:   Duration  36.39s (tests 100%)
~~~

## 反向变异

> ③ Reverse mutations. Paste raw red lines under `## 反向变异`. Restore each from a backup copy, not `git checkout -- <file>`, then rerun to green.
>    - a. Restore the old title and table: the scan in ② prints the original `error TS2322` passing line.
>    - b. In a temporary edit of `scripts/gates-fast.mjs`, drop `error.hasDiagnostic ||` from the rethrow condition: the three labelled cases go red.
>    - c. In a temporary edit of the same condition, drop `|| isCi(process.env)`: the `tests-typecheck over budget under CI=true` case goes red.
>    - After restoring, `git diff --exit-code origin/main -- scripts/gates-fast.mjs` exits 0.

Restored from byte copies `new` and `runner` after each mutation. A uses the pre-edit backup `old`. Commands use NO_COLOR=1 plus C with `-t 'src timeout after diagnostic'` for A/B or `-t 'tests-typecheck over budget under CI=true'` for D (③c). Vitest reports unselected cases as skipped only for focused mutations. The complete restored file ran without filtering. Mutation inputs are the original table at baseline lines 309–312 and the rethrow conditions in B.patch:9–10 and D.patch:9–10. The same assertions ran before and after restoration.

### ③a · Old names pass Vitest but violate the scan. A_scan.cmd:2 = 0. After restoration A_ok_scan.cmd:2 = 1 with no matches.


A_scan.log

~~~text
1:14: ✓ tests/scripts/gatesFastRuntime.test.ts > fast gate runner deferral > ⑥ src timeout after diagnostic on stderr fails locally (console.error('Found 3 errors');) 1987ms
2:15: ✓ tests/scripts/gatesFastRuntime.test.ts > fast gate runner deferral > ⑥ src timeout after diagnostic on stdout fails locally (process.stdout.write('Found 1 '); setTimeout(() => process.stdout.write('error.'), 50);) 1892ms
3:16: ✓ tests/scripts/gatesFastRuntime.test.ts > fast gate runner deferral > ⑥ src timeout after diagnostic on stdout fails locally (console.log('src/a.ts(1,1): error TS2322: incompatible');) 1908ms
~~~

A.cmd:2 exit 0

A.log

~~~text
14: ✓ tests/scripts/gatesFastRuntime.test.ts > fast gate runner deferral > ⑥ src timeout after diagnostic on stderr fails locally (console.error('Found 3 errors');) 1987ms
15: ✓ tests/scripts/gatesFastRuntime.test.ts > fast gate runner deferral > ⑥ src timeout after diagnostic on stdout fails locally (process.stdout.write('Found 1 '); setTimeout(() => process.stdout.write('error.'), 50);) 1892ms
16: ✓ tests/scripts/gatesFastRuntime.test.ts > fast gate runner deferral > ⑥ src timeout after diagnostic on stdout fails locally (console.log('src/a.ts(1,1): error TS2322: incompatible');) 1908ms
31:      Tests  3 passed | 22 skipped (25)
~~~

A_ok.cmd:2 exit 0

A_ok.log

~~~text
14: ✓ tests/scripts/gatesFastRuntime.test.ts > fast gate runner deferral > ⑥ src timeout after diagnostic on stderr error count fails locally 2049ms
15: ✓ tests/scripts/gatesFastRuntime.test.ts > fast gate runner deferral > ⑥ src timeout after diagnostic on split stdout error count fails locally 1882ms
16: ✓ tests/scripts/gatesFastRuntime.test.ts > fast gate runner deferral > ⑥ src timeout after diagnostic on stdout compiler diagnostic fails locally 1856ms
31:      Tests  3 passed | 22 skipped (25)
~~~

### ③b · Removed the diagnostic guard at scripts/gates-fast.mjs:194. Expected three failures at the failed-status assertion.

B.cmd:2 exit 1

B.log

~~~text
14: × tests/scripts/gatesFastRuntime.test.ts > fast gate runner deferral > ⑥ src timeout after diagnostic on stderr error count fails locally 3208ms
16: × tests/scripts/gatesFastRuntime.test.ts > fast gate runner deferral > ⑥ src timeout after diagnostic on split stdout error count fails locally 2805ms
18: × tests/scripts/gatesFastRuntime.test.ts > fast gate runner deferral > ⑥ src timeout after diagnostic on stdout compiler diagnostic fails locally 2878ms
35: FAIL  tests/scripts/gatesFastRuntime.test.ts > fast gate runner deferral > ⑥ src timeout after diagnostic on stderr error count fails locally
36: FAIL  tests/scripts/gatesFastRuntime.test.ts > fast gate runner deferral > ⑥ src timeout after diagnostic on split stdout error count fails locally
37: FAIL  tests/scripts/gatesFastRuntime.test.ts > fast gate runner deferral > ⑥ src timeout after diagnostic on stdout compiler diagnostic fails locally
38:AssertionError: expected 'deferred-to-ci' to be 'failed' // Object.is equality
43: ❯ tests/scripts/gatesFastRuntime.test.ts:315:28
55:      Tests  3 failed | 22 skipped (25)
~~~

B_ok.cmd:2 exit 0

B_ok.log

~~~text
14: ✓ tests/scripts/gatesFastRuntime.test.ts > fast gate runner deferral > ⑥ src timeout after diagnostic on stderr error count fails locally 1915ms
15: ✓ tests/scripts/gatesFastRuntime.test.ts > fast gate runner deferral > ⑥ src timeout after diagnostic on split stdout error count fails locally 1895ms
16: ✓ tests/scripts/gatesFastRuntime.test.ts > fast gate runner deferral > ⑥ src timeout after diagnostic on stdout compiler diagnostic fails locally 1863ms
31:      Tests  3 passed | 22 skipped (25)
~~~

### ③c · Removed the CI guard at the same line. Expected failure at the exit 1 assertion.

D.cmd:2 exit 1

D.log

~~~text
20: × tests/scripts/gatesFastRuntime.test.ts > fast gate runner deferral > tests-typecheck over budget under CI=true: failed, deferral not allowed 3058ms
33: FAIL  tests/scripts/gatesFastRuntime.test.ts > fast gate runner deferral > tests-typecheck over budget under CI=true: failed, deferral not allowed
34:AssertionError: expected +0 to be 1 // Object.is equality
42: ❯ tests/scripts/gatesFastRuntime.test.ts:347:27
54:      Tests  1 failed | 24 skipped (25)
~~~

D_ok.cmd:2 exit 0

D_ok.log

~~~text
20: ✓ tests/scripts/gatesFastRuntime.test.ts > fast gate runner deferral > tests-typecheck over budget under CI=true: failed, deferral not allowed 3093ms
31:      Tests  1 passed | 24 skipped (25)
~~~

runnerdiff.cmd:1–2 · `git diff --exit-code origin/main -- scripts/gates-fast.mjs` exited 0 with empty output. Test diff follows.

diff.log

~~~text
1:diff --git a/tests/scripts/gatesFastRuntime.test.ts b/tests/scripts/gatesFastRuntime.test.ts
2:index 145623f4b..67f21c54f 100644
3:--- a/tests/scripts/gatesFastRuntime.test.ts
4:+++ b/tests/scripts/gatesFastRuntime.test.ts
5:@@ -306,10 +306,10 @@ describe('fast gate runner deferral', () => {
6:   }, 30000);
7:
8:   it.each([
9:-    ['stderr', "console.error('Found 3 errors');", 'Found 3 errors'],
10:-    ['stdout', "process.stdout.write('Found 1 '); setTimeout(() => process.stdout.write('error.'), 50);", 'Found 1 error.'],
11:-    ['stdout', "console.log('src/a.ts(1,1): error TS2322: incompatible');", 'error TS2322'],
12:-  ])('⑥ src timeout after diagnostic on %s fails locally (%s)', (stream, script, diagnostic) => {
13:+    ['stderr error count', 'stderr', "console.error('Found 3 errors');", 'Found 3 errors'],
14:+    ['split stdout error count', 'stdout', "process.stdout.write('Found 1 '); setTimeout(() => process.stdout.write('error.'), 50);", 'Found 1 error.'],
15:+    ['stdout compiler diagnostic', 'stdout', "console.log('src/a.ts(1,1): error TS2322: incompatible');", 'error TS2322'],
16:+  ])('⑥ src timeout after diagnostic on %s fails locally', (_label, stream, script, diagnostic) => {
17:     const { result, receipt, srcGate } = runFixture(1, false, undefined, { src: script + hang, srcBudgetMs: 1500 });
18:     expect(stream === 'stdout' ? result.stdout : result.stderr).toContain(diagnostic);
19:     expect(srcGate.status).toBe('failed');
~~~

### ④ Expected gain

> ④ Expected gain: maintainers reading a build log see simulated errors on no passing line of this file, and the parallel-run timeout has either a measured, removed cause or an honest "not reproduced" record — proven by the raw output of ① and ②. State that older logs and the classifier are still covered only by the -FLEET ticket.

Passed for this file. Zero matches across 25 passing titles vs three with the original names. The real failing selection still fails internally (line 390). FB-5717 was not reproduced. Older logs and the classifier remain solely with N-P3-1227-GATESFASTRUNTIME-TEST-TS-0A52E2-SYSTEMIC-FLEET.

## Acceptance self-check

### Passed locally

S.log:175–177 shows 3218 passed, 0 failed, 31 skipped in 448.05s. S.log:171–172 also printed `Error: in prepare, file is not a database (26)` twice with no failed test. This suite summary makes no claim about the origin of that stderr. After S, a ps scan of live processes for Vitest, gates-fast, fixture directories, holders, check scripts and the LSP stub returned no matches (live.log empty). Defunct entries under PID 1 are exited. The temporary worktree was removed.

Static-contract, hermetic-protocol and fault-injection. Run IDs identify log and command file pairs. Commands expected exit 0 and returned 0 (line 2 in each .cmd). scan deliberately expects 1. The only code change is four lines replaced at 309–312. No exports added. The file has 428 lines. No changes to budgets, policy, config, workflows or classifier.

- target · `npx vitest run tests/scripts/gatesFastRuntime.test.ts` · exit 0

target.log

~~~text
2: RUN  v5.1.2 /workspace/code-agent
5: Test Files  1 passed (1)
6:      Tests  25 passed (25)
7:   Start at  12:58:45
8:   Duration  36.75s (tests 100%)
~~~

- lint · `npx eslint tests/scripts/gatesFastRuntime.test.ts` · exit 0 (empty output)
- types · `npm run typecheck` · exit 0

types.log

~~~text
2:> code-agent@0.35.0 typecheck
3:> node node_modules/typescript7/bin/tsc --noEmit
~~~

- path · `npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` · exit 0

path.log

~~~text
1:docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json
~~~

- inputs · `node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"` · exit 0

inputs.log

~~~text
1:MISSING
~~~

### Unrun or pending

- [ ] NOT_RUN gates:fast / private-inputs / mini. The single repository-root probe returned MISSING (inputs.log:1). Full gate pending downstream on delivered HEAD.
- [ ] `python3 -I ~/work/fleet-console/mini/bin/mq-focus.py tests/scripts tests/scripts/gatesFastRuntime.test.ts` is mini-only and unrun per Cloud instructions. The direct parallel runs above are separate evidence.
- [ ] CI typecheck on final HEAD and queue checks pending. CI proves only explicit job requirements. No local full-repo test, lint or knip run. No prompt evaluation or manual receipt edit.
- Playwright E2E and model runs are inapplicable to a test title change. The existing nightlyReport unit test uses Playwright inside the three-directory scope.

## 任务书缺什么、我假设了什么

The stability lane crosses into tests/scripts because this file itself prints the script and owns the timed fixture. Regression scope covers all cases in that file, the prescribed three directories and the guard mutations. The archive did not supply phase data or matching host load. Uptime averages measure the host and do not prove contention. Temporary instrumentation was removed by copying the title commit backup before any mutation. The extra runs address unrelated setup failures and do not replace the original samples. The prompt change note records zero model-visible impact.
