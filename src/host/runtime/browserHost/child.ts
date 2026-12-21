import type { BrowserInteractionStep } from '../../agent/runtime/browser/types';
import { runtimeSmoke } from './runtimeSmoke';
import { lightPlayabilitySmoke } from './lightPlayabilitySmoke';
import { visualSmoke } from './visualSmoke';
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

function validStep(step: BrowserInteractionStep): boolean {
  if (!step?.action || (step.label !== undefined && typeof step.label !== 'string')
    || (step.viewport !== undefined && !['desktop', 'mobile', 'both'].includes(step.viewport))) return false;
  if (step.expect !== undefined) {
    const e = step.expect;
    if (!e || typeof e !== 'object' || Array.isArray(e)
      || ![e.textVisible, e.textHidden, e.selectorVisible, e.selectorHidden].every(v => v === undefined || typeof v === 'string')
      || ![e.nonblankCanvasMin, e.timeoutMs].every(v => v === undefined || Number.isFinite(v))) return false;
  }
  const action = step.action;
  switch (action.type) {
    case 'click':
    case 'hover': return Number.isFinite(action.x) && Number.isFinite(action.y);
    case 'click-selector': return typeof action.selector === 'string';
    case 'type': return typeof action.text === 'string';
    case 'press': return typeof action.key === 'string';
    case 'wait': return Number.isFinite(action.ms);
    default: return false;
  }
}

function validPayload(request: BrowserRequest): boolean {
  switch (request.operation) {
    case 'htmlToPdf': return typeof request.payload?.html === 'string';
    case 'artifactPreviewHealth': return typeof request.payload?.filePath === 'string';
    case 'runtimeSmoke':
    case 'lightPlayabilitySmoke':
    case 'visualSmoke':
      return !!request.smokeResolution && typeof request.payload?.filePath === 'string'
        && request.payload.filePath.length > 0 && Number.isFinite(request.payload.timeoutMs)
        && request.payload.timeoutMs > 0 && (request.operation !== 'visualSmoke'
          || (Array.isArray(request.payload.interactions) && request.payload.interactions.every(validStep)));
    default: return false;
  }
}

async function run(request: BrowserRequest) {
  const { requestId, resolver, deadline } = request;
  const { signal } = controller;
  try {
    if (request.version !== VERSION || !validPayload(request) || !Number.isFinite(deadline)) {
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
    let value;
    if (request.operation === 'htmlToPdf') {
      value = await renderPdf(request.payload.html, options, signal);
    } else if (request.operation === 'artifactPreviewHealth') {
      value = await previewArtifact(request.payload, options, signal);
    } else {
      if (!request.smokeResolution) throw new Error('Missing smoke resolution');
      const context = { options, signal, resolution: request.smokeResolution };
      switch (request.operation) {
        case 'runtimeSmoke': value = await runtimeSmoke(request.payload, context); break;
        case 'lightPlayabilitySmoke': value = await lightPlayabilitySmoke(request.payload, context); break;
        case 'visualSmoke': value = await visualSmoke(request.payload, context); break;
      }
    }
    signal.throwIfAborted();
    send({ type: 'result', requestId, value }, true);
  } catch (error) {
    const reason = error instanceof Error ? error.message : undefined;
    const code = signal.aborted ? 'host-cancelled'
      : reason === 'browser-unavailable' || reason === 'browser-load-failed' ? reason : 'host-job-failed';
    const detail = diagnostic(error instanceof Error ? error.cause ?? error : error);
    // Keep log details private. Only expose the sanitized visual loader failure to the fallback.
    const visualLoadReason = request.operation === 'visualSmoke'
      && (code === 'browser-unavailable' || code === 'browser-load-failed')
      && error instanceof Error && typeof error.cause === 'string'
      ? diagnostic(error.cause) : undefined;
    send({ type: 'error', requestId, code, detail, visualLoadReason }, true);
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
