# N-VERIFY-SECURITY-SECRETS-AND-DEPS

原短密钥修复没有模型可见变更。仅缩短设置状态接口对短密钥的展示内容，新增宿主回归测试和证据。未改系统提示、工具描述、路由、模型输入或 PROMPT_VERSION。未发送模型请求。

`npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` 解析到 `docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json`。回执由队列按需生成。

## 返工 · 工作簿文本中的源行号

SheetJS 升级后，工作簿可能声明范围从 A1 开始，实际数据从 A3 或 B3 开始。设置 IPC 提取文本时会移除开头没有单元格的行，并把移除的行数加回源坐标。这样模型收到的 CSV 行号与预览中的单元格一致。例如 A3 的首条记录以 3 开头。中间空行仍占用原来的行号。

这项改动影响工作簿内容，未修改系统提示、工具定义或权限。回归用例见 `tests/unit/ipc/settings.domain.ipc.test.ts` 和 `tests/unit/ipc/sheetContextRowNumber.test.ts`。
