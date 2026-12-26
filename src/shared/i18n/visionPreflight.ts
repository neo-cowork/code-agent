// ============================================================================
// 视觉预处理用户可见通知文案（zh/en）
// locale 由调用方经 readPreviewHealthLocale() 从 configService 的 ui.language 读入
// （与 previewHealth 同一机制）。文案只用给人看的型号名，不掺内部 id。
// ============================================================================
const VISION_PREFLIGHT_NOTICE_MESSAGES = {
  zh: '已先读取图片内容，再继续回答。',
  en: 'Read the image first, then continued with your answer.',
} as const;

const VISION_TOOL_UNSUPPORTED_NOTICE_MESSAGES = {
  zh: '识图模型不能调用工具，这次回答只用文字完成。',
  en: "The image-reading model can't use tools, so this reply will be text only.",
} as const;

export interface VisionFailureNoticeItem {
  /** 给人看的名字，如「GLM-5.4」。 */
  name: string;
  quotaExhausted: boolean;
  /** ISO 时间；上游写明了才有。 */
  resetAt?: string;
}

function formatResetTime(iso: string, locale: 'zh' | 'en'): string {
  return new Date(iso).toLocaleString(locale === 'zh' ? 'zh-CN' : 'en-US', {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
  });
}

function describeFailure(item: VisionFailureNoticeItem, locale: 'zh' | 'en'): string {
  const reset = item.resetAt ? formatResetTime(item.resetAt, locale) : undefined;
  if (locale === 'zh') {
    if (!item.quotaExhausted) return `${item.name} 暂时用不了`;
    return reset ? `${item.name} 额度用完了（${reset} 恢复）` : `${item.name} 额度用完了`;
  }
  if (!item.quotaExhausted) return `${item.name} is unavailable right now`;
  return reset ? `${item.name} is out of quota (resets ${reset})` : `${item.name} is out of quota`;
}

/** 读图成功的提示；前面有候选没用上时，说清谁用不了、换成了谁。 */
export function formatVisionPreflightNotice(
  locale: 'zh' | 'en',
  switched?: { failed: VisionFailureNoticeItem[]; usedName: string },
): string {
  if (!switched || switched.failed.length === 0) return VISION_PREFLIGHT_NOTICE_MESSAGES[locale];
  const failed = switched.failed.map((item) => describeFailure(item, locale));
  return locale === 'zh'
    ? `${failed.join('，')}，这次改用 ${switched.usedName} 读取图片，再继续回答。`
    : `${failed.join('; ')}. Read the image with ${switched.usedName} instead, then continued with your answer.`;
}

/** 所有看图模型都没成功。 */
export function formatVisionPreflightFailedNotice(locale: 'zh' | 'en', failed: VisionFailureNoticeItem[]): string {
  const reasons = failed.map((item) => describeFailure(item, locale));
  return locale === 'zh'
    ? `这张图片没读成：${reasons.join('，')}。`
    : `This image couldn't be read: ${reasons.join('; ')}.`;
}

export function formatVisionToolUnsupportedNotice(locale: 'zh' | 'en'): string {
  return VISION_TOOL_UNSUPPORTED_NOTICE_MESSAGES[locale];
}
