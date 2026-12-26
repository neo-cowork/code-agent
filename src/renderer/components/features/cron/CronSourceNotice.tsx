import type { ReactNode } from 'react';
import type { TraceNode } from '@shared/contract/trace';
import { CRON_RUN_INCOMPLETE_HEADING } from '@shared/i18n/cronRunIncomplete';
import { sessionAutomationNoticeCopy } from '@shared/i18n/sessionAutomationNotice';
import { useI18n } from '../../../hooks/useI18n';
import { useReviewExecution } from './useReviewExecution';
import { useCronRecordedActions } from './useCronRecordedActions';

const prefix = 'automation:execution:';

// Older source-session receipts persisted a model reason between the heading
// and the result link. Never change the stored message or parse that reason.
export function CronSourceNotice({ node, children }: {
  node: TraceNode;
  children: (node: TraceNode) => ReactNode;
}) {
  const { language } = useI18n();
  const meta = node.metadata?.automation;
  const executionId = node.messageId?.startsWith(prefix) ? node.messageId.slice(prefix.length) : undefined;
  const locale = (['zh', 'en'] as const).find((key) =>
    node.content.startsWith(CRON_RUN_INCOMPLETE_HEADING[key] + meta?.title + '\n'));
  const run = locale && executionId && meta?.event === 'completed' && meta.sourceRefId && meta.resultSessionId
    ? { jobId: meta.sourceRefId, sessionId: meta.resultSessionId, executionId } : undefined;
  const { execution, loading } = useReviewExecution(run);
  const recorded = useCronRecordedActions(execution ?? undefined, execution?.status);
  if (loading || recorded.loading) return null;
  if (!locale || !recorded.disposition) return children(node);

  const link = sessionAutomationNoticeCopy[locale].separateConversation;
  const index = node.content.lastIndexOf('\n' + link);
  const tail = index < 0 ? '' : node.content.slice(index + link.length + 1);
  return children({
    ...node,
    content: [
      CRON_RUN_INCOMPLETE_HEADING[language] + meta?.title,
      recorded.disposition,
      sessionAutomationNoticeCopy[language].separateConversation + tail,
    ].join('\n'),
  });
}
