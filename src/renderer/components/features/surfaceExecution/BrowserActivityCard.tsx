import React, { useEffect, useState } from 'react';
import { Globe, Maximize2, Minimize2 } from 'lucide-react';
import { BROWSER_STAGE_VIEWPORT } from '@shared/constants';
import { classifyBrowserComputerManualTakeover } from '@shared/utils/browserComputerRedaction';
import { IPC_DOMAINS } from '@shared/ipc';
import { useSurfaceLiveFrames } from '../../../hooks/useSurfaceLiveFrames';
import type { SurfaceExecutionTranslationsV1 } from '../../../i18n/surfaceExecution';
import ipcService from '../../../services/ipcService';
import { useAppStore } from '../../../stores/appStore';
import { useBackgroundTaskStore } from '../../../stores/backgroundTaskStore';
import { useSessionStore } from '../../../stores/sessionStore';
import { selectActiveBrowserSurfaceSessionV1, useSurfaceExecutionStore } from '../../../stores/surfaceExecutionStore';
import { surfaceExecutionScopeKeyV1, type RendererSurfaceSessionProjectionV1 } from '../../../utils/surfaceExecutionProjection';
import { browserComputerActionLabel } from '../../../utils/browserComputerActionPreview';
import { SurfaceEvidenceList } from './SurfaceEvidenceList';
import { SurfaceControls } from './SurfaceControls';
import { SurfaceHumanTakeoverCard } from './SurfaceInterventionCards';
import { SurfaceResourceSections } from './SurfaceResourceSections';
import { SurfaceSemanticTimeline } from './SurfaceSemanticTimeline';
import { endedBrowserLabel, latestSurfaceEvent, localizedSurfaceEventSummary, safeSurfaceText, surfaceNeedsTakeover,
  surfaceProviderKind, surfaceTargetDomain } from './surfaceExecutionPresentation';
import type { SurfaceExecutionControlHandlerV1 } from './types';

type Projection = RendererSurfaceSessionProjectionV1;
type Copy = SurfaceExecutionTranslationsV1;

function relayRequest(scope: Pick<Projection['scope'], 'conversationId' | 'surfaceSessionId'>, action: 'focusRelayTab' | 'previewRelayTab') {
  return ipcService.invokeDomain<{ focused?: boolean; tabRef?: string; documentRevision?: string; dataUrl?: string }>(
    IPC_DOMAINS.SURFACE_EXECUTION, action,
    { version: 1, conversationId: scope.conversationId, surfaceSessionId: scope.surfaceSessionId },
  );
}

function PagePreview({ session, relay, tabRef, copy }: {
  session: Projection; relay: boolean; tabRef: string; copy: Copy;
}) {
  const { conversationId, surfaceSessionId } = session.scope;
  const step = latestSurfaceEvent(session);
  const revision = session.session.activeTarget?.kind === 'browser' ? session.session.activeTarget.documentRevision : undefined;
  const { frame } = useSurfaceLiveFrames({
    conversationId, surfaceSessionId, tabRef, ephemeral: true, inline: true,
    captureRevision: session.session.activeTarget?.kind === 'browser' ? session.session.activeTarget.captureRevision : undefined,
    documentRevision: revision,
    visible: !relay, sessionRunning: true,
  });
  const [snapshot, setSnapshot] = useState<{ dataUrl: string; capturedAtMs: number }>();
  const [expiredAt, setExpiredAt] = useState(0);
  useEffect(() => {
    if (!relay) return;
    let cancelled = false;
    const capturedAtMs = Date.now();
    void relayRequest({ conversationId, surfaceSessionId }, 'previewRelayTab').then(result => {
      if (!cancelled && result.tabRef === tabRef && result.documentRevision === revision && result.dataUrl?.startsWith('data:image/jpeg;base64,')) {
        setSnapshot({ dataUrl: result.dataUrl, capturedAtMs });
      }
    }).catch(() => { if (!cancelled) setSnapshot(undefined); });
    return () => { cancelled = true; };
  }, [conversationId, relay, revision, step?.eventId, step?.status, surfaceSessionId, tabRef]);
  const image = relay ? snapshot : frame;
  const timestamp = image?.capturedAtMs;
  useEffect(() => {
    if (!timestamp) return;
    const remaining = timestamp + BROWSER_STAGE_VIEWPORT.PREVIEW_MAX_AGE_MS - Date.now();
    const timer = setTimeout(() => setExpiredAt(timestamp), Math.max(0, remaining));
    return () => clearTimeout(timer);
  }, [timestamp]);
  const stale = timestamp && (timestamp <= expiredAt || timestamp < (step?.startedAt ?? session.session.startedAt)
    || Date.now() - timestamp >= BROWSER_STAGE_VIEWPORT.PREVIEW_MAX_AGE_MS);
  return image && !stale
    ? <img className="mx-auto max-h-52 w-full object-contain" src={image.dataUrl} alt={copy.activity.preview} />
    : <p className="p-4 text-center text-xs text-zinc-400">{stale ? copy.activity.expired : copy.activity.empty}</p>;
}

export function BrowserActivityCard({ session, goal, onControl, copy, language }: {
  session: Projection; goal: string; onControl?: SurfaceExecutionControlHandlerV1; copy: Copy; language: 'zh' | 'en';
}) {
  const { state, activeTarget } = session.session;
  const { conversationId } = session.scope;
  const key = surfaceExecutionScopeKeyV1(session.scope);
  const current = useSessionStore(store => store.currentSessionId);
  const selected = useSurfaceExecutionStore(store => selectActiveBrowserSurfaceSessionV1(
    store.sessionsByScope, current, { selectedScope: store.selectedBrowserScope, managedOnly: true },
  ));
  const task = useBackgroundTaskStore(store => store.tasks.find(item => item.id === session.session.runId));
  const rail = useAppStore(store => store.activeWorkbenchTab === 'browser' && !store.workbenchCollapsed);
  const [focusFailed, setFocusFailed] = useState(false);
  const text = copy.activity;
  const provider = surfaceProviderKind(session);
  const relay = provider === 'relay';
  const managed = provider === 'managed';
  const environment = relay ? text.chrome : managed ? text.managed : copy.provider[provider];
  const target = activeTarget?.kind === 'browser' ? activeTarget : null;
  const selectedHere = selected && surfaceExecutionScopeKeyV1(selected.scope) === key;
  const ended = state === 'completed' || state === 'failed';
  const expanded = rail && selectedHere && !ended;
  const human = surfaceNeedsTakeover(session);
  const context = [target?.title, target?.origin, latestSurfaceEvent(session)?.userSummary].join(' ');
  const challenge = classifyBrowserComputerManualTakeover(context)
    || /login|sign[ -]?in|one.time.code|qr.?code|扫码|二维码/i.test(context);
  const sensitive = human || challenge;
  // Releasing a session successfully says nothing about the last page operation.
  const lastOperation = session.events.findLast(item => item.operation && item.phase !== 'cleanup'
    && item.phase !== 'human' && !['close', 'set_viewport', 'end_session'].includes(item.operation.action)
    && (item.status === 'failed' || item.status === 'succeeded'));
  const failed = state === 'failed' || (ended && lastOperation?.status === 'failed');
  const event = failed ? session.events.findLast(item => item.status === 'failed') ?? latestSurfaceEvent(session)
    : ended ? lastOperation ?? latestSurfaceEvent(session) : latestSurfaceEvent(session);
  const observedAction = event?.userSummary.match(/^Observed managed browser after ([a-z_]+)$/)?.[1];
  const summary = localizedSurfaceEventSummary(event, copy, 120, language);
  const action = event?.operation?.action === 'navigate' && event.status === 'failed'
    ? text.navigationFailed
    : observedAction && observedAction !== 'organic'
    ? browserComputerActionLabel('browser', observedAction, language)
    : summary === copy.fallback.stage ? copy.stock.observedTab : summary;
  const site = surfaceTargetDomain(activeTarget);
  const title = safeSurfaceText(goal.replace(/https?:\/\/[^\s，。]+/g, url => {
    try { return new URL(url).hostname; } catch { return ''; }
  }).replace(/[*#`]/g, ''), text.goal, 90);
  const open = async () => {
    if (useSessionStore.getState().currentSessionId !== conversationId) return;
    if (relay) {
      try { setFocusFailed(!(await relayRequest(session.scope, 'focusRelayTab')).focused); }
      catch { setFocusFailed(true); }
    } else if (managed) {
      useSurfaceExecutionStore.setState({ selectedBrowserScope: key });
      useAppStore.getState().openWorkbenchTab('browser', { source: 'user' });
    }
  };
  const control: SurfaceExecutionControlHandlerV1 | undefined = onControl && (async intent => {
    await onControl(intent);
    if (intent.action === 'takeover') await open();
  });
  const header = <>
    <Globe aria-hidden className="h-4 w-4 shrink-0 text-sky-700 dark:text-sky-400" />
    <span className="min-w-0 truncate">{[environment, site].filter(Boolean).join(' · ')}</span>
    <span className="shrink-0 font-medium">{failed ? copy.state.failed : ended ? endedBrowserLabel(task, copy) : copy.state[state]}</span>
  </>;
  const history = <>
    {failed && !sensitive && session.evidence.length > 0 && (
      <SurfaceEvidenceList evidence={session.evidence} scope={session.scope} copy={copy} language={language} />
    )}
    <SurfaceSemanticTimeline events={session.events} copy={copy} language={language} />
    <SurfaceResourceSections session={session} copy={copy} />
  </>;
  if (ended) return (
    <details data-testid="browser-activity-ended" className="rounded-xl border border-zinc-700 text-xs text-zinc-300">
      <summary className="cursor-pointer p-3"><span className="inline-flex max-w-[92%] items-center gap-2 align-middle">
        {header}<span className="min-w-0 flex-1 truncate">{failed ? action : title}</span>
      </span></summary>
      <p className="px-4">{title} · {action}</p>
      <h4 className="px-4 pt-3 font-medium">{text.history}</h4>
      {history}
      {session.availableControls.includes('continue') && <SurfaceControls session={session} copy={copy} onControl={control} />}
    </details>
  );
  if (expanded) return (
    <button type="button" data-testid="browser-activity-folded" onClick={() => useAppStore.getState().setWorkbenchCollapsed(true)}
      className="flex w-full items-center gap-2 whitespace-nowrap rounded-lg border border-zinc-700 px-3 py-2 text-xs text-zinc-300">
      {header}<span className="truncate">{action}</span><Minimize2 className="ml-auto h-3 w-3" />{text.collapse}
    </button>
  );
  return (
    <article data-testid="browser-activity" className="overflow-hidden rounded-xl border border-zinc-700 bg-zinc-900/60 text-xs text-zinc-300">
      <div className="flex items-center gap-2 px-4 pt-3">
        {header}
        {(relay || managed) && <button type="button" onClick={() => void open()}
          className="ml-auto flex shrink-0 items-center gap-1 rounded-md px-2 py-1 hover:bg-zinc-700">
          <Maximize2 className="h-3 w-3" />{relay ? text.focus : state === 'waiting_permission' ? text.review : text.expand}
        </button>}
      </div>
      <div className="space-y-1 px-4 py-2">
        <h3 className="truncate font-medium text-zinc-100">{title}</h3>
        <p aria-live="polite">{action}</p>
        {challenge && <p role="status">{text.challenge}</p>}
        {human && <SurfaceHumanTakeoverCard session={session} copy={copy} onControl={control} />}
        {state === 'waiting_permission' && <p className="text-amber-800 dark:text-amber-300">{text.approval}</p>}
        {focusFailed && <p role="status">{text.focusFailed}</p>}
      </div>
      <div className="mx-4 mb-1 overflow-hidden rounded-lg bg-zinc-800/60">
        {sensitive ? <p className="p-3">{text.private}</p>
          : target && site && current === conversationId && session.source === 'live' && state === 'running'
            && (relay || (managed && selectedHere)) ? (
              <PagePreview key={target.tabRef + (target.captureRevision ?? target.documentRevision)} session={session} relay={relay} tabRef={target.tabRef} copy={copy} />
            ) : <p className="p-3">{selected && !selectedHere ? text.other : text.empty}</p>}
      </div>
      <SurfaceControls session={session} copy={copy} onControl={control} compact />
    </article>
  );
}
