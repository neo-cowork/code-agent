import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  SurfaceEvidenceCardV1,
  SurfaceLiveFrameV1,
  SurfaceSessionStateV1,
} from '@shared/contract/surfaceExecution';
import { isSurfaceLiveFrameV1 } from '@shared/contract/surfaceExecution';
import { IPC_CHANNELS } from '@shared/ipc';
import { getSurfaceExecutionTranslations } from '../i18n/surfaceExecution';
import ipcService from '../services/ipcService';
import {
  invokeNativeCommandAction,
  isNativeCommandRuntimeAvailable,
  type NativePipControlAction,
  type NativePipControlsPayload,
  type NativePipLabelsPayload,
} from '../services/nativeCommandFacade';
import { executeSurfaceExecutionControl } from '../services/surfaceExecutionController';
import {
  getSurfaceExecutionFrame,
  startSurfaceLiveStream,
  stopSurfaceLiveStream,
} from '../services/surfaceExecutionClient';
import { listenTauriEvent } from '../services/tauriPluginFacade';
import { useAppStore } from '../stores/appStore';
import { useSessionStore } from '../stores/sessionStore';
import {
  selectSurfaceExecutionRunSessionV1,
  useSurfaceExecutionStore,
  type SurfaceFrameViewStateV1,
} from '../stores/surfaceExecutionStore';
import {
  surfaceExecutionScopeKeyV1,
  type RendererSurfaceSessionProjectionV1,
  type SurfaceExecutionScopeV1,
} from '../utils/surfaceExecutionProjection';

const DATA_IMAGE_REF = /^data:image\/(?:png|jpe?g|webp|gif);base64,/i;
const LOCAL_FILE_REF = /^(?:\/|[a-z]:[\\/])/i;
const OPAQUE_FRAME_REF = /^surface-frame:\/\/[a-zA-Z0-9._:-]+$/;
const UNSAFE_REF = /(?:surface-secret-canary|\[redacted(?:-binary|-path)?\])/i;
const PIP_CONTROL_ACTIONS = new Set<NativePipControlAction>([
  'pause', 'resume', 'takeover', 'stop',
]);
const PIP_UI_ACTIONS = new Set(['hide_pip', 'toggle_zoom', 'focus_app'] as const);
type PipUiAction = 'hide_pip' | 'toggle_zoom' | 'focus_app';

interface CuaPipStateEventV1 {
  version: 1;
  kind: 'cua-pip-state';
  conversationId: string;
  surfaceSessionId: string;
  runId: string;
  agentId: string;
  surface: 'computer';
  state: SurfaceSessionStateV1;
  pid?: number;
  windowId?: number;
  appName?: string;
  bundleId?: string;
  stepSummary?: string;
  startedAt: number;
  updatedAt: number;
}

export interface SurfaceExecutionPipFrameV1 {
  scope: SurfaceExecutionScopeV1;
  scopeKey: string;
  surface: 'browser' | 'computer';
  assetRef?: string;
  updatedAt: number;
  evidenceId?: string;
  state: RendererSurfaceSessionProjectionV1['session']['state'];
  availableControls: NativePipControlAction[];
  appName?: string;
  stepSummary?: string;
  targetPid?: number;
  windowId?: number;
  startedAt?: number;
}

interface SurfaceExecutionPipControlEventV1 {
  version: 1;
  scope: SurfaceExecutionScopeV1;
  action: NativePipControlAction;
}

interface SurfaceExecutionPipUiEventV1 {
  version: 1;
  scope: SurfaceExecutionScopeV1;
  action: PipUiAction;
}

export interface SurfaceExecutionPipSelectionInputV1 {
  currentConversationId: string | null;
  sessionsByScope: Record<string, RendererSurfaceSessionProjectionV1>;
  frameByScope: Record<string, SurfaceFrameViewStateV1>;
}

interface SurfaceExecutionPipRequestTokenV1 {
  generation: number;
  requestKey: string;
}

export interface SurfaceExecutionPipRequestFenceV1 {
  issue: (requestKey: string) => SurfaceExecutionPipRequestTokenV1;
  clear: () => void;
  isCurrent: (token: SurfaceExecutionPipRequestTokenV1) => boolean;
}

function isSafeEvidence(evidence: SurfaceEvidenceCardV1): boolean {
  return evidence.kind === 'screenshot'
    && evidence.inspection.captureState === 'captured'
    && evidence.redactionStatus === 'clean'
    && isReadableSurfacePipAssetRef(evidence.assetRef);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isPipControlAction(value: unknown): value is NativePipControlAction {
  return typeof value === 'string' && PIP_CONTROL_ACTIONS.has(value as NativePipControlAction);
}

function isPipUiAction(value: unknown): value is PipUiAction {
  return typeof value === 'string' && PIP_UI_ACTIONS.has(value as PipUiAction);
}

function isCuaPipStateEventV1(value: unknown): value is CuaPipStateEventV1 {
  if (!isRecord(value)) return false;
  return value.version === 1
    && value.kind === 'cua-pip-state'
    && value.surface === 'computer'
    && typeof value.conversationId === 'string' && value.conversationId.trim().length > 0
    && typeof value.surfaceSessionId === 'string' && value.surfaceSessionId.trim().length > 0
    && typeof value.runId === 'string' && value.runId.trim().length > 0
    && typeof value.agentId === 'string' && value.agentId.trim().length > 0
    && typeof value.state === 'string'
    && Number.isFinite(value.startedAt)
    && Number.isFinite(value.updatedAt);
}

function parseWindowId(windowRef: string | undefined): number | undefined {
  if (!windowRef) return undefined;
  const match = /(\d+)$/.exec(windowRef.trim());
  if (!match) return undefined;
  const parsed = Number(match[1]);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function pipControls(session: RendererSurfaceSessionProjectionV1): NativePipControlAction[] {
  return session.availableControls.filter(isPipControlAction);
}

function newestActiveSession(
  conversationId: string,
  sessionsByScope: Record<string, RendererSurfaceSessionProjectionV1>,
): RendererSurfaceSessionProjectionV1 | null {
  return selectSurfaceExecutionRunSessionV1(sessionsByScope, {
    conversationId,
    includeTerminal: false,
  });
}

function unsafeEvidenceAssetRefs(session: RendererSurfaceSessionProjectionV1): Set<string> {
  return new Set(session.evidence.flatMap((evidence) => (
    evidence.assetRef && !isSafeEvidence(evidence) ? [evidence.assetRef] : []
  )));
}

function sessionMetadata(session: RendererSurfaceSessionProjectionV1): {
  appName?: string;
  targetPid?: number;
  windowId?: number;
  startedAt: number;
  stepSummary?: string;
} {
  const target = session.session.activeTarget?.kind === 'computer'
    ? session.session.activeTarget
    : undefined;
  const lastEvent = session.events.at(-1);
  return {
    ...(target?.appName ? { appName: target.appName } : {}),
    ...(target?.pid ? { targetPid: target.pid } : {}),
    ...(target ? { windowId: parseWindowId(target.windowRef) } : {}),
    startedAt: session.session.startedAt,
    ...(lastEvent?.userSummary ? { stepSummary: lastEvent.userSummary } : {}),
  };
}

function frameStateCandidate(
  session: RendererSurfaceSessionProjectionV1,
  frame: SurfaceFrameViewStateV1 | undefined,
): SurfaceExecutionPipFrameV1 | null {
  if (frame?.status !== 'ready') return null;
  if (surfaceExecutionScopeKeyV1(frame.scope) !== surfaceExecutionScopeKeyV1(session.scope)) return null;
  const assetRef = frame.assetRef || frame.frameRef;
  if (!isReadableSurfacePipAssetRef(assetRef)) return null;
  if (unsafeEvidenceAssetRefs(session).has(assetRef)) return null;
  return {
    scope: session.scope,
    scopeKey: surfaceExecutionScopeKeyV1(session.scope),
    surface: session.session.surface,
    assetRef,
    updatedAt: frame.updatedAt ?? session.updatedAt,
    state: session.session.state,
    availableControls: pipControls(session),
    ...sessionMetadata(session),
  };
}

function evidenceCandidate(
  session: RendererSurfaceSessionProjectionV1,
): SurfaceExecutionPipFrameV1 | null {
  const evidence = [...session.evidence]
    .filter(isSafeEvidence)
    .sort((left, right) => (
      right.capturedAt - left.capturedAt || right.evidenceId.localeCompare(left.evidenceId)
    ))[0];
  if (!evidence?.assetRef) return null;
  return {
    scope: session.scope,
    scopeKey: surfaceExecutionScopeKeyV1(session.scope),
    surface: session.session.surface,
    assetRef: evidence.assetRef,
    updatedAt: evidence.capturedAt,
    evidenceId: evidence.evidenceId,
    state: session.session.state,
    availableControls: pipControls(session),
    ...sessionMetadata(session),
  };
}

function parsePipScope(value: unknown): SurfaceExecutionScopeV1 | null {
  if (!isRecord(value)) return null;
  if (!['conversationId', 'runId', 'agentId', 'surfaceSessionId'].every((field) => (
    typeof value[field] === 'string' && String(value[field]).trim().length > 0
  ))) return null;
  return {
    conversationId: String(value.conversationId),
    runId: String(value.runId),
    agentId: String(value.agentId),
    surfaceSessionId: String(value.surfaceSessionId),
  };
}

function parsePipControlEvent(value: unknown): SurfaceExecutionPipControlEventV1 | null {
  if (!isRecord(value) || value.version !== 1 || !isPipControlAction(value.action)) return null;
  const scope = parsePipScope(value.scope);
  if (!scope) return null;
  return { version: 1, scope, action: value.action };
}

function parsePipUiEvent(value: unknown): SurfaceExecutionPipUiEventV1 | null {
  if (!isRecord(value) || value.version !== 1 || !isPipUiAction(value.action)) return null;
  const scope = parsePipScope(value.scope);
  if (!scope) return null;
  return { version: 1, scope, action: value.action };
}

function allowedSurfaceExecutionPipControlV1(
  value: unknown,
  frame: SurfaceExecutionPipFrameV1 | null,
  session: RendererSurfaceSessionProjectionV1 | undefined,
): SurfaceExecutionPipControlEventV1 | null {
  const event = parsePipControlEvent(value);
  if (!event || !frame || !session || !session.writable || session.source === 'compat') return null;
  const eventKey = surfaceExecutionScopeKeyV1(event.scope);
  if (eventKey !== frame.scopeKey
    || eventKey !== surfaceExecutionScopeKeyV1(session.scope)
    || !session.availableControls.includes(event.action)) return null;
  return event;
}

export function isReadableSurfacePipAssetRef(value: unknown): value is string {
  return typeof value === 'string'
    && value.length > 0
    && !UNSAFE_REF.test(value)
    && (DATA_IMAGE_REF.test(value) || LOCAL_FILE_REF.test(value) || OPAQUE_FRAME_REF.test(value));
}

export function selectSurfaceExecutionPipFrameV1(
  input: SurfaceExecutionPipSelectionInputV1,
): SurfaceExecutionPipFrameV1 | null {
  const conversationId = input.currentConversationId?.trim();
  if (!conversationId) return null;
  const session = newestActiveSession(conversationId, input.sessionsByScope);
  if (!session) return null;
  const scopeKey = surfaceExecutionScopeKeyV1(session.scope);
  return frameStateCandidate(session, input.frameByScope[scopeKey]) ?? evidenceCandidate(session);
}

export function createSurfaceExecutionPipRequestFenceV1(): SurfaceExecutionPipRequestFenceV1 {
  let generation = 0;
  let currentRequestKey: string | null = null;
  return {
    issue: (requestKey) => {
      generation += 1;
      currentRequestKey = requestKey;
      return { generation, requestKey };
    },
    clear: () => {
      generation += 1;
      currentRequestKey = null;
    },
    isCurrent: (token) => (
      token.generation === generation && token.requestKey === currentRequestKey
    ),
  };
}

export async function resolveSurfaceExecutionPipDataUrlV1(
  assetRef: string,
  readFile: (path: string) => Promise<string>,
): Promise<string | null> {
  if (!isReadableSurfacePipAssetRef(assetRef)) return null;
  const dataUrl = DATA_IMAGE_REF.test(assetRef) ? assetRef : await readFile(assetRef);
  return isReadableSurfacePipAssetRef(dataUrl) && DATA_IMAGE_REF.test(dataUrl) ? dataUrl : null;
}

function requestKey(frame: SurfaceExecutionPipFrameV1): string {
  return [frame.scopeKey, frame.assetRef ?? '', frame.updatedAt].join('\u001f');
}

function buildPipLabels(language: 'zh' | 'en'): NativePipLabelsPayload {
  const copy = getSurfaceExecutionTranslations(language);
  return {
    ...copy.pip,
    states: copy.state,
  };
}

function controlsPayload(
  frame: SurfaceExecutionPipFrameV1,
  controlRequest: ReturnType<typeof useSurfaceExecutionStore.getState>['controlByScope'][string] | undefined,
  labels: NativePipLabelsPayload,
): NativePipControlsPayload {
  const request = controlRequest && isPipControlAction(controlRequest.action)
    ? { action: controlRequest.action, status: controlRequest.status }
    : undefined;
  return {
    version: 1,
    scope: frame.scope,
    surface: frame.surface,
    state: frame.state,
    availableControls: frame.availableControls,
    ...(request ? { controlRequest: request } : {}),
    ...(frame.appName ? { appName: frame.appName } : {}),
    ...(frame.stepSummary ? { stepSummary: frame.stepSummary } : {}),
    ...(frame.targetPid !== undefined ? { targetPid: frame.targetPid } : {}),
    ...(frame.windowId !== undefined ? { windowId: frame.windowId } : {}),
    ...(frame.startedAt !== undefined ? { startedAt: frame.startedAt } : {}),
    labels,
  };
}

/**
 * Keeps the native PiP aligned with the current conversation's latest active
 * Browser or Computer Surface Session — including default raw `cua-driver` runs
 * when `CODE_AGENT_CUA_STATE_V2` is off. Subscribes to live frames for smooth
 * window-scoped visuals while the user works in another foreground app.
 *
 * Hiding the PiP (`hide_pip`) ONLY hides the floating preview for that session
 * and NEVER stops or cancels the background task.
 */
export function useSurfaceExecutionPip(): void {
  const language = useAppStore((state) => state.language);
  const currentConversationId = useSessionStore((state) => state.currentSessionId);
  const sessionsByScope = useSurfaceExecutionStore((state) => state.sessionsByScope);
  const frameByScope = useSurfaceExecutionStore((state) => state.frameByScope);

  const [rawCuaByConversation, setRawCuaByConversation] = useState<Record<string, CuaPipStateEventV1>>({});
  const [liveFramesBySession, setLiveFramesBySession] = useState<Record<string, SurfaceLiveFrameV1>>({});
  const [dismissedTick, setDismissedTick] = useState(0);
  const dismissedScopeKeysRef = useRef<Set<string>>(new Set());

  const labels = useMemo(() => buildPipLabels(language), [language]);

  const activeV2Session = useMemo(() => {
    const conversationId = currentConversationId?.trim();
    return conversationId ? newestActiveSession(conversationId, sessionsByScope) : null;
  }, [currentConversationId, sessionsByScope]);

  const baseFrame = useMemo(() => selectSurfaceExecutionPipFrameV1({
    currentConversationId,
    sessionsByScope,
    frameByScope,
  }), [currentConversationId, frameByScope, sessionsByScope]);

  const rawCua = currentConversationId?.trim()
    ? rawCuaByConversation[currentConversationId.trim()]
    : undefined;

  const frame = useMemo((): SurfaceExecutionPipFrameV1 | null => {
    // Prefer V2 SurfaceExecution session when present, overlaid with live stream frames.
    if (activeV2Session) {
      const scopeKey = surfaceExecutionScopeKeyV1(activeV2Session.scope);
      const live = liveFramesBySession[activeV2Session.scope.surfaceSessionId];
      if (live && live.conversationId === activeV2Session.scope.conversationId) {
        return {
          scope: activeV2Session.scope,
          scopeKey,
          surface: activeV2Session.session.surface,
          assetRef: live.dataUrl,
          updatedAt: live.capturedAtMs,
          state: activeV2Session.session.state,
          availableControls: pipControls(activeV2Session),
          ...sessionMetadata(activeV2Session),
        };
      }
      if (baseFrame) return baseFrame;
      // Show V2 computer session metadata card while waiting for first live frame.
      if (activeV2Session.session.surface === 'computer') {
        return {
          scope: activeV2Session.scope,
          scopeKey,
          surface: 'computer',
          updatedAt: activeV2Session.updatedAt,
          state: activeV2Session.session.state,
          availableControls: pipControls(activeV2Session),
          ...sessionMetadata(activeV2Session),
        };
      }
      return null;
    }

    // Default production path: raw mcp__cua-driver__* session (CODE_AGENT_CUA_STATE_V2 off).
    if (rawCua && rawCua.state !== 'completed' && rawCua.state !== 'failed') {
      const scope: SurfaceExecutionScopeV1 = {
        conversationId: rawCua.conversationId,
        runId: rawCua.runId,
        agentId: rawCua.agentId,
        surfaceSessionId: rawCua.surfaceSessionId,
      };
      const live = liveFramesBySession[rawCua.surfaceSessionId];
      const hasLive = live && live.conversationId === rawCua.conversationId;
      return {
        scope,
        scopeKey: surfaceExecutionScopeKeyV1(scope),
        surface: 'computer',
        ...(hasLive ? { assetRef: live.dataUrl } : {}),
        updatedAt: hasLive ? Math.max(live.capturedAtMs, rawCua.updatedAt) : rawCua.updatedAt,
        state: rawCua.state,
        availableControls: [],
        ...(rawCua.appName ? { appName: rawCua.appName } : {}),
        ...(rawCua.stepSummary ? { stepSummary: rawCua.stepSummary } : {}),
        ...(rawCua.pid !== undefined ? { targetPid: rawCua.pid } : {}),
        ...(rawCua.windowId !== undefined ? { windowId: rawCua.windowId } : {}),
        startedAt: rawCua.startedAt,
      };
    }

    return baseFrame;
  }, [activeV2Session, baseFrame, liveFramesBySession, rawCua]);

  const isDismissed = frame ? dismissedScopeKeysRef.current.has(frame.scopeKey) : false;
  const visibleFrame = isDismissed ? null : frame;
  const frameRequestKey = visibleFrame ? requestKey(visibleFrame) : null;
  const controlRequest = useSurfaceExecutionStore((state) => (
    visibleFrame ? state.controlByScope[visibleFrame.scopeKey] : undefined
  ));
  const controls = useMemo(() => (
    visibleFrame ? controlsPayload(visibleFrame, controlRequest, labels) : null
  ), [controlRequest, labels, visibleFrame]);

  const fenceRef = useRef(createSurfaceExecutionPipRequestFenceV1());
  const visibleRef = useRef(false);
  const commandQueueRef = useRef<Promise<void>>(Promise.resolve());
  const activeFrameRef = useRef<SurfaceExecutionPipFrameV1 | null>(visibleFrame);
  const controlsRef = useRef<NativePipControlsPayload | null>(controls);
  activeFrameRef.current = visibleFrame;
  controlsRef.current = controls;

  // Subscribe to host live frames and default-path raw cua-driver state projections.
  useEffect(() => {
    const unsubscribe = ipcService?.on?.(
      IPC_CHANNELS.SURFACE_LIVE_FRAME,
      (incoming: unknown) => {
        if (isCuaPipStateEventV1(incoming)) {
          if (incoming.state === 'completed' || incoming.state === 'failed') {
            setRawCuaByConversation((prev) => {
              const existing = prev[incoming.conversationId];
              if (!existing || existing.surfaceSessionId !== incoming.surfaceSessionId) {
                return prev;
              }
              const next = { ...prev };
              delete next[incoming.conversationId];
              return next;
            });
            setLiveFramesBySession((prev) => {
              if (!prev[incoming.surfaceSessionId]) return prev;
              const next = { ...prev };
              delete next[incoming.surfaceSessionId];
              return next;
            });
            return;
          }
          setRawCuaByConversation((prev) => {
            const existing = prev[incoming.conversationId];
            if (existing
              && existing.surfaceSessionId === incoming.surfaceSessionId
              && incoming.updatedAt < existing.updatedAt) {
              return prev;
            }
            return {
              ...prev,
              [incoming.conversationId]: incoming,
            };
          });
          return;
        }
        if (!isSurfaceLiveFrameV1(incoming)) return;
        if (incoming.privatePage) return;
        setLiveFramesBySession((prev) => {
          const existing = prev[incoming.surfaceSessionId];
          if (existing && incoming.capturedAtMs < existing.capturedAtMs) return prev;
          return { ...prev, [incoming.surfaceSessionId]: incoming };
        });
      },
    );
    return () => {
      unsubscribe?.();
    };
  }, []);

  // Automatically start/stop live window stream for active V2 computer sessions.
  const v2ComputerConversationId = activeV2Session?.session.surface === 'computer'
    ? activeV2Session.scope.conversationId
    : null;
  const v2ComputerSessionId = activeV2Session?.session.surface === 'computer'
    ? activeV2Session.scope.surfaceSessionId
    : null;
  const v2ComputerWindowRef = activeV2Session?.session.activeTarget?.kind === 'computer'
    ? activeV2Session.session.activeTarget.windowRef
    : null;
  useEffect(() => {
    if (!v2ComputerConversationId || !v2ComputerSessionId || !v2ComputerWindowRef || isDismissed) {
      return undefined;
    }
    const req = {
      version: 1 as const,
      conversationId: v2ComputerConversationId,
      surfaceSessionId: v2ComputerSessionId,
    };
    void startSurfaceLiveStream?.(req)?.catch?.(() => undefined);
    return () => {
      void stopSurfaceLiveStream?.(req)?.catch?.(() => undefined);
    };
  }, [isDismissed, v2ComputerConversationId, v2ComputerSessionId, v2ComputerWindowRef]);

  useEffect(() => {
    if (!isNativeCommandRuntimeAvailable()) return;

    const enqueue = (command: () => Promise<void>): void => {
      commandQueueRef.current = commandQueueRef.current
        .catch(() => undefined)
        .then(command)
        .catch(() => undefined);
    };

    if (!visibleFrame || !frameRequestKey) {
      fenceRef.current.clear();
      enqueue(async () => {
        visibleRef.current = false;
        await invokeNativeCommandAction('hidePip');
      });
      return;
    }

    const token = fenceRef.current.issue(frameRequestKey);
    const pushFrameAndControls = async (dataUrl: string | null): Promise<void> => {
      if (!fenceRef.current.isCurrent(token)) return;
      enqueue(async () => {
        if (!fenceRef.current.isCurrent(token)) return;
        try {
          if (!visibleRef.current) {
            await invokeNativeCommandAction('showPip');
            if (!fenceRef.current.isCurrent(token)) return;
            visibleRef.current = true;
          }
          if (dataUrl) {
            await invokeNativeCommandAction('framePip', { dataUrl });
          }
          const currentControls = controlsRef.current;
          if (currentControls && surfaceExecutionScopeKeyV1(currentControls.scope) === visibleFrame.scopeKey) {
            await invokeNativeCommandAction('setPipControls', { controls: currentControls });
          }
        } catch (error) {
          console.warn('[surfacePip] native pip command failed, hiding pip window', error);
          if (!fenceRef.current.isCurrent(token)) return;
          visibleRef.current = false;
          await invokeNativeCommandAction('hidePip').catch(() => undefined);
        }
      });
    };

    if (!visibleFrame.assetRef) {
      void pushFrameAndControls(null);
      return;
    }

    void resolveSurfaceExecutionPipDataUrlV1(visibleFrame.assetRef, async (assetRef) => {
      if (OPAQUE_FRAME_REF.test(assetRef)) {
        return (await getSurfaceExecutionFrame({
          version: 1,
          conversationId: visibleFrame.scope.conversationId,
          surfaceSessionId: visibleFrame.scope.surfaceSessionId,
          assetRef,
        })).dataUrl;
      }
      return invokeNativeCommandAction('readAppshotImageDataUrl', { path: assetRef });
    }).then((dataUrl) => {
      if (!dataUrl) return;
      return pushFrameAndControls(dataUrl);
    }).catch(() => {
      if (!fenceRef.current.isCurrent(token)) return;
      enqueue(async () => {
        if (!fenceRef.current.isCurrent(token)) return;
        visibleRef.current = false;
        await invokeNativeCommandAction('hidePip');
      });
    });
  }, [dismissedTick, frameRequestKey, visibleFrame]);

  useEffect(() => {
    if (!isNativeCommandRuntimeAvailable() || !controls) return;
    commandQueueRef.current = commandQueueRef.current
      .catch(() => undefined)
      .then(async () => {
        if (!visibleRef.current || controlsRef.current !== controls) return;
        await invokeNativeCommandAction('setPipControls', { controls });
      })
      .catch(() => undefined);
  }, [controls]);

  useEffect(() => {
    if (!isNativeCommandRuntimeAvailable()) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void listenTauriEvent<SurfaceExecutionPipControlEventV1 | SurfaceExecutionPipUiEventV1>(
      'surface-pip-control',
      ({ payload }) => {
        const uiEvent = parsePipUiEvent(payload);
        if (uiEvent) {
          if (uiEvent.action === 'hide_pip') {
            // Hide ONLY dismisses the PiP preview for this session; NEVER stops the background task.
            const key = surfaceExecutionScopeKeyV1(uiEvent.scope);
            dismissedScopeKeysRef.current.add(key);
            setDismissedTick((n) => n + 1);
          }
          // toggle_zoom and focus_app are handled natively in pip.rs without stopping execution.
          return;
        }
        const selected = activeFrameRef.current;
        const session = selected
          ? useSurfaceExecutionStore.getState().getSession(selected.scope)
          : undefined;
        const event = allowedSurfaceExecutionPipControlV1(payload, selected, session);
        if (!event) return;
        void executeSurfaceExecutionControl({
          version: 1,
          conversationId: event.scope.conversationId,
          surfaceSessionId: event.scope.surfaceSessionId,
          action: event.action,
        }).catch(() => undefined);
      },
    ).then((cleanup) => {
      if (disposed) cleanup();
      else unlisten = cleanup;
    }).catch(() => undefined);
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => () => {
    fenceRef.current.clear();
    if (!isNativeCommandRuntimeAvailable()) return;
    commandQueueRef.current = commandQueueRef.current
      .catch(() => undefined)
      .then(async () => {
        visibleRef.current = false;
        await invokeNativeCommandAction('hidePip');
      })
      .catch(() => undefined);
  }, []);
}
