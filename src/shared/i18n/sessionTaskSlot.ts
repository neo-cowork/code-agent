import { formatCheckBeforeContinue, type SentActions } from './backgroundTaskStop';

export type SessionTaskSlotLocale = 'zh' | 'en';

function durationText(durationMs: number, locale: SessionTaskSlotLocale): string {
  const seconds = Math.max(1, Math.round(durationMs / 1_000));
  if (seconds < 60) return locale === 'zh' ? `${seconds} 秒` : `${seconds} second${seconds === 1 ? '' : 's'}`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return locale === 'zh' ? `${minutes} 分钟` : `${minutes} minute${minutes === 1 ? '' : 's'}`;
  const hours = Math.round(minutes / 60);
  return locale === 'zh' ? `${hours} 小时` : `${hours} hour${hours === 1 ? '' : 's'}`;
}

const messages = {
  zh: {
    detail: (taskLabel: string, duration: string) => (
      `「${taskLabel}」已经 ${duration}没有进展，可能中途异常退出，我已把它标记为失败。可以重试。`
    ),
    screen: '任务长时间没有回报结束状态，系统已释放它占用的任务队列，请重试',
    spoken: '任务长时间没有回报结束状态，系统已经释放任务队列。这件事没有完成，请重试。',
  },
  en: {
    detail: (taskLabel: string, duration: string) => (
      `“${taskLabel}” has made no progress for ${duration} and may have stopped unexpectedly. I’ve marked it as failed. You can retry it.`
    ),
    screen: 'The task has made no progress for a long time. Please retry',
    spoken: 'The task has made no progress for a long time. It did not finish. Please retry.',
  },
} as const;

const idleCause = {
  zh: (duration: string) => `后台任务失败：命令已 ${duration}没有响应`,
  en: (duration: string) => `Background task failed: the command stopped responding for ${duration}.`,
} as const;

/** 未答审批等到上限的失败句：说清是「等你确认等太久」，不是任务本身没响应。 */
const approvalWaitFailure = {
  zh: (duration: string) => `后台任务失败：等待你的批准已超过 ${duration}，已取消并释放任务位，可重试`,
  en: (duration: string) => `Background task failed: waited more than ${duration} for your approval and was cancelled. You can retry it.`,
} as const;

export function formatSessionTaskSlotRecoveryDetail(input: {
  taskLabel: string;
  occupiedMs: number;
  locale: SessionTaskSlotLocale;
}): string {
  return messages[input.locale].detail(
    input.taskLabel,
    durationText(input.occupiedMs, input.locale),
  );
}

export function describeSessionTaskSlotRecovery(locale: SessionTaskSlotLocale): {
  screen: string;
  spoken: string;
} {
  return messages[locale];
}

/** 回收时在途命令可能在等 macOS 系统授权框：框由系统持有、Neo 关不掉，只能提示用户手动处理。 */
const systemPromptHint = {
  zh: '系统授权框可能还在屏幕上，请手动点掉或点「不允许」。',
  en: 'A system permission prompt may still be on screen; dismiss it or choose Don\'t Allow.',
} as const;

export function getSystemPromptHint(locale: SessionTaskSlotLocale): string {
  return systemPromptHint[locale];
}

/**
 * 回收时在途命令可能卡在系统授权框：前台唤醒不起模型轮，主聊天投这句固定回复（FB-4070）。
 * 模型轮曾回「允许或不允许都行」「去系统设置里打开」，与任务卡相反；点「允许」是长期授权，
 * 会留给一个已经不存在的任务。所以只说点「不允许」、要继续就再说一次。
 */
const reapedSystemPromptReply = {
  zh: '后台任务已停止：它在等系统授权框时超时了。这个授权框属于已停止的任务，请点「不允许」。要继续的话，再跟我说一次。',
  en: 'The background task stopped while waiting on a system permission prompt. That prompt belongs to the stopped task, so choose Don\'t Allow. To continue, ask me again.',
} as const;

export function getReapedSystemPromptReply(locale: SessionTaskSlotLocale): string {
  return reapedSystemPromptReply[locale];
}

const automationPromptTimeoutHint = {
  zh: `${systemPromptHint.zh}这条命令在等一个没人点的 macOS「自动化」授权框，已超时。请在「系统设置」>「隐私与安全性」>「自动化」中允许 Agent Neo 控制相应应用，然后重跑。`,
  en: `${systemPromptHint.en} This command was waiting for an unanswered macOS Automation prompt and timed out. In System Settings > Privacy & Security > Automation, allow Agent Neo to control the app, then rerun.`,
} as const;

export function withAutomationPromptTimeoutHint(
  text: string,
  locale: SessionTaskSlotLocale,
  flag?: boolean,
): string {
  if (!flag) return text;
  const separator = locale === 'zh' ? '' : ' ';
  return `${automationPromptTimeoutHint[locale]}${separator}${text}`;
}

function withSystemPromptHint(text: string, locale: SessionTaskSlotLocale, flag?: boolean): string {
  if (!flag) return text;
  const joiner = /[.。]$/.test(text) ? ' ' : (locale === 'zh' ? '。' : '. ');
  return `${text}${joiner}${getSystemPromptHint(locale)}`;
}

export function formatSessionCommandTaskIdleFailure(input: {
  idleMs: number;
  locale: SessionTaskSlotLocale;
  mayAwaitSystemPrompt?: boolean;
  sentActions?: SentActions;
}): string {
  const cause = idleCause[input.locale](durationText(input.idleMs, input.locale));
  if (input.sentActions && !input.mayAwaitSystemPrompt) return formatCheckBeforeContinue(cause, input.sentActions, false);
  return withSystemPromptHint(
    cause + (input.locale === 'zh' ? '，可以重试' : ' You can retry it.'),
    input.locale,
    input.mayAwaitSystemPrompt,
  );
}

export function formatSessionTaskApprovalWaitFailure(input: {
  waitMs: number;
  locale: SessionTaskSlotLocale;
  mayAwaitSystemPrompt?: boolean;
}): string {
  return withSystemPromptHint(
    approvalWaitFailure[input.locale](durationText(input.waitMs, input.locale)),
    input.locale,
    input.mayAwaitSystemPrompt,
  );
}
