import { useEffect, useRef } from 'react';
import type { BrowserWorkbenchState } from '../../hooks/useWorkbenchBrowserSession';
import { getPersistedSurfaceTerminalFrame } from '../../services/surfaceExecutionClient';
import { selectSurfaceExecutionRunSessionV1, useSurfaceExecutionStore } from '../../stores/surfaceExecutionStore';
import { isUserOpenedSurfaceV1, surfaceExecutionScopeKeyV1, type RendererSurfaceSessionProjectionV1 } from '../../utils/surfaceExecutionProjection';

/** Select display history only; this does not restore, resume, or control a browser. */
function selectBrowserEndedSession(
  sessions: Record<string, RendererSurfaceSessionProjectionV1>,
  conversationId: string | null,
  activeSessionId: string | null,
  managedUrl: string | undefined,
  previous: RendererSurfaceSessionProjectionV1 | null,
): RendererSurfaceSessionProjectionV1 | null {
  const display = selectSurfaceExecutionRunSessionV1(sessions, { conversationId });
  if (display?.session.surface !== 'browser') return null;
  if (!activeSessionId && (display.session.state === 'completed' || display.session.state === 'failed')) return display;
  if (managedUrl && managedUrl !== 'about:blank') return null;
  // An active user link can retain its page before the managed tab reports a URL.
  // Only an explicit blank page should displace that target with restart history.
  const target = display.session.activeTarget;
  if (!managedUrl && activeSessionId === display.session.sessionId && isUserOpenedSurfaceV1(display)
    && target?.kind === 'browser' && target.origin) return null;
  const persisted = display.source === 'persisted' && !display.writable;
  // A persisted running state describes the pre-crash process. Opening its panel
  // can create a targetless user-browser placeholder whose snapshot replaces history.
  if (!persisted && !isUserOpenedSurfaceV1(display)) return null;
  if (!persisted && target?.kind === 'browser' && target.origin) return null;
  const agent = selectSurfaceExecutionRunSessionV1(sessions, { conversationId, excludeUserOpened: true });
  if (agent?.source === 'live' && agent.writable
    && agent.session.state !== 'completed' && agent.session.state !== 'failed') return null;
  const archived = Object.fromEntries(Object.entries(sessions).filter(([, candidate]) => (
    candidate.session.surface === 'browser' && candidate.source === 'persisted' && !candidate.writable
    && candidate.session.activeTarget?.kind === 'browser' && candidate.session.activeTarget.origin
  )));
  // Retain only the already displayed read-only history, scoped to this conversation.
  if (previous?.scope.conversationId === conversationId && previous.source === 'persisted' && !previous.writable) {
    archived[previous.session.sessionId] ??= previous;
  }
  return selectSurfaceExecutionRunSessionV1(archived, { conversationId }) ?? (persisted ? display : null);
}

export function useBrowserEndedSession(conversationId: string | null, browser: BrowserWorkbenchState) {
  const scene = useSurfaceExecutionStore((state) => selectBrowserEndedSession(
    state.sessionsByScope,
    conversationId,
    browser.browserSurfaceSessionId,
    browser.ownedByCurrentSession && !browser.managedTabIsOther
      ? browser.managedSession.activeTab?.url
      : undefined,
    conversationId ? state.endedBrowserByConversation[conversationId] ?? null : null,
  ));
  // The tab strip stays mounted when the browser view closes. Remember the
  // displayed scene once for both consumers, outside the render phase.
  useEffect(() => {
    if (scene) useSurfaceExecutionStore.getState().rememberEndedBrowser(scene);
  }, [scene]);
  return scene;
}

export function useBrowserEndedFrame(terminalSurfaceSession: RendererSurfaceSessionProjectionV1 | null) {
  const terminalScopeKey = terminalSurfaceSession
    ? surfaceExecutionScopeKeyV1(terminalSurfaceSession.scope)
    : null;
  // 留影帧按 scope 键取——别的会话/别的 run 的帧隔离在别的键下，不会串现场。
  const terminalFrameDataUrl = useSurfaceExecutionStore((state) => (
    terminalScopeKey ? state.frameByScope[terminalScopeKey]?.dataUrl ?? null : null
  ));
  // 重启/刷新后内存 frameByScope 是空的：终态会话还在（host 投影恢复），试着从盘上
  // 把留影帧读回来补进 store（标 'stale'，三态渲染自然落留影）。每个 scope 只试一次，
  // 读不到就保持摘要卡兜底，不重复打 IPC。
  const persistedFrameTriedRef = useRef<Set<string>>(new Set());
  // scope 走 ref 而不是进依赖数组：terminalSurfaceSession 来自内联 selector，每次 store
  // 变动都是**新对象**，进依赖数组会让 effect 每次渲染重跑。配上「每个 scope 只试一次」
  // 的 ref，后果是读回请求发出去了、响应也回来了，却被 cleanup 判成过期丢掉，且永不重试
  // ——真机实测正是这样：HTTP 200 帧完好，屏幕永远停在摘要卡。
  const terminalScopeRef = useRef(terminalSurfaceSession?.scope ?? null);
  terminalScopeRef.current = terminalSurfaceSession?.scope ?? null;
  useEffect(() => {
    const scope = terminalScopeRef.current;
    if (!scope || !terminalScopeKey || terminalFrameDataUrl) return;
    if (persistedFrameTriedRef.current.has(terminalScopeKey)) return;
    persistedFrameTriedRef.current.add(terminalScopeKey);
    void getPersistedSurfaceTerminalFrame({
      version: 1,
      conversationId: scope.conversationId,
      surfaceSessionId: scope.surfaceSessionId,
    })
      .then((result) => {
        // 不设 cancelled 守卫：帧是按 scope 键写进 store 的，即便这时用户已经切走，
        // 写的也只是它自己那把键下的内容，不会串到别的现场；而丢弃它等于永久失去。
        if (!result.frame) return;
        useSurfaceExecutionStore.getState().setFrameState(scope, {
          status: 'stale',
          dataUrl: result.frame.dataUrl,
          updatedAt: Date.now(),
        });
      })
      .catch(() => undefined);
  }, [terminalScopeKey, terminalFrameDataUrl]);

  return terminalFrameDataUrl;
}
