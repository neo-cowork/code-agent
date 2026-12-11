import React from 'react';
import type { RendererSurfaceSessionProjectionV1 } from '../../../utils/surfaceExecutionProjection';
import type { SurfaceExecutionTranslationsV1 } from '../../../i18n/surfaceExecution';
import { selectBrowserWaitForUserV1 } from '../../../utils/surfaceExecutionProjection';
import { Button } from '../../primitives';
import type { SurfaceExecutionControlHandlerV1 } from './types';
import {
  latestSurfaceEvent,
  localizedSurfaceEventSummary,
  safeSurfaceText,
  surfaceControlActions,
} from './surfaceExecutionPresentation';

interface SurfaceInterventionCardProps {
  session: RendererSurfaceSessionProjectionV1;
  copy: SurfaceExecutionTranslationsV1;
  onControl?: SurfaceExecutionControlHandlerV1;
  language?: 'zh' | 'en';
}

export function SurfaceHumanTakeoverCard({ session, copy, onControl }: SurfaceInterventionCardProps) {
  const [pending, setPending] = React.useState(false);
  const event = latestSurfaceEvent(session);
  const waitForUser = selectBrowserWaitForUserV1(session);
  const isComputerTakeover = session.session.surface === 'computer' && session.session.state === 'waiting_human';
  const genericControlSummary = event?.userSummary === 'Waiting for human control'
    || Boolean(event?.userSummary.startsWith('Surface control '));
  const detail = waitForUser
    ? safeSurfaceText(waitForUser.reason, copy.takeover.description, 180)
    : event?.phase === 'human' && !genericControlSummary
      ? safeSurfaceText(event.userSummary, copy.takeover.description, 180)
      : copy.takeover.description;
  const title = waitForUser
    ? (waitForUser.timedOut ? copy.takeover.stoppedTitle : copy.takeover.waitingTitle)
    : isComputerTakeover
      ? copy.takeover.waitingTitle
      : copy.takeover.title;
  // Same resume control the live-view bar sends: the chat card is enough to finish the handover.
  // Computer sessions have no browser live-view bar, so the chat card also offers Done directly.
  const canDone = Boolean((waitForUser || isComputerTakeover) && onControl && surfaceControlActions(session).includes('resume'));

  return (
    <section
      data-testid="surface-human-takeover-card"
      className="rounded-lg border border-badge-accent/20 bg-violet-400/[0.05] p-3"
    >
      <h4 className="text-[11px] font-medium text-badge-accent">{title}</h4>
      <p className="mt-1 text-[10px] leading-4 text-badge-accent/60">{detail}</p>
      {canDone && (
        <Button
          type="button"
          variant="primary"
          size="sm"
          data-testid="surface-human-takeover-done"
          disabled={pending}
          className="mt-2"
          onClick={() => {
            if (!onControl || pending) return;
            setPending(true);
            void Promise.resolve(onControl({
              version: 1,
              conversationId: session.scope.conversationId,
              surfaceSessionId: session.scope.surfaceSessionId,
              action: 'resume',
            })).catch(() => undefined).finally(() => setPending(false));
          }}
        >
          {copy.takeover.done}
        </Button>
      )}
    </section>
  );
}

export function SurfaceRecoveryCard({ session, copy, language }: SurfaceInterventionCardProps) {
  const event = latestSurfaceEvent(session);
  // 恢复事件的 host 系统句（如旧版投影的「不支持的动作」）与时间线同一套本地化；空/JSON 仍回落恢复说明。
  const detail = event?.phase === 'recover' && safeSurfaceText(event.userSummary, '', 180)
    ? localizedSurfaceEventSummary(event, copy, 180, language)
    : copy.recovery.description;

  return (
    <section
      data-testid="surface-recovery-card"
      className="rounded-lg border border-badge-warning/20 bg-amber-400/[0.05] p-3"
    >
      <h4 className="text-[11px] font-medium text-badge-warning">{copy.recovery.title}</h4>
      <p className="mt-1 text-[10px] leading-4 text-badge-warning/60">{detail}</p>
    </section>
  );
}
