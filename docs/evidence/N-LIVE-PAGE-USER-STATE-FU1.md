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

## Rework r2 (2026-12-26)

从 PR #5424 的 `e06be43158c4c0ec149b0abf5e0814a0a5147f65` 继续，补验① G1 和③ G3。共享入口为 `PreviewPanel.tsx` 的 `static-html-preview` → `usePreviewFrameUserState` → `createPreviewFrameDocument` 注入的 `runPreviewFrameUserState`。观察器除节点增删外仅监听决定控件资格及键名的 `type`、`data-user-state`、`id`、`name`、`value`。沿用原有连接、每元素一次恢复和编辑保护。未改父窗口校验、存储、刷新或模型提示。

### 反向变异与恢复

先用 cp 备份交付版驱动，直接在原版上跑新用例，再修改驱动跑同一命令。没有回退文件或遗留变异。插入无 ID 复选框并送达状态后，单独设置 ID，焦点仍在 body。未编辑项应恢复，用户已取消勾选的项应保持取消。再改 name 验证不会二次回填。另一用例核对 hidden 不触发连接，变为 checkbox 才连接。

`npx vitest run --maxWorkers=2 tests/renderer/utils/previewFrameUserStateDriver.test.ts` 修复前和修复后原始输出如下。

```text

 RUN  v5.1.2 /workspace/code-agent

 ❯ tests/renderer/utils/previewFrameUserStateDriver.test.ts (9 tests | 2 failed) 1627ms
   × handles a late checkbox id after state arrives (edited: false) 86ms
   × connects when an existing hidden field becomes eligible 1046ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/renderer/utils/previewFrameUserStateDriver.test.ts > handles a late checkbox id after state arrives (edited: false)
AssertionError: expected false to be true // Object.is equality

- Expected
+ Received

- true
+ false

 ❯ tests/renderer/utils/previewFrameUserStateDriver.test.ts:129:25
    127|   await Promise.resolve();
    128|   expect(doc.activeElement).toBe(doc.body);
    129|   expect(field.checked).toBe(!edited);
       |                         ^
    130|
    131|   field.checked = false;

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯

 FAIL  tests/renderer/utils/previewFrameUserStateDriver.test.ts > connects when an existing hidden field becomes eligible
AssertionError: expected "vi.fn()" to be called 1 times, but got 0 times
 ❯ tests/renderer/utils/previewFrameUserStateDriver.test.ts:146:39
    144|   expect(send).not.toHaveBeenCalled();
    145|   field.type = 'checkbox';
    146|   await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
       |                                       ^
    147|   restore({ [checkboxKey]: true });
    148|   expect(field.checked).toBe(true);

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯


 Test Files  1 failed (1)
      Tests  2 failed | 7 passed (9)
   Start at  17:23:02
   Duration  5.74s (environment 59%, tests 35%, transform 4%, setup 1%)


 RUN  v5.1.2 /workspace/code-agent


 Test Files  1 passed (1)
      Tests  9 passed (9)
   Start at  17:23:21
   Duration  3.30s (environment 65%, tests 30%, transform 3%, setup 1%, import 1%, worker 1%)

```

### Acceptance self-check

- 本地 `npm run typecheck` 退出 0。沿用上文九文件的 Vitest 命令，0 失败、0 跳过。首次安装时 NuGet 报 `getaddrinfo EAI_AGAIN api.nuget.org`，用 `ONNXRUNTIME_NODE_INSTALL=skip npm ci --replace-registry-host=always --prefer-offline` 完成安装。
- Chromium 156 使用继承 `playwright.e2e.config.ts` 的临时配置，指定 `/usr/bin/chromium`，禁用视频，自动构建 Web 和 renderer。运行 `npm run verify:browser-runtime -- --channel chrome --config tests/e2e/playwright.fu1-local.config.ts` 和 `npx playwright test --config tests/e2e/playwright.fu1-local.config.ts tests/e2e/workbench-overview-preview-first.spec.ts`。3 通过，0 失败、0 跳过。axe 报告 5 类共 31 个节点，未调整无障碍规则或页面。
- 两次重开均先等同级 Second 勾选和普通 Notes 文本恢复，证明保存值已到达。此时 First 无 ID、无焦点且未勾选。清单脚本响应 item-ready 仅设置 ID，断言 First 自动勾选且未聚焦。第二次重开前由真实 beginArtifactRefresh / finishArtifactRefresh 结算。以下摘录本地原始结果。

```text

 RUN  v5.1.2 /workspace/code-agent


 Test Files  9 passed (9)
      Tests  73 passed (73)
   Start at  17:26:45
   Duration  67.19s (tests 49%, transform 33%, import 9%, environment 7%, setup 1%)
Running 3 tests using 1 worker
  ✓  1 tests/e2e/workbench-overview-preview-first.spec.ts:143:1 › 右栏概览空态保持轻量，旧的清单外壳已移除 (29.8s)
  ✓  2 tests/e2e/workbench-overview-preview-first.spec.ts:166:1 › 右栏概览有产物时：四模块分区稳定，点击后一步进入原生 preview tab (26.0s)
  ✓  3 tests/e2e/workbench-overview-preview-first.spec.ts:233:1 › HTML preview persists a script-rendered checklist across reopen and standing refresh (1.4m)
  3 passed (3.7m)
▶ gates:fast inputs
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=9e537f10-8c03-43b5-80ba-1ea47a192521
```

`npm run gates:fast` 在 inputs 退出 1，Cloud 缺少 `code-agent-private-archive/eval`，未设置 `NEO_EVAL_ANSWERS_DIR`。保留草稿，后续快门未执行。GitHub CI 待推送后独立验证，Cloud 不执行 mini 专属 mq-focus 和 mq-gate。运行 `npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` 仍返回上文已跟踪路径。

### Screenshot self-check

同一轮 Chromium 读图结果如下。赋 ID 的时序由上面的测试断言核对。

- [重开前](N-LIVE-PAGE-USER-STATE-FU1/r2-before-reopen.png) 标题 Checklist，First 和 Second 都是蓝色勾选，备注框有黑色焦点边框，内容为 Review on Friday。
- [重开后](N-LIVE-PAGE-USER-STATE-FU1/r2-after-reopen.png) 标题 Checklist，两个勾选和完整备注都在，备注框焦点边框消失。
- [刷新后重开](N-LIVE-PAGE-USER-STATE-FU1/r2-after-refresh.png) 标题变为 Updated checklist，两项仍勾选，备注仍为 Review on Friday。
