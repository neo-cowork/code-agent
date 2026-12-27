# N-P3-1220-MEMORYTAB-TSX-3E6798-SYSTEMIC

Base `origin/main` at `7803b77c5`. The checks below use the Cloud checkout and synthetic data.

## 验收条件对照

① Original ticket acceptance: "Merged feedback: FB-2605, FB-3042; check each against current state, state which no longer reproduce, fix the remaining ones once in the shared place." Write one line per sub-issue: the journal part is "no longer reproduces" (cite #4811), then the remaining parts and the item that fixed each.

- FB-2605 journal — no longer reproduces (#4811, `48a154a7e6`). The journal branch uses localized fixed copy. Host intro untouched.
- FB-2605 other files — reproduced in the original `pre`. Item 2 uses the shared Markdown loader only for ordinary files. The plain text fallback stays visible while loading.
- FB-3042 — seven fixed widths present on the base. Item 1 removed them, kept overflow protection and made secondary columns responsive. See ⑤.

② Static check:`grep -rnE 'min-w-\[(640|760|820|860|880)px\]' src/renderer/components/features/settings/tabs/{MemoryTab,GeneralSettings,MCPSettings,DataSettings,WorkspaceSettings}.tsx` prints nothing (paste the raw output and exit code).

```console
$ grep -rnE 'min-w-\[(640|760|820|860|880)px\]' src/renderer/components/features/settings/tabs/{MemoryTab,GeneralSettings,MCPSettings,DataSettings,WorkspaceSettings}.tsx
$ echo $?
1
```

③ Vitest through the public MemoryTab component (extend `tests/renderer/components/memoryTab.noRawFilename.test.tsx` or add a sibling). For a memory file whose body is "## Weekly report\n- **Owner**: Chen", `memory-file-detail` contains no literal `##` or `**` once Markdown has loaded. A journal file still shows the fixed journal copy.

The public component uses the real loader. Both locales assert an h2, list item, strong text, intact owner name and absence of markers. A journal carrying private Markdown must equal the localized note exactly. See the control below.

④ Reverse mutation: back up MemoryTab.tsx, put the `<pre>` back as the only render, run ③ and paste the raw red lines. Restore from the backup copy, not `git checkout -- <file>`, and show green.

See 反向变异.

⑤ Web build: `npm run build:renderer`, then `node ~/work/fleet-console/mini/bin/neo-realrun.mjs start --wt "$PWD" --out ~/work/out/N-P3-1220-MEMORYTAB-TSX-3E6798-SYSTEMIC/realrun --lang zh`. Follow WEB-SHOT-RECIPE.md. To seed data, add a manual memory in Settings > Memory with the add form ("Weekly report goes out Friday as a table, owner Chen"). Create one session bound to the realrun `workspace` path via `POST /api/sessions` with `workingDirectory` so the recent-directory table has a row. For EACH of the 7 tables, at viewport 960x800, assert in-page that the table's scroll box has `scrollWidth <= clientWidth` and that the name/status/action headers are visible, then screenshot it. At 1440x900, screenshot all columns visible. If a table cannot be populated in the web build (e.g. the memory import preview needs a file), record the exact step that failed and assert on its empty or header state instead. Screenshot the formatted memory-file detail too. List any UI naming defects.

Cloud substitutes the repo web build for the unavailable mini harness and WEB-SHOT-RECIPE.md. Ran `npm run build:renderer` (✓ built in 6.85s), `npm run build:web` and `node dist/web/webServer.cjs` on loopback with isolated home/data, CODE_AGENT_E2E=1 and CODE_AGENT_DISABLE_RENDERER_HOT_UPDATE=1. Playwright drove system Chromium 156 in zh-CN. No model request.

1. Used the Memory add form with the exact sentence above. Opened a second file seeded with YAML frontmatter and the ③ body. [Formatted detail](./N-P3-1220-MEMORYTAB-TSX-3E6798-SYSTEMIC/detail-960.png) showed “Weekly report” and “Owner: Chen”, with Owner in a strong element inside a list item.
2. Selected weekly.json through the import file input. One new schema-v2 entry produced a dry-run row. Import was never applied.
3. The authenticated session POST returned 200 with workingDirectory set to the isolated workspace. Opening the session left “暂无最近目录” visible. The table reads workspace.listRecent, so the same directory was also seeded in the isolated profile's workspace.recentDirectories. The final row shows 打开, 切换 and 移除.
4. Opened 权限与安全, 工作区, 高级 → 数据与存储, and 能力中心 → 连接器 → 运行状态与本地桥接. Used the local MCP addServer action to add a disabled HTTP entry. No external connection required.

All columns below use the **scroll box** width. Each cell links the screenshot and gives scrollWidth/clientWidth in CSS pixels. The browser checked every expected header for positive width and height, computed visibility, horizontal containment in its box and viewport, and vertical viewport bounds. It also checked every column at 1440 and required scrollWidth ≤ clientWidth at both sizes.

| Table | Rows | Hidden below 700px | Visible headers at 960 | 960×800 | 1440×900 |
|---|---:|---|---|---|---|
| Memory import | 1 | 来源 | 状态, 记忆名称, 原因 | [588/588](./N-P3-1220-MEMORYTAB-TSX-3E6798-SYSTEMIC/import-960.png) | [1060/1060](./N-P3-1220-MEMORYTAB-TSX-3E6798-SYSTEMIC/import-1440.png) |
| Memory files | 2 | 更新时间, 内容 | 文件, 类型, 操作 | [614/614](./N-P3-1220-MEMORYTAB-TSX-3E6798-SYSTEMIC/files-960.png) | [1086/1086](./N-P3-1220-MEMORYTAB-TSX-3E6798-SYSTEMIC/files-1440.png) |
| General permissions | 4 | 权限行为 | 新会话默认权限档, 状态, 风险, 操作 | [614/614](./N-P3-1220-MEMORYTAB-TSX-3E6798-SYSTEMIC/permissions-960.png) | [1086/1086](./N-P3-1220-MEMORYTAB-TSX-3E6798-SYSTEMIC/permissions-1440.png) |
| General inheritance | 3 | 暴露面 | 继承策略, 状态, 操作 | [614/614](./N-P3-1220-MEMORYTAB-TSX-3E6798-SYSTEMIC/inheritance-960.png) | [1086/1086](./N-P3-1220-MEMORYTAB-TSX-3E6798-SYSTEMIC/inheritance-1440.png) |
| Workspace recent directories | 1 | None | 目录, 状态, 操作 | [614/614](./N-P3-1220-MEMORYTAB-TSX-3E6798-SYSTEMIC/workspace-960.png) | [1086/1086](./N-P3-1220-MEMORYTAB-TSX-3E6798-SYSTEMIC/workspace-1440.png) |
| Data | 6 | 清理策略 | 数据对象, 数量 / 占用, 状态, 操作 | [614/614](./N-P3-1220-MEMORYTAB-TSX-3E6798-SYSTEMIC/data-960.png) | [1086/1086](./N-P3-1220-MEMORYTAB-TSX-3E6798-SYSTEMIC/data-1440.png) |
| MCP | 1 | 协议, 工具 / 资源 | 服务器, 状态, 协议, 工具 / 资源, 异常信息, 操作 | [884/884](./N-P3-1220-MEMORYTAB-TSX-3E6798-SYSTEMIC/mcp-960.png) | [1124/1124](./N-P3-1220-MEMORYTAB-TSX-3E6798-SYSTEMIC/mcp-1440.png) |

Naming observations — 文件 / 类型 / 操作 has a type badge and no separate status field. 内容 shows a character count. Import has no per-row action. General appears as 权限与安全 and MCP is under 能力中心. No labels changed.

⑥ Expected gain: at a window width around 960px, users see each settings table's name, status and actions without horizontal scrolling, and memory file details read as formatted text instead of Markdown markers. Proven by ⑤'s two-width screenshots and overflow assertions along the user path.

All 14 populated measurements passed. The 960px MCP container is already 884px wide and retains every column. The wide view restores all descriptive fields on every table.

## 反向变异

Copied MemoryTab.tsx to a backup. Loaded the prior table-only commit's MemoryTab with `git show` to restore the original pre-only render, keeping the new tests. Restored with `cp` from that backup. Both runs used `npx vitest run tests/renderer/components/memoryTab.noRawFilename.test.tsx`. Raw excerpts with ANSI color removed follow.

```text
 FAIL  tests/renderer/components/memoryTab.noRawFilename.test.tsx > 记忆列表不外露内部文件名（zh） > renders the memory body as a heading and list with emphasis
 FAIL  tests/renderer/components/memoryTab.noRawFilename.test.tsx > 记忆列表不外露内部文件名（en） > renders the memory body as a heading and list with emphasis
TestingLibraryElementError: Unable to find role="heading" and name "Weekly report"

Ignored nodes: comments, script, style
<pre
  class="max-h-[360px] overflow-auto whitespace-pre-wrap rounded-lg border border-zinc-800 bg-zinc-950/50 p-3 text-xs leading-relaxed text-zinc-300"
  data-testid="memory-file-detail"
>
  ## Weekly report
- **Owner**: Chen
</pre>
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯
 Test Files  1 failed (1)
      Tests  2 failed | 6 passed (8)
 Test Files  1 passed (1)
      Tests  8 passed (8)
```

The geometry control used the original renderer built from `git archive origin/main` and the branch renderer. At 960×800, remounted Memory five times per build. Each time the assertion was `row.closest('table').parentElement.scrollWidth <= row.closest('table').parentElement.clientWidth`. Columns below show port, iteration, scrollWidth, clientWidth and pass. 18292 served main and 18291 served the branch.

```text
18292 1 880 614 false
18292 2 880 614 false
18292 3 880 614 false
18292 4 880 614 false
18292 5 880 614 false
18291 1 614 614 true
18291 2 614 614 true
18291 3 614 614 true
18291 4 614 614 true
18291 5 614 614 true
```

## Acceptance self-check

```text
$ npx eslint $(git diff --name-only origin/main -- src tests/renderer)
exit=0
$ npm run -s typecheck
exit=0
$ node scripts/host-chinese-error-ratchet.mjs
[host-chinese-error-ratchet] ✓ 等于基线，通过（未新增）
$ node scripts/attention-budget-ratchet.mjs
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
$ node scripts/check-copy.mjs
[check-copy] ✓ 文案门通过
$ node scripts/check-design-system.mjs
↓ [bare-button] 收口了：645 < 基线 695，跑 --update 降棘轮
✓ 设计系统门通过
$ npx vitest run tests/renderer/components/{memoryTab.noRawFilename,mcpSettings.blockedReasonLocale,memoryImportRows,generalSettings.plainCopy}.test.tsx
 Test Files  4 passed (4)
      Tests  42 passed (42)
$ npx vitest run tests/renderer/components
 Test Files  1 failed | 1189 passed (1190)
      Tests  2 failed | 13979 passed (13981)
exit=1
$ npx vitest run tests/renderer/components --lastFailed
 Test Files  1 passed (1)
Last Failed  1 of 1190 test files
      Tests  2 passed | 14 skipped (16)
exit=0
$ npm run verify:browser-runtime && npm run test:swarm:e2e
  15 passed (6.9m)
exit=0
$ npm run gates:fast
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=98f397d2-f89f-4ab0-bd8e-1f230afa8abe
$ npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
docs/eval/prompt-receipts/32cdda025994b7ba7f722bb9821cc62c8530cc889d61da840d0598e67ba0c799.json
```

The private answers directory (`NEO_EVAL_ANSWERS_DIR` or sibling `code-agent-private-archive/eval`) is absent. The fast gate stops at inputs. Downstream mini/CI must complete it. No prompt gate evaluation run or receipt edit. The one standalone typecheck preceded the final CSS-only adjustments. The initial npm install stalled on npmmirror (EADDRNOTAVAIL). Used the repo's Cloud registry override, native rebuild and npm rebuild node-pty.

The full component run caught two service-name checks in mcpSettings.blockedReasonLocale.test.tsx that require a truncated label. Restored the existing truncation contract and reran the affected file with the other targeted tests, all 42 green. No test was weakened.

The first two swarm runs each reported 13 passed and 2 failed in the light and dark approval-card snapshots. Cloud Chromium 156 did not match the Linux baselines. The bundled browser download and CI image pull were blocked (HTTP 403). On the second repair round, used a temporary Chromium 148.0.7778.0 from @sparticuz/chromium with an isolated fontconfig for the Playwright Linux fonts including WenQuanYi, IPA Gothic and Unifont. Both themes and all remaining cases passed. No repo dependency, test, tolerance or baseline changed. The separate ticket screenshots above use preinstalled Chromium.

## 任务书缺什么、我假设了什么

The 700px threshold fits the measured 588–614px settings boxes and leaves room for every column in the wide view. Workspace has no optional column. The cheaper class change was tested against the actual overflow and header constraints. A hint still requires sideways scrolling. Cards would replace seven table layouts outside the class-only scope. The nearby valid control was the journal with Markdown-looking content. Its exact note passed even during mutation. Wide views check against accidentally hiding columns everywhere.

Later screenshot observations led to keeping short status and action labels together in General and status and quantity text in Data. MCP keeps name truncation within 30% of the container. Links and images in memory display their text or alt text following the collaboration pane precedent, avoiding navigation or remote fetches. No new exports, bare buttons or baseline changes. Channels, MemoryEntriesManager and the host are unchanged.
