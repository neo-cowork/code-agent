// ============================================================================
// workflowStall 域词条（WorkflowInlineMonitor 两级「无进展」提示，N-WF-STALL-UI）
// —— zh/en 同文件相邻维护。档位语义见 src/renderer/utils/workflowStallLevel.ts：
// quiet = 超过软阈值（2 分钟）只是提示；long = 硬停顿且宿主检测器已提醒过 Neo。
// stallNotice：输入框上方前台这一轮的「卡住了」提示（StallNoticeLine）。host 发稳定 code
// （FOREGROUND_STALL_MODEL_DETAIL），这里翻成人话；{step} 是工具步骤的人话名。
// ============================================================================

export const workflowStallZh = {
  workflowStall: {
    quiet: '暂无进展',
    long: '长时间无进展，已提醒 Neo',
    rowLong: '很久没动静',
  },
  stallNotice: {
    toolHint: '卡住了：{step}',
    toolEscalated: '还是卡住：{step}',
    modelWaitingHint: '卡住了：等模型回响',
    modelWaitingEscalated: '还是卡住：等模型回响',
    modelThinkingHint: '想了很久还没开始回答',
    modelThinkingEscalated: '想了很久，还是没开始回答',
    retry: '重试',
    stop: '先停下',
  },
};

export const workflowStallEn: typeof workflowStallZh = {
  workflowStall: {
    quiet: 'No progress for a while',
    // 硬档文案要单行塞进 max-w-3xl 卡片头（743px）且不挤计数：中文 148px，英文缩到同量级
    // （原句 'No progress for a long time; Neo has been notified' 50 字符会顶爆换行）。
    long: 'Stalled for a long time; Neo notified',
    rowLong: 'Silent for a long time',
  },
  stallNotice: {
    toolHint: 'Stuck: {step}',
    toolEscalated: 'Still stuck: {step}',
    modelWaitingHint: 'Stuck: waiting for the model to respond',
    modelWaitingEscalated: 'Still stuck: waiting for the model to respond',
    modelThinkingHint: 'Thinking for a long time, no answer yet',
    modelThinkingEscalated: 'Still thinking, no answer yet',
    retry: 'Retry',
    stop: 'Stop',
  },
};
