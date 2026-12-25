import { extractUserRequest } from '../../../shared/utils/turnScaffold';
import type { RuntimeContext } from './runtimeContext';

// 后台任务终态唤醒消息的识别：宿主注入的隐藏用户消息，正文是子任务结果，不是用户自己的请求。
// 判据必须只认唤醒消息本身，不能按 isMeta 一刀切（后台任务指令、改道、循环、计划执行也是 isMeta）。

/**
 * 这一轮是后台任务结束后的隐藏汇报轮：本轮输入是 foregroundWake 落库的 relayedInput 'background-wake'。
 * 开跑 prompt 已被 turnSystemContext 包装，不能按正文判；同 interruptedAssistantMessage 取本轮最后一条 user。
 */
export function isBackgroundWakeRun(ctx: Pick<RuntimeContext, 'messages'>): boolean {
  return (ctx.messages ?? []).findLast((message) => message.role === 'user')?.metadata?.relayedInput?.source === 'background-wake';
}

export function backgroundWakePromptHead(shortName: string, outcome: '完成' | '失败'): string {
  return `后台任务 ${shortName} 已${outcome}，结果摘要：`;
}

const FOREGROUND_WAKE_PROMPT_RE = /^后台任务 [^\n]* 已(?:完成|失败)，结果摘要：/u;
const IDLE_WAKE_AUTOMATION_PREFIX = 'background-subagent:';

export function isBackgroundWakeMessage(message: {
  content?: unknown;
  metadata?: { automation?: { automationId?: string } } | null;
}): boolean {
  if (message.metadata?.automation?.automationId?.startsWith(IDLE_WAKE_AUTOMATION_PREFIX)) return true;
  return typeof message.content === 'string' && FOREGROUND_WAKE_PROMPT_RE.test(message.content);
}

/**
 * The text whose cues decide how a bounced step is reported. On a background-result wake turn the run prompt is
 * host scaffolding (it even says 「用户自己写过的命令可以点名」), so use the user's own latest real request instead.
 * The live run prompt is wrapped with turn context, so the wake is recognised on the text inside that wrapper.
 */
export function inabilityGatePrompt(ctx: {
  turn?: { runUserPrompt?: string } | null;
  messages?: ReadonlyArray<{ role: string; content?: unknown; isMeta?: boolean; visibility?: string; metadata?: { automation?: { automationId?: string } } | null }>;
}): string {
  const prompt = ctx.turn?.runUserPrompt ?? '';
  if (!isBackgroundWakeMessage({ content: extractUserRequest(prompt) })) return prompt;
  const original = [...(ctx.messages ?? [])].reverse().find((message) => (
    message.role === 'user' && !message.isMeta && message.visibility !== 'rewound'
    && typeof message.content === 'string' && !isBackgroundWakeMessage(message)
  ));
  return typeof original?.content === 'string' ? original.content : prompt;
}
