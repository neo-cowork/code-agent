import { designCanvasSessionReminderText } from '../i18n/designCanvasSessionReminder';

/**
 * R1（设计 Surface 会话化）冷启动引导：设计画布会话激活时，由服务端按每轮注入系统上下文，
 * 明确告诉 agent 用 ProposeCanvasOps / RequestDesignAutonomy 操作画布，别用 shell / python /
 * 写文件等方式绕开画布。
 *
 * 关键：这段引导**不进用户消息 content**，只在服务端（web=systemPrompt，electron=turnSystemContext）
 * 按轮注入——agent 看得到、不持久化、不污染历史会话里的用户提示词。
 *
 * 工具名必须精确大写驼峰（与 protocol schema name 一致），否则 agent 照着 select 会 not found。
 * 正文在 src/shared/i18n/designCanvasSessionReminder.ts，中文逐字节不变。
 */
export function formatDesignCanvasSessionReminder(canvasEmpty: boolean): string {
  return [
    '<system-reminder kind="design-canvas-session">',
    designCanvasSessionReminderText(canvasEmpty),
    '</system-reminder>',
  ].join('\n');
}

/**
 * web HTTP 路径专用：把设计画布会话引导拼到既有 systemPrompt 之后（不覆盖 web-mode 提示）。
 * designCanvasActive 为假时原样返回 base。
 */
export function composeDesignCanvasSystemPrompt(
  base: string | undefined,
  designCanvasActive: boolean | undefined,
  canvasEmpty: boolean,
): string | undefined {
  if (!designCanvasActive) {
    return base;
  }
  const reminder = formatDesignCanvasSessionReminder(canvasEmpty);
  return base ? `${base}\n\n${reminder}` : reminder;
}
