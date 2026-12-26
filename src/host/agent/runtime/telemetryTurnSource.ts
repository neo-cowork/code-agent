import type { MessageMetadata } from '../../../shared/contract';
import type { TelemetryTurnSource } from '../../../shared/contract/telemetry';
import type { AgentRunOptions } from '../../research/types';
import { isDelegatedTaskPrompt } from '../../services/commandCenter/delegationGuidance';
import { isBackgroundWakeMessage } from './backgroundWakeMessage';
import type { RuntimeContext } from './runtimeContext';

/**
 * 统一解析本轮写入 telemetry_turns.turn_source 的来源标记：
 * 真实用户轮记 'user'，后台/委派/唤醒/元轮一律带明确非用户来源，绝不留 NULL 混同。
 */
export function withOrchestratorTelemetryTurnSource<T extends AgentRunOptions | undefined>(
  options: T,
  content: string,
  messageMetadata: MessageMetadata | undefined,
  backgroundTaskId: string | undefined,
): AgentRunOptions {
  const telemetryTurnSource: TelemetryTurnSource = options?.telemetryTurnSource
    ?? (messageMetadata?.relayedInput?.source === 'background-wake' || isBackgroundWakeMessage({ content, metadata: messageMetadata })
      ? 'wake'
      : messageMetadata?.relayedInput?.source === 'delegated-task' || isDelegatedTaskPrompt(content)
        ? 'delegated_task'
        : backgroundTaskId
          ? 'background_task'
          : messageMetadata?.automation || options?.inputHistoryVisibility === 'meta'
            ? 'wake'
            : options?.runRegistration === 'auxiliary'
              || options?.historyVisibility === 'meta'
              || Boolean(messageMetadata?.relayedInput || messageMetadata?.memberInput || messageMetadata?.runtimeSteer)
              ? 'meta'
              : 'user');
  return { ...(options ?? { mode: 'normal' as const }), telemetryTurnSource };
}

export function resolveRuntimeTelemetryTurnSource(
  ctx: Pick<RuntimeContext, 'delegationOrigin' | 'telemetryTurnSource' | 'auxiliaryRun' | 'historyVisibility'>,
  userMessage: string,
): TelemetryTurnSource {
  if (ctx.delegationOrigin) return 'delegation';
  if (ctx.telemetryTurnSource) return ctx.telemetryTurnSource;
  if (isBackgroundWakeMessage({ content: userMessage })) return 'wake';
  if (isDelegatedTaskPrompt(userMessage)) return 'delegated_task';
  if (ctx.auxiliaryRun) return 'background_task';
  if (ctx.historyVisibility === 'meta' || !userMessage.trim()) return 'meta';
  return 'user';
}
