import { isUserRequest } from './userRequest';
import { INFERENCE_TIMEOUTS } from '../../shared/constants';
import { createLogger } from '../services/infra/logger';
import {
  ARTIFACT_FIRST_BYTE_TIMEOUT_MS,
  ARTIFACT_INACTIVITY_TIMEOUT_MS,
  ARTIFACT_PROVIDER_TIMEOUT_MS,
  ARTIFACT_REPAIR_RECOVERY_FIRST_BYTE_TIMEOUT_MS,
  ARTIFACT_REPAIR_RECOVERY_INACTIVITY_TIMEOUT_MS,
  ARTIFACT_REPAIR_RECOVERY_TIMEOUT_MS,
  ARTIFACT_REPAIR_TARGETED_WRITE_FIRST_BYTE_TIMEOUT_MS,
  ARTIFACT_REPAIR_TARGETED_WRITE_INACTIVITY_TIMEOUT_MS,
  ARTIFACT_REPAIR_TARGETED_WRITE_TIMEOUT_MS,
  ARTIFACT_REPAIR_WRITE_FIRST_BYTE_TIMEOUT_MS,
  ARTIFACT_REPAIR_WRITE_INACTIVITY_TIMEOUT_MS,
  ARTIFACT_REPAIR_WRITE_TIMEOUT_MS,
} from './modelRouterTimeouts';
import {
  hasArtifactRepairContextMarker,
  hasArtifactRepairToolBlockedMarker,
  hasArtifactValidationFailureMarker,
  hasExplicitArtifactRepairIntent,
  isArtifactLikeRequest,
  shouldPreferNonStreamingArtifactFileTurn,
  shouldPreferNonStreamingArtifactTurn,
} from './modelRouterPolicy';
import { needsArtifactTaskBrief } from '../prompts/artifactGeneration';
import type { ModelConfig } from '../../shared/contract';
import type { InferenceOptions, ModelMessage, StreamCallback } from './types';

const logger = createLogger('ModelRouter');

export function normalizeInferenceOptions(
  messages: ModelMessage[],
  onStream?: StreamCallback,
  options?: InferenceOptions,
): InferenceOptions | undefined {
  if (options?.artifactRepairActive === true && options?.forceNonStreaming !== true) {
    const writePriority = options?.artifactRepairWritePriority === true;
    const fullRewritePriority = options?.artifactRepairFullRewritePriority === true;
    logger.info(fullRewritePriority
      ? '[ModelRouter] Runtime artifact repair full-rewrite guard active; preferring non-streaming inference with artifact timeout'
      : writePriority
        ? '[ModelRouter] Runtime artifact repair write-priority guard active; preferring non-streaming inference with targeted write timeout'
        : '[ModelRouter] Runtime artifact repair guard active; preferring non-streaming inference with shorter timeout');
    return {
      ...options,
      forceNonStreaming: true,
      disableProviderTransientRetry: true,
      // Artifact generation/repair = long content, short reasoning. Default
      // thinking-mode models to 'low' reasoning_effort so they don't burn
      // the output budget on internal deliberation.
      reasoningEffort: options?.reasoningEffort ?? 'low',
      requestTimeoutMs: options?.requestTimeoutMs ?? (
        fullRewritePriority
          ? ARTIFACT_REPAIR_WRITE_TIMEOUT_MS
          : writePriority
            ? ARTIFACT_REPAIR_TARGETED_WRITE_TIMEOUT_MS
            : ARTIFACT_REPAIR_RECOVERY_TIMEOUT_MS
      ),
      firstByteTimeoutMs: options?.firstByteTimeoutMs ?? (
        fullRewritePriority
          ? ARTIFACT_REPAIR_WRITE_FIRST_BYTE_TIMEOUT_MS
          : writePriority
            ? ARTIFACT_REPAIR_TARGETED_WRITE_FIRST_BYTE_TIMEOUT_MS
            : ARTIFACT_REPAIR_RECOVERY_FIRST_BYTE_TIMEOUT_MS
      ),
      inactivityTimeoutMs: options?.inactivityTimeoutMs ?? (
        fullRewritePriority
          ? ARTIFACT_REPAIR_WRITE_INACTIVITY_TIMEOUT_MS
          : writePriority
            ? ARTIFACT_REPAIR_TARGETED_WRITE_INACTIVITY_TIMEOUT_MS
            : ARTIFACT_REPAIR_RECOVERY_INACTIVITY_TIMEOUT_MS
      ),
    };
  }

  if (hasArtifactRepairToolBlockedMarker(messages)) {
    logger.info('[ModelRouter] Artifact repair blocked-tool recovery detected; using shorter streaming timeout');
    return {
      ...options,
      disableProviderTransientRetry: true,
      reasoningEffort: options?.reasoningEffort ?? 'low',
      requestTimeoutMs: options?.requestTimeoutMs ?? ARTIFACT_REPAIR_RECOVERY_TIMEOUT_MS,
      firstByteTimeoutMs: options?.firstByteTimeoutMs ?? ARTIFACT_REPAIR_RECOVERY_FIRST_BYTE_TIMEOUT_MS,
      inactivityTimeoutMs: options?.inactivityTimeoutMs ?? ARTIFACT_REPAIR_RECOVERY_INACTIVITY_TIMEOUT_MS,
    };
  }

  if (hasArtifactValidationFailureMarker(messages)) {
    logger.info('[ModelRouter] Artifact validation repair turn detected; preferring non-streaming inference with shorter timeout');
    return {
      ...options,
      forceNonStreaming: true,
      disableProviderTransientRetry: true,
      reasoningEffort: options?.reasoningEffort ?? 'low',
      requestTimeoutMs: options?.requestTimeoutMs ?? ARTIFACT_REPAIR_RECOVERY_TIMEOUT_MS,
      firstByteTimeoutMs: options?.firstByteTimeoutMs ?? ARTIFACT_REPAIR_RECOVERY_FIRST_BYTE_TIMEOUT_MS,
      inactivityTimeoutMs: options?.inactivityTimeoutMs ?? ARTIFACT_REPAIR_RECOVERY_INACTIVITY_TIMEOUT_MS,
    };
  }

  if (hasExplicitArtifactRepairIntent(messages)) {
    logger.info('[ModelRouter] Explicit artifact repair turn detected; preferring non-streaming inference with shorter timeout');
    return {
      ...options,
      forceNonStreaming: true,
      disableProviderTransientRetry: true,
      reasoningEffort: options?.reasoningEffort ?? 'low',
      requestTimeoutMs: options?.requestTimeoutMs ?? ARTIFACT_REPAIR_RECOVERY_TIMEOUT_MS,
      firstByteTimeoutMs: options?.firstByteTimeoutMs ?? ARTIFACT_REPAIR_RECOVERY_FIRST_BYTE_TIMEOUT_MS,
      inactivityTimeoutMs: options?.inactivityTimeoutMs ?? ARTIFACT_REPAIR_RECOVERY_INACTIVITY_TIMEOUT_MS,
    };
  }

  if (shouldPreferNonStreamingArtifactFileTurn(messages, onStream, options)) {
    // v2 streaming-first: 保持 SSE chunk 不断流，避开上游网关对长 non-streaming 响应的 ~168s 硬超时（实测 Xiaomi sgp）。
    // tool-arg 解析失败时由 _callProviderWithArtifactFallback 接住，自动退到 forceNonStreaming 重试一次。
    logger.info('[ModelRouter] Artifact file-generation turn detected; v2 streaming-first (non-streaming fallback on tool-arg parse error)');
    return {
      ...options,
      disableProviderTransientRetry: true,
      reasoningEffort: options?.reasoningEffort ?? 'low',
      requestTimeoutMs: options?.requestTimeoutMs ?? ARTIFACT_PROVIDER_TIMEOUT_MS,
      firstByteTimeoutMs: options?.firstByteTimeoutMs ?? ARTIFACT_FIRST_BYTE_TIMEOUT_MS,
      inactivityTimeoutMs: options?.inactivityTimeoutMs ?? ARTIFACT_INACTIVITY_TIMEOUT_MS,
    };
  }

  const shouldDisableProviderRetry =
    Boolean(onStream) &&
    options?.forceNonStreaming !== true &&
    isArtifactLikeRequest(messages);

  if (!shouldPreferNonStreamingArtifactTurn(messages, onStream, options)) {
    return shouldDisableProviderRetry
      ? {
          ...options,
          disableProviderTransientRetry: true,
          reasoningEffort: options?.reasoningEffort ?? 'low',
          requestTimeoutMs: options?.requestTimeoutMs ?? ARTIFACT_PROVIDER_TIMEOUT_MS,
          firstByteTimeoutMs: options?.firstByteTimeoutMs ?? ARTIFACT_FIRST_BYTE_TIMEOUT_MS,
          inactivityTimeoutMs: options?.inactivityTimeoutMs ?? ARTIFACT_INACTIVITY_TIMEOUT_MS,
        }
      : options;
  }

  // v2 streaming-first（同 file-generation turn）：保持 SSE 流不断，避开网关 ~168s 硬超时。
  logger.info('[ModelRouter] Artifact follow-up turn detected; v2 streaming-first (non-streaming fallback on tool-arg parse error)');
  return {
    ...options,
    disableProviderTransientRetry: true,
    reasoningEffort: options?.reasoningEffort ?? 'low',
    requestTimeoutMs: options?.requestTimeoutMs ?? ARTIFACT_PROVIDER_TIMEOUT_MS,
    firstByteTimeoutMs: options?.firstByteTimeoutMs ?? ARTIFACT_FIRST_BYTE_TIMEOUT_MS,
    inactivityTimeoutMs: options?.inactivityTimeoutMs ?? ARTIFACT_INACTIVITY_TIMEOUT_MS,
  };
}

function isCurrentTurnArtifactLike(messages: ModelMessage[]): boolean {
  if (hasArtifactRepairContextMarker(messages)) return true;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (!isUserRequest(message)) continue;
    const text = typeof message.content === 'string'
      ? message.content
      : Array.isArray(message.content)
        ? message.content
            .filter((block): block is { type: 'text'; text: string } =>
              Boolean(block && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string'))
            .map((block) => block.text)
            .join('\n')
        : '';
    return needsArtifactTaskBrief(text);
  }
  return false;
}

/**
 * AI SDK 流式路径的长内容/产物请求选项归一化。
 * 保留调用方显式传入的超时、重试预算与用户在 config 里选定的思考开关/强度，
 * 仅在当前用户轮属于产物生成且未显式配置思考强度时补长流式超时与默认 low reasoningEffort。
 */
export function resolveAiSdkArtifactInferenceOptions(
  messages: ModelMessage[],
  onStream?: StreamCallback,
  options?: InferenceOptions,
  config?: Pick<ModelConfig, 'reasoningEffort' | 'thinkingEnabled'>,
): InferenceOptions | undefined {
  if (!onStream || options?.forceNonStreaming === true || !isCurrentTurnArtifactLike(messages)) {
    return options;
  }
  const preserveConfiguredThinking = config?.reasoningEffort !== undefined || config?.thinkingEnabled === false;
  return {
    ...options,
    ...(!preserveConfiguredThinking && options?.reasoningEffort === undefined ? { reasoningEffort: 'low' as const } : {}),
    firstByteTimeoutMs: options?.firstByteTimeoutMs ?? INFERENCE_TIMEOUTS.ARTIFACT_STREAM_FIRST_BYTE_MS,
    inactivityTimeoutMs: options?.inactivityTimeoutMs ?? INFERENCE_TIMEOUTS.ARTIFACT_STREAM_INACTIVITY_MS,
  };
}
