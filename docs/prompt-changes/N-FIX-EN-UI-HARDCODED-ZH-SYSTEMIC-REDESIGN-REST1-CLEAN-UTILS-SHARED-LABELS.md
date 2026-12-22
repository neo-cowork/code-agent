# 目标清单跟随界面语言

提交 /goal 时，客户端与宿主按当前界面语言生成五条初始任务。英文界面下，同步到会话任务的目标以 “Goal: ” 开头，后续步骤和进行时描述也使用英文。中文界面的任务内容、状态和顺序保持原样。切换语言不会改写已有任务。

历史恢复提示只迁移了常量位置。模型收到的提示、前缀和换行保持原样。回归覆盖见 tests/unit/shared/telemetryRecovery.test.ts 和 tests/unit/agent/orchestratorGoalSeed.test.ts。
