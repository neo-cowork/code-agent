# 工作簿文本中的源行号

SheetJS 升级后，工作簿可能声明范围从 A1 开始，实际数据从 A3 或 B3 开始。设置 IPC 提取文本时会移除开头没有单元格的行，并把移除的行数加回源坐标。这样模型收到的 CSV 行号与预览中的单元格一致。例如 A3 的首条记录以 3 开头。中间空行仍占用原来的行号。

这项改动影响工作簿内容，未修改系统提示、工具定义或权限。回归用例见 `tests/unit/ipc/settings.domain.ipc.test.ts` 和 `tests/unit/ipc/sheetContextRowNumber.test.ts`。
