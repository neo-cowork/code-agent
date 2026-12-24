# Neo Dogfood Closeout (`c23de88349` → `fix/neo-dogfood-closeout-c23de88349`)

## 背景与修复范围

基于 Agent Neo `c23de88349` 36/36 项真机 Dogfood 复验暴露的缺陷，本分支集中完成以下修复与优化：

1. **P0 后台任务并发槽与 In-App Validation 闭环（`NEO-035` / `NEO-052`）**：
   - `InAppValidationWorkspace` / `useInAppValidationBridge` / `secondaryPages`：自动弹出的验证工作区在请求完成后自动返回对话，并补充显式返回聊天按钮（`data-testid="in-app-validation-close"`），不再遮挡审批卡与停止按钮。
   - `approvalLedgerRow.ts` / `orchestratorPermissions.ts`：后台车道泊车审批保留 `backgroundLane: true`，确保停止与取消链路可回收对应后台任务与槽位。
2. **P1 空口假委派拦截（`NEO-076` / `MIX-02`）**：
   - 新增 `unexecutedDelegationCheck.ts` 并接入 `deliverableDiskCheck.ts` / `deliverableContentExhaustion.ts` / `artifactState.ts`，模型声称已交后台但本轮 0 次 `delegate_task` 且无活跃后台任务时拦截并纠偏。
3. **P1 唤醒续派 durable 追踪与交付契约（`GAM-04` / `VID-04` / `NEO-082` / `NEO-004` / `NEO-015`）**：
   - `runRegistry.ts` / `durableRunStart.ts`：父运行失去活 lease 时，唤醒续派的辅助后台任务仍以独立 durable run 登记，避免脱离追踪。
   - `foregroundWake.ts` / `requestedOutputs.ts`：非续派唤醒轮透传 `requestedOutputs`、支持 `~/` 与绝对路径双向匹配、续派 `delegate_task` 后抑制提前发完成通知。
   - `grep.ts`：对 `rg` / `grep` 使用 `-e <pattern> --`，防止 `--cream` 等连字符开头模式被解析为 CLI 选项。
4. **后台委派分诊、`QuickModel` 回落、HTML 游戏质检与自检预算防护（`NEO-055` / `NEO-018` / `MIX-04`）**：
   - `sessionCommandCenterBrain.ts`：将单文件静态/离线 HTML/SVG 及小改版直接路由到前台 `Read`/`Edit`/`Write`，将 `delegate_task` 留给命令/脚本/二进制交付物/多文件/浏览器自动化任务。
   - `quickModel.ts`：`routing.fast` 与 `routing.code` 均无可用 key 时，允许已显式配置的默认 OpenAI 兼容内置 provider（如 `openai` + 自定义 `baseUrl`/`model`）服务 quick/memory/judge 车道，解除 `pptSampleRoute` 的 `not_configured` 误拦，同时保持非 OpenAI Chat 协议（`claude`/`gemini`/`responses`）协议门拦截。
   - `htmlQualityCheck.ts`：补齐跨定位层交互按钮重叠检测（排除跨 modal/overlay 误报）、游戏启动后 HUD 按钮重叠检测、以及初始 ready 画面隐藏/0×0 开始按钮检测（排除 `重新开始` 误匹配）。
   - `validateHtmlInApp.ts` / `imageAnalyze.ts` / `browserUrlPolicy.ts`：同一未改动 HTML 文件连续通过 3 次后熔断重复校验（`VALIDATION_BUDGET_REACHED`，编辑文件即重置）；同一 run 无可用视觉模型时对后续 `image_analyze` 审批前快速失败（`VISION_UNAVAILABLE`）；保持 `file://` 严格拦截并补充 `validate_html_in_app` 引导。

## 验证证据

- 证据档位：deterministic-unit + fault-injection + live-e2e
- 单元测试：
  - 第 1 轮（12 个测试文件）：355/355 passed
  - 第 2 轮（9 个测试文件）：285/285 passed
  - `npm run typecheck`、`eslint --max-warnings=0`、`node scripts/check-copy.mjs`、`node scripts/host-chinese-error-ratchet.mjs`、`npm run lint:renderer-cjk-literal-ratchet` 全绿。
- 真机端到端复验（隔离宿主 `:19402`，不含任何主干/桌面状态污染）：
  - R1a/R1b/R2b（`cb6d287aeb`）：全局 `NON-TERMINAL durable_runs = 0`，54/54 后台审批保留 `backgroundLane: true`，32/32 `validate_html_in_app` 自动关闭；`WEB-02`、`WEB-01`、`WEB-04`、`PPT-04`、`MIX-02`、`GAM-04` 均完成交付。
  - R3（`0c85cc046b`，刻意不配置 `models.routing`）：`QuickModel` 自动回落默认 `openai` provider，`PPT step judged` 正常通过，`MIX-02` 交付 `brief.pptx`（2 页）+ `report.html`（`htmlQualityCheck` 0 问题）；`WEB-03` 64s 前台直写交付 `picnic.html`（0 审批、0 失败工具、`htmlQualityCheck` 0 问题）；`WEB-01` 184s 完成且全局 0 槽位泄漏。
  - `htmlQualityCheck` 对归档缺陷产物 `MIX-04/game.html` 实测检出全部 3 项高危问题（`mobile-390` 与 `desktop-1280` 按钮 `"重新开始"` 与 `"→"` 重叠、开始按钮 `"开始夜跑"` 在 ready 画面不可点）。

## 反向变异

### 变异 1：`quickModel.ts` 恢复禁止内置 provider 回落默认 quick 车道

在 `src/host/model/quickModel.ts` 的 `resolveDefaultOpenAiCompatibleProvider` 中临时插入 `if (isBuiltin) return null;` 后运行 `npx vitest run tests/unit/model/quickModelCustomRoute.test.ts --reporter=verbose`（已恢复原实现）：

```text
EXIT: 1
 × tests/unit/model/quickModelCustomRoute.test.ts > quick lanes × custom default provider protocol gate > 仅配置内置 OpenAI 兼容默认 provider（如 openai + 自定义 baseUrl/model，未配 routing.fast）→ quick/memory/judge 正常回落默认 provider 67ms
 Test Files  1 failed (1)
      Tests  1 failed | 10 passed (11)
 FAIL  tests/unit/model/quickModelCustomRoute.test.ts > quick lanes × custom default provider protocol gate > 仅配置内置 OpenAI 兼容默认 provider（如 openai + 自定义 baseUrl/model，未配 routing.fast）→ quick/memory/judge 正常回落默认 provider
AssertionError: expected { success: false, …(3) } to match object { success: true, …(2) }
```

### 变异 2：`htmlQualityCheck.ts` 去掉 `RESTART_BTN_RE` 排除

当 `gameProbeScript` 未排除 `重新开始` 按钮时，`#restart` 误匹配 `START_BTN_RE` 导致漏报隐藏开始按钮，`npx vitest run tests/unit/tools/media/creativeQualityChecks.test.ts` 实测红行：

```text
 FAIL  tests/unit/tools/media/creativeQualityChecks.test.ts > HTML responsive typography & game runtime checks (NEO-075, NEO-011, NEO-012) > catches overlapping positioned HUD/touch buttons and hidden/0x0 start button on game ready screen (MIX-04)
AssertionError: expected false to be true // Object.is equality
```
