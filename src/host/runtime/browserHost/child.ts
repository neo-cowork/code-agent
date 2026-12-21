import { previewArtifact } from './previewArtifact';
import { BROWSER_HOST_TIMEOUTS } from '../../../shared/constants/timeouts';
import { ASSET, VERSION, diagnostic, type BrowserRequest, type ChildMessage, type ParentMessage } from './protocol';
import { renderPdf } from './renderPdf';

const controller = new AbortController();
let active: string | undefined;
let prepared: ((available: boolean) => void) | undefined;

function cancel() {
  controller.abort();
  prepared?.(false);
}

function send(message: ChildMessage, terminal = false) {
  if (!process.connected) return;
  process.send?.(message, (error: Error | null) => {
    if (terminal || error) process.exit(error ? 1 : 0);
  });
}

async function run(request: BrowserRequest) {
  const { requestId, resolver, deadline } = request;
  const { signal } = controller;
  try {
    if (request.version !== VERSION || !(request.operation === 'htmlToPdf'
      ? typeof request.payload?.html === 'string'
      : request.operation === 'artifactPreviewHealth' && typeof request.payload?.filePath === 'string') || !Number.isFinite(deadline)) {
      send({ type: 'error', requestId, code: 'host-job-failed' }, true);
      return;
    }
    if (Date.now() >= deadline) {
      send({ type: 'error', requestId, code: 'host-timeout' }, true);
      return;
    }
    const options = {
      ...resolver,
      prepareRuntimeAsset: () => new Promise<boolean>((resolve) => {
        signal.throwIfAborted();
        prepared = resolve;
        send({ type: 'prepare', requestId, assetId: ASSET });
      }),
    };
    const value = request.operation === 'htmlToPdf'
      ? await renderPdf(request.payload.html, options, signal)
      : await previewArtifact(request.payload, options, signal);
    signal.throwIfAborted();
    send({ type: 'result', requestId, value }, true);
  } catch (error) {
    const reason = error instanceof Error ? error.message : undefined;
    const code = signal.aborted ? 'host-cancelled'
      : reason === 'browser-unavailable' || reason === 'browser-load-failed' ? reason : 'host-job-failed';
    const detail = diagnostic(error instanceof Error ? error.cause ?? error : error);
    send({ type: 'error', requestId, code, detail }, true);
  } finally {
    if (!process.connected) process.exit(0);
  }
}

process.once('disconnect', () => {
  cancel();
  if (!active) process.exit(0);
  setTimeout(() => process.exit(1), BROWSER_HOST_TIMEOUTS.cancelGrace).unref();
});
process.on('message', (message: ParentMessage) => {
  if (!active && message.type === 'cancel') {
    send({ type: 'error', requestId: message.requestId, code: 'host-cancelled' }, true);
  } else if (message.type === 'request' && !active) {
    active = message.requestId;
    void run(message);
  } else if (active === message.requestId) {
    if (message.type === 'cancel') cancel();
    if (message.type === 'prepared') {
      prepared?.(message.available);
      prepared = undefined;
    }
  }
});
send({ type: 'ready', version: VERSION });
