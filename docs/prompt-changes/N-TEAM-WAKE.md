# N-TEAM-WAKE

并行 spawn_agent 的 agents 数组新增可选字段 waitFor。模型可以指定依赖交接（handoff）、成员私信（input）、负责人重新派工（assignment）或只旁观（observe）。省略时沿用既有配方的依赖调度。

这项声明只描述成员何时可以开始。宿主仍校验成员身份、依赖、审批和预算。无交互渠道时，依赖人工输入的等待会在启动前被拒绝。消息展示、普通进展和引用不触发执行。

tests/integration/swarm-chain/teamWake.test.ts 覆盖交接、私信与公开派工的可见性、恢复去重、审批和取消。已有请求回放语料未使用该字段。

用户在主对话里点名一位待命成员时，该成员读到的用户原话后面多一段宿主说明，写明这就是它在等的派工或交接，现在开始，以这条消息为新范围，直接交付成品。以前它只读到原话，会照原任务继续等派工。

这段说明只看宿主随消息保存的点名标记，不看消息文字。没被点名、只收到范围调整的成员读到的内容不变，非用户来源的消息即使带标记也不加。

tests/unit/agent/subagentExecutorTelemetry.drain.test.ts 覆盖有标记、无标记和文字自称派工三种情况，tests/integration/swarm-chain/teamWake.test.ts 用五人编队核对真正发给模型的内容和崩溃恢复。
