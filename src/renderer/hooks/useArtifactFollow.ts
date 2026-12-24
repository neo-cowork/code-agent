import { useEffect, useRef } from 'react';
import type { AgentEventEnvelope, ArtifactWriteStartedData, ToolCall, ToolResult } from '@shared/contract';
import ipcService from '../services/ipcService';
import { openSurfaceForArtifact } from '../services/surfaceIntentDispatcher';
import { suppressSurfaceIntentForCurrentTurn } from '../services/surfaceIntentRuntime';
import { useAppStore } from '../stores/appStore';
import { useSessionStore } from '../stores/sessionStore';
import { artifactFollowKey, useArtifactFollowStore } from '../stores/artifactFollowStore';
import {
  artifactPathFromToolResult,
  artifactPathFromToolStart,
  createTrailingThrottle,
  decideArtifactFollowOpen,
  resolveFollowableArtifactPath,
  type TrailingThrottle,
} from '../utils/artifactFollow';
import { getToolPreflightKind } from '../utils/toolPreflightPresentation';

const COMPLETE_SETTLE_MS = 1_100;

interface FollowedCall {
  sessionId: string;
  toolName: string;
  path: string | null;
  openedPreviewTab: boolean;
}

function hasPreviewTabForPath(
  appState: Pick<ReturnType<typeof useAppStore.getState>, 'workbenchTabs' | 'previewTabs'>,
  path: string,
): boolean {
  return Boolean(
    appState.workbenchTabs?.includes(`preview:${path}`)
    || appState.previewTabs?.some((tab) => tab.kind !== 'liveDev' && tab.path === path),
  );
}

function workbenchInteractionRoot(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-testid="workbench-view-selector"]')?.parentElement ?? null;
}

export function useArtifactFollow(): void {
  const lastInteractionAtRef = useRef(0);
  const followedCallsRef = useRef(new Map<string, FollowedCall>());
  const refreshersRef = useRef(new Map<string, TrailingThrottle>());
  const completionTimersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const root = workbenchInteractionRoot();
      if (root && event.target instanceof Node && root.contains(event.target)) {
        lastInteractionAtRef.current = Date.now();
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);

    const getRefresher = (sessionId: string, path: string): TrailingThrottle => {
      const key = artifactFollowKey(sessionId, path);
      const existing = refreshersRef.current.get(key);
      if (existing) return existing;
      const created = createTrailingThrottle(() => {
        const state = useArtifactFollowStore.getState();
        if (state.pausedSessionIds.has(sessionId)) return;
        useAppStore.getState().openPreview(path, { source: 'auto', activate: false, artifactSessionId: sessionId });
      });
      refreshersRef.current.set(key, created);
      return created;
    };

    const beginFollow = (sessionId: string, toolCallId: string, toolName: string, path: string) => {
      if (sessionId !== useSessionStore.getState().currentSessionId) return;
      const appState = useAppStore.getState();
      const priorCall = followedCallsRef.current.get(toolCallId);
      const openedPreviewTab = priorCall?.path === path && priorCall.openedPreviewTab
        ? true
        : !hasPreviewTabForPath(appState, path);
      followedCallsRef.current.set(toolCallId, { sessionId, toolName, path, openedPreviewTab });
      const key = artifactFollowKey(sessionId, path);
      const priorTimer = completionTimersRef.current.get(key);
      if (priorTimer) clearTimeout(priorTimer);
      completionTimersRef.current.delete(key);

      const root = workbenchInteractionRoot();
      const focusInOtherWorkbenchView = Boolean(
        root?.contains(document.activeElement)
        && appState.activeWorkbenchTab !== `preview:${path}`,
      );
      const followState = useArtifactFollowStore.getState();
      const activeTabIsOtherMedia = typeof appState.activeWorkbenchTab === 'string'
        && appState.activeWorkbenchTab.startsWith('preview:')
        && appState.activeWorkbenchTab !== `preview:${path}`
        && /\.(?:mp4|webm|mov|mkv|avi|mp3|wav|m4a|aac|flac|ogg)$/i.test(appState.activeWorkbenchTab);
      const mediaPlayingInOtherTab = Boolean(
        (followState.activeMediaPlaybackPath && followState.activeMediaPlaybackPath !== path)
        || (activeTabIsOtherMedia && typeof document !== 'undefined'
          && Array.from(document.querySelectorAll<HTMLMediaElement>('video, audio')).some((el) => !el.paused && !el.ended)),
      );
      const decision = decideArtifactFollowOpen({
        paused: followState.pausedSessionIds.has(sessionId),
        focusInOtherWorkbenchView,
        lastWorkbenchInteractionAt: lastInteractionAtRef.current,
        now: Date.now(),
        mediaPlayingInOtherTab,
      });

      let activated = false;
      if (decision.activate) {
        activated = openSurfaceForArtifact({
          artifact: { kind: 'file-preview', filePath: path },
          artifactSessionId: sessionId,
        }) !== null;
      }
      if (!activated) {
        suppressSurfaceIntentForCurrentTurn();
        appState.openPreview(path, { source: 'auto', activate: false, artifactSessionId: sessionId });
      }
      followState.start({ sessionId, path, attention: !activated });
    };

    const settleFollow = (call: FollowedCall, result: ToolResult) => {
      if (result.metadata?.evidenceKind === 'file_read') return;

      const workingDirectory = useAppStore.getState().workingDirectory;
      const resultPath = artifactPathFromToolResult(result, workingDirectory);
      const path = resultPath ?? call.path;
      if (!path || call.sessionId !== useSessionStore.getState().currentSessionId) return;

      const dropFollowForPath = (targetPath: string) => {
        const targetKey = artifactFollowKey(call.sessionId, targetPath);
        const prior = completionTimersRef.current.get(targetKey);
        if (prior) clearTimeout(prior);
        completionTimersRef.current.delete(targetKey);
        refreshersRef.current.get(targetKey)?.cancel();
        refreshersRef.current.delete(targetKey);
        useArtifactFollowStore.getState().drop(call.sessionId, targetPath);
      };

      if (getToolPreflightKind({ name: call.toolName, result }) !== null || !result.success) {
        dropFollowForPath(path);
        if (call.path && call.path !== path) dropFollowForPath(call.path);
        if (call.openedPreviewTab && call.path) {
          const currentAppState = useAppStore.getState();
          const tab = currentAppState.previewTabs?.find(
            (item) => item.kind !== 'liveDev' && item.path === call.path,
          );
          if (tab) currentAppState.closePreviewTab(tab.id);
        }
        return;
      }

      if (!call.path) beginFollow(call.sessionId, result.toolCallId, call.toolName, path);

      const refresher = getRefresher(call.sessionId, path);
      refresher.trigger();
      const key = artifactFollowKey(call.sessionId, path);
      const priorTimer = completionTimersRef.current.get(key);
      if (priorTimer) clearTimeout(priorTimer);
      const timer = setTimeout(() => {
        refresher.flush();
        useArtifactFollowStore.getState().complete(call.sessionId, path);
        completionTimersRef.current.delete(key);
      }, COMPLETE_SETTLE_MS);
      completionTimersRef.current.set(key, timer);
    };

    const unsubscribe = ipcService.on('agent:event', (event: AgentEventEnvelope) => {
      const currentSessionId = useSessionStore.getState().currentSessionId;
      const sessionId = event.sessionId ?? currentSessionId;
      if (!sessionId || sessionId !== currentSessionId) return;

      if (event.type === 'tool_call_start') {
        const toolCall = event.data as ToolCall;
        const path = artifactPathFromToolStart(toolCall, useAppStore.getState().workingDirectory);
        followedCallsRef.current.set(toolCall.id, {
          sessionId,
          toolName: toolCall.name,
          path,
          openedPreviewTab: false,
        });
        if (path) beginFollow(sessionId, toolCall.id, toolCall.name, path);
        return;
      }

      if (event.type === 'artifact_write_started') {
        const data = event.data as ArtifactWriteStartedData;
        const path = resolveFollowableArtifactPath(data.filePath, useAppStore.getState().workingDirectory);
        if (path) beginFollow(sessionId, data.toolCallId, data.toolName, path);
        return;
      }

      if (event.type === 'tool_progress') {
        const call = followedCallsRef.current.get(event.data.toolCallId);
        if (call?.path) getRefresher(call.sessionId, call.path).trigger();
        return;
      }

      if (event.type === 'tool_call_end') {
        const result = event.data as ToolResult;
        const call = followedCallsRef.current.get(result.toolCallId);
        if (!call) return;
        followedCallsRef.current.delete(result.toolCallId);
        settleFollow(call, result);
      }
    });

    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      unsubscribe?.();
      refreshersRef.current.forEach((refresher) => refresher.cancel());
      completionTimersRef.current.forEach((timer) => clearTimeout(timer));
      refreshersRef.current.clear();
      completionTimersRef.current.clear();
      followedCallsRef.current.clear();
    };
  }, []);
}
