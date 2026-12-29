import { isUserRequest } from '../../../model/userRequest';
import type { ToolDefinition } from '../../../../shared/contract';
import type { ModelConfig } from '../../../../shared/contract/model';
import {
  formatVisionPreflightFailedNotice,
  formatVisionPreflightNotice,
  type VisionFailureNoticeItem,
} from '../../../../shared/i18n/visionPreflight';
import { getModelDisplayLabel, ROUTED_VISION_MAX_TOKENS } from '../../../../shared/constants';
import { detectMessageLanguage } from '../../../../shared/sessionTitlePrompt';
import { extractUserRequest, stripSystemReminderBlocks } from '../../../../shared/utils/turnScaffold';
import type { MessageContent, ModelMessage } from '../../../agent/loopTypes';
import { resolveModelInfo } from '../../../model/modelInfo';
import { runWithQuotaWaitSuspendEligibility } from '../../../model/providers/quotaWaitSuspend';
import type { InferenceOptions, ModelResponse as RouterModelResponse, StreamCallback } from '../../../model/types';
import { isBackgroundWakeMessage } from '../backgroundWakeMessage';
import { readPreviewHealthLocale } from '../browser/previewHealthLocale';
import type { ContextAssemblyCtx } from './shared';
import { logger } from './shared';
import {
  classifyAndLogVisionPreflightFailure,
  logVisionPreflightExhausted,
  type VisionPreflightAttempt,
} from './inferenceProviderFallback';
import { writeAgentRecoveryNotice } from './systemContextStack';

type RunEngineInference = (
  ctx: ContextAssemblyCtx,
  messages: ModelMessage[],
  tools: ToolDefinition[],
  config: ModelConfig,
  onStream?: StreamCallback,
  signal?: AbortSignal,
  options?: InferenceOptions,
) => Promise<RouterModelResponse>;

type VisionNoticeLocaleMessage = {
  role: string;
  content?: unknown;
  isMeta?: boolean;
  visibility?: string;
  metadata?: { automation?: { automationId?: string } } | null;
};

const HOST_ATTACHMENT_ANNOTATION_START_RE =
  /(?:^|\s)(?:🖼️ 用户上传了图片:|📍 图片文件路径:|⚠️ (?:图片文件不存在|无法读取图片|附件内容已达上限，跳过|附件处理失败，已跳过):|\[用户上传了图片，但当前模型不支持直接处理图片。|🎞️ \*\*(?:音频|视频)附件:|📄 \*\*(?:PDF 文档|文本文件):|📝 \*\*(?:代码文件|Markdown 文件):|📊 \*\*(?:数据文件|Excel 文件):|🌐 \*\*HTML 文件:|📽️ \*\*演示文稿:|🗜️ \*\*压缩包:|📁 \*\*文件夹:|📎 \*\*文件:)/u;

function stripHostAttachmentAnnotations(text: string): string {
  const match = HOST_ATTACHMENT_ANNOTATION_START_RE.exec(text);
  return match ? text.slice(0, match.index) : text;
}

function detectUserProseLanguage(rawText: string): 'zh' | 'en' | undefined {
  const cleaned = stripSystemReminderBlocks(stripHostAttachmentAnnotations(rawText)).trim();
  if (!cleaned) return undefined;
  return detectMessageLanguage(extractUserRequest(cleaned));
}

function isRealUserMessage(message: VisionNoticeLocaleMessage): message is VisionNoticeLocaleMessage & { content: string } {
  return (
    message.role === 'user'
    && !message.isMeta
    && message.visibility !== 'rewound'
    && typeof message.content === 'string'
    && !isBackgroundWakeMessage(message)
  );
}

export function resolveVisionNoticeLocale(
  userRequestText: string,
  messages?: ReadonlyArray<VisionNoticeLocaleMessage>,
): 'zh' | 'en' {
  // Always read UI locale so unreadable/invalid configService settings emit a distinguishable warn.
  const uiLocale = readPreviewHealthLocale();
  const list = messages ?? [];
  const latestRealUser = list.findLast(isRealUserMessage);
  if (userRequestText && !isBackgroundWakeMessage({ content: userRequestText })) {
    const rawTurnText = latestRealUser ? stripSystemReminderBlocks(latestRealUser.content).trim() : '';
    const candidateText = latestRealUser && rawTurnText
      && stripSystemReminderBlocks(userRequestText).trimStart().startsWith(rawTurnText)
      ? latestRealUser.content
      : userRequestText;
    const detected = detectUserProseLanguage(candidateText);
    if (detected) return detected;
  }
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const message = list[i];
    if (!isRealUserMessage(message)) continue;
    const detected = detectUserProseLanguage(message.content);
    if (detected) return detected;
  }
  return uiLocale;
}

export function contentHasImageParts(content: ModelMessage['content']): content is MessageContent[] {
  return Array.isArray(content) && content.some((part) => part.type === 'image');
}

function replaceImagesWithVisionSummary(
  messages: ModelMessage[],
  targetMessageIndex: number,
  summary: MessageContent,
): ModelMessage[] {
  return messages.map((message, index) => index === targetMessageIndex && contentHasImageParts(message.content)
    ? { ...message, content: [...message.content.filter((part) => part.type !== 'image'), summary] }
    : message);
}

function buildVisionPreflightMessages(
  lastUserMessage: ModelMessage,
  userRequestText: string,
): ModelMessage[] {
  return [
    {
      role: 'system',
      content: [
        '你是图片预处理器。你的输出会交给另一个主模型继续回答用户。',
        '只提炼图片里的可见事实、OCR 文字、界面元素、空间关系，以及和用户问题相关的信息。',
        '不要代替主模型完成最终回答，不要说自己无法继续操作。',
      ].join('\n'),
    },
    {
      role: 'user',
      content: Array.isArray(lastUserMessage.content)
        ? [
            {
              type: 'text',
              text: [
                `用户原始问题：${userRequestText || '请理解图片内容'}`,
                '请把图片内容整理成给主模型使用的事实摘要。',
              ].join('\n'),
            },
            ...lastUserMessage.content,
          ]
        : lastUserMessage.content,
    },
  ];
}

export async function preflightImagesForMainModel(
  ctx: ContextAssemblyCtx,
  modelMessages: ModelMessage[],
  fallbackConfig: ModelConfig,
  userRequestText: string,
  runInference: RunEngineInference,
): Promise<ModelMessage[] | null> {
  const lastUserMessageIndex = modelMessages.findLastIndex(isUserRequest);
  const lastUserMessage = modelMessages[lastUserMessageIndex];
  if (!lastUserMessage || !contentHasImageParts(lastUserMessage.content)) return null;

  const preflightConfig: ModelConfig = {
    ...fallbackConfig,
    maxTokens: Math.min(fallbackConfig.maxTokens || ROUTED_VISION_MAX_TOKENS, ROUTED_VISION_MAX_TOKENS),
  };

  const response = await runInference(
    ctx,
    buildVisionPreflightMessages(lastUserMessage, userRequestText),
    [],
    preflightConfig,
    undefined,
    ctx.runtime.control.runAbortController?.signal,
    { reasoningEffort: 'low' },
  );
  const summary = (response.content || response.thinking || '').trim();
  if (!summary) return null;

  return replaceImagesWithVisionSummary(modelMessages, lastUserMessageIndex, {
    type: 'text',
    text: [
      '[视觉预处理结果]',
      `模型: ${preflightConfig.model || 'vision-model'}`,
      `图片数量: ${lastUserMessage.content.filter((part) => part.type === 'image').length}`,
      summary,
      '[/视觉预处理结果]',
    ].join('\n'),
  });
}

/** 每家只说一次（额度用完的优先），最多三家，免得通知变成一长串型号。 */
export function toNoticeItems(attempts: VisionPreflightAttempt[]): VisionFailureNoticeItem[] {
  const byProvider = new Map<string, VisionPreflightAttempt>();
  for (const attempt of attempts) {
    const seen = byProvider.get(attempt.provider);
    if (!seen || (seen.category !== 'quota' && attempt.category === 'quota')) byProvider.set(attempt.provider, attempt);
  }
  return [...byProvider.values()].slice(0, 3).map((attempt) => ({
    name: getModelDisplayLabel(attempt.model),
    quotaExhausted: attempt.category === 'quota',
    ...(attempt.resetAt ? { resetAt: attempt.resetAt } : {}),
  }));
}

const failureNoticed = new WeakMap<ContextAssemblyCtx['runtime'], string>();

/** 这张图到底没读成（整轮切换也没成）时写一条说明。工具循环里每一步都会再走到这里，同一张图一轮只写一次。 */
export async function writeVisionPreflightFailedNotice(
  ctx: ContextAssemblyCtx,
  attempts: VisionPreflightAttempt[],
  userRequestText: string,
  sourceMessageId?: string,
): Promise<void> {
  const key = `${ctx.runtime.stats?.traceId}:${sourceMessageId}`;
  if (attempts.length === 0 || failureNoticed.get(ctx.runtime) === key) return;
  failureNoticed.set(ctx.runtime, key);
  await writeAgentRecoveryNotice(ctx, 'vision_preflight_failed', formatVisionPreflightFailedNotice(
    resolveVisionNoticeLocale(userRequestText, ctx.runtime.messages), toNoticeItems(attempts),
  ));
}

export interface VisionPreflightRunResult {
  modelMessages: ModelMessage[];
  succeeded: boolean;
  hadCandidates: boolean;
  attempts: VisionPreflightAttempt[];
}

// Reuse only the summary. Each inference still assembles fresh tool results and user text.
const successfulPreflights = new WeakMap<ContextAssemblyCtx['runtime'], {
  traceId: string;
  sourceMessageId: string;
  summary: MessageContent;
}>();

/**
 * 依次尝试每个识图候选（同 provider 优先 → 其它已配 Key 的 provider），直到某个成功
 * 读图；全部落空时（含"零候选"）落诊断日志。T7：从 inference.ts 抽出——候选循环 +
 * 逐候选失败分类是"识图预处理"自己的关注点，不是主 loop 编排该内联的细节。
 */
export async function runVisionPreflightCandidates(
  ctx: ContextAssemblyCtx,
  modelMessages: ModelMessage[],
  visionCandidates: ModelConfig[],
  userRequestText: string,
  runInference: RunEngineInference,
  sourceMessageId?: string,
): Promise<VisionPreflightRunResult> {
  const hadCandidates = visionCandidates.length > 0;
  const attempts: VisionPreflightAttempt[] = [];
  const lastUserIndex = modelMessages.findLastIndex(isUserRequest);
  const traceId = ctx.runtime.stats?.traceId;
  const cached = successfulPreflights.get(ctx.runtime);
  if (sourceMessageId && traceId && cached?.sourceMessageId === sourceMessageId && cached.traceId === traceId
    && contentHasImageParts(modelMessages[lastUserIndex]?.content ?? '')) {
    modelMessages = replaceImagesWithVisionSummary(modelMessages, lastUserIndex, cached.summary);
    return { modelMessages, succeeded: true, hadCandidates, attempts };
  }
  const locale = resolveVisionNoticeLocale(userRequestText, ctx.runtime.messages);
  const quotaExhausted = new Set<string>();
  for (const visionConfig of visionCandidates) {
    // 同一家的套餐额度是共用的：一个型号用完了，别的套餐型号也不用再试；免费型号不占额度，照试。
    if (quotaExhausted.has(visionConfig.provider)
      && resolveModelInfo(visionConfig.provider, visionConfig.model)?.costType !== 'free') continue;
    try {
      // 后面还有别的候选，等额度重置不如换下一个，所以这一步不许把整个 run 挂起。
      const preflightMessages = await runWithQuotaWaitSuspendEligibility(false, () => preflightImagesForMainModel(
        ctx, modelMessages, visionConfig, userRequestText, runInference,
      ));
      if (!preflightMessages) continue;
      logger.info(`[Fallback] 使用 ${visionConfig.provider}/${visionConfig.model} 预处理图片，继续使用主模型 ${ctx.runtime.modelConfig.model}`);
      // 用户可见的补注不掺内部模型 id，换过候选时写明谁用不了、换成了谁；按对话语言优先、无正文时随 UI 设置（日志行保留 id 供诊断）。
      await writeAgentRecoveryNotice(
        ctx,
        'vision_preflight_used',
        formatVisionPreflightNotice(locale, {
          failed: toNoticeItems(attempts),
          usedName: getModelDisplayLabel(visionConfig.model),
        }),
      );
      const content = preflightMessages[lastUserIndex]?.content;
      const summary = Array.isArray(content) ? content.at(-1) : undefined;
      if (sourceMessageId && traceId && summary) {
        successfulPreflights.set(ctx.runtime, { traceId, sourceMessageId, summary });
      }
      return { modelMessages: preflightMessages, succeeded: true, hadCandidates, attempts };
    } catch (error) {
      if (ctx.runtime.control.runAbortController?.signal.aborted) throw error;
      const attempt = classifyAndLogVisionPreflightFailure(visionConfig.provider, visionConfig.model, error);
      if (attempt.category === 'quota') quotaExhausted.add(visionConfig.provider);
      attempts.push(attempt);
    }
  }
  logVisionPreflightExhausted(hadCandidates, attempts);
  return { modelMessages, succeeded: false, hadCandidates, attempts };
}
