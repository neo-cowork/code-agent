## 原因

组合创作任务里，用户说“不用其他代理”后，主会话仍将第一件作品交给后台。原有的后台偏好检测只识别了明确提到后台或要求留在当前对话的说法。

## 调整

识别单独成句的禁用其他代理要求，前台筛选工具时移除委派入口。保持文件和命令权限不变。用户后续明确同意交给后台时重新按原规则筛选。排除网络代理地址、代理服务器等配置描述。

## 验证

覆盖中文组合任务、网络代理配置、改口允许委派和现有会话指挥台测试。Dev 5 为修改前的复现版本，新构建仍需复验。

## 多件交付复验

定点运行曾把“不用其他代理”理解为让用户自行运行绘图和视频工具。对明确要求独立完成的当前请求，提示主会话使用现有前台工具并逐项核验。保留所有审批、目录限制和用户明确拒绝后台操作的原规则。覆盖“不要再委派其他代理”、网络代理配置与拒绝后台窗口操作三个分支。

## 结构化交付契约与真机验收

- `delegate_task` schema 补齐 `outputs.items` 子属性（`format` / `file` / `edit`）并新增可选 `read_only`，保持工具表在 `context-overhead` 基线内（`5704 <= 5712`）。
- 下游交付核对（`requestedOutputSlots.ts`、`requestedOutputs.ts`、`deliverableDiskCheck.ts`、`foregroundWake.ts`、`backgroundTaskReportCleanup.ts`、`turnOutcomeStamp.ts`）优先消费结构化契约，仅在契约缺失或含匿名格式槽位时回落到隔离后的保守文本解析器 `requestedOutputParser.ts`。
- 实机验证（StepFun `step-canvas-internal` V6）：`ANCHOR-01`（`read_only: true` + `inputs`）、`READONLY-TRICKY`（含「生成示例/导出 PDF」迷惑词的只读验证）、`MIX-CONTRACT-R2`（`outputs: [{file:"game.html",format:"html",edit:false}, {file:"notes.html",format:"html",edit:false}]`，原件 `moon.mp4` / `draft.pdf` 字节哈希 100% 未变）三条端到端均通过。

## 反向变异

临时将 `src/host/task/requestedOutputSlots.ts` 中 `bindRequestedOutputs` 的 `readOnly` 分支改为 `return undefined` 后运行 `npx vitest run tests/unit/task/requestedOutputSlots.test.ts`，命中真实红线：

```text
FAIL  tests/unit/task/requestedOutputSlots.test.ts > bound file receipts > binds explicit read_only contracts and derives preserved inputs without dropping edit targets
AssertionError: expected undefined to deeply equal { outputs: [], …(2) }
Test Files  1 failed (1)
     Tests  1 failed | 4 passed (5)
```

恢复后复跑 `tests/unit/task/requestedOutputSlots.test.ts`：5 passed (5)。
