/** The raw provider error, never a localized host explanation. */
const RAW_FIRST_BYTE_TIMEOUT = /^(?:[\w.-]+(?: [\w.-]+)* API |Model )?first-byte timeout(?: \(\d+ms\))?$/i;

export const TASK_SERVICE_UNAVAILABLE = {
  zh: '模型服务暂时不可用，后台任务中途停止了。',
  en: 'The background task stopped partway because the model service was temporarily unavailable.',
} as const;

const SAVED_BEFORE_STOPPING = {
  zh: '停下前已保存：',
  en: ' Saved before stopping: ',
} as const;

export function appendSavedFiles(notice: string, files: string[], extra: number, locale: 'zh' | 'en'): string {
  const separator = locale === 'zh' && !/[。！？.!?]$/.test(notice) ? '。' : '';
  const names = locale === 'zh'
    ? `${files.join('、')}${extra > 0 ? `，另有 ${extra} 个文件` : ''}。`
    : `${files.join(', ')}${extra > 0 ? `, and ${extra} more files` : ''}.`;
  return notice + separator + SAVED_BEFORE_STOPPING[locale] + names;
}

/** File names in the final list are user data, not part of the host failure to classify. */
export function actionReceiptCause(message: string): string {
  for (const lead of Object.values(SAVED_BEFORE_STOPPING)) {
    const index = message.indexOf(lead);
    if (index > 0) return message.slice(0, index);
  }
  return message;
}

const FILE_TASK_TIMED_OUT = {
  zh: '后台任务等待回复超时，中途停止了。',
  en: 'The background task stopped partway while waiting for a response.',
} as const;

const FILE_TASK_STREAM_STALLED = {
  zh: '后台任务等待后续回复超时，中途停止了。',
  en: 'The background task stopped partway while waiting for the rest of the response.',
} as const;

/** The SDK watchdog reports a bare deadline. The SSE provider adds its name and duration. */
export function modelTimeoutCopy(detail?: string) {
  const raw = detail?.trim() ?? '';
  if (RAW_FIRST_BYTE_TIMEOUT.test(raw)) return FILE_TASK_TIMED_OUT;
  if (/^(?:[\w.-]+ )?stream inactivity timeout(?: \(\d+ms\))?$/i.test(raw)) return FILE_TASK_STREAM_STALLED;
  return undefined;
}

/** Clicks, key presses and typing that already went through before background work stopped, as plain labels. */
export interface SentActions {
  labels: readonly string[];
  locale: 'zh' | 'en';
}

/**
 * Closing copy once something was already sent to a window or page. The user has to look at the result
 * before continuing, otherwise the same form may be submitted twice (FB-6022).
 * `head` says why it stopped and has to be written in `sent.locale`.
 */
export function formatCheckBeforeContinue(head: string, sent: SentActions, canContinue = true): string {
  if (sent.locale === 'en') {
    const next = canContinue ? ' If something is still left to do after that, reply "continue".' : '';
    return `${head} It had already sent these actions: ${sent.labels.join(', ')}. The result is unconfirmed. Please check the target window or page first, so nothing is done twice.${next}`;
  }
  const next = canContinue ? '看过之后如果还需要接着做，再回复「继续」。' : '';
  return `${head}${/[。！？.!?]$/.test(head) ? '' : '。'}停下前已经执行了：${sent.labels.join('、')}，结果还没有确认。请先看一下目标窗口或页面，避免重复操作。${next}`;
}

export function formatLastPage(page: string, locale: SentActions['locale'] = 'zh'): string {
  return locale === 'en' ? ` Last page: ${page}.` : ` 最后停留在页面${page}。`;
}

/** Closing copy for background work that stopped before returning a final result. */
export function formatBackgroundTaskStop(input: {
  lastPage?: string;
  stepCap?: { iterations: number; maxIterations: number };
  sentActions?: SentActions;
}): string {
  const where = input.lastPage ? `最后停留在页面${input.lastPage}，` : '';
  const { stepCap, sentActions } = input;
  if (sentActions?.locale === 'en') {
    const head = stepCap
      ? `The background task used all ${stepCap.maxIterations} of its steps before it finished.`
      : 'The background task stopped without a final result.';
    return formatCheckBeforeContinue(head, sentActions) + (input.lastPage ? formatLastPage(input.lastPage, 'en') : '');
  }
  const conclusion = stepCap
    ? `后台任务做到第 ${stepCap.iterations} 步（上限 ${stepCap.maxIterations} 步）就用完了步数，${where}还没有得出最终结果。`
    : `后台任务停下来了，${where}但没有留下最终结果。`;
  if (sentActions) return formatCheckBeforeContinue(conclusion, sentActions);
  return `${conclusion}你可以回复「继续」让它接着做，或者把任务缩小一些再试一次。`;
}

export const BACKGROUND_DELIVERY_UNVERIFIED = {
  zh: '后台任务未核实最终交付结果',
  en: 'final delivery not verified by the background task',
} as const;
