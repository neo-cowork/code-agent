# N-LIVE-PAGE-USER-STATE-FU1

起点为 `origin/main` 的 `c28f9579136dc4ca913b4befc68a37386861d0bf`，交付分支为 `mq/live-page-user-state-fu1`。

## 验收条件对照

| 条款 | 验证 |
| --- | --- |
| ① G1 动态连接与恢复 | 驱动单测覆盖 `DOMContentLoaded`、`window.load` 和异步延迟插入。无 focus 或 input 时等待连接并核对勾选已恢复。后续批次插入时，已有元素的值保持，新增元素恢复；读回前编辑过的字段在读回和替换时均保留页面当前值。 |
| ② G2 普通单行备注 | 驱动单测覆盖 `type="text"` 和省略 `type` 的读写。白名单另含 `checkbox` 和 `textarea`。`data-user-state` 可继续作为自定义标识。 |
| ③ G3 预览及常设刷新 | 真实 Chromium 加载脚本生成的清单，勾选两项并输入普通单行备注，核对落盘。重开后直接断言恢复。刷新走 `beginArtifactRefresh` / `finishArtifactRefresh`，更新 HTML 并移除当前 sidecar 以确认结算从快照恢复，再重开核对新标题和原有值。截图见下方。 |
| ④ 负向对照与回归 | 用备份替换驱动、跑回归、恢复驱动。原始红绿行和 Cloud 快门结果见下方。 |

排除的标准 input 类型为 `password`、`search`、`hidden`、`file`、`email`、`url`、`tel`、`number`、`date`、`datetime-local`、`month`、`week`、`time`、`color`、`range`、`radio`、`button`、`submit`、`reset`、`image`。显式设置为其他值的 `type` 同样不在白名单内。

## 反向变异

从主线备份旧驱动，保存修复副本。用 `cp` 装载旧驱动后运行 `npx vitest run --maxWorkers=2 tests/renderer/utils/previewFrameUserStateDriver.test.ts`，由 shell `trap` 用修复副本恢复源码。

旧驱动的原始输出摘录（G1、G2 均命中）

```text
 FAIL  tests/renderer/utils/previewFrameUserStateDriver.test.ts > connects and restores a checkbox rendered during DOMContentLoaded
 FAIL  tests/renderer/utils/previewFrameUserStateDriver.test.ts > connects and restores a checkbox rendered during load
 FAIL  tests/renderer/utils/previewFrameUserStateDriver.test.ts > connects and restores a checkbox rendered during async
AssertionError: expected "vi.fn()" to be called 1 times, but got 0 times
 FAIL  tests/renderer/utils/previewFrameUserStateDriver.test.ts > restores ordinary text inputs and excludes other input types
AssertionError: expected '' to be 'saved' // Object.is equality
 FAIL  tests/renderer/utils/previewFrameUserStateDriver.test.ts > restores later controls once per element
AssertionError: expected '' to be 'later note' // Object.is equality
 Test Files  1 failed (1)
      Tests  5 failed | 1 passed (6)
```

还原后的受影响回归命令和原始输出摘录

```bash
npx vitest run --maxWorkers=2 --testTimeout=120000 \
  tests/renderer/utils/previewFrameUserStateDriver.test.ts \
  tests/renderer/components/livePreviewFrame.test.ts \
  tests/renderer/components/livePreviewFrame.diagnosticStrip.test.tsx \
  tests/renderer/components/livePreviewFrame.browserMode.test.tsx \
  tests/unit/services/artifactUserState.test.ts \
  tests/unit/cron/artifactStandingRefresh.test.ts \
  tests/unit/cron/artifactStandingRefreshSettlement.test.ts \
  tests/unit/security/rendererTokenBoundary.test.ts \
  tests/scripts/a11yAxeRatchet.test.ts
```

```text
 RUN  v5.1.2 /workspace/code-agent
 Test Files  9 passed (9)
      Tests  70 passed (70)
   Duration  31.84s (tests 53%, transform 23%, import 16%, environment 8%, setup 1%)
```

首轮并行冷跑三个既有 `getPublishInfo` 用例报 `TestTimeoutError: Test timed out in 30000ms.`。按 Cloud 环境变量重跑并通过 CLI 为冷启动提供 120 秒预算，未改动仓库测试超时设置。

## Acceptance self-check

- `npm run typecheck` 退出码 0。受影响 Vitest 回归 9 个文件、70 个测试通过，0 失败、0 跳过。
- 代码审查确认差异仅触及 iframe 内驱动和测试。父窗口 nonce / source 校验、host 路径边界、sidecar 写入和刷新合并逻辑沿用 PR #5398。
- `npm run gates:fast` 在 `inputs` 阶段退出。Cloud 缺少私档 `code-agent-private-archive/eval`（两个默认相对路径都不存在），`NEO_EVAL_ANSWERS_DIR` 未设置。按任务书走 draft PR，私档快门留给下游环境。

```text
▶ gates:fast inputs
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=8dee37fc-66bd-466d-b33e-5b5fefb0d677
```

- Prompt gate 路径解析到主线已跟踪的 `docs/eval/prompt-receipts/b1af60352df5ed5f63be897b995755d16e6429e8a22562b3720a9bc82ec8bc0b.json`。未运行评估或手改回执。

Playwright 使用已构建的 Web / renderer 产物和 Cloud 预装 Chromium 156。运行 `npm run verify:browser-runtime -- --config tests/e2e/playwright.fu1-local.config.ts` 后，用 `npx playwright test --config tests/e2e/playwright.fu1-local.config.ts tests/e2e/workbench-overview-preview-first.spec.ts` 跑受影响 spec。临时配置继承仓库配置，指定 Chromium 路径并复用刚构建的同一份产物。首次启动缺少 `pty.node`，执行 `npm rebuild node-pty --foreground-scripts` 补齐。Playwright 直接加载 host 源文件时无法解析 JSON 导入，最终由测试子进程使用 `node --import tsx` 调真实刷新函数。

```text
Running 3 tests using 1 worker
  ✓  1 tests/e2e/workbench-overview-preview-first.spec.ts:143:1 › 右栏概览空态保持轻量，旧的清单外壳已移除 (24.1s)
  ✓  2 tests/e2e/workbench-overview-preview-first.spec.ts:166:1 › 右栏概览有产物时：四模块分区稳定，点击后一步进入原生 preview tab (23.8s)
  ✓  3 tests/e2e/workbench-overview-preview-first.spec.ts:233:1 › HTML preview persists a script-rendered checklist across reopen and standing refresh (1.5m)
  3 passed (2.5m)
```

## Screenshot self-check

| 阶段 | 读图所见 |
| --- | --- |
| [重开前](N-LIVE-PAGE-USER-STATE-FU1/before-reopen.png) | 标题为 Checklist，First 和 Second 均打勾，备注框有焦点，显示完整的 Review on Friday。 |
| [重开后](N-LIVE-PAGE-USER-STATE-FU1/after-reopen.png) | 标题仍为 Checklist，两项打勾，备注框未聚焦且显示完整的 Review on Friday。 |
| [刷新后重开](N-LIVE-PAGE-USER-STATE-FU1/after-refresh.png) | 标题已变为 Updated checklist，两项仍打勾，未聚焦的备注框保留 Review on Friday。 |

## 任务书缺什么、我假设了什么

- 用固定 HTML 内容模拟刷新产出的字节，由生产刷新函数执行快照和结算。这样可在无模型凭据的 Cloud 环境重复验证。
- 运行时截图和 E2E 来自 Chromium。DOMContentLoaded、load 和异步插入三种时机在 DOM 单测中覆盖，本次未重跑 WebKit。
