import type { VoiceWorkFailureMarker, VoiceWorkItem } from '../../../shared/contract/voice';
import type { ToolResult } from '../../../shared/contract/tool';
import { collectDeliverableFileArtifacts } from '../../tools/artifacts/collectDeliverableFileArtifacts';
import type { SystemEventMessageMetadata } from '../../../shared/contract/systemEventRegistry';
import { getSessionManager } from '../infra/sessionManager';
import { createLogger } from '../infra/logger';
import { describeWorkFailure } from './workFailureDescription';
import { toSpokenSummary } from './voiceNarration';
import { formatSessionTaskResultLine, formatSessionTaskResultStatusWord } from '../../../shared/constants/sessionCommandCenter';
import { resolveSessionTaskResultLocale } from '../commandCenter/sessionTaskResultLocale';
import { VOICE_CONCLUSION_LOOKBACK_MESSAGES } from '../../../shared/constants/voice';
import { normalizeBackgroundTaskReportText } from '../commandCenter/backgroundTaskReportCleanup';

const logger = createLogger('VoiceTaskResultProjector');

export type VoiceTaskTerminalStatus = 'done' | 'unverified' | 'failed' | 'cancelled';

function projectedStatus(status: VoiceTaskTerminalStatus) {
  switch (status) {
    case 'done': return 'completed' as const;
    case 'unverified': return 'unverified' as const;
    case 'failed': return 'failed' as const;
    case 'cancelled': return 'cancelled' as const;
  }
}

async function readRunConclusion(neoSessionId: string): Promise<string> {
  const session = await getSessionManager().getSession(neoSessionId, VOICE_CONCLUSION_LOOKBACK_MESSAGES);
  const messages = session?.messages ?? [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role === 'assistant' && message.content?.trim()) return message.content;
  }
  return '';
}

async function resolveSummary(
  neoSessionId: string,
  item: VoiceWorkItem,
  status: VoiceTaskTerminalStatus,
  failure?: VoiceWorkFailureMarker,
  conclusion?: string,
): Promise<string> {
  if (status === 'failed') return describeWorkFailure(item.detail, failure).screen;
  if (status === 'cancelled') return toSpokenSummary(item.detail ?? '') || '任务已取消。';
  const projectedConclusion = toSpokenSummary(conclusion ?? await readRunConclusion(neoSessionId));
  if (projectedConclusion) return projectedConclusion;
  return status === 'done' ? '任务已完成。' : '任务已结束，但结果尚未核验。';
}

/**
 * 把任务终态投影成一条自包含的会话记录。系统消息正文供模型读，结构化 metadata
 * 供 UI / 指代消解稳定消费；两者都只写一次，不靠后续 turn 从人话反解任务身份。
 */
export async function projectVoiceTaskTerminalResult(
  neoSessionId: string,
  item: VoiceWorkItem,
  status: VoiceTaskTerminalStatus,
  failure?: VoiceWorkFailureMarker,
  conclusion?: string,
  toolResults?: readonly ToolResult[],
): Promise<void> {
  try {
    const session = await getSessionManager().getSession(neoSessionId, Number.MAX_SAFE_INTEGER);
    const rawSummary = await resolveSummary(neoSessionId, item, status, failure, conclusion);
    const summary = normalizeBackgroundTaskReportText(rawSummary, session?.workingDirectory) ?? rawSummary;
    const resultStatus = projectedStatus(status);
    const locale = resolveSessionTaskResultLocale();
    const artifacts = collectDeliverableFileArtifacts(toolResults);
    const messageId = `voice-task-result-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const dispatchMessage = session?.messages.find((message) => (
      message.metadata?.voiceDispatch?.workItemId === item.id
    ));
    // summary 会按口播上限截断；把全文那条的 id 一起交出去，聊天才不会拿截断版顶替它。
    const conclusionMessage = status === 'done' || status === 'unverified'
      ? session?.messages.findLast((message) => (
          message.role === 'assistant'
          && Boolean(message.content?.trim())
          && (conclusion === undefined || message.content === conclusion)
        ))
      : undefined;
    if (!dispatchMessage) {
      logger.warn('voice work settlement projection target missing', {
        sessionId: neoSessionId,
        workItemId: item.id,
        messageId,
        reason: 'voice_dispatch_not_found',
      });
    }
    await getSessionManager().addMessageToSession(neoSessionId, {
      id: messageId,
      role: 'system',
      content: formatSessionTaskResultLine[locale](item.title, formatSessionTaskResultStatusWord(resultStatus, locale), summary),
      timestamp: Date.now(),
      metadata: {
        source: 'voice',
        backgroundTaskResult: {
          source: 'agent-result',
          taskId: item.id,
          shortName: item.shortName ?? item.title,
          status: resultStatus,
          summary,
          ...(conclusionMessage ? { conclusionMessageId: conclusionMessage.id } : {}),
          ...(artifacts.length ? { artifacts } : {}),
        },
        voiceWorkSettled: { workItemId: item.id, title: item.title, outcome: status },
      } satisfies SystemEventMessageMetadata,
    });
  } catch (error) {
    logger.warn('failed to project voice task terminal result', {
      taskId: item.id,
      message: error instanceof Error ? error.message : 'unknown',
    });
  }
}
