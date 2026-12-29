# N-PTC-04A 宿主签发 ProgramOutcome、严格归档分块回读与业务/审计脱敏分离

本次变更包含两处模型可见面调整：

1. 延迟工具 `read_tool_result_archive`（仅在按需搜索加载时出现，不在默认请求工具表中）新增两个可选参数 `chunk_offset` 与 `chunk_size`，用于对超长单行 JSON 与宽字段进行无损分块读取，同时严格校验会话、主体、工作区、权限、过期时间与内容摘要；原有 `artifact_id`、`offset`、`limit` 语义保持不变。
2. 同步程序入口 `run_code`（仅在隔离 Vitest 运行且显式设置 `CODE_AGENT_PTC_ENABLED=test` 时注册和下发，默认保持关闭）在模型侧接收宿主签发的 `ProgramOutcome` 结构化载荷（独立判定 `status` 与 `delivery`，附带来源引用、缺项、脱敏范围与不可信标记；超预算时按 `min(32 KiB, 剩余上下文)` 压缩预览并严格归档）。

默认配置（`CODE_AGENT_PTC_ENABLED` 关闭/`0`/`shadow`）下发给模型的工具表与请求字节保持不变，外部连接器、写操作与持久脚本状态均未开放。
