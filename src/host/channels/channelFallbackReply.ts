// ============================================================================
// Channel Fallback Reply - 同步通道兜底回复文案
// ============================================================================

import type { InboundAccessLocale } from './inboundAccessI18n';
import { summarizeChannelError, type ChannelErrorKind } from './channelErrorSummary';

type FallbackCopy = {
  noResponse: string;
  failurePrefix: string;
  failureSeparator: string;
  retryHint: string;
  reasons: Record<ChannelErrorKind, string>;
};

const FALLBACK_REPLY_COPY: Record<InboundAccessLocale, FallbackCopy> = {
  'zh-CN': {
    noResponse: '处理完成，但没有生成响应。',
    failurePrefix: '处理失败。',
    failureSeparator: '',
    retryHint: '请稍后重试；完整错误已保留在本机诊断日志中。',
    reasons: {
      timeout: '请求超时。',
      permission: '缺少必要权限，请在桌面端检查配置。',
      model: '模型服务暂时不可用。',
      not_available: '通道暂时不可用。',
      cancelled: '处理已取消。',
      unknown: '发生未知错误。',
    },
  },
  'en-US': {
    noResponse: 'Done, but no response was generated.',
    failurePrefix: 'Processing failed.',
    failureSeparator: ' ',
    retryHint: 'Please try again later. The full error is preserved in the local diagnostic log.',
    reasons: {
      timeout: 'The request timed out.',
      permission: 'A required permission is missing. Check the configuration in the Neo desktop app.',
      model: 'The model service is temporarily unavailable.',
      not_available: 'The channel is temporarily unavailable.',
      cancelled: 'Processing was cancelled.',
      unknown: 'Something went wrong.',
    },
  },
};

function copyFor(locale: InboundAccessLocale | undefined): FallbackCopy {
  return FALLBACK_REPLY_COPY[locale ?? 'zh-CN'];
}

export function channelNoResponseReply(locale: InboundAccessLocale | undefined): string {
  return copyFor(locale).noResponse;
}

export function channelFailureReply(error: unknown, locale: InboundAccessLocale | undefined): string {
  const copy = copyFor(locale);
  const { kind } = summarizeChannelError(error);
  return `${copy.failurePrefix}${copy.failureSeparator}${copy.reasons[kind]}\n${copy.retryHint}`;
}
