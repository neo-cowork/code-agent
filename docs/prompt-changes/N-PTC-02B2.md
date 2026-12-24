# N-PTC-02B2 同步程序入口接线

本次没有改动任何已上线工具的提示、描述、参数或签名；默认取值下发给模型的请求字节不变。

新入口 `run_code` 的模型可见面只有三项：`code`（一个异步 JavaScript 函数体）、`purpose`（给审批人看的一句话）、可选 `timeoutMs`。子工具名单、版本和预算由宿主的请求计划决定，模型不能提交。它只在隔离 Vitest 运行且显式设置 `CODE_AGENT_PTC_ENABLED=test` 时注册并随请求下发，附带的只有请求计划核对过的子工具签名。

关闭态、`0`、`shadow` 与旧 workflow 实验态（`1`）均不注册、不下发该入口，也不进旧 SDK 投影。默认请求及回放基线预期不变：8 个入口面的出站请求在这三种部署取值下逐字节一致，且不含 `run_code`（见 tests/integration/web/ptcRequests.test.ts）。
