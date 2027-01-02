import { useEffect, useState } from 'react';
import type { Message } from '@shared/contract';
import type { BackgroundSessionInfo } from '@shared/contract/sessionState';
import { findConnectorIdForToolName } from '@shared/contract/workbenchTools';
import { mailAutomationDenialCode, readConnectorExitSentence } from '@shared/i18n/connectorReconnect';
import { SESSION_TASK_OUTCOME_NOT_DONE_MESSAGES } from '@shared/i18n/sessionTaskClosingCopy';
import { IPC_DOMAINS } from '@shared/ipc';
import { describeBackgroundFailure } from '@shared/taskReasonLanguage';
import { createLogger } from '../utils/logger';
import { localizeToolUserMessage } from '../utils/toolExecutionPresentation';
import { useI18n } from './useI18n';

const logger = createLogger('BackgroundFailureMessage');

// The closing sentence can omit the cause. Only inspect the matching delegation,
// never another turn's error or a later notification wake in this session.
interface Cause {
  message: string;
  toolName?: string;
  connector?: { mailDenial: ReturnType<typeof mailAutomationDenialCode> };
}

function delegatedCause(messages: Message[], startedAt: number): Cause | undefined {
  const end = messages.findLastIndex(m => m.timestamp >= startedAt && m.metadata?.backgroundTaskResult?.status === 'failed');
  const result = messages[end]?.metadata?.backgroundTaskResult;
  if (!result) return;
  const summary = describeBackgroundFailure(result.summary, 'en');
  if (summary.category === 'model' || summary.resourceName) return { message: result.summary };
  for (let i = end - 1; i >= 0; i--) {
    const input = messages[i].metadata?.relayedInput;
    if (messages[i].role !== 'user') continue;
    if (input?.source !== 'delegated-task' || input.taskId !== result.taskId) return;
    const turn = messages.slice(i + 1, end);
    const failed = turn.flatMap(m => m.toolResults ?? []).findLast(tool => !tool.success);
    if (!failed) return;
    const toolName = failed.toolCallId
      ? turn.flatMap(m => m.toolCalls ?? []).find(call => call.id === failed.toolCallId)?.name
      : undefined;
    // Separate tool rows retain model guidance even after chat history hydration.
    const sentence = failed.userMessage || readConnectorExitSentence(failed.error ?? '');
    if (sentence && toolName && findConnectorIdForToolName(toolName)) {
      return { message: sentence, toolName, connector: { mailDenial: mailAutomationDenialCode(toolName, failed.metadata?.code) } };
    }
    const message = failed.error || result.summary;
    if (toolName || describeBackgroundFailure(message, 'en').category !== 'unknown') return { message, toolName };
    return;
  }
}

export function useBackgroundFailureMessage({ sessionId, startedAt, status, completionMessage }: BackgroundSessionInfo) {
  const { t } = useI18n();
  const [cause, setCause] = useState<Cause>();
  const generic = status === 'failed' && Object.values(SESSION_TASK_OUTCOME_NOT_DONE_MESSAGES)
    .some(copy => copy.failed === completionMessage);
  useEffect(() => {
    if (!generic) return;
    let active = true;
    void window.domainAPI?.invoke<Message[] | null>(IPC_DOMAINS.SESSION, 'getMessages', { sessionId })
      .then(response => {
        if (active && response?.success && Array.isArray(response.data)) {
          setCause(delegatedCause(response.data, startedAt));
        }
      }).catch(() => logger.warn('Could not read the delegated task failure', { sessionId }));
    return () => { active = false; };
  }, [generic, sessionId, startedAt]);
  if (!generic || !cause) return { message: completionMessage, toolName: undefined };
  if (!cause.connector) return cause;
  const message = cause.connector.mailDenial
    ? t.toolStepHumanize.connectorFailureCodes[cause.connector.mailDenial].mail.folded
    : localizeToolUserMessage(cause.message, t);
  return { message, toolName: cause.toolName };
}
