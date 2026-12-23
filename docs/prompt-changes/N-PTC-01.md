# 请求内程序工具计划

本次没有预期的模型可见变化。Read 和 Glob 的版本与签名仅供宿主估算，run_code 只登记声明，不进入直调、ToolSearch 或旧 workflow SDK。默认关闭，CODE_AGENT_PTC_ENABLED=shadow 只计算，原来的 1 仍归旧 workflow。

tests/integration/web/ptcRequests.test.ts 在本地供应商 HTTP 入口逐字节比较同一构建的默认、关闭和影子请求。tests/unit/agent/programmaticToolPlan.test.ts 覆盖身份冲突、预算、适配器与旧请求失效。
