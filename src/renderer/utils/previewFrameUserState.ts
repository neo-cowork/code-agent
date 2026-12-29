import { useLayoutEffect, useMemo, type RefObject } from 'react';
import { ARTIFACT_USER_STATE_LIMITS, parseArtifactUserState } from '@shared/artifactUserState';
import { IPC_DOMAINS } from '@shared/ipc/domains';
import { invokeDomain } from '../services/ipcService';
import { useSessionStore } from '../stores/sessionStore';
import { createPreviewFrameDocument } from './previewFrameBridge';
import { runPreviewFrameUserState } from './previewFrameUserStateDriver';

// Finish accepted edits after unmount, and order a reopened frame's read behind them.
let pending: Promise<unknown> = Promise.resolve();
function enqueue<T>(operation: () => Promise<T>): Promise<T> {
  const next = pending.then(operation);
  pending = next.catch(() => undefined);
  return next;
}

export function usePreviewFrameUserState(
  html: string, filePath: string, publishedVersion: number | undefined,
  iframeRef: RefObject<HTMLIFrameElement | null>, captureSource: string | undefined, capturePending: boolean,
) {
  const sessionId = useSessionStore((state) => state.currentSessionId);
  const document = useMemo(() => {
    if (capturePending) return null;
    if (publishedVersion !== undefined || !/\.html?$/i.test(filePath) || !/<(?:input|textarea|script)\b/i.test(html)) {
      return { ...createPreviewFrameDocument(html, captureSource), nonce: undefined };
    }
    const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
    const script = `(${runPreviewFrameUserState.toString()})(${JSON.stringify(nonce)},${JSON.stringify(ARTIFACT_USER_STATE_LIMITS)});`;
    return { ...createPreviewFrameDocument(html, captureSource, script), nonce };
  }, [capturePending, captureSource, filePath, html, publishedVersion, sessionId]);

  useLayoutEffect(() => {
    const frame = iframeRef.current;
    const nonce = document?.nonce;
    if (!frame || !nonce) return;
    const scope = { filePath, sessionId };
    let connected = false;
    function onMessage(event: MessageEvent<unknown>) {
      if (event.origin !== 'null' || !frame?.contentWindow || event.source !== frame.contentWindow ||
        typeof event.data !== 'object' || event.data === null || !('nonce' in event.data) ||
        event.data.nonce !== nonce || 'filePath' in event.data || !('type' in event.data)) return;

      if (event.data.type === 'neo-artifact-state-ready' && !connected && event.ports.length === 1) {
        connected = true;
        // This port belongs to the sending document, even if the iframe has navigated by the time IPC completes.
        const port = event.ports[0];
        void enqueue(() => invokeDomain(IPC_DOMAINS.WORKSPACE, 'artifactUserState', scope))
          .catch(() => undefined)
          .then((state) => port.postMessage({ nonce, state: parseArtifactUserState(state) ?? {} }))
          .catch(() => undefined)
          .finally(() => port.close());
      }
      if (event.data.type === 'neo-artifact-state-edit' && connected && 'edits' in event.data) {
        const edits = parseArtifactUserState(event.data.edits);
        if (!edits || Object.keys(edits).length !== 1) return;
        void enqueue(() => invokeDomain(IPC_DOMAINS.WORKSPACE, 'artifactUserState', { ...scope, edits }))
          .catch(() => undefined);
      }
    }
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [document, filePath, iframeRef, sessionId]);

  return document;
}
