# N-TEAM-WAKE

并行 spawn_agent 的 agents 数组新增可选字段 waitFor。模型可以指定依赖交接（handoff）、成员私信（input）、负责人重新派工（assignment）或只旁观（observe）。省略时沿用既有配方的依赖调度。

这项声明只描述成员何时可以开始。宿主仍校验成员身份、依赖、审批和预算。无交互渠道时，依赖人工输入的等待会在启动前被拒绝。消息展示、普通进展和引用不触发执行。

tests/integration/swarm-chain/teamWake.test.ts 覆盖交接、私信与公开派工的可见性、恢复去重、审批和取消。已有请求回放语料未使用该字段。
