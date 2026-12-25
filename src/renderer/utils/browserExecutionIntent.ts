import type {
  BrowserSessionIntentSnapshot,
  BrowserSessionMode,
} from '@shared/contract/conversationEnvelope';
import type { BrowserWorkbenchState } from '../hooks/useWorkbenchBrowserSession';
import {
  browserSessionCopy,
  formatBrowserWorkbenchBlockedState,
} from '../i18n/browserWorkbenchCopy';

export function buildBrowserSessionIntentSnapshot(args: {
  mode: Exclude<BrowserSessionMode, 'none'>;
  browserSession: Pick<
    BrowserWorkbenchState,
    'preview' | 'blocked' | 'blockedDetail' | 'blockedHint' | 'blockedFact'
  >;
}): BrowserSessionIntentSnapshot {
  const { browserSession, mode } = args;
  const preview = browserSession.preview?.mode === mode
    ? browserSession.preview
    : null;
  // Keep host/model-visible blocked sentences byte-identical in Chinese regardless of UI language.
  const hostBlocked = browserSession.blockedFact
    ? browserSession.blockedFact.kind === 'managed_not_running'
      ? {
          detail: browserSessionCopy.zh.blocked.managedDetailWithTools('browser_action', 'computer_use'),
          hint: browserSessionCopy.zh.blocked.managedHint,
        }
      : formatBrowserWorkbenchBlockedState(browserSession.blockedFact, 'zh')
    : null;
  const blockedDetail = hostBlocked?.detail ?? browserSession.blockedDetail;
  const blockedHint = hostBlocked?.hint ?? browserSession.blockedHint;

  return {
    ready: !browserSession.blocked,
    ...(blockedDetail ? { blockedDetail } : {}),
    ...(blockedHint ? { blockedHint } : {}),
    ...(preview
      ? {
          preview: {
            ...(preview.title !== undefined ? { title: preview.title } : {}),
            ...(preview.url !== undefined ? { url: preview.url } : {}),
            ...(preview.frontmostApp !== undefined ? { frontmostApp: preview.frontmostApp } : {}),
            ...(preview.lastScreenshotAtMs !== undefined ? { lastScreenshotAtMs: preview.lastScreenshotAtMs } : {}),
            ...(preview.surfaceMode !== undefined ? { surfaceMode: preview.surfaceMode } : {}),
            ...(preview.traceId !== undefined ? { traceId: preview.traceId } : {}),
            ...(preview.sessionId !== undefined ? { sessionId: preview.sessionId } : {}),
            ...(preview.profileId !== undefined ? { profileId: preview.profileId } : {}),
            ...(preview.profileMode !== undefined ? { profileMode: preview.profileMode } : {}),
            ...(preview.artifactDirSummary !== undefined ? { artifactDirSummary: preview.artifactDirSummary } : {}),
            ...(preview.workspaceScopeSummary !== undefined ? { workspaceScopeSummary: preview.workspaceScopeSummary } : {}),
          },
        }
      : {}),
  };
}
