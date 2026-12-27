# Neo Side Panel Reorganization Around Four User Questions

> Ticket: `N-NEO-SIDEPANEL-FOUR-QUESTIONS-DESIGN`  
> Reference benchmark: Claude Desktop 4-section side panel (Environment / Context / Connectors / Background tasks)  
> Target user: Non-programmer cowork users (plain localized Chinese/English; zero internal IDs, English status tokens, transport modes, or raw command strings)

## 1. Problem & Goal

Non-programmer cowork users opening Neo's side panel need immediate answers to four core questions without hunting across the left navigation rail, bottom composer toolbar, Settings, and floating bars:

| # | User Question | Claude Desktop Section | Target Neo Side-Panel Section |
|---|---|---|---|
| 1 | Where is work happening? | **Environment** (machine + bound folder) | **环境 / Environment** — plain runtime label (e.g. "本机（桌面端）" / "This computer" or "网页工作区" / "Web workspace") + formatted bound folder path (via `formatPathForDisplay`, never raw personal home path) |
| 2 | How much capacity remains? | **Context** (usage bar + itemized breakdown) | **上下文 / Context** — color-coded usage bar + remaining percentage + itemized non-zero category breakdown + inline Compact action when usage ≥ 70% |
| 3 | Which external services are available? | **Connectors** (plain service names) | **连接器 / Connectors** — plain localized service names only (native connectors + connected MCP servers via `connectorDisplayName` / `mcpServerDisplayName`; Neo's own built-in in-process servers are not external services and are left out), zero internal slugs/transports/commands + persistent **本机操作 / Local Operations** entry (FB-2342) + Manage shortcut |
| 4 | What is running in the background and how to stop it? | **Background tasks** (task name + progress/next-run + Stop) | **后台任务 / Background tasks** — work Neo handed to the background from this chat (task name + elapsed time · last step + inline **Stop**) + sessions moved to the background (title + elapsed time + inline **Stop** / **Clear** + foreground jump) + enabled scheduled tasks (localized name + next-run / running state + inline **Stop/Pause**) |

### Hard Invariants
- **Default-closed secondary panel (#2837)**: `useAppStore`'s initial `workbenchCollapsed: true` (`src/renderer/stores/appStore.ts:216`) and per-session empty-tab collapse (`src/renderer/stores/workbenchActions.ts:111`) remain untouched. Users opt into opening the side panel.
- **No scope widening**: Do not modify `WorkbenchTabs.tsx` browser tab scene binding, `LibraryPanel.tsx`, `PreviewPanel.tsx`, or `RoleDetailPage.tsx`.
- **Plain localized copy**: Every visible string lives in `src/renderer/i18n/` (zh + en). Zero bare `<button>` additions (use `src/renderer/components/primitives/`).

---

## 2. Inventory & Audit of Existing Neo Surfaces

Every existing right-panel, expert-panel, context-usage, connector, and background-task surface on `origin/main` was audited with verified code pointers:

| Surface | Verified Code Pointer | Current Role | Verdict | Non-Programmer Rationale |
|---|---|---|---|---|
| Right panel tab shell & empty launcher | `src/renderer/components/WorkbenchTabs.tsx:239`, `src/renderer/App.tsx:705`, `src/renderer/stores/appStore.ts:216` | Tab strip (`overview`, `logs`, `experts`, `files`, `browser`, `design-canvas`, `terminal`, `preview:*`); `workbenchCollapsed: true` by default | **keep** | Preserves #2837 default-closed invariant and browser/preview tab bindings; non-programmers aren't overwhelmed on launch. |
| Right panel overview container | `src/renderer/components/WorkbenchOverview.tsx:21`, `src/renderer/components/TaskPanel/index.tsx:11` | Hosts `TaskPanel` with empty narrative or `TaskWorkspaceOverview` | **rewrite** | Previously showed only a blank icon + 1 sentence when idle, answering none of the 4 questions. Now mounts `<SidePanelFourQuestions />` at the top of `TaskPanel` so all 4 questions are answered immediately in both idle and active states, followed by active task progress/deliverables (`TaskWorkspaceOverview`) or compact idle narrative. |
| Active task overview (Task / Todo / Used Context / Artifacts) | `src/renderer/components/TaskPanel/TaskWorkspaceOverview.tsx:395` | Shows live run progress, Todo steps, invoked context items, deliverables, receipts, materials | **keep** | Answers "what is this specific run doing right now and what did it produce"; complements the 4-question summary above without breaking existing four-module contracts. |
| Legacy `WorkingFolder` card | `src/renderer/components/TaskPanel/WorkingFolder.tsx:20` | Unused legacy card displaying workspace path + recent files with raw `<button>`/`<input>` | **merge** | Unmounted dead UI on `origin/main`. Its working-folder display logic (`workingDirectory` + `formatPathForDisplay`) is merged into Q1 (**Environment**) using design-system primitives. |
| Legacy `Skills` card | `src/renderer/components/TaskPanel/Skills.tsx` | Unused legacy skills list | **remove** (leave unmounted; keep out of side panel) | Skills are managed in Capability Hub (`CapabilityHubPage`) and invoked skills already appear in `TaskWorkspaceOverview`; adding a separate skill list clutters the 4-question scan. |
| Session logs & session experts tabs | `src/renderer/components/WorkbenchViewContent.tsx:50-63`, `src/renderer/components/TaskPanel/SessionInspector/index.tsx`, `src/renderer/components/TaskPanel/SessionAgentsPanel.tsx` | On-demand right-panel tabs for turn-by-turn logs and active session agents | **keep** | Power-user / multi-agent drill-down views stay behind explicit tabs, keeping the default overview clean for non-programmers. |
| Expert panel (Capability Hub) | `src/renderer/components/features/expert/ExpertPanel.tsx:173` | Full-page shelf for discovering and inviting experts / team recipes | **keep** | Full-screen discovery catalog belongs in Capability Hub, not squeezed into the narrow side panel. |
| Context usage pill & detail popover | `src/renderer/components/features/chat/ContextUsagePill.tsx:36`, `src/renderer/components/features/chat/ContextHealthDetailPopover.tsx:95`, `src/renderer/components/features/chat/ChatInput/index.tsx:1813` | 14px circular ring in composer toolbar; click opens 9-bucket breakdown popover | **merge** | Keep the compact ring in `ChatInput` as a quick composer indicator, and extract shared `buildContextBuckets()` (`src/renderer/components/features/chat/contextBuckets.ts`) so Q2 (**Context**) in the side panel renders the exact same color bar, remaining %, itemized non-zero breakdown, and Compact action with zero logic drift. |
| Left sidebar capability zone & FB-2342 Local Operations entry | `src/renderer/components/features/sidebar/SidebarCapabilityZone.tsx:16,151-163` | First-class left-sidebar entries including persistent `sidebar-capability-local-ops` (`t.sidebar.menuLocalOps`, visible signed-in or signed-out) | **keep** + **merge** | Keep the persistent left-sidebar Local Operations entry (verified by `sidebarLocalOpsEntry.test.tsx`), and also expose a persistent **Local Operations / 本机操作** entry in Q3 (**Connectors**) of the right side panel so desktop/browser permissions are reachable from both rails (FB-2342). |
| Browser overflow menu (`⋯`) Local Operations label (FB-2342) | `src/renderer/components/workbench/BrowserAgentWindowOverflowMenu.tsx:209-220`, `src/renderer/i18n/workbenchTabs.ts:119,338` | Menu item opening `openLocalOpsPanel('desktop')`, labeled "电脑操作与授权" / "Computer control & permissions" | **keep** | Already replaced vague "Advanced Settings" wording with explicit desktop-permissions naming (`openLocalOps`). Audited and verified in both zh and en. |
| Left sidebar session type filter bar | `src/renderer/components/features/sidebar/SessionTypeFilterBar.tsx:14` | Filter pills (`all`, `chat`, `schedule`, `heartbeat`) | **rewrite** | Line 14 hardcoded bare English `'Chat'` even in Chinese mode. Localized via `t.sidebarFilters.chat` (`'对话'` / `'Chat'`) to satisfy zero-English-token invariant. |
| Composer-top background session panel | `src/renderer/components/features/background/BackgroundSessionPanel.tsx:253`, `src/renderer/components/ChatView.tsx:1099` | Collapsible bar above chat composer showing running/finished background sessions with Stop/Clear | **keep** + **merge** | Keep as immediate in-chat notification strip when the right panel is closed, and mirror live background sessions + enabled scheduled tasks (full `useCronStore` catalog) into Q4 (**Background tasks**) in the side panel with inline Stop/Pause controls. |
| Background work ledger (`delegate_task`) and expert rows | `src/renderer/stores/backgroundTaskStore.ts`, `src/renderer/hooks/useSessionAgentRows.ts`, `src/renderer/components/TaskPanel/SessionAgentsPanel.tsx` | Where "do this in the background" actually lands: the main agent calls `delegate_task`, and the task is recorded in the background ledger, not in `backgroundSessions`. Only the on-demand experts tab showed it | **merge** | The first version of this audit missed this surface, so the panel said nothing was running while a real report was being written. Q4 now lists these tasks from the same row model the experts tab uses, so names, status words and Stop behave the same in both places. |
| Background wake-failure notices (FB-4145) | `src/renderer/i18n/backgroundPanel.ts:33-35,100-102`, `src/host/services/commandCenter/foregroundWake.ts:218-223` | System notices when background auto-report fails | **rewrite** | Previously pointed users to stale "后台任务面板" / "background task panel". Updated both zh/en i18n and host fallback to point clearly to "右侧边栏的「后台任务」" / "Background tasks in the side panel". |

---

## 3. Architecture & Layout Decisions

### Option Comparison & Constraint Analysis
1. **Option A (Rejected — Replace `WorkbenchTabs` with a permanent always-open side panel)**:
   - *Constraint ruling it out*: Violates #2837 (`workbenchCollapsed: true` by default) and breaks `workbenchTabsA11yI18n.test.tsx` + `WorkbenchTabs.tsx` out-of-scope boundary.
2. **Option B (Rejected — Add a new 5th top-level rail or replace `TaskWorkspaceOverview` completely)**:
   - *Constraint ruling it out*: Duplicates horizontal space (breaks 390px zero-overflow requirement) and breaks existing `taskWorkspaceOverview.fourModules.test.tsx` contracts.
3. **Option C (Chosen — Reversible, Additive Composition inside `TaskPanel` + Shared Bucket Helper)**:
   - Mount `<SidePanelFourQuestions />` at the top of `src/renderer/components/TaskPanel/index.tsx` above `{overviewContent ?? <TaskWorkspaceOverview />}`.
   - Testable against the strictest constraints first:
     - Default-closed guard (#2837) untouched (`workbenchCollapsed: true`).
     - Zero horizontal overflow at 1200px and 390px via `min-w-0`, `truncate`, `flex-wrap`, and `overflow-x-hidden`.
     - Zero new bare `<button>` elements (exclusively uses `Button`, `IconButton`, `Badge` from `src/renderer/components/primitives/`).
     - All files remain well under 1000 lines.

### Fault Isolation & Degraded Dependency Behavior
Each of the four sections subscribes to its own independent data source so a slow or failing dependency never blocks the other three sections:

| Section | Data Source | Behavior Under Saturated / Failing Dependency |
|---|---|---|
| 1. Environment | `useAppStore(workingDirectory)` + `isTauriMode()` | Pure synchronous local state; never blocks even if all IPC calls hang. |
| 2. Context | `useAppStore(contextHealth)` + `useContextHealthActions()` | If `contextHealth` is `null` or `maxTokens === 0`, renders calm waiting copy ("发送首条消息后显示用量" / "Usage appears after your first message"); never blocks Q1/Q3/Q4. |
| 3. Connectors | `useConnectorStatuses()` + `useMcpServerStates()` | If connector/MCP IPC fails or returns empty, gracefully renders empty state while keeping the persistent **Local Operations** and **Manage** buttons interactive. |
| 4. Background tasks | `useSessionAgentRows(sessionId)` (background ledger, current session) + `useSessionStore(backgroundSessions)` + `useSidePanelScheduledJobs()` (`src/renderer/components/TaskPanel/useSidePanelScheduledJobs.ts`) | The three lists render independently; if cron IPC fails/lags, running background work and its inline Stop buttons still render and function immediately. Scheduled tasks come from the full catalog (`allJobs`), so a filter left on in Automations never hides an enabled task here, and the list refreshes when a run starts or ends so the next-run time stays right. If Stop or Pause does not go through, the row says so in place and the button can be pressed again. |

---

## 4. Verification Plan

1. **Static & unit checks**: `npm run typecheck`, targeted `vitest` (new `sidePanelFourQuestions.test.tsx` + existing sidebar/background/workbench/wake tests), `eslint`, `check-design-system.mjs`, `renderer-cjk-literal-ratchet.mjs`, `attention-budget-ratchet.mjs`, `check-copy.mjs`.
2. **Web-build screenshots**: 1200px and 390px viewports in both `zh` and `en`, asserting `document.documentElement.scrollWidth <= window.innerWidth`, default-closed state on initial load, and plain localized copy with zero internal IDs/raw commands.
3. **Runtime / dogfood verification**: one real model run with a background web-digest request and a scheduled task, showing live progress, next run and a working in-place Stop, plus reverse-mutation negative control proving tests fail red when the 4-question layout or default-closed guard is reverted.

## 5. Real-run Screenshots

Taken from one run against a real model on the web build (2026-12-27, build `7364298831`). The labels on the annotated copies were drawn on a separate page afterwards; the app itself was not altered. The run record is in `docs/evidence/N-NEO-SIDEPANEL-FOUR-QUESTIONS-DESIGN.md`, section "Rework r6", under "真实运行".

| Moment | Original | Annotated |
|---|---|---|
| Report running, 1200px | [realrun-running-1200-zh.png](neo-sidepanel-four-questions-assets/realrun-running-1200-zh.png) | [realrun-running-1200-annotated-zh.png](neo-sidepanel-four-questions-assets/realrun-running-1200-annotated-zh.png) |
| Report running, 390px | [realrun-running-390-zh.png](neo-sidepanel-four-questions-assets/realrun-running-390-zh.png) | [realrun-running-390-annotated-zh.png](neo-sidepanel-four-questions-assets/realrun-running-390-annotated-zh.png) |
| After Stop, 1200px | [realrun-stopped-1200-zh.png](neo-sidepanel-four-questions-assets/realrun-stopped-1200-zh.png) | [realrun-stopped-1200-annotated-zh.png](neo-sidepanel-four-questions-assets/realrun-stopped-1200-annotated-zh.png) |

The `sidepanel-*.png` files in the same folder come from `tests/e2e/sidepanel-four-questions.spec.ts`, which uses a scripted model. They show layout and integration only.
