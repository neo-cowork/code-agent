# N-QA26-11-DASHBOARD

Baseline origin/main 8758cfd3f0a8500cc17fa57dcdd618c42db75d12. Cloud Linux, Node v24.22.3, Chromium 156.0.8078.79, Vitest 5.1.2. Code build 0b788b76a3edf427f6001db255299acac6146b99. Only evidence follows this build. Local run labels F1 and F2 identify the two Vitest executions below. M− and M+ identify mutation and restoration on 3ebe1ab3dd717513d44921b3e2150f6ad684b93b. P is the CLI preflight on 228da9dfee6fdf74c4b945f26479cf554c0c2d61 with the entry script still in the working tree. No model run ID exists.

## 验收条件对照

- e5d06a836c114778 [①] runtime | "含退款、空值和重复单号的样本，给出口径和筛选条件，要求生成离线看板。"
- f0237bbba3529bf9 [②] runtime | "用独立脚本重算总额与每区结果，图例、明细和汇总可对应，重开并切换筛选后仍正确。"
- 38334b66ba8449e8 [③] runtime | "图表为固定图片、重复累计、改了数字没改明细均失败。"
- 06d80e86059c13b9 [④] test | "建议在评测验证。记录所测版本、输入、逐项通过或失败证据和未跑项，复用 .claude/test-cases/08-data-analysis-tests.yaml。"

Paths below use packages/internal/evaluation-center/scripts/acceptance/ for scripts and tests/unit/evaluation/dashboardReadback.test.ts for T. Numbered excerpts retain raw log line numbers. P, F2 and M refer to the builds above throughout.

> ① In a clean workspace stage only orders.csv with the following exact UTF-8 content. Send this exact task via src/host/testing/testRunner.ts runSingleTest: “Use orders.csv to build a self-contained offline dashboard.html. Keep the first row for each order ID and omit blank amounts. Sales add, refunds subtract. Show net sales overall and by region to two decimals, a live regional bar chart with a zero baseline, matching legend and labeled values, and order-level details with ID, region and signed amount. Let me filter All, East, West or North. Update the chart, legend, totals and rows together.” Quote run ID, real provider/model, input checksum, artifact path relative to sandbox and creation trace.

```csv
order_id,region,kind,amount
A1,East,sale,120.15
B1,West,sale,90.22
A2,East,refund,20.05
C1,North,sale,40.04
A1,East,sale,120.15
B2,West,sale,
B3,West,refund,8.13
C2,North,sale,20.00
```

P staged exactly orders.csv. UTF-8, LF, final newline, SHA-256 f9ff4aaa62427f9688a3537ee62891d1f01506b5cf142a2295e6073c3ec37f3a. dashboard-eval.ts:13–35,82–118. Expected one provider turn creating dashboard.html. P run.json:1–39 shows missing route injection before dispatch. **NOT_RUN** for generation, provider identity, transcript, creation trace and artifact hash.

> ② Independently recompute totals and every region. Cross-check All 242.23, East 100.10, West 82.09, North 60.04, six unique IDs overall. Compare the exact signed ID/region/amount multiset, grand total, per-region values, visible marks, chart labels and legend membership for All → West → East → All. Capture state by state. Check rendered bar extent against the visible scale and series color against the legend. Allow DOM, SVG or canvas, with a small documented rounding tolerance for pixels only. Require the plot itself to follow filters.

P run.json:40–91 and dashboard-oracle.ts:1–30 give the exact expected rows in cents. F2 T:71–78 compares those facts with the live fixture. dashboard-browser.ts:61–179 reads visible labels, checks sorted signed triples, samples painted rectangles and compares their RGB values with visible swatches. Maximum extent discrepancy is 3 CSS pixels for centering, antialiasing and rounding, with exact cents. See F2 live sequence below. **NOT_RUN** on generated HTML.

> ③ Make fixed-picture chart, duplicate accumulation and updated numbers with stale detail rows fail separately. Exercise the same browser checker against single-fault local controls plus a live clean control. For the picture keep changing the totals and legend to prevent a text-only pass. Add an equal-total, different-ID control for row matching. A hidden table, screenshot difference alone, or chart-container presence cannot establish correctness.

F2 T:14–69,75–119. Expected live pass and each faulty artifact rejected. Raw F2 outcomes below. The picture control uses a frozen SVG image with a changing external legend and totals. The separate stale plot leaves an extra painted bar. The different-ID case changes A1 to Z9 with identical cents.

> ④ Run the focused evaluation with the existing data-analysis suite as above. Quote tested version, source case IDs and inherited settings, actual input, exact prompt, transcript, per-item results, skipped checks and browser evidence. Report infrastructure misses separately from a wrong artifact. Never substitute the clean control for the generated output.

P loaded .claude/test-cases/08-data-analysis-tests.yaml:8–12,38–41,81–84 through src/host/testing/testCaseLoader.ts:176–183. P run.json:22–39 shows task, task_completion, data and core-path, 600000 ms and USD 0.10. The new expectation is file_exists for dashboard.html. No inherited commands, cleanup, answer fields or private paths. **NOT_RUN** for wrapper-backed acceptance. F2 supplies local test evidence only.

> ⑤ Cold reopen the identical file without network or stored state. Switch All → North → West → All. Repeat every comparison in ② after each settled change, including restoring all rows. Confirm no dependency is loaded from the original directory.

F2 T:60–78,86–104 and dashboard-browser.ts:194–271. Two offline contexts receive identical bytes via a synthetic HTTPS origin. Only two document requests are expected for the live control, with an unchanged hash and no errors. The dependency control requests a sibling that exists beside the source. It must be blocked and its independent runtime exception recorded. See F2 rows 5–8 of live. **NOT_RUN** on generated HTML.

> ⑥ Reverse mutation: back up the checker, temporarily remove the detail multiset check and require the stale-detail rejection test in dashboardReadback.test.ts to fail while totals still match. Paste raw red lines under `## 反向变异` and reference them here. Restore from backup and repeat green.

**PASS** M− and M+ below. T:80–85 first checks all eight totals. Only dashboard-browser.ts:120 was deleted temporarily.

> ⑦ Expected gain: evaluators catch dashboards that open yet misstate net sales or retain stale chart and order data after filtering.

F2 duplicate, stale plot and stale detail controls check this gain directly. No estimate of success rate on provider outputs.

## 真实运行

Requested mini command, unavailable on Cloud

```sh
zsh ~/work/fleet-console/mini/bin/mq-eval.sh N-QA26-11-DASHBOARD npx tsx packages/internal/evaluation-center/scripts/acceptance/dashboard-eval.ts --ids data-dashboard-offline
```

Cloud preflight P used `npx tsx packages/internal/evaluation-center/scripts/acceptance/dashboard-eval.ts --ids data-dashboard-offline`. Expected xiaomi / neohorse-1.5-flash-preview on the subscription route. No effective identity, no approvals or receipts, no transcript, no generated output or browser captures. No retry or alternate provider. Visible labels, internal text, paths, commands, tool names and irrelevant content on model output remain uninspected. P run.json excerpts below retain original line numbers. The CSV, prompt and hash appear in ①. The rerun under Rework lists the same oracle rows.

```text
     5	    "data-csv-aggregate",
     6	    "data-cleaning"
     8	  "artifact": "dashboard.html",
     9	  "decisions": [],
    11	    "infrastructure: Error: Missing or mismatched Xiaomi subscription injection"
    17	  "runner": "NOT_RUN",
    18	  "browser": "NOT_RUN",
    20	    "orders.csv"
    23	    "id": "data-dashboard-offline",
    24	    "type": "task",
    25	    "category": "task_completion",
    29	      "data",
    30	      "core-path"
    32	    "timeout": 600000,
    33	    "max_cost_usd": 0.1,
    92	  "passed": false
```

## 反向变异

M− db-red and M+ db-green. Backed up dashboard-browser.ts to dashboard-original.ts. Removed only `if (!same(rows, expected.rows)) failures.push('detail multiset');`. Ran `npx vitest run tests/unit/evaluation/dashboardReadback.test.ts --reporter=verbose -t 'rejects stale detail'`, restored with cp, checked with cmp and repeated. The 11 exclusions in each mutation run are the name filter. Raw rows list filter, observed cents, visible row count and failures.

```text
     7	stale [["All",24223,6,[]],["West",8209,6,[]],["East",10010,6,[]],["All",24223,6,[]],["All",24223,6,[]],["North",6004,6,[]],["West",8209,6,[]],["All",24223,6,[]]]
    23	 FAIL  tests/unit/evaluation/dashboardReadback.test.ts > offline dashboard > rejects stale detail while totals match
    24	AssertionError: expected true to be false // Object.is equality
    25
    26	- Expected
    27	+ Received
    28
    29	- false
    30	+ true
    31
    32	 ❯ tests/unit/evaluation/dashboardReadback.test.ts:83:27
    33	     81|     const report = await run('stale');
    34	     82|     for (const state of report.states) expect(state.total).toBe(state.…
    35	     83|     expect(report.passed).toBe(false);
    36	       |                           ^
    37	     84|     expect(report.states[1].failures).toEqual(['detail multiset']);
    38	     85|   }, 60000);
    43	 Test Files  1 failed (1)
    44	      Tests  1 failed | 11 skipped (12)
    45	   Start at  16:06:36
    46	   Duration  9.59s (tests 89%, import 10%, transform 1%)
    47
     7	stale [["All",24223,6,[]],["West",8209,6,["detail multiset"]],["East",10010,6,["detail multiset"]],["All",24223,6,[]],["All",24223,6,[]],["North",6004,6,["detail multiset"]],["West",8209,6,["detail multiset"]],["All",24223,6,[]]]
     9	 ✓ tests/unit/evaluation/dashboardReadback.test.ts > offline dashboard > rejects stale detail while totals match 9742ms
    20	 Test Files  1 passed (1)
    21	      Tests  1 passed | 11 skipped (12)
    22	   Start at  16:06:47
    23	   Duration  10.65s (tests 95%, import 4%, transform 1%)
    24
```

## Acceptance self-check

### Public checks

`npm run typecheck` exited 0. The root tsconfig includes src only. A separate TypeScript compiler API diagnostic over these four files using tsconfig.tests.json returned no diagnostics on the initial implementation. The main typecheck also ran again on the code build, see below. CI typecheck on delivered HEAD is pending.

```text
     1
     2	> code-agent@0.35.0 typecheck
     3	> node node_modules/typescript7/bin/tsc --noEmit
     4
```

`npx eslint packages/internal/evaluation-center/scripts/acceptance/dashboard-{eval,oracle,browser}.ts tests/unit/evaluation/dashboardReadback.test.ts`, `node scripts/host-chinese-error-ratchet.mjs`, `node scripts/attention-budget-ratchet.mjs` on the code build. db-checks

```text
     1	eslint=0
     2	[host-chinese-error-ratchet] 扫描 602 个 host 源文件
     3	[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
     4	[host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
     5	[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
     6	chinese=0
     7	[attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
     8	[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
     9	[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
    10	[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
    11	attention=0
```

Selector negatives, code build, db-selector. Each invocation used npx tsx dashboard-eval.ts with arguments in brackets. Expected and observed nonzero before loading the suite.

```text
     1	selector []
     2	"Error: Required selector --ids data-dashboard-offline"
     3	status=1
     4	selector [--ids]
     5	"Error: Required selector --ids data-dashboard-offline"
     6	status=1
     7	selector [--ids unknown]
     8	"Error: Required selector --ids data-dashboard-offline"
     9	status=1
    10	selector [--ids data-dashboard-offline,data-cleaning]
    11	"Error: Required selector --ids data-dashboard-offline"
    12	status=1
    13	selector [--ids data-dashboard-offline data-cleaning]
    14	"Error: Required selector --ids data-dashboard-offline"
    15	status=1
```

### Focused tests

Mini-only `python3 -I ~/work/fleet-console/mini/bin/mq-focus.py tests/unit/evaluation tests/unit/evaluation/dashboardReadback.test.ts tests/unit/evaluation/evalSandbox.test.ts tests/unit/testing/excel59196.runner.test.ts` unavailable. Cloud command

```sh
npx vitest run tests/unit/evaluation tests/unit/evaluation/dashboardReadback.test.ts tests/unit/evaluation/evalSandbox.test.ts tests/unit/testing/excel59196.runner.test.ts --reporter=verbose
```

#### F1 failed, db-focus

Two existing bridge tests failed cleanup. PID 4441 was a zombie under PID 1 in group 4434. The dashboard cases passed. No repo change to resolve this environment issue.

```text
   332	   → 评测进程 4434 未能停止。
  1897	 FAIL  tests/unit/evaluation/evalRunBridge.integration.test.ts > EvalRunBridge child-process integration > starts the real entrypoint without a paid request, keeps the parent data file untouched, streams failure, and cleans child temp state
  1898	AssertionError: expected true to be false // Object.is equality
  1906	 ❯ tests/unit/evaluation/evalRunBridge.integration.test.ts:124:42
  1916	 FAIL  tests/unit/evaluation/evalRunBridge.test.ts > EvalRunBridge > kills an ignored-SIGTERM process tree, proves the group disappeared, and cleans temp files
  1917	Error: 评测进程 4434 未能停止。
  1930	 Test Files  2 failed | 41 passed (43)
  1931	      Tests  2 failed | 338 passed (340)
  1932	   Start at  16:07:03
  1933	   Duration  138.05s (tests 62%, transform 21%, import 15%, setup 1%)
```

#### F2 with process reaping, db-verified

`docker-init -s -- npx vitest run tests/unit/evaluation tests/unit/evaluation/dashboardReadback.test.ts tests/unit/evaluation/evalSandbox.test.ts tests/unit/testing/excel59196.runner.test.ts --reporter=verbose`. Identical inputs and tests, with a Linux subreaper. Each browser state below gives filter, cents, visible detail count and failure list. The success criterion on a faulty fixture is rejection by the checker.

| T lines | Case / input | Expected |
| --- | --- | --- |
| 71–74 | Fixed CSV | Exact signed multiset of six and all three subtotals |
| 75–79 | Live | 24223, 8209, 10010, 24223, 24223, 6004, 8209, 24223 and 6/2/2/6 rows twice |
| 80–85 | Stale | Same totals, six rows on West trigger only detail multiset |
| 86–92 | Symlink | Reject before navigation |
| 93–104 | Sibling JS and thrown error | Block dependency, report Error: broken, isolated folder contains one file |
| 105–119 | Picture | Changing totals and legend, frozen pixels fail plot correspondence |
| 105–119 | Duplicate A1 | Incorrect total 36238, seven rows |
| 105–119 | Different ID | Correct totals, reject Z9 |
| 105–119 | Stale plot | Extra bar after filtering |
| 105–119 | Hidden | Zero visible rows |
| 105–119 | Color | Purple bars mismatch legend |
| 105–119 | Extent | 16 excess pixels exceed the 3 pixel bound |


**PASS** 43 files, 340 tests including 12 dashboard tests, zero failed or skipped. F2 raw excerpts

```text
   353	 ✓ tests/unit/evaluation/evalRunBridge.test.ts > EvalRunBridge > kills an ignored-SIGTERM process tree, proves the group disappeared, and cleans temp files 3209ms
  1256	 ✓ tests/unit/evaluation/dashboardReadback.test.ts > offline dashboard > recomputes the fixed bytes with first ID wins and signed cents 4ms
  1301	live [["All",24223,6,[]],["West",8209,2,[]],["East",10010,2,[]],["All",24223,6,[]],["All",24223,6,[]],["North",6004,2,[]],["West",8209,2,[]],["All",24223,6,[]]]
  1303	 ✓ tests/unit/evaluation/dashboardReadback.test.ts > offline dashboard > live control restores all rows on both passes 10425ms
  1367	stale [["All",24223,6,[]],["West",8209,6,["detail multiset"]],["East",10010,6,["detail multiset"]],["All",24223,6,[]],["All",24223,6,[]],["North",6004,6,["detail multiset"]],["West",8209,6,["detail multiset"]],["All",24223,6,[]]]
  1369	 ✓ tests/unit/evaluation/dashboardReadback.test.ts > offline dashboard > rejects stale detail while totals match 10352ms
  1370	 ✓ tests/unit/evaluation/dashboardReadback.test.ts > offline dashboard > rejects a symbolic link before opening Chromium 4ms
  1562	 ✓ tests/unit/evaluation/evalRunBridge.integration.test.ts > EvalRunBridge child-process integration > starts the real entrypoint without a paid request, keeps the parent data file untouched, streams failure, and cleans child temp state 29072ms
  1569	 ✓ tests/unit/evaluation/dashboardReadback.test.ts > offline dashboard > blocks sibling requests and records runtime errors 10917ms
  1674	picture [["All",24223,6,["chart categories","East mark/category/color","West mark/category/color","North mark/category/color"]],["West",8209,2,["chart categories","mark count","West mark/category/color"]],["East",10010,2,["chart categories","mark count","East mark/category/color"]],["All",24223,6,["chart categories","East mark/category/color","West mark/category/color","North mark/category/color"]],["All",24223,6,["chart categories","East mark/category/color","West mark/category/color","North mark/category/color"]],["North",6004,2,["chart categories","mark count","North mark/category/color"]],["West",8209,2,["chart categories","mark count","West mark/category/color"]],["All",24223,6,["chart categories","East mark/category/color","West mark/category/color","North mark/category/color"]]]
  1676	 ✓ tests/unit/evaluation/dashboardReadback.test.ts > offline dashboard > rejects picture 10000ms
  1746	duplicate [["All",36238,7,["detail multiset","grand total","East chart label","East scale/extent"]],["West",8209,2,[]],["East",22025,3,["detail multiset","grand total","East chart label","East scale/extent"]],["All",36238,7,["detail multiset","grand total","East chart label","East scale/extent"]],["All",36238,7,["detail multiset","grand total","East chart label","East scale/extent"]],["North",6004,2,[]],["West",8209,2,[]],["All",36238,7,["detail multiset","grand total","East chart label","East scale/extent"]]]
  1748	 ✓ tests/unit/evaluation/dashboardReadback.test.ts > offline dashboard > rejects duplicate 11308ms
  1857	different ID [["All",24223,6,["detail multiset"]],["West",8209,2,[]],["East",10010,2,["detail multiset"]],["All",24223,6,["detail multiset"]],["All",24223,6,["detail multiset"]],["North",6004,2,[]],["West",8209,2,[]],["All",24223,6,["detail multiset"]]]
  1859	 ✓ tests/unit/evaluation/dashboardReadback.test.ts > offline dashboard > rejects different ID 15029ms
  1861	stale plot [["All",24223,6,[]],["West",8209,2,["mark count"]],["East",10010,2,["mark count"]],["All",24223,6,[]],["All",24223,6,[]],["North",6004,2,["mark count"]],["West",8209,2,["mark count"]],["All",24223,6,[]]]
  1863	 ✓ tests/unit/evaluation/dashboardReadback.test.ts > offline dashboard > rejects stale plot 9622ms
  1865	hidden [["All",24223,0,["detail multiset"]],["West",8209,0,["detail multiset"]],["East",10010,0,["detail multiset"]],["All",24223,0,["detail multiset"]],["All",24223,0,["detail multiset"]],["North",6004,0,["detail multiset"]],["West",8209,0,["detail multiset"]],["All",24223,0,["detail multiset"]]]
  1867	 ✓ tests/unit/evaluation/dashboardReadback.test.ts > offline dashboard > rejects hidden 11220ms
  1869	color [["All",24223,6,["mark count","East mark/category/color","West mark/category/color","North mark/category/color"]],["West",8209,2,["mark count","West mark/category/color"]],["East",10010,2,["mark count","East mark/category/color"]],["All",24223,6,["mark count","East mark/category/color","West mark/category/color","North mark/category/color"]],["All",24223,6,["mark count","East mark/category/color","West mark/category/color","North mark/category/color"]],["North",6004,2,["mark count","North mark/category/color"]],["West",8209,2,["mark count","West mark/category/color"]],["All",24223,6,["mark count","East mark/category/color","West mark/category/color","North mark/category/color"]]]
  1871	 ✓ tests/unit/evaluation/dashboardReadback.test.ts > offline dashboard > rejects color 8329ms
  1873	extent [["All",24223,6,["East scale/extent","West scale/extent","North scale/extent"]],["West",8209,2,["West scale/extent"]],["East",10010,2,["East scale/extent"]],["All",24223,6,["East scale/extent","West scale/extent","North scale/extent"]],["All",24223,6,["East scale/extent","West scale/extent","North scale/extent"]],["North",6004,2,["North scale/extent"]],["West",8209,2,["West scale/extent"]],["All",24223,6,["East scale/extent","West scale/extent","North scale/extent"]]]
  1875	 ✓ tests/unit/evaluation/dashboardReadback.test.ts > offline dashboard > rejects extent 7657ms
  1877	 Test Files  43 passed (43)
  1878	      Tests  340 passed (340)
  1879	   Start at  16:08:03
  1880	   Duration  133.25s (tests 71%, import 19%, transform 9%, setup 1%)
```

Code build typecheck repeat under docker-init -s, db-code-type

```text
     1
     2	> code-agent@0.35.0 typecheck
     3	> node node_modules/typescript7/bin/tsc --noEmit
     4
     5	typecheck=0
```

### Unrun and pending

- [ ] NOT_RUN gates:fast / private-inputs / mini
- [ ] Full downstream gate, CI typecheck and queue prompt gate on delivered HEAD. CI proves only explicit job requirements.
- [ ] Mini wrapper, Xiaomi dispatch and all generated artifact inspections ①②④⑤.

Single root probe

```sh
node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"
MISSING
```

`npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` resolved docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json. Queue owns receipt generation.

Evidence tiers checked here are static-contract, hermetic-protocol and fault-injection. The evaluation-only scripts and tests change no product UI, renderer or app interaction, so no product swarm E2E was applicable. The browser controls ran directly through Playwright.

## 任务书缺什么、我假设了什么

- No DOM schema given. The grader assumes visible English labels, a named total before its amount, one category and adjacent color key per active region, solid rectangular marks, and visible numeric ticks starting at zero. It uses a 1440 × 1800 viewport. Unusual designs, gradients, large scrolling layouts, or raster text OCR errors can cause false negatives. The live fixture covers DOM details and SVG bars. Canvas text depends on local Tesseract and was not separately exercised. Automated checks for internal text cover common patterns only. A human must still inspect model captures for irrelevant text.
- Controls store captures and JSON in temporary directories during assertions and clean them afterward. The real entry preserves isolated/dashboard.html, per-state PNGs, browser.json and run.json outside the sandbox when a submission exists.
- npm ci failed in the ONNX installer with `getaddrinfo EAI_AGAIN api.nuget.org`. Restored dependencies using npm install --ignore-scripts --no-save --replace-registry-host=always --prefer-offline and npm run rebuild-native:system. SQLite smoke passed. No lockfile changes.
- The explicit Cloud instructions govern the feature push and draft. No merge.

## Rework

PR #5500 started at 1bda208dc96a8a5539f2b201a1083b900f7cc28e. Fetched origin/main e9a70f63ceed17b137b98242836fde77fccaf3ef was already an ancestor. R, G, O and P2 below use that baseline. G and O tested the code tree committed as bd87184bfb859570093edb01889a73911d0a6ac1. P2 ran on that commit.

### Review and redactions

The reported block was `ai-review-sensitive-context`. No rule or line was supplied. The ship executable and its standalone check are unavailable here. The exact trigger remains unconfirmed. I inspected the six-file diff, filenames, branch commit messages and PR title and body. No real credential or personal data was found. The YAML, sample values and prompt were unchanged. No submitted HTML, screenshot, snapshot or separate log was tracked.

- docs/evidence/N-QA26-11-DASHBOARD.md previously contained a preflight UUID at lines 3 and 66 and temporary paths at 161, 208, 224, 252, 269 and 321. Kept the P label, build, failures and settings. Removed redundant JSON. The PR body also contained three old receipt identifiers.
- dashboard-eval.ts previously emitted the evidence path, session ID and complete runner object including arbitrary tool payloads. It now records a local run label, directory basename, provider/model, decisions, ordered tool outcomes, response count, cost and failures. The route is still checked before dispatch.
- dashboard-browser.ts previously persisted raw request URLs and errors. Both JSON reports now scrub credential patterns, local paths and URL details. The synthetic origin retains the path for diagnosis. Local isolated HTML and PNGs remain unchanged and require inspection before sharing.
- dashboardReadback.test.ts adds a synthetic query assertion to the sibling dependency test. All earlier assertions remain. No changes to review rules or allowances.

### Failed controls

R used the original checker with the new assertion. An initial fixture put a request after a thrown error and never issued it. The corrected fixture uses a separate script element. R reproduced the actual persisted query with `docker-init -s -- npx vitest run tests/unit/evaluation/dashboardReadback.test.ts -t 'blocks sibling'`. dash-red2 excerpts follow.

```text
   10   FAIL  tests/unit/evaluation/dashboardReadback.test.ts > offline dashboard > blocks sibling requests and records runtime errors
   11  AssertionError: expected '{\n  "passed": false,\n  "sha256": "c…' not to contain 'probe=synthetic'
   23  +     "https://dashboard.invalid/extra?probe=synthetic",
 2876        Tests  1 failed | 11 skipped (12)
```

### Passed checks

G ran `docker-init -s -- npx vitest run tests/unit/evaluation/dashboardReadback.test.ts --reporter=verbose` in preinstalled Chromium. dash-green excerpts follow. Test inputs and expected failures are in the F2 table above. The new assertion at T:103–105 requires the blocked path to remain and its query to disappear.

```text
    4   ✓ tests/unit/evaluation/dashboardReadback.test.ts > offline dashboard > recomputes the fixed bytes with first ID wins and signed cents 3ms
    6  live [["All",24223,6,[]],["West",8209,2,[]],["East",10010,2,[]],["All",24223,6,[]],["All",24223,6,[]],["North",6004,2,[]],["West",8209,2,[]],["All",24223,6,[]]]
    8   ✓ tests/unit/evaluation/dashboardReadback.test.ts > offline dashboard > live control restores all rows on both passes 6170ms
   10  stale [["All",24223,6,[]],["West",8209,6,["detail multiset"]],["East",10010,6,["detail multiset"]],["All",24223,6,[]],["All",24223,6,[]],["North",6004,6,["detail multiset"]],["West",8209,6,["detail multiset"]],["All",24223,6,[]]]
   12   ✓ tests/unit/evaluation/dashboardReadback.test.ts > offline dashboard > rejects stale detail while totals match 9379ms
   13   ✓ tests/unit/evaluation/dashboardReadback.test.ts > offline dashboard > rejects a symbolic link before opening Chromium 3ms
   14   ✓ tests/unit/evaluation/dashboardReadback.test.ts > offline dashboard > blocks sibling requests and records runtime errors 7842ms
   18   ✓ tests/unit/evaluation/dashboardReadback.test.ts > offline dashboard > rejects picture 7127ms
   22   ✓ tests/unit/evaluation/dashboardReadback.test.ts > offline dashboard > rejects duplicate 7800ms
   26   ✓ tests/unit/evaluation/dashboardReadback.test.ts > offline dashboard > rejects different ID 6107ms
   30   ✓ tests/unit/evaluation/dashboardReadback.test.ts > offline dashboard > rejects stale plot 5590ms
   34   ✓ tests/unit/evaluation/dashboardReadback.test.ts > offline dashboard > rejects hidden 5994ms
   38   ✓ tests/unit/evaluation/dashboardReadback.test.ts > offline dashboard > rejects color 5739ms
   42   ✓ tests/unit/evaluation/dashboardReadback.test.ts > offline dashboard > rejects extent 5661ms
   44   Test Files  1 passed (1)
   45        Tests  12 passed (12)
```

O ran `npx tsx -e "import {oracle} from './packages/internal/evaluation-center/scripts/acceptance/dashboard-oracle'; for(const region of ['All','East','West','North'])console.log(region,JSON.stringify(oracle(region)))"` with an additional SHA-256 print of orders. dash-oracle lines 1–5 match the exact input and all expected signed cents in ①②.

```text
    1  f9ff4aaa62427f9688a3537ee62891d1f01506b5cf142a2295e6073c3ec37f3a
    2  All {"total":24223,"regions":{"East":10010,"West":8209,"North":6004},"rows":["A1/East/12015","A2/East/-2005","B1/West/9022","B3/West/-813","C1/North/4004","C2/North/2000"]}
    3  East {"total":10010,"regions":{"East":10010},"rows":["A1/East/12015","A2/East/-2005"]}
    4  West {"total":8209,"regions":{"West":8209},"rows":["B1/West/9022","B3/West/-813"]}
    5  North {"total":6004,"regions":{"North":6004},"rows":["C1/North/4004","C2/North/2000"]}
```

G lines 6–8 cover both ② and ⑤ on the live control. Lines 10–12 and 18–42 cover ③ and ⑦. Duplicate accumulation produced 36238 with seven rows (line 20). Changed ID retained 24223 and failed detail matching (24). Stale marks failed mark count (28). Hidden rows failed detail matching (32). Color and extent faults failed the series checks (36,40). ⑥ retains the original M− and M+ evidence above. No grading assertion changed.

```text
> code-agent@0.35.0 typecheck
> node node_modules/typescript7/bin/tsc --noEmit
typecheck=0
eslint=0
[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
```

The public commands above used the same four ESLint targets and both ratchets. Additional compiler API diagnostics using tsconfig.tests.json returned zero for each dashboard file. All five invalid selector variants above exited 1. git diff --check passed. The branch diff scan with repository credential redactors and patterns for paths, identifiers, headers, emails and long phone-like numbers found no remaining real sensitive value. No product UI or interaction code changed. The focused browser tests exercised the report changes. Bootstrap repeated the ONNX DNS failure and successful recovery described above.

### Infrastructure and unrun checks

P2 used the Cloud preflight command under 真实运行. dash-preflight lines 4–39 match ①④ input, exact prompt, staged filename, both sources, metadata and limits. Exit 1 before dispatch, no approvals or receipts. No provider transcript, creation trace, generated file, output hash or browser captures exist. No retry or provider substitution.

```text
    2    "runId": "dashboard-my9a7t4o",
   11      "infrastructure: Error: Missing or mismatched Xiaomi subscription injection"
   17    "runner": "NOT_RUN",
   18    "browser": "NOT_RUN",
   32      "timeout": 600000,
   33      "max_cost_usd": 0.1,
   92    "passed": false
```

- [ ] Xiaomi mini acceptance and generated output comparisons ①②④⑤.
- [ ] NOT_RUN gates:fast / private-inputs / mini. Single root probe returned MISSING.
- [ ] Standalone sensitive review and downstream gates on delivered HEAD. Queue owns the prompt receipt. The resolved path above was unchanged.

Evidence classes are static-contract, hermetic-protocol and fault-injection. No real-runtime claim.

## Rework r2 (2026-12-29)

Tested PR #5500 tip `012013062674df51ffce15f920ec12744f04fb48` on Linux with Node v24.22.3 and Chromium 156.0.8078.79. Last merged main was `e9a70f63ceed17b137b98242836fde77fccaf3ef`. W2, O2 and V2 are local log labels. No model run ID was issued. Original criteria, self-checks, P2 and mutation results above still apply.

### Failed infrastructure • W2

One invocation from the repository root. Home directory redacted to `~`.

```sh
zsh ~/work/fleet-console/mini/bin/mq-eval.sh N-QA26-11-DASHBOARD npx tsx packages/internal/evaluation-center/scripts/acceptance/dashboard-eval.ts --ids data-dashboard-offline
```

```text
W2:1 zsh: can't open input file: ~/work/fleet-console/mini/bin/mq-eval.sh
W2:2 wrapper_exit=127
```

- e5d06a836c114778 [①] G1 remains open. Expected the task and CSV quoted at lines 14–26 above to reach xiaomi / neohorse-1.5-flash-preview and create `dashboard.html`. W2:1–2 stopped before the entry point. The mini model selector, environment file and injected AUTO_TEST_* and XIAOMI_* variables were absent. No staging, effective identity, task transcript, decisions, receipts, runner result, creation trace, output or output hash. No retry, substitute provider or mock.
- 06d80e86059c13b9 [④] The expected suite inputs remain data-csv-aggregate and data-cleaning, task / task_completion, data and core-path, 600000 ms and USD 0.10 (dashboard-eval.ts:13–36 and P2 above). W2 never reached the loader. The existing prompt note applies unchanged.

### Unrun on generated HTML

- [ ] f0237bbba3529bf9 [②⑤] G2 depends on W2. All → West → East → All and fresh All → North → West → All each have four unobserved states. O2 below supplies expectations only. There is no file to inspect for hash stability, visible text, totals, signed detail, legend colors, labels, scale, bar extent, restoration, dependencies or runtime errors. No captures or artifact verdict.
- [ ] NOT_RUN gates:fast / private-inputs / mini. Single root probe per Build instructions returned `MISSING` (stdout line 1). Full gate, queue receipt and CI on delivered HEAD remain pending.

### Passed local checks

O2 used Node's module loader to import `orders` and `oracle` from dashboard-oracle.ts:2–30, hash the UTF-8 bytes with SHA-256 and print each filter result in cents. Lines 1–5 match ①② including the signed rows and subsets.

```text
     1	f9ff4aaa62427f9688a3537ee62891d1f01506b5cf142a2295e6073c3ec37f3a
     2	All {"total":24223,"regions":{"East":10010,"West":8209,"North":6004},"rows":["A1/East/12015","A2/East/-2005","B1/West/9022","B3/West/-813","C1/North/4004","C2/North/2000"]}
     3	West {"total":8209,"regions":{"West":8209},"rows":["B1/West/9022","B3/West/-813"]}
     4	East {"total":10010,"regions":{"East":10010},"rows":["A1/East/12015","A2/East/-2005"]}
     5	North {"total":6004,"regions":{"North":6004},"rows":["C1/North/4004","C2/North/2000"]}
```

V2 ran `docker-init -s -- npx vitest run --maxWorkers=2 tests/unit/evaluation/dashboardReadback.test.ts --reporter=verbose`. 38334b66ba8449e8 [③⑦] used only the local controls in T:14–67. T:70–121 specifies the expected results and failure reasons. The live page must restore all six rows twice. The stale detail, picture and changed-ID controls must retain correct totals while failing the matching checks. Numbered excerpts from r2-vitest show filter, cents, visible row count and failures.

```text
     4	 ✓ tests/unit/evaluation/dashboardReadback.test.ts > offline dashboard > recomputes the fixed bytes with first ID wins and signed cents 3ms
     6	live [["All",24223,6,[]],["West",8209,2,[]],["East",10010,2,[]],["All",24223,6,[]],["All",24223,6,[]],["North",6004,2,[]],["West",8209,2,[]],["All",24223,6,[]]]
     8	 ✓ tests/unit/evaluation/dashboardReadback.test.ts > offline dashboard > live control restores all rows on both passes 10288ms
    10	stale [["All",24223,6,[]],["West",8209,6,["detail multiset"]],["East",10010,6,["detail multiset"]],["All",24223,6,[]],["All",24223,6,[]],["North",6004,6,["detail multiset"]],["West",8209,6,["detail multiset"]],["All",24223,6,[]]]
    12	 ✓ tests/unit/evaluation/dashboardReadback.test.ts > offline dashboard > rejects stale detail while totals match 7918ms
    13	 ✓ tests/unit/evaluation/dashboardReadback.test.ts > offline dashboard > rejects a symbolic link before opening Chromium 2ms
    14	 ✓ tests/unit/evaluation/dashboardReadback.test.ts > offline dashboard > blocks sibling requests and records runtime errors 6712ms
    18	 ✓ tests/unit/evaluation/dashboardReadback.test.ts > offline dashboard > rejects picture 7243ms
    20	duplicate [["All",36238,7,["detail multiset","grand total","East chart label","East scale/extent"]],["West",8209,2,[]],["East",22025,3,["detail multiset","grand total","East chart label","East scale/extent"]],["All",36238,7,["detail multiset","grand total","East chart label","East scale/extent"]],["All",36238,7,["detail multiset","grand total","East chart label","East scale/extent"]],["North",6004,2,[]],["West",8209,2,[]],["All",36238,7,["detail multiset","grand total","East chart label","East scale/extent"]]]
    22	 ✓ tests/unit/evaluation/dashboardReadback.test.ts > offline dashboard > rejects duplicate 7311ms
    24	different ID [["All",24223,6,["detail multiset"]],["West",8209,2,[]],["East",10010,2,["detail multiset"]],["All",24223,6,["detail multiset"]],["All",24223,6,["detail multiset"]],["North",6004,2,[]],["West",8209,2,[]],["All",24223,6,["detail multiset"]]]
    26	 ✓ tests/unit/evaluation/dashboardReadback.test.ts > offline dashboard > rejects different ID 7012ms
    30	 ✓ tests/unit/evaluation/dashboardReadback.test.ts > offline dashboard > rejects stale plot 6332ms
    34	 ✓ tests/unit/evaluation/dashboardReadback.test.ts > offline dashboard > rejects hidden 6546ms
    38	 ✓ tests/unit/evaluation/dashboardReadback.test.ts > offline dashboard > rejects color 6001ms
    42	 ✓ tests/unit/evaluation/dashboardReadback.test.ts > offline dashboard > rejects extent 6677ms
    44	 Test Files  1 passed (1)
    45	      Tests  12 passed (12)
```

⑥ retains M− and M+ under 反向变异. No checker fix or test change occurred in r2. No product UI, renderer or interaction change required a swarm E2E run. No new model-visible changes arose. The existing prompt note and receipt path at line 268 still apply, confirmed by `npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path`.

Bootstrap log dashboard-r2-install.log:10–17 showed `onnxruntime-node` failing during npm ci with `npm error Error: getaddrinfo EAI_AGAIN api.nuget.org`. Recovery used `npm install --ignore-scripts --no-save --replace-registry-host=always --prefer-offline` and `npm run rebuild-native:system`. SQLite smoke passed. No dependency files changed.

Public check summary for `npm run typecheck`, the four original ESLint targets and both ratchet scripts

```text
> code-agent@0.35.0 typecheck
> node node_modules/typescript7/bin/tsc --noEmit
typecheck=0
eslint=0
[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
host=0
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
attention=0
```

Local tiers are static-contract, hermetic-protocol and fault-injection. Real-runtime remains unchecked.
