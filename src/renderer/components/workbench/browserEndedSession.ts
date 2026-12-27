import { useEffect, useRef } from 'react';
import { useWorkbenchBrowserSession } from '../../hooks/useWorkbenchBrowserSession';
import { getPersistedSurfaceTerminalFrame } from '../../services/surfaceExecutionClient';
import { useSessionStore } from '../../stores/sessionStore';
import {
  selectActiveBrowserSurfaceSessionV1,
  selectEndedBrowserSurfaceSessionV1,
  useSurfaceExecutionStore,
} from '../../stores/surfaceExecutionStore';
import { isUserOpenedSurfaceV1, surfaceExecutionScopeKeyV1, type RendererSurfaceSessionProjectionV1 } from '../../utils/surfaceExecutionProjection';

function browserPageOf(surface: RendererSurfaceSessionProjectionV1 | null) {
  const target = surface?.session.activeTarget;
  return target?.kind === 'browser' ? target : null;
}

/** Select display history only; this does not restore, resume, or control a browser. */
function selectBrowserEndedSession(
  sessions: Record<string, RendererSurfaceSessionProjectionV1>,
  conversationId: string | null,
  managedUrl: string | undefined,
  remembered: RendererSurfaceSessionProjectionV1 | null,
): RendererSurfaceSessionProjectionV1 | null {
  const active = selectActiveBrowserSurfaceSessionV1(sessions, conversationId);
  if (!active) return selectEndedBrowserSurfaceSessionV1(sessions, conversationId);
  // A window the user opened may still be blank. Until it has a page, it must not displace the page
  // restored after a restart, even when the window's own snapshot has already dropped that record.
  const blank = isUserOpenedSurfaceV1(active) && !browserPageOf(active)?.origin
    && (!managedUrl || managedUrl === 'about:blank')
    && !selectActiveBrowserSurfaceSessionV1(sessions, conversationId, { excludeUserOpened: true });
  if (!blank) return null;
  return selectEndedBrowserSurfaceSessionV1(sessions, conversationId, (candidate) => (
    candidate.source === 'persisted' && Boolean(browserPageOf(candidate)?.origin)
  )) ?? (remembered?.source === 'persisted' ? remembered : null);
}

/**
 * What the browser panel shows for the current conversation, decided once. The tab strip and the
 * browser view both read this, so the label, the address and the input lock cannot disagree.
 */
export function useBrowserScene() {
  const browser = useWorkbenchBrowserSession();
  const conversationId = useSessionStore((state) => state.currentSessionId);
  const mine = browser.ownedByCurrentSession && !browser.managedTabIsOther ? browser : null;
  const tab = mine?.managedSession.activeTab;
  const ended = useSurfaceExecutionStore((state) => selectBrowserEndedSession(
    state.sessionsByScope,
    conversationId,
    tab?.url,
    conversationId ? state.endedBrowserByConversation[conversationId] ?? null : null,
  ));
  // The tab strip stays mounted when the browser view closes. Remember the
  // displayed scene once for both consumers, outside the render phase.
  useEffect(() => {
    if (ended) useSurfaceExecutionStore.getState().rememberEndedBrowser(ended);
  }, [ended]);
  const endedPage = browserPageOf(ended);
  return {
    browser,
    ended,
    // Ended targets carry no favicon, so the tab falls back to the globe.
    page: ended ? {
      title: endedPage?.title?.trim() || null,
      url: endedPage?.origin?.trim() || null,
      faviconUrl: null,
    } : {
      title: tab?.title || browser.browserSurfaceTitle || mine?.preview?.title || null,
      url: tab?.url || browser.browserSurfaceOrigin || mine?.preview?.url || null,
      faviconUrl: tab?.faviconUrl || null,
    },
    // History alone proves nothing about who is using the browser now. Hold input until the host
    // answers, but only claim that another conversation has it when one does.
    lock: !browser.ownedByCurrentSession ? 'foreign' as const
      : ended && browser.ownershipPending ? 'pending' as const
        : null,
  };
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
