# FB-5534 成员页收到的任务

本次没有模型可见变更。模型仍接收完整任务说明，持久化内容、工具参数和提示词保持原样。成员详情页只在展示时提取一句目标。若任务说明只有工具步骤，助手和成员可使用界面语言对应的工具标签。无法安全展示时仅保留标题。

核对范围为 src/shared/utils/plainTaskGoal.ts 及其在 renderer 的两个调用点 MemberConversationView 和 delegatedTaskGoal。无需手改 PROMPT_VERSION 或回执。
