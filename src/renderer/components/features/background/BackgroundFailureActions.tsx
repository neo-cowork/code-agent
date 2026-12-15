import type { TaskBlockedCategory } from '@shared/contract/planning';
import type { BackgroundSessionInfo } from '@shared/contract/sessionState';
import { useDelegationRetry } from '../../../hooks/useDelegationRetry';
import { useI18n } from '../../../hooks/useI18n';
import { useAppStore } from '../../../stores/appStore';
import { Button } from '../../primitives/Button';

interface Props {
  session: BackgroundSessionInfo;
  category: TaskBlockedCategory;
  /** 限流出自模型调用链；工具或外部服务的限流不引到模型设置 */
  modelRateLimit?: boolean;
  task: string;
  reason: string;
}

export function BackgroundFailureActions({ session, category, modelRateLimit, task, reason }: Props) {
  const { t } = useI18n();
  const copy = t.delegationFailedActions;
  const panel = t.backgroundPanel;
  const prefix = `background-retry-${session.sessionId}-${session.startedAt}-`;
  const retry = useDelegationRetry(session.sessionId, prefix, undefined, true);
  if (category === 'handback') {
    return (
      <div className="text-sm leading-5 text-zinc-300" data-testid="background-session-next-step">
        {panel.failureNextStepLine.replace('{step}', panel.failureNextStep.handback)}
      </div>
    );
  }

  const settings = category === 'model' || (category === 'rate_limit' && modelRateLimit);
  const send = (draft: string) => {
    void retry.send(draft.replace(/\{(task|reason)\}/g, (_, key) => key === 'task' ? task : reason));
  };
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-sm leading-5" data-testid="background-session-next-step">
      <Button variant="ghost" size="sm" disabled={retry.disabled}
        title={retry.showBusyHint ? copy.retryBusy : undefined} onClick={() => send(copy.retryDraft)}>
        {copy.retry}
      </Button>
      {settings ? (
        <Button variant="ghost" size="sm" onClick={() => useAppStore.getState().openSettingsTab('model')}>
          {panel.openSettings}
        </Button>
      ) : (
        <Button variant="ghost" size="sm" disabled={retry.disabled} onClick={() => send(panel.anotherWayDraft)}>
          {copy.tryAnotherWay}
        </Button>
      )}
    </div>
  );
}
