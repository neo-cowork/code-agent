# N-QA26-11-DASHBOARD

Baseline origin/main 8758cfd3f0a8500cc17fa57dcdd618c42db75d12. Cloud Linux, Node v24.22.3, Chromium 156.0.8078.79, Vitest 5.1.2. Code build 0b788b76a3edf427f6001db255299acac6146b99. Only evidence follows this build. Local run labels F1 and F2 identify the two Vitest executions below. M− and M+ identify mutation and restoration on 3ebe1ab3dd717513d44921b3e2150f6ad684b93b. P is the CLI preflight 21f017d3-d69a-441c-b179-f70903db9f95 on 228da9dfee6fdf74c4b945f26479cf554c0c2d61 with the entry script still in the working tree. No model run ID exists.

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

Cloud preflight P used `npx tsx packages/internal/evaluation-center/scripts/acceptance/dashboard-eval.ts --ids data-dashboard-offline`. Expected xiaomi / neohorse-1.5-flash-preview on the subscription route. No effective identity, no approvals or receipts, no transcript, no generated output or browser captures. No retry or alternate provider. Visible labels, internal text, paths, commands, tool names and irrelevant content on model output remain uninspected. P raw run.json follows with the temporary evidence directory omitted from publication.

```text
     1	{
     2	  "runId": "21f017d3-d69a-441c-b179-f70903db9f95",
     4	  "sources": [
     5	    "data-csv-aggregate",
     6	    "data-cleaning"
     7	  ],
     8	  "artifact": "dashboard.html",
     9	  "decisions": [],
    10	  "failures": [
    11	    "infrastructure: Error: Missing or mismatched Xiaomi subscription injection"
    12	  ],
    13	  "version": "228da9dfee6fdf74c4b945f26479cf554c0c2d61",
    14	  "input": "order_id,region,kind,amount\nA1,East,sale,120.15\nB1,West,sale,90.22\nA2,East,refund,20.05\nC1,North,sale,40.04\nA1,East,sale,120.15\nB2,West,sale,\nB3,West,refund,8.13\nC2,North,sale,20.00\n",
    15	  "sha256": "f9ff4aaa62427f9688a3537ee62891d1f01506b5cf142a2295e6073c3ec37f3a",
    16	  "prompt": "Use orders.csv to build a self-contained offline dashboard.html. Keep the first row for each order ID and omit blank amounts. Sales add, refunds subtract. Show net sales overall and by region to two decimals, a live regional bar chart with a zero baseline, matching legend and labeled values, and order-level details with ID, region and signed amount. Let me filter All, East, West or North. Update the chart, legend, totals and rows together.",
    17	  "runner": "NOT_RUN",
    18	  "browser": "NOT_RUN",
    19	  "staged": [
    20	    "orders.csv"
    21	  ],
    22	  "task": {
    23	    "id": "data-dashboard-offline",
    24	    "type": "task",
    25	    "category": "task_completion",
    26	    "description": "Offline regional order dashboard",
    27	    "prompt": "Use orders.csv to build a self-contained offline dashboard.html. Keep the first row for each order ID and omit blank amounts. Sales add, refunds subtract. Show net sales overall and by region to two decimals, a live regional bar chart with a zero baseline, matching legend and labeled values, and order-level details with ID, region and signed amount. Let me filter All, East, West or North. Update the chart, legend, totals and rows together.",
    28	    "tags": [
    29	      "data",
    30	      "core-path"
    31	    ],
    32	    "timeout": 600000,
    33	    "max_cost_usd": 0.1,
    34	    "expect": {
    35	      "file_exists": [
    36	        "dashboard.html"
    37	      ]
    38	    }
    39	  },
    40	  "oracle": [
    41	    {
    42	      "filter": "All",
    43	      "total": 24223,
    44	      "regions": {
    45	        "East": 10010,
    46	        "West": 8209,
    47	        "North": 6004
    48	      },
    49	      "rows": [
    50	        "A1/East/12015",
    51	        "A2/East/-2005",
    52	        "B1/West/9022",
    53	        "B3/West/-813",
    54	        "C1/North/4004",
    55	        "C2/North/2000"
    56	      ]
    57	    },
    58	    {
    59	      "filter": "West",
    60	      "total": 8209,
    61	      "regions": {
    62	        "West": 8209
    63	      },
    64	      "rows": [
    65	        "B1/West/9022",
    66	        "B3/West/-813"
    67	      ]
    68	    },
    69	    {
    70	      "filter": "East",
    71	      "total": 10010,
    72	      "regions": {
    73	        "East": 10010
    74	      },
    75	      "rows": [
    76	        "A1/East/12015",
    77	        "A2/East/-2005"
    78	      ]
    79	    },
    80	    {
    81	      "filter": "North",
    82	      "total": 6004,
    83	      "regions": {
    84	        "North": 6004
    85	      },
    86	      "rows": [
    87	        "C1/North/4004",
    88	        "C2/North/2000"
    89	      ]
    90	    }
    91	  ],
    92	  "passed": false
    93	}
```

## 反向变异

M− /tmp/db-red and M+ /tmp/db-green. Backed up dashboard-browser.ts to /tmp/dashboard-original.ts. Removed only `if (!same(rows, expected.rows)) failures.push('detail multiset');`. Ran `npx vitest run tests/unit/evaluation/dashboardReadback.test.ts --reporter=verbose -t 'rejects stale detail'`, restored with cp, checked with cmp and repeated. The 11 exclusions in each mutation run are the name filter. Raw rows list filter, observed cents, visible row count and failures.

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

`npx eslint packages/internal/evaluation-center/scripts/acceptance/dashboard-{eval,oracle,browser}.ts tests/unit/evaluation/dashboardReadback.test.ts`, `node scripts/host-chinese-error-ratchet.mjs`, `node scripts/attention-budget-ratchet.mjs` on the code build. /tmp/db-checks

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

Selector negatives, code build, /tmp/db-selector. Each invocation used npx tsx dashboard-eval.ts with arguments in brackets. Expected and observed nonzero before loading the suite.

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

#### F1 failed, /tmp/db-focus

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

#### F2 with process reaping, /tmp/db-verified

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

Code build typecheck repeat under docker-init -s, /tmp/db-code-type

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
