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

// 例外的先后与常驻偏好说明（conversationRuntimeContextBootstrap 的 user-stated-preferences）同口径：
// 对这项任务仍然有效的明确要求（发起任务的那条消息，或对话里仍有效的长期要求）> 设置里保存的回复语言偏好 > 按用户请求识别出的语言。
// 只针对之前某一次回复的要求已经过期，不能压过设置偏好。
// 链接和按钮上的文字紧跟在点名的语言后面一起点名：系统提示词让模型把这类文字本地化，存了中文偏好又被要求英文时，真跑里出现过英文汇报配「打开 xxx」链接；
// 只在句末笼统写「整条回复同一种语言」的写法真跑 10 次仍出现 1 次，所以改成直接点名。
// 不举「Open notes.md」这类例子：带例子的那一版真跑里 25 次有 18 次主动加了打开文件的链接（之前约十次一次），其中 2 次链接写法是坏的。
export function backgroundWakeReplyLanguageRule(locale: 'zh' | 'en'): string {
  return locale === 'en'
    ? "If you need to name the task, use the user’s own words or describe the work in a familiar phrase in the reply language. Avoid invented abbreviations and internal task labels. "
      + "Reply only in English, once; do not add a translation. Any link or button label in the reply must be in English as well. Two exceptions, in this order, and each one switches the whole reply, labels included, to that language: if the user's own message that started this task (not this background-task notice) explicitly asks for a specific reply language, or the user earlier gave a standing reply-language instruction in this conversation that still applies, use that language (a one-time request made for an earlier reply does not count); otherwise, if the user saved a reply-language preference in Settings, use that preference."
    : '需要提到任务名称时，沿用用户自己的说法，或用回复所用语言里的常用词组说明做了什么。不要照搬内部短名，也不要生造简称。'
      + '只用中文回复一次，不要附带其他语言翻译。回复里如果有链接或按钮，上面的文字也必须是中文。两种例外，按这个顺序，命中任何一种都是整条回复连同链接文字一起改用那种语言：用户发起这项任务的那条消息（不是这条后台任务通知）里明确指定了回复语言，或者用户在本次对话里提过仍然有效的长期回复语言要求的，用那种语言（只针对之前某一次回复的要求不算）；否则用户在设置里保存了回复语言偏好的，用该偏好。';
}

const FOREGROUND_WAKE_PROMPT_RE = /^后台任务 [^\n]* 已(完成|失败)，结果摘要：/u;
const IDLE_WAKE_AUTOMATION_PREFIX = 'background-subagent:';

/** Also recognizes the run prompt, which carries the wake text inside turnSystemContext scaffolding. */
export function parseForegroundWakeOutcome(content: string): 'completed' | 'failed' | null {
  const match = FOREGROUND_WAKE_PROMPT_RE.exec(extractUserRequest(content));
  if (!match) return null;
  return match[1] === '失败' ? 'failed' : 'completed';
}

export function isBackgroundWakeMessage(message: {
  content?: unknown;
  metadata?: { automation?: { automationId?: string } } | null;
}): boolean {
  if (message.metadata?.automation?.automationId?.startsWith(IDLE_WAKE_AUTOMATION_PREFIX)) return true;
  return typeof message.content === 'string' && parseForegroundWakeOutcome(message.content) !== null;
}

/**
 * The text whose cues decide how a bounced step is reported. On a background-result wake turn the run prompt is
 * host scaffolding (it even says 「用户自己写过的命令可以点名」), so use the user's own latest real request instead.
 */
export function inabilityGatePrompt(ctx: {
  turn?: { runUserPrompt?: string } | null;
  messages?: ReadonlyArray<{ role: string; content?: unknown; isMeta?: boolean; visibility?: string; metadata?: { automation?: { automationId?: string } } | null }>;
}): string {
  const prompt = ctx.turn?.runUserPrompt ?? '';
  if (!isBackgroundWakeMessage({ content: prompt })) return prompt;
  const original = [...(ctx.messages ?? [])].reverse().find((message) => (
    message.role === 'user' && !message.isMeta && message.visibility !== 'rewound'
    && typeof message.content === 'string' && !isBackgroundWakeMessage(message)
  ));
  return typeof original?.content === 'string' ? original.content : prompt;
}
