# N-P3-1227-MCPDISCOVERTAB-TSX-CE8FF6-SYSTEMIC

Run P31227. A = fetched origin/main 5e93f362183445a24df849e563716443e7aee5f2. B = 59ef655816a5f86db077c58b708d19516d464583 (implementation 44a11628b plus test correction). Only documentation follows B. Paths below are Cloud-local under `~/p31227/` unless repo-relative. Raw DOM lines and checks are embedded for collection.

## 验收条件对照

### ① be21b1149e777514 · runtime

> 合并的反馈：FB-2417, FB-6140；逐条对照现状，已不复现的写明，仍在的在共用处一次修掉

> ① Compare FB-2417 and FB-6140 separately with current behavior, document each stale detail and fix remaining cases once at their shared presentation point. Paste before/after results for both, citing ③–⑥.

- FB-2417, ③⑤⑥. Enabled parent-localized Notion already passed in English on A. MCPSettings.tsx:136,656 passes the translated catalog. utils/catalogText.ts:13–31 preserves unknown text, i18n/catalogTextEn.ts:35 reads shared/i18n/mcpCatalogCopy.ts:100–101. The stale report still applied to raw input at the component boundary (A McpDiscoverTab.tsx:118,157–159). Web A en/dom:2 shows “Read and write Notion pages and databases” vs “Read and edit Notion pages and databases”. B en/dom:2–3,6 shows “Read and write Notion pages and databases” in both. Chinese stayed “读写 Notion 页面和数据库”. B McpDiscoverTab.tsx:67,120,170 uses the same lookup regardless of permission, preserving custom copy. Enabled detail proof is component-only.
- FB-6140, ④⑤⑥. A src/shared/constants/mcpCatalog.ts:99 declares one Fetch item. Its translated description was already correct. A McpDiscoverTab.tsx:245 gave “1 tools”, B:241–245 gives “1 tool” for one actual row. Chinese “1 个工具”, 26-row and unknown states unchanged. See before and after en/dom:4–6 and zh/dom:4–6. Only discovery blocks moved from enSettingsModels.ts:702 and zhSettingsModels.ts:704 into mcpDiscoverCatalog.ts:1–65, consumed at :703 and :705 respectively.

### ② 786b753373d5eb48 · measure

> Expected gain: 同一屏幕/工具/代码路径的 P3 一次修完，不再逐条立单

> ② Expected gain: Users can compare connector descriptions and tool counts in one place without separate fixes per service — proven by ③–⑤ on the built web app with paired screenshots and raw DOM assertions, plus ⑥ for the enabled branch.

PASS in Cloud. Per build, one fresh comparison per locale, first visit only. Notion card/detail agreement 1/2 → 2/2, correct Fetch heading 1/2 → 2/2, Firecrawl and unknown headings 4/4 → 4/4. Combined 6/8 → 8/8. Reopens excluded. Window from first navigation to last capture per build below. No inference about future issue volume. See ③–⑤ paired PNGs and DOM, ⑥ enabled seam.

### ③

> ③ In each locale verify 能力中心 / Capability Hub → 连接器 / Connectors via `grep -rF -e 'sidebar-capability-hub' -- 'src/renderer/components/features/sidebar/SidebarCapabilityZone.tsx'` and `grep -rF -e 't.capabilityHub.tabConnectors' -- 'src/renderer/components/features/capabilityHub/CapabilityHubPage.tsx'`. Check `grep -rF -e 'title: ' -- 'src/renderer/i18n/capabilityHub.ts'` and the visible labels against `grep -rF -e 'tabConnectors:' -- 'src/renderer/i18n/capabilityHub.ts'` and `grep -rF -e 'Capability Hub' -- 'src/renderer/i18n/capabilityHub.ts'`.
>    Click Notion using 查看详情 / View details. `grep -rF -e 'labels.grid.viewDetails' -- 'src/renderer/components/features/settings/tabs/McpDiscoverTab.tsx'` and `grep -rF -e 'viewDetails:' -- 'src/renderer/i18n/enSettingsModels.ts'` and `grep -rF -e 'viewDetails:' -- 'src/renderer/i18n/zhSettingsModels.ts'`. From the live McpDiscoverTab.tsx card and dialog quote their test IDs and visible descriptions via `grep -rF -e 'mcp-discover-card-${entry.id}' -- 'src/renderer/components/features/settings/tabs/McpDiscoverTab.tsx'` and `grep -rF -e 'mcp-discover-detail-${activeEntry.id}' -- 'src/renderer/components/features/settings/tabs/McpDiscoverTab.tsx'`. Confirm matching “读写 Notion 页面和数据库” / “Read and write Notion pages and databases” and the linked web restriction via `grep -rF -e 'mcp-discover-add-disabled-reason-' -- 'src/renderer/components/features/settings/tabs/McpDiscoverTab.tsx'`. Capture the card and dialog, close and reopen.

PASS B. SidebarCapabilityZone.tsx:81, CapabilityHubPage.tsx:21,67 and capabilityHub.ts:3,8,140,145 matched dom:1. A viewDetails at en:719/zh:721 moved to mcpDiscoverCatalog.ts:51/18. B McpDiscoverTab.tsx:94,110,147,160,219,224. See dom:2–3 for both exact descriptions, disabled Add and linked restriction, including reopen.

### ④

> ④ In each locale use the same controls on Fetch. In McpDiscoverTab.tsx quote the live tools container ID, heading and list-item count via `grep -rF -e 'mcp-discover-tools-${activeEntry.id}' -- 'src/renderer/components/features/settings/tabs/McpDiscoverTab.tsx'`. Capture exactly one item and “1 个工具” / “1 tool”, never “1 tools”.

PASS B dom:4, 2.txt:225–226. Exact heading equality and one listitem in mcp-discover-tools-fetch. A English failed. B McpDiscoverTab.tsx:241–250 and mcpDiscoverCatalog.ts:13,46.

### ⑤

> ⑤ In both locales use the same controls for Firecrawl then Notion. Quote McpDiscoverTab.tsx tools container IDs, row counts and headings. Verify plural against the actual multiple rows, and “安装后可见” / “Visible after install” for an unknown list. Record any catalog drift separately from the built-in fixtures. Capture both states.

PASS A and B dom:5–6. mcp-discover-tools-firecrawl 26 个工具 / 26 tools (3.txt:225–251), mcp-discover-tools-notion 安装后可见 / Visible after install (0 rows). No count drift from fixtures. Firecrawl is built in, so its disabled control is Enable. McpDiscoverTab.tsx:241–250, mcpDiscoverCatalog.ts:14,47.

### ⑥

> ⑥ Component matrix, both languages. Web, non-web without management and non-web with management must agree on descriptions, including a custom Notion description. Assert enabled versus disabled, reason linkage, and unchanged setup behavior. Cover missing, empty, one and many tools, language changes with an open dialog, and switching entries. The non-web cases exercise props and the platform test seam only.

PASS B. tests/renderer/components/mcpDiscoverTab.shelf.test.tsx:28–41,277–357 renders exported McpDiscoverTab.tsx:56. 12 Notion combinations × canonical/custom, four count sequences including task_master [] and missing Notion, open Fetch zh → en. Buttons, disabled reasons and original object identity checked. Existing assertions at :358–403 intact. unit:5–6, desc.green:5–6, plural.green:5–6. A with initial new tests (74794ba9b) base:6–13,22–23,39–40,56–57,87 below.

### ⑦

> ⑦ Reverse mutation. Back up the changed component outside the tree. Bypass the shared description lookup for raw enabled details, then independently force the plural form for one in the new implementation. The new shelf tests for matching descriptions and one Fetch tool must each fail for their own mutation. Restore by backup copy after each, rerun green, paste raw reds and greens under `## 反向变异` and link here.

PASS B. [Independent failures and restores](#反向变异).

## 真实运行

Cloud built web, local E2E test account, Chromium 156.0.8078.79, Playwright 1500×1650. Provider/model none. No chat turns, connector login, add or enable, no cards approved. Fresh config per run, permissions.autoApprove read/write/execute/network all false (data/config.json:159–164). No injected catalog or page state. Clicked onboarding skip, checked visible locale, clicked hub → connectors → View details → close for each visit. Asserted visibility, exact descriptions, disabled reason text and aria-describedby, exact headings and listitem counts before screenshots. No screenshot editing. Server stopped after each locale.

```sh
npm run build:web
npm run build:renderer
bash ~/p31227/run before
# after implementation and restoration
npm run build:renderer
bash ~/p31227/run after
# run invokes each locale with isolated HOME, CODE_AGENT_HOME, CODE_AGENT_DATA_DIR
CODE_AGENT_E2E=1 CODE_AGENT_DISABLE_RENDERER_HOT_UPDATE=1 WEB_PORT=18928 node dist/web/webServer.cjs
NODE_PATH=$PWD/node_modules node ~/p31227/shots.cjs "$lang" "$d" "$phase"
```

### Direct comparison of enabled and disabled inputs

A, P31227/verboseA:47. Exported A sources to an isolated scratch directory with B shelf tests, ran the shelf with `--reporter=verbose`. Added a temporary diagnostic there and ran `npx vitest run --maxWorkers=2 tests/renderer/components/mcpDiscoverTab.shelf.test.tsx -t 'records baseline English Notion inputs'` (one diagnostic selected, 42 filtered). Expected canonical English or provider copy in both views. A raw enabled was Chinese, localized enabled correct, web replaced even custom copy. B checks each against exact copy at shelf:297,300, see ⑥.

~~~text
verboseA:47: ✓ tests/renderer/components/mcpDiscoverTab.shelf.test.tsx > McpDiscoverTab unified grid cards > matches Notion descriptions in en localized enabled 12ms
inputsA:4:{"web":false,"localized":false,"custom":false,"disabled":false,"card":"读写 Notion 页面和数据库","detail":"读写 Notion 页面和数据库"}
inputsA:5:{"web":false,"localized":false,"custom":true,"disabled":false,"card":"Provider workspace · 自定义","detail":"Provider workspace · 自定义"}
inputsA:6:{"web":false,"localized":true,"custom":false,"disabled":false,"card":"Read and write Notion pages and databases","detail":"Read and write Notion pages and databases"}
inputsA:7:{"web":false,"localized":true,"custom":true,"disabled":false,"card":"Provider workspace · 自定义","detail":"Provider workspace · 自定义"}
inputsA:8:{"web":true,"localized":false,"custom":false,"disabled":true,"card":"读写 Notion 页面和数据库","detail":"Read and edit Notion pages and databases"}
inputsA:9:{"web":true,"localized":false,"custom":true,"disabled":true,"card":"Provider workspace · 自定义","detail":"Read and edit Notion pages and databases"}
inputsA:10:{"web":true,"localized":true,"custom":false,"disabled":true,"card":"Read and write Notion pages and databases","detail":"Read and edit Notion pages and databases"}
inputsA:11:{"web":true,"localized":true,"custom":true,"disabled":true,"card":"Provider workspace · 自定义","detail":"Read and edit Notion pages and databases"}
~~~

### A before · buildids:1 2c52b77a93861ebe9ea32f67774119d44d3d32c12ce1e401800a0b78518c3e1c
UTC through 2026-12-30T20:27:08.617268+00:00

Run P31227/before/zh. Raw assertions in shots.cjs:11–43.
~~~text
before/zh/dom:1 能力中心 连接器 2026-12-30T20:26:15.866Z
before/zh/dom:2 0 mcp-discover-card-notion 查看详情 Notion 读写 Notion 页面和数据库 mcp-discover-detail-notion 读写 Notion 页面和数据库 mcp-discover-add-disabled-reason-notion 请在桌面版里添加，这里只能查看 mcp-discover-tools-notion 安装后可见 0
before/zh/dom:3 1 mcp-discover-card-notion 查看详情 Notion 读写 Notion 页面和数据库 mcp-discover-detail-notion 读写 Notion 页面和数据库 mcp-discover-add-disabled-reason-notion 请在桌面版里添加，这里只能查看 mcp-discover-tools-notion 安装后可见 0
before/zh/dom:4 2 mcp-discover-card-fetch 查看详情 Fetch 读取网页并提取内容 mcp-discover-detail-fetch 读取网页并提取内容 mcp-discover-add-disabled-reason-fetch 请在桌面版里添加，这里只能查看 mcp-discover-tools-fetch 1 个工具 1
before/zh/dom:5 3 mcp-discover-card-firecrawl 查看详情 Firecrawl 抓取 默认网页数据层：免 key 试用搜索、网页抓取和公开 PDF 转 markdown mcp-discover-detail-firecrawl 默认网页数据层：免 key 试用搜索、网页抓取和公开 PDF 转 markdown mcp-discover-add-disabled-reason-firecrawl 请在桌面版里启用，这里只能查看 mcp-discover-tools-firecrawl 26 个工具 26
before/zh/dom:6 4 mcp-discover-card-notion 查看详情 Notion 读写 Notion 页面和数据库 mcp-discover-detail-notion 读写 Notion 页面和数据库 mcp-discover-add-disabled-reason-notion 请在桌面版里添加，这里只能查看 mcp-discover-tools-notion 安装后可见 0
~~~
- ③ `~/p31227/before/zh/card.png` → before/zh/dom:2
- ③ `~/p31227/before/zh/0.png` → before/zh/dom:2
- ④ `~/p31227/before/zh/2.png` → before/zh/dom:4
- ⑤ `~/p31227/before/zh/3.png` → before/zh/dom:5
- ⑤ `~/p31227/before/zh/4.png` → before/zh/dom:6


Run P31227/before/en. Raw assertions in shots.cjs:11–43.
~~~text
before/en/dom:1 Capability Hub Connectors 2026-12-30T20:26:50.046Z
before/en/dom:2 0 mcp-discover-card-notion View details Notion Read and write Notion pages and databases mcp-discover-detail-notion Read and edit Notion pages and databases mcp-discover-add-disabled-reason-notion Please add it in the desktop app. This page is view-only. mcp-discover-tools-notion Visible after install 0
before/en/dom:3 1 mcp-discover-card-notion View details Notion Read and write Notion pages and databases mcp-discover-detail-notion Read and edit Notion pages and databases mcp-discover-add-disabled-reason-notion Please add it in the desktop app. This page is view-only. mcp-discover-tools-notion Visible after install 0
before/en/dom:4 2 mcp-discover-card-fetch View details Fetch Read web pages and extract their content mcp-discover-detail-fetch Read web pages and extract their content mcp-discover-add-disabled-reason-fetch Please add it in the desktop app. This page is view-only. mcp-discover-tools-fetch 1 tools 1
before/en/dom:5 3 mcp-discover-card-firecrawl View details Firecrawl Scraping The default web data layer: try search, page scraping and public PDF-to-Markdown without a key mcp-discover-detail-firecrawl The default web data layer: try search, page scraping and public PDF-to-Markdown without a key mcp-discover-add-disabled-reason-firecrawl Enable it in the desktop app. This page is view-only. mcp-discover-tools-firecrawl 26 tools 26
before/en/dom:6 4 mcp-discover-card-notion View details Notion Read and write Notion pages and databases mcp-discover-detail-notion Read and edit Notion pages and databases mcp-discover-add-disabled-reason-notion Please add it in the desktop app. This page is view-only. mcp-discover-tools-notion Visible after install 0
~~~
- ③ `~/p31227/before/en/card.png` → before/en/dom:2
- ③ `~/p31227/before/en/0.png` → before/en/dom:2
- ④ `~/p31227/before/en/2.png` → before/en/dom:4
- ⑤ `~/p31227/before/en/3.png` → before/en/dom:5
- ⑤ `~/p31227/before/en/4.png` → before/en/dom:6


### B after · buildids:2 8718455b98c532c047a5f5ce041fc6a3b9741476dedb018b49abed06b113ccd7
UTC through 2026-12-30T20:27:56.625029+00:00

Run P31227/after/zh. Raw assertions in shots.cjs:11–43.
~~~text
after/zh/dom:1 能力中心 连接器 2026-12-30T20:27:40.343Z
after/zh/dom:2 0 mcp-discover-card-notion 查看详情 Notion 读写 Notion 页面和数据库 mcp-discover-detail-notion 读写 Notion 页面和数据库 mcp-discover-add-disabled-reason-notion 请在桌面版里添加，这里只能查看 mcp-discover-tools-notion 安装后可见 0
after/zh/dom:3 1 mcp-discover-card-notion 查看详情 Notion 读写 Notion 页面和数据库 mcp-discover-detail-notion 读写 Notion 页面和数据库 mcp-discover-add-disabled-reason-notion 请在桌面版里添加，这里只能查看 mcp-discover-tools-notion 安装后可见 0
after/zh/dom:4 2 mcp-discover-card-fetch 查看详情 Fetch 读取网页并提取内容 mcp-discover-detail-fetch 读取网页并提取内容 mcp-discover-add-disabled-reason-fetch 请在桌面版里添加，这里只能查看 mcp-discover-tools-fetch 1 个工具 1
after/zh/dom:5 3 mcp-discover-card-firecrawl 查看详情 Firecrawl 抓取 默认网页数据层：免 key 试用搜索、网页抓取和公开 PDF 转 markdown mcp-discover-detail-firecrawl 默认网页数据层：免 key 试用搜索、网页抓取和公开 PDF 转 markdown mcp-discover-add-disabled-reason-firecrawl 请在桌面版里启用，这里只能查看 mcp-discover-tools-firecrawl 26 个工具 26
after/zh/dom:6 4 mcp-discover-card-notion 查看详情 Notion 读写 Notion 页面和数据库 mcp-discover-detail-notion 读写 Notion 页面和数据库 mcp-discover-add-disabled-reason-notion 请在桌面版里添加，这里只能查看 mcp-discover-tools-notion 安装后可见 0
~~~
- ③ `~/p31227/after/zh/card.png` → after/zh/dom:2
- ③ `~/p31227/after/zh/0.png` → after/zh/dom:2
- ④ `~/p31227/after/zh/2.png` → after/zh/dom:4
- ⑤ `~/p31227/after/zh/3.png` → after/zh/dom:5
- ⑤ `~/p31227/after/zh/4.png` → after/zh/dom:6


Run P31227/after/en. Raw assertions in shots.cjs:11–43.
~~~text
after/en/dom:1 Capability Hub Connectors 2026-12-30T20:27:52.497Z
after/en/dom:2 0 mcp-discover-card-notion View details Notion Read and write Notion pages and databases mcp-discover-detail-notion Read and write Notion pages and databases mcp-discover-add-disabled-reason-notion Please add it in the desktop app. This page is view-only. mcp-discover-tools-notion Visible after install 0
after/en/dom:3 1 mcp-discover-card-notion View details Notion Read and write Notion pages and databases mcp-discover-detail-notion Read and write Notion pages and databases mcp-discover-add-disabled-reason-notion Please add it in the desktop app. This page is view-only. mcp-discover-tools-notion Visible after install 0
after/en/dom:4 2 mcp-discover-card-fetch View details Fetch Read web pages and extract their content mcp-discover-detail-fetch Read web pages and extract their content mcp-discover-add-disabled-reason-fetch Please add it in the desktop app. This page is view-only. mcp-discover-tools-fetch 1 tool 1
after/en/dom:5 3 mcp-discover-card-firecrawl View details Firecrawl Scraping The default web data layer: try search, page scraping and public PDF-to-Markdown without a key mcp-discover-detail-firecrawl The default web data layer: try search, page scraping and public PDF-to-Markdown without a key mcp-discover-add-disabled-reason-firecrawl Enable it in the desktop app. This page is view-only. mcp-discover-tools-firecrawl 26 tools 26
after/en/dom:6 4 mcp-discover-card-notion View details Notion Read and write Notion pages and databases mcp-discover-detail-notion Read and write Notion pages and databases mcp-discover-add-disabled-reason-notion Please add it in the desktop app. This page is view-only. mcp-discover-tools-notion Visible after install 0
~~~
- ③ `~/p31227/after/en/card.png` → after/en/dom:2
- ③ `~/p31227/after/en/0.png` → after/en/dom:2
- ④ `~/p31227/after/en/2.png` → after/en/dom:4
- ⑤ `~/p31227/after/en/3.png` → after/en/dom:5
- ⑤ `~/p31227/after/en/4.png` → after/en/dom:6

### UI naming defects

Reviewed page names, navigation, task and agent labels, setup, statuses, examples and errors in the body dumps and captures. Test account/Admin and 本地测试账号/管理员 are local fixtures. No active task, agent run, command line, filesystem path, raw state code or exception appeared. Google Calendar Unavailable / 不可用 and the desktop-only restriction are product statuses. The Linux web page also mentions Mac mail and Mac app status (after/zh/2.txt:61,203). Technical terms remain in English Notion setup (after/en/0.txt:198 “Needs: OAuth authorization”), UVX and fetch (both 2.txt:213,226), and Chinese Firecrawl (“key”, “markdown”, “LLM”, “diff”, after/zh/2.txt:98 and 3.txt:234,251). No unintended Chinese in the English dialog. Tool identifiers retained by scope, after/en/3.txt:226–251 and after/zh/3.txt:226–251:

`firecrawl_scrape`, `firecrawl_map`, `firecrawl_search`, `firecrawl_search_feedback`, `firecrawl_feedback`, `firecrawl_crawl`, `firecrawl_check_crawl_status`, `firecrawl_parse`, `firecrawl_extract`, `firecrawl_agent`, `firecrawl_agent_status`, `firecrawl_interact`, `firecrawl_interact_stop`, `firecrawl_research_search_papers`, `firecrawl_research_inspect_paper`, `firecrawl_research_related_papers`, `firecrawl_research_read_paper`, `firecrawl_research_search_github`, `firecrawl_monitor_create`, `firecrawl_monitor_list`, `firecrawl_monitor_get`, `firecrawl_monitor_update`, `firecrawl_monitor_run`, `firecrawl_monitor_delete`, `firecrawl_monitor_checks`, `firecrawl_monitor_check`

## 反向变异

B, run P31227/desc then P31227/plural. Copied component to `~/p31227/original` before mutation. First replaced the detail expression with `disabledReason === undefined ? activeEntry.description : displayDescription(activeEntry)`. Second independently supplied `{ ...labels.toolsCount, one: labels.toolsCount.other }`. For each, expected targeted failures, then zero failures after `cp ~/p31227/original src/renderer/components/features/settings/tabs/McpDiscoverTab.tsx`. Used `npx vitest run --maxWorkers=2 tests/renderer/components/mcpDiscoverTab.shelf.test.tsx` for all four runs. Backup matched after restoration.

~~~text
desc.red:6      × matches Notion descriptions in en raw enabled 13ms
desc.red:7      × updates an open Fetch dialog when the language changes 55ms
desc.red:14 Expected: "Read and write Notion pages and databases"
desc.red:15 Received: "读写 Notion 页面和数据库"
desc.red:17  ❯ tests/renderer/components/mcpDiscoverTab.shelf.test.tsx:300:58
desc.red:30 Expected: "Read web pages and extract their content"
desc.red:31 Received: "读取网页并提取内容"
desc.red:33  ❯ tests/renderer/components/mcpDiscoverTab.shelf.test.tsx:354:10
desc.red:44  Test Files  1 failed (1)
desc.red:45       Tests  2 failed | 40 passed (42)
desc.red:46    Start at  20:25:43
~~~
~~~text
desc.green:5  Test Files  1 passed (1)
desc.green:6       Tests  42 passed (42)
desc.green:7    Start at  20:25:49
~~~
~~~text
plural.red:6      × counts one Fetch tool and switches lists in en raw 28ms
plural.red:7      × counts one Fetch tool and switches lists in en localized 24ms
plural.red:8      × updates an open Fetch dialog when the language changes 37ms
plural.red:16 Expected: "1 tool"
plural.red:17 Received: "1 tools"
plural.red:19  ❯ tests/renderer/components/mcpDiscoverTab.shelf.test.tsx:337:56
plural.red:32 Expected: "1 tool"
plural.red:33 Received: "1 tools"
plural.red:35  ❯ tests/renderer/components/mcpDiscoverTab.shelf.test.tsx:351:50
plural.red:46  Test Files  1 failed (1)
plural.red:47       Tests  3 failed | 39 passed (42)
plural.red:48    Start at  20:25:54
~~~
~~~text
plural.green:5  Test Files  1 passed (1)
plural.green:6       Tests  42 passed (42)
plural.green:7    Start at  20:25:59
~~~

## Failed cases and setup diagnostics

A, P31227/base. Same shelf command with initial test changes only.

~~~text
base:6      × matches Notion descriptions in en raw web 8ms
base:7      × matches Notion descriptions in en raw restricted 2ms
base:8      × matches Notion descriptions in en raw enabled 2ms
base:9      × counts one Fetch tool and switches lists in en raw 23ms
base:10      × matches Notion descriptions in en localized web 5ms
base:11      × matches Notion descriptions in en localized restricted 4ms
base:12      × counts one Fetch tool and switches lists in en localized 20ms
base:13      × updates an open Fetch dialog when the language changes 38ms
base:22 Expected: "Read and write Notion pages and databases"
base:23 Received: "读写 Notion 页面和数据库"
base:39 Expected: "1 tool"
base:40 Received: "1 tools"
base:56 Expected: "Read and write Notion pages and databases"
base:57 Received: "Read and edit Notion pages and databases"
base:72 Expected: "1 tool"
base:73 Received: "1 tools"
base:87       Tests  8 failed | 34 passed (42)
~~~

The first B test draft at 44a11628b assumed raw setup wording for localized credentials. The actual localized value already differs (shared/i18n/mcpCatalogCopy.ts:8–10, utils/catalogText.ts:35–36). Corrected the new expectation only and reran both controls.

~~~text
initial/desc.green:12 TestingLibraryElementError: Unable to find an element with the text: Needs: Sign in via browser. This could be because the text is broken up by multiple elements. In this case, you can provide a function for your text matcher to make your matcher more flexible.
initial/desc.green:130 TestingLibraryElementError: Unable to find an element with the text: Needs: Sign in via browser. This could be because the text is broken up by multiple elements. In this case, you can provide a function for your text matcher to make your matcher more flexible.
initial/desc.green:249       Tests  2 failed | 40 passed (42)
~~~

Bootstrap issue: npm ci stopped at onnxruntime-node (getaddrinfo EAI_AGAIN api.nuget.org). Recovered using the repository Cloud setup with npm ci --ignore-scripts --replace-registry-host=always, npm run rebuild-native:system and npm rebuild node-pty. Preliminary browser setup found that Firecrawl uses Enable and that settings hydration overrides localStorage. Recorded comparisons used fresh settings and the real buttons.

## Passed local checks

Run P31227/B. All expected exit 0. Counts below exclude mutation and baseline runs.

~~~sh
npm run typecheck
npx eslint src/renderer/components/features/settings/tabs/McpDiscoverTab.tsx src/renderer/i18n/mcpDiscoverCatalog.ts src/renderer/i18n/enSettingsModels.ts src/renderer/i18n/zhSettingsModels.ts tests/renderer/components/mcpDiscoverTab.shelf.test.tsx
npx vitest run --maxWorkers=2 tests/renderer/components/mcpDiscoverTab.shelf.test.tsx tests/renderer/utils/catalogText.test.ts
node scripts/host-chinese-error-ratchet.mjs
node scripts/attention-budget-ratchet.mjs
node scripts/check-copy.mjs
node scripts/check-design-system.mjs
npm run verify:browser-runtime && npm run test:swarm:e2e
~~~
~~~text
unit:5  Test Files  2 passed (2)
unit:6       Tests  49 passed (49)
~~~
~~~text
typecheck:3 > node node_modules/typescript7/bin/tsc --noEmit
~~~
~~~text
host-chinese-error-ratchet:2 [host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
host-chinese-error-ratchet:3 [host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
host-chinese-error-ratchet:4 [host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
~~~
~~~text
attention-budget-ratchet:2 [attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
attention-budget-ratchet:3 [attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
attention-budget-ratchet:4 [attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
~~~
~~~text
check-copy:7 [check-copy] ✓ 文案门通过
~~~
~~~text
check-design-system:65 ✓ 设计系统门通过
~~~
~~~text
lines:1    264 src/renderer/components/features/settings/tabs/McpDiscoverTab.tsx
lines:2     65 src/renderer/i18n/mcpDiscoverCatalog.ts
lines:3    972 src/renderer/i18n/enSettingsModels.ts
lines:4    974 src/renderer/i18n/zhSettingsModels.ts
lines:5    403 tests/renderer/components/mcpDiscoverTab.shelf.test.tsx
lines:6   2678 total
~~~
~~~text
results:1 lint=0
results:2 host-chinese-error-ratchet=0
results:3 attention-budget-ratchet=0
results:4 check-copy=0
results:5 check-design-system=0
results:6 unit=0
results:7 typecheck=0
results:10 round2=0
~~~

## Browser failures and successful rerun

B, P31227/e2e:592,2756,2898,3035–3038. The first full public run used the system Chromium 156 and system ffmpeg via a temporary Playwright path. Two unrelated command-approval snapshots failed. The first repair used isolated fontconfig with WenQuanYi and RGB and reran the failing pair with `npm run test:swarm:e2e -- --grep '危险命令审批卡' --retries=0`. P31227/round1:645,716,782 still failed. Raw results follow.

~~~text
tests/e2e/visual-shotbase.spec.ts:165:3
Error: expect(locator).toHaveScreenshot(expected) failed
Locator: locator('.h-screen')
e2e:2756      5578 pixels (ratio 0.01 of all image pixels) are different.
e2e:2898      5096 pixels (ratio 0.01 of all image pixels) are different.
e2e:3035  2 failed
e2e:3038  32 passed (10.8m)
results:8 e2e=1
results:9 round1=1
round1:645      1411 pixels (ratio 0.01 of all image pixels) are different.
round1:716      1062 pixels (ratio 0.01 of all image pixels) are different.
round1:782  2 failed
~~~

Second repair, P31227/round2. The CI image pull and Chrome for Testing download were blocked (Forbidden). Used Chromium 148.0.7778.0 from a temporary npm pack of @sparticuz/chromium@148.0.0 outside the project, Linux fontconfig with DejaVu, Liberation, WenQuanYi, IPA Gothic, Unifont and RGB. No project dependencies, tolerances or snapshots changed. Browser preflight reported a missing full Chrome bundle and partial headless-shell and ffmpeg caches (round2:24–26) because the executables were linked in a temporary directory. Used `E2E_SKIP_BUILD=1` with B's already built server and renderer. The discovery walkthroughs above used system Chromium.

~~~text
round2:588:Running 34 tests using 1 worker
round2:2655:  ✓  30 [chromium] › tests/e2e/visual-shotbase.spec.ts:165:3 › 危险命令审批卡 · light (28.8s)
round2:2671:  ✓  31 [chromium] › tests/e2e/visual-shotbase.spec.ts:165:3 › 危险命令审批卡 · dark (29.0s)
round2:2705:  34 passed (8.9m)
round2:2709:Scans: 39; rules with violations: 5; violating nodes: 496.
~~~
Local totals on B were 49 unit and 34 browser tests passed, 0 failed or skipped in the final runs. Accessibility reporter findings remain outside the discovery change. The previous failures and targeted diagnostic are excluded from these totals.

## Unrun and pending

- Probe from repo root, P31227/probe:1. `node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"` → `MISSING` (once). NOT_RUN gates:fast / private-inputs / mini. Downstream full gate required on delivered HEAD.
- [ ] Mini-only realrun and focus wrappers absent in Cloud. The following are pending mini commands, not local runs.
- [ ] Final HEAD CI including typecheck pending. No CI claim beyond the jobs that actually run.
- [ ] Queue prompt gate pending if required. `npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` → `docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json`. The resolved receipt already exists on A. No receipt written or prompt version edit.

~~~sh
python3 -I ~/work/fleet-console/mini/bin/mq-focus.py tests/renderer/components tests/renderer/utils tests/renderer/components/mcpDiscoverTab.shelf.test.tsx tests/renderer/utils/catalogText.test.ts
node ~/work/fleet-console/mini/bin/neo-realrun.mjs start --wt "$PWD" --out "$OUT/zh" --lang zh
node ~/work/fleet-console/mini/bin/neo-realrun.mjs start --wt "$PWD" --out "$OUT/en" --lang en
~~~

## Acceptance self-check

- [x] ①–② Separate reports, measured windows, denominators, observed baseline and shared fix.
- [x] ③–⑤ Cloud built-web clicks and 20 unedited PNGs, snapshots of actual cards, restrictions, headings and list rows.
- [x] ⑥–⑦ Enabled props, disabled linkage, original payload, independent reds and restores.
- [x] Settings models 1002 → 972 and 1004 → 974. No changed file over 1000 lines. No shared catalog, dependency, permission or baseline changes.
- [ ] Mini-only evidence and downstream gates on delivered HEAD.

## 任务书缺什么、我假设了什么

Cloud instructions supersede mini paths. Used the repo's local E2E account and built web server with hot updates off. Screenshots are Cloud-local, with a separate P31227.zip in shared downloads containing the walkthrough, raw DOM and images. No screenshots or private server logs committed. Non-web checks use only the platform seam and props. No native or model-runtime claim. The two existing credential strings were preserved independently of description selection. The gain measures correct comparisons on this screen, with no estimate of saved tickets.

## Rework

Run R1227 on Linux, Node v24.22.3. Fetched feature tip db1d178802b154b44aedfe6b812198e19010a93c (red) and origin/main c9dd0d65742d5f816a89375be1627b1f2d303779. Kept the PR tip as instructed by the final rework rules. No merge was needed. Green build = that tip plus the four-file source/test diff (git diff | git hash-object --stdin = a0d1bd98a79923e2c326857a1b53f9cdb3f7614a). Only this evidence follows. Raw excerpts below use run-local filenames and 1-based lines under /tmp/R1227.

### Failed before repair

`npx vitest run tests/unit/security/rendererTokenBoundary.test.ts` scans the repository. Expected no unregistered or stale hits. Observed four in the last case (red2:10–11,18–21,36).

~~~text
 FAIL  tests/unit/security/rendererTokenBoundary.test.ts > renderer 凭据边界门（静态契约） > 真实仓库：命中全部登记（无未登记、无陈旧、无空 reason），provider 客户端零引入
AssertionError: expected [ …(4) ] to deeply equal []
+   "src/renderer/i18n/mcpDiscoverCatalog.ts:21 规则A：凭据形状成员名「secretInNextStep」未登记 allowlist",
+   "src/renderer/i18n/mcpDiscoverCatalog.ts:54 规则A：凭据形状成员名「secretInNextStep」未登记 allowlist",
+   "allowlist 陈旧条目：src/renderer/i18n/enSettingsModels.ts「secretInNextStep」已无对应命中",
+   "allowlist 陈旧条目：src/renderer/i18n/zhSettingsModels.ts「secretInNextStep」已无对应命中",
      Tests  1 failed | 8 passed (9)
~~~

The extraction moved both secretInNextStep definitions. The scanner registers file and name together (tests/unit/security/rendererTokenBoundary.test.ts:166,220). Restored the original strings to enSettingsModels.ts:707 and zhSettingsModels.ts:709 by composing the shared grid in each dictionary. McpDiscoverTab.tsx:153 still reads labels.grid.secretInNextStep. No scanner, registration, assertion, catalog payload, prompt or baseline changed.

Setup failures excluded from test totals. npm ci --replace-registry-host=always hit “Error: getaddrinfo EAI_AGAIN api.nuget.org” in onnxruntime-node, leaving an incomplete install (ERR_MODULE_NOT_FOUND before Vitest). Recovered with the repository Cloud bootstrap `npm ci --ignore-scripts --replace-registry-host=always --prefer-offline && npm run rebuild-native:system`. First browser startup failed before tests (browser:111,129). `npm rebuild node-pty` restored the missing native module (pty:2).

~~~text
[WebServer] Error: Failed to load native module: pty.node, checked: build/Release, build/Debug, prebuilds/linux-x64: Error: Cannot find module './prebuilds/linux-x64//pty.node'
Error: Process from config.webServer was not able to start. Exit code: 1
rebuilt dependencies successfully
~~~

### Passed before commit

- ① be21b1149e777514 / ⑥ FB-2417. Shelf lines 278–319 click Notion details on raw and parent-localized input. Expected and observed matching “Read and write Notion pages and databases” and “读写 Notion 页面和数据库” in web, restricted and enabled states. Custom descriptions and setup checks passed. Enabled coverage uses the component seam.
- ① FB-6140 / ⑥. Shelf lines 322–340 click Fetch → Context7 → Firecrawl → Notion → Task Master. The added Context7 row uses the built-in pair (src/shared/constants/mcpCatalog.ts:530–533). Expected and observed 1 tool, 2 tools, 26 tools and the install hint twice, with matching list lengths and Chinese labels including 1 个工具 and 2 个工具. McpDiscoverTab.tsx:67,244 still uses the shared lookup and interpolatePlural.
- ② 786b753373d5eb48 / ③–⑤ and ⑦ retain the P31227 windows, 6/8 → 8/8, screenshots, DOM and mutation results above. R1227 adds four two-row checks across two languages × two catalog inputs within the same shelf suite. No new comparison window, mutation or connector setup claimed.

Commands and raw summaries (targeted:5–6, locales:5–6, catalog:5–6, typecheck:2–3, testtypes:1–2, copy:1–7, results:1–11). 209 unit tests passed, 0 failed or skipped. All eleven commands exited 0. ESLint produced no output.

~~~sh
npx vitest run tests/unit/security/rendererTokenBoundary.test.ts tests/renderer/components/mcpDiscoverTab.shelf.test.tsx
npx vitest run tests/renderer/i18n
npx vitest run tests/renderer/utils/catalogText.test.ts
npm run typecheck
node scripts/tsc-tests-ratchet.mjs
node scripts/check-copy.mjs
npx eslint src/renderer/components/features/settings/tabs/McpDiscoverTab.tsx src/renderer/i18n/mcpDiscoverCatalog.ts src/renderer/i18n/enSettingsModels.ts src/renderer/i18n/zhSettingsModels.ts tests/renderer/components/mcpDiscoverTab.shelf.test.tsx
node scripts/host-chinese-error-ratchet.mjs
node scripts/attention-budget-ratchet.mjs
node scripts/check-design-system.mjs
npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
~~~

~~~text
 Test Files  2 passed (2)
      Tests  51 passed (51)
 Test Files  25 passed (25)
      Tests  151 passed (151)
 Test Files  1 passed (1)
      Tests  7 passed (7)

> code-agent@0.35.0 typecheck
> node node_modules/typescript7/bin/tsc --noEmit

[tsc-tests-ratchet] tests+scripts TypeScript errors current=0 baseline=0 delta=0
[tsc-tests-ratchet] ✓ 等于基线，通过（未新增）
[check-copy] 扫描 1797 个文件
[check-copy] = [pressure-word] 守住基线 0，通过（未新增）
[check-copy] = [ellipsis] 守住基线 0，通过（未新增）
[check-copy] = [jargon] 0/4 处，逐词上限通过：幂等=0/0, 协同空间=0/0, 序列化=0/0, 反序列化=0/0, 单一真源=0/0, 落库=0/0, 死锁=0/0, 脏数据=0/0, AX candidates=0/0, cookie value=0/0, provider-reported=0/0, 参数预览=0/0, axPath=0/3, Tool Call=0/1, tool call=0/0, 转正=0/0, workspace=0/0, Light Memory=0/0, DB 记忆=0/0, INDEX.md=0/0, 暴露给 agent=0/0, 落卡=0/0, Knowledge Inbox=0/0
[check-copy] [tool-schema-cjk] scanned 159 schemas

[check-copy] ✓ 文案门通过
[host-chinese-error-ratchet] 扫描 607 个 host 源文件
[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
[host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
[attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
✓ 设计系统门通过
docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json
targeted 0
locales 0
typecheck 0
testtypes 0
copy 0
eslint 0
host-chinese-error-ratchet 0
attention-budget-ratchet 0
check-design-system 0
receipt 0
catalog 0
~~~

### Browser failure and restored green run

Tested code committed as e17d4ec9b4fa241c0be4e1ae8570aece9e032689. Used P31227's temporary Chromium 148.0.7778.0 and isolated font selection, system ffmpeg and the repository Playwright web build. Preflight reported the partial browser cache. No mock replacement of assertions or snapshot updates. Restored the two generated workbench PNGs.

`npm run verify:browser-runtime && npm run test:swarm:e2e` (browser2:627,3276–3283,3327–3328,3361–3363). One unrelated chat scroll test missed its visibility and dispatch windows. Raw excerpts with terminal colors removed follow.

~~~text
  1) [chromium] › tests/e2e/chat-long-session-entry-wheel.spec.ts:232:3 › 长会话列表挂载前上翻，揭示后保留位置（骨架屏未显示）
    Error: expect(locator).toBeVisible() failed
    Locator:  locator('[data-testid="virtuoso-scroller"] [data-trace-turn-id]').first()
    Expected: visible
    Received: hidden
    Timeout:  5000ms
    Expected: false
    Received: true
  1 failed
    [chromium] › tests/e2e/chat-long-session-entry-wheel.spec.ts:232:3 › 长会话列表挂载前上翻，揭示后保留位置（骨架屏未显示）
  33 passed (21.8m)
~~~

`export E2E_SKIP_BUILD=1 E2E_DISABLE_VIDEO=1; npm run verify:browser-runtime && npm run test:swarm:e2e -- --trace on-first-retry` reused the same build and reduced recording overhead. Expected unmounted scroller with gap ≥600. Observed null and 1201 (browser3:596,1703,1705,2791,2795). Exit 0, no failures or skips. Accessibility findings remain open outside this ticket.

~~~text
Running 34 tests using 1 worker
loading scrollerAtDispatch=null receiver=DIV.relative.flex-1.min-h-0.overflow-hidden.mr-[calc(var(--scrollbar-size)*-1)] gap=1201
  ✓   4 [chromium] › tests/e2e/chat-long-session-entry-wheel.spec.ts:232:3 › 长会话列表挂载前上翻，揭示后保留位置（骨架屏未显示） (41.2s)
  34 passed (12.2m)
Scans: 39; rules with violations: 5; violating nodes: 499.
~~~

### Acceptance self-check for rework

- [x] Boundary hits 4 → 0 on the same scanner. FB-2417 and FB-6140 pass the shelf matrix. Line counts from wc -l are 978 enSettingsModels, 980 zhSettingsModels, 63 mcpDiscoverCatalog, 264 McpDiscoverTab and 404 shelf. git diff --check passed.
- [x] Local public results above cover this rework. P31227's original red/green controls and built-web observations remain tied to their own builds.
- [ ] Root probe once using the exact command in “Unrun and pending” returned MISSING. NOT_RUN gates:fast / private-inputs / mini. Full downstream gate, mini-only wrappers, final HEAD CI and applicable queue prompt gate remain pending. No receipt or version edits.

## Rework r2 (2026-12-31)

### G1 · ②–⑤ · artifact handoff

[Download P31227.zip](N-P3-1227-MCPDISCOVERTAB-TSX-CE8FF6-SYSTEMIC/P31227.zip) from the PR commit using **Download raw file**. The old shared-download archive was unavailable in this Cloud workspace and the repository Actions lookup found zero artifacts named P31227. These are fresh P31227-r2 runs. The original P31227 results, ⑥ platform matrix, ⑦ [反向变异](#反向变异) and R1227 boundary repair retain their original build IDs. Only evidence changed.

The archive contains 20 unedited PNGs, four raw DOM logs, the executed Playwright script and launcher, and `manifest.tsv:2–21` in table order. Each row binds a PNG digest to its commit, built index digest, locale, assertion line and observed text. From a checkout of the PR commit the collector can also run

```sh
git show HEAD:docs/evidence/N-P3-1227-MCPDISCOVERTAB-TSX-CE8FF6-SYSTEMIC/P31227.zip > /tmp/P31227.zip
sha256sum /tmp/P31227.zip
unzip -t /tmp/P31227.zip
unzip -p /tmp/P31227.zip manifest.tsv
```

SHA256 `37e83e53ea66ad7318486ada4739de698cab708887d48dac3be36198c55a3f4c` (4,795,123 bytes). Local ZIP readback with Python zipfile and Pillow, checking every manifest row against the decoded capture and its JSONL record

```text
PASS 20/20 PNG decoded 1500x1800, CRC, SHA256, DOM, rows, disabled linkage, approvals off
```

### 真实运行 · P31227-r2

- Before A, original fetched baseline `5e93f362183445a24df849e563716443e7aee5f2`, built index SHA256 `ede0f7aa5a9f4b8f48de7fd25a79179d452636fc5471149658953e1a2c7ee8e6`. UTC 11:21:08.123–11:21:31.140.
- After B, PR tip `c7ada70a555802ab02195858666f8aa077aeb424`, built index SHA256 `3e8bae7bc5d564846906ba62c9182e723de3c1c95f96633780ab2810bc7ce3ee`. UTC 11:21:41.843–11:22:01.633. Windows cover first navigation through last dialog assertion on 2026-12-31.
- Shared unchanged web host built on B, SHA256 `87b7f6193f0631ff3be855cd600f0b5a282917e805faf83ac579e981196e2a27`. Each run's dom.jsonl:1 includes the served response hash, which varies with per-session HTML injection (src/web/routes/static.ts:78–137). No response HTML or credentials included.

```sh
# A in a temporary git archive with linked dependencies and EXIT cleanup
git archive 5e93f3621 | tar xf - -C "$tmp"
ln -s "$PWD/node_modules" "$tmp/node_modules"
(cd "$tmp" && npm run build:renderer)
mv "$tmp/dist/renderer" dist/before
# B in the branch checkout
npm run build:web
npm run build:renderer
sha256sum dist/{before,renderer}/index.html dist/web/webServer.cjs
bash ~/P31227-r2/run before after
# run:20–28 per fresh locale under isolated HOME and data directories
CODE_AGENT_E2E=1 CODE_AGENT_DISABLE_RENDERER_HOT_UPDATE=1 WEB_PORT=18928 node dist/web/webServer.cjs
NODE_PATH=$PWD/node_modules node "$out/shots.cjs" "$phase" "$lang" "$d"
```

Chromium 156.0.8078.79, local web test account. No provider/model, chat, connector login, add or enable. Zero cards approved. Each dom.jsonl:7 records read/write/execute/network auto-approval false. Browser and server stopped after every pass. No injected catalog. Run ID equals P31227-r2 plus phase/locale below. Line 1 verifies 能力中心 → 连接器 or Capability Hub → Connectors before opening details. Lines 2–6 record built-in cards, 查看详情 / View details accessible names, dialog, disabled action and linked reason, heading and actual list items. See shots.cjs:15–51 for pre-capture assertions, clicks and close/reopen.

| Item | Capture | Raw assertion | Observed text (rows for counts) |
|---|---|---|---|
| ③ | `~/P31227-r2/before/zh/card.png` | `before/zh/dom.jsonl:2` | 读写 Notion 页面和数据库 |
| ③ | `~/P31227-r2/before/zh/1.png` | `before/zh/dom.jsonl:3` | 读写 Notion 页面和数据库 |
| ④ | `~/P31227-r2/before/zh/2.png` | `before/zh/dom.jsonl:4` | 1 个工具 (1) |
| ⑤ | `~/P31227-r2/before/zh/3.png` | `before/zh/dom.jsonl:5` | 26 个工具 (26) |
| ⑤ | `~/P31227-r2/before/zh/4.png` | `before/zh/dom.jsonl:6` | 安装后可见 (0) |
| ③ | `~/P31227-r2/before/en/card.png` | `before/en/dom.jsonl:2` | Read and write Notion pages and databases |
| ③ | `~/P31227-r2/before/en/1.png` | `before/en/dom.jsonl:3` | Read and edit Notion pages and databases |
| ④ | `~/P31227-r2/before/en/2.png` | `before/en/dom.jsonl:4` | 1 tools (1) |
| ⑤ | `~/P31227-r2/before/en/3.png` | `before/en/dom.jsonl:5` | 26 tools (26) |
| ⑤ | `~/P31227-r2/before/en/4.png` | `before/en/dom.jsonl:6` | Visible after install (0) |
| ③ | `~/P31227-r2/after/zh/card.png` | `after/zh/dom.jsonl:2` | 读写 Notion 页面和数据库 |
| ③ | `~/P31227-r2/after/zh/1.png` | `after/zh/dom.jsonl:3` | 读写 Notion 页面和数据库 |
| ④ | `~/P31227-r2/after/zh/2.png` | `after/zh/dom.jsonl:4` | 1 个工具 (1) |
| ⑤ | `~/P31227-r2/after/zh/3.png` | `after/zh/dom.jsonl:5` | 26 个工具 (26) |
| ⑤ | `~/P31227-r2/after/zh/4.png` | `after/zh/dom.jsonl:6` | 安装后可见 (0) |
| ③ | `~/P31227-r2/after/en/card.png` | `after/en/dom.jsonl:2` | Read and write Notion pages and databases |
| ③ | `~/P31227-r2/after/en/1.png` | `after/en/dom.jsonl:3` | Read and write Notion pages and databases |
| ④ | `~/P31227-r2/after/en/2.png` | `after/en/dom.jsonl:4` | 1 tool (1) |
| ⑤ | `~/P31227-r2/after/en/3.png` | `after/en/dom.jsonl:5` | 26 tools (26) |
| ⑤ | `~/P31227-r2/after/en/4.png` | `after/en/dom.jsonl:6` | Visible after install (0) |

### Failed on A · ① be21b1149e777514

- FB-2417, before/en/dom.jsonl:2–3,6. Expected the card's “Read and write Notion pages and databases” on each open. Disabled details read “Read and edit Notion pages and databases”. The reported enabled parent-localized Chinese leak remained stale per ⑥. Web exercises the disabled branch.
- FB-6140, before/en/dom.jsonl:4. Expected “1 tool” for the single fetch row. Observed “1 tools”. The row description was already English.
- Bootstrap initially failed with `npm error Error: getaddrinfo EAI_AGAIN api.nuget.org` in onnxruntime-node. A premature build reported `sh: 1: vite: not found`. Recovered with the repository environment recipe `npm ci --ignore-scripts --replace-registry-host=always`, `npm run rebuild-native:system` and `npm rebuild node-pty`. Both renderer builds then passed (7.49s and 5.91s).

### Passed · Acceptance self-check · ② 786b753373d5eb48

- Four checks per locale and build, first visits only. Notion agreement 1/2 → 2/2, Fetch 1/2 → 2/2, Firecrawl and unknown hint 4/4 → 4/4. Total 6/8 → 8/8. No inference about future ticket volume.
- ③ Inspected all four card/reopen pairs. On B, `mcp-discover-card-notion` and `mcp-discover-detail-notion` match the canonical strings in the table. Both builds link `mcp-discover-add-disabled-reason-notion` to the disabled action with “请在桌面版里添加，这里只能查看” / “Please add it in the desktop app. This page is view-only.”
- ④ All four Fetch dialogs show a single row in `mcp-discover-tools-fetch`. B has the expected singular in English and unchanged Chinese spacing.
- ⑤ Checked all four Firecrawl and final Notion pairs. `mcp-discover-tools-firecrawl` shows all 26 rows through firecrawl_monitor_check. `mcp-discover-tools-notion` shows only the localized install hint. No drift from the built-in fixtures. All 20 target regions were readable and in frame.

### UI naming defects

The earlier UI naming inventory at lines 156–160 still applies to the technical terms and identifiers. Each 2.png shows UVX and fetch. Each 3.png exposes the 26 firecrawl_* names listed verbatim in the corresponding dom.jsonl:5. Chinese includes key, markdown, URL, LLM and diff. English Notion shows OAuth authorization. Card pages have empty online-service loading placeholders, Mac mail instructions on Linux, and the English sidebar mixes “No expeditions yet” with “Start a new task”. Test account/Admin and 本地测试账号/管理员 are fixtures. No active task or agent, raw command, path, state code, exception or unintended Chinese in English details. The desktop restriction is expected. No unrelated UI changes.

### Local checks and unrun work

P31227-r2 on B, local raw summaries from /tmp/r2types:2–3 (exit 0) and /tmp/r2tests:5–8 (exit 0)

```text
npm run typecheck
> code-agent@0.35.0 typecheck
> node node_modules/typescript7/bin/tsc --noEmit
npx vitest run --maxWorkers=2 tests/renderer/components/mcpDiscoverTab.shelf.test.tsx tests/renderer/utils/catalogText.test.ts
 Test Files  2 passed (2)
      Tests  49 passed (49)
   Start at  11:21:17
   Duration  8.58s (transform 55%, tests 20%, environment 12%, import 12%)
```

- [x] Four built-web runs, 20 captures, 49 tests passed, zero failed or skipped. Evidence-only r2 retains previous static checks, full Playwright and mutation results. No renderer, test, model or prompt changes this round.
- [ ] Repository-root resolveAnswerSideRoot(process.cwd()) probe returned MISSING. NOT_RUN gates:fast / private-inputs / mini
- [ ] Downstream full gate, mini-only wrappers and final HEAD CI pending. Only explicit CI job requirements count. Collector-side acknowledgement remains external.

## Public CI repair (2027-01-01)

Run P31227-CI5527. Verified open PR #5527, author baochipham942-eng, head neo-cowork/code-agent on mq/p3-1227-mcpdiscovertab-tsx-ce8ff6-systemic at `dd4730df357df107d64428fbd746ba23bb6a04c2` (A). Fast-forwarded the clean local branch to A. `git merge --no-edit origin/main` merged `6d19ca59f979f861b88d92a28ddfb72e19a1aa06` without conflicts. Tested merge B = `cfd2fdebe31f74f9682d92b1171c1da642ee24f7`. Only this evidence append follows B.

### Failed on A

[Actions 53058720873, job 164310345739, step 12](https://github.com/neo-cowork/code-agent/actions/runs/53058720873/job/164310345739#step:12:1) was the only failed check listed by `gh pr checks 5527`, Unit + renderer vitest (shard 2/6). Log download returned Forbidden. The following is the local reproduction, not a transcription of CI.

`npx vitest run tests/unit/services/capabilities/capabilityCenterService.test.ts` on A. The shipped registry expired 2026-12-31T23:59:59.000Z (docs/capabilities/local-curated-registry.json:7). On Jan 1 the local inventory and non-toggleable action tests used the shipped read-only filesystem MCP template past expiry. Expected a draftable template and a disabled MCP refusal. Local /tmp/5527-before:11,23–24,36–37,41,51,54–55,57,69 at 17:07:30 UTC

~~~text
 FAIL  tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > builds a local inventory without leaking secrets
-     "canInstallDraft": true,
+     "canInstallDraft": false,
-     "runtime": "not_configured",
+     "runtime": "blocked",
 ❯ tests/unit/services/capabilities/capabilityCenterService.test.ts:480:106
 FAIL  tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > rejects non-toggleable capability actions before they reach runtime services
Expected: "disabled MCP"
Received: "Registry trust metadata blocked draft generation: expired_registry"
 ❯ tests/unit/services/capabilities/capabilityCenterService.test.ts:1247:6
      Tests  2 failed | 11 passed (13)
~~~

### Passed on B

Upstream #5525 and #5558 are included. The shared test is identical to main (blob 1361e2b76f2e1b18ea704bee6a6ccac2f17562ee). Registry blob a56ce16332c8ff856897c5aefdaab75d768e8269 is identical on A, B and main. No clock adjustment, registry edit, shared test edit or duplicate fix by this branch. Upstream tests exercise the valid period before expiry and require refusal at and after expiry (capabilityCenterService.test.ts:421–423,493,1235–1264,1272–1291). The denominator increased by three boundary cases.

~~~sh
npm run typecheck
npx vitest run tests/unit/services/capabilities/capabilityCenterService.test.ts
npx vitest run --maxWorkers=2 tests/renderer/components/mcpDiscoverTab.shelf.test.tsx tests/renderer/utils/catalogText.test.ts tests/unit/security/rendererTokenBoundary.test.ts
npx eslint src/renderer/components/features/settings/tabs/McpDiscoverTab.tsx src/renderer/i18n/mcpDiscoverCatalog.ts src/renderer/i18n/enSettingsModels.ts src/renderer/i18n/zhSettingsModels.ts tests/renderer/components/mcpDiscoverTab.shelf.test.tsx
node scripts/host-chinese-error-ratchet.mjs
node scripts/attention-budget-ratchet.mjs
node scripts/check-copy.mjs
node scripts/check-design-system.mjs
export PLAYWRIGHT_BROWSERS_PATH=/tmp/pw5527 FONTCONFIG_FILE=/tmp/pw5527/fonts.conf E2E_DISABLE_VIDEO=1
npm run verify:browser-runtime && npm run test:swarm:e2e -- --trace on-first-retry
~~~

All exited 0. Local totals 74/74 unit and renderer tests, 34/34 Playwright tests, no failures or skips. Raw summaries from /tmp/5527-types:2–3, /tmp/5527-after:5–7, /tmp/5527-focused:5–7, /tmp/5527-static:1,5–6,10–11,18–19,84–85 and /tmp/5527-browser:609,2719,2723

~~~text
> code-agent@0.35.0 typecheck
> node node_modules/typescript7/bin/tsc --noEmit
 Test Files  1 passed (1)
      Tests  16 passed (16)
   Start at  17:07:42
 Test Files  3 passed (3)
      Tests  58 passed (58)
   Start at  17:07:45
eslint exit 0
[host-chinese-error-ratchet] ✓ 低于基线 16 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
host-chinese-error-ratchet exit 0
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
attention-budget-ratchet exit 0
[check-copy] ✓ 文案门通过
check-copy exit 0
✓ 设计系统门通过
check-design-system exit 0
Running 34 tests using 1 worker
  34 passed (8.4m)
Scans: 39; rules with violations: 5; violating nodes: 497.
~~~

Browser run used the prior temporary Linux Chromium 148.0.7778.0 setup with system ffmpeg and isolated fonts for the visual baselines. Preflight reported missing full Chromium and partial shell/ffmpeg caches (/tmp/5527-browser:24–26). No assertion or snapshot changes. Restored the two generated workbench captures. Renderer index SHA256 `e6521047a4b0aa20abf76dafc8b26c1e318a1903d648652745994f320ff62072`, web server SHA256 `87b7f6193f0631ff3be855cd600f0b5a282917e805faf83ac579e981196e2a27`. Accessibility findings remain open (/tmp/5527-browser:2723–2733). File lengths in ESLint argument order are 264, 63, 978, 980 and 404 lines.

### Acceptance self-check and unrun work

- [x] Public CI reproduction and targeted repair verification only. The original test failures were absent after the upstream merge. No other failing PR checks were listed. The full CI shard was not run locally.
- [ ] ① be21b1149e777514 and ② 786b753373d5eb48, including ③–⑦, retain their original criteria, build IDs, windows and results above. The focused suite includes ⑥. This CI run adds no new paired walkthrough or reverse mutation. Business acceptance remains pending independent evidence review.
- [ ] Required repository-root availability probe returned MISSING once. NOT_RUN gates:fast / private-inputs / mini
- [ ] Downstream full gate, mini-only checks including mq-focus, collector acceptance and final HEAD CI pending. No private inputs requested. No model-visible repair or manual receipt edits. CI proves only the jobs it runs.
