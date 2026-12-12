// 流式回复被新消息打断（ConversationRuntime.steer）时，host 写入持久化正文的尾部标记展示文案。
// 独立模块避免 chatTranscript.ts 触顶 max-lines=1000。

export const steerInterruptionTailZh = {
  steerInterruptionTail: '[已被新消息打断]',
};

export const steerInterruptionTailEn: typeof steerInterruptionTailZh = {
  steerInterruptionTail: '[Interrupted by a new message]',
};
