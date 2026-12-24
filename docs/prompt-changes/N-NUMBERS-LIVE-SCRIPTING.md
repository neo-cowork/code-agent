## Summary

ExcelAutomate 的 automate 入口增加 app="numbers"。提示模型先用 list_documents 确认已打开的文稿、工作表和表格，再按名称读写区域、插删行列或设置公式。Numbers 不接受文件路径。省略 app 时仍走 Excel 的 xlwings 路径，审批级别保持不变。

## Test plan

通过 executeExcelAutomate 测试固定脚本与 JSON 参数分离、目标选择、文稿锁、未运行及拒绝授权分支。重新录制请求快照并检查同步。真实系统授权和文稿操作归 N-NUMBERS-LIVE-SCRIPTING-FU1。
