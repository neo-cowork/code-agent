# 后台任务唤醒回复

后台任务完成后，主对话模型可能再次写出本机路径或动作链接。唤醒轮等回复完整后再发布，避免分段输出和重连快照提前显示原文。后续模型历史中的可见工具旁白和思考文本也沿用后台结果的路径和动作链接清理规则。文件链接目标、工具参数、唤醒提示和普通对话保持原样。

回归覆盖跨块路径与动作、快照、带工具的回复和后续普通对话。见 systemContextStack.persistence.test.ts 和 backgroundBrowserFinalReportOpenLinkLeak.test.ts。
